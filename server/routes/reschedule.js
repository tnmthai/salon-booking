/**
 * Public side of a salon's reschedule proposal. The customer arrives from an
 * email link holding a random token, so no login is needed.
 *
 * GET only reads. Mail scanners open every link in a message, so accepting
 * has to be a POST or a scanner could accept on the customer's behalf.
 */
const router = require('express').Router();
const db = require('../db');
const { getBooking, hasConflict, notifyRescheduled, notifySalonOfReply } = require('../utils/booking-changes');

const TOKEN_RE = /^[a-f0-9]{48}$/;

function stateOf(proposal, apptStatus) {
  if (proposal.status !== 'pending') return proposal.status;
  if (apptStatus !== 'confirmed') return 'withdrawn';
  if (new Date(proposal.start_time) <= new Date()) return 'expired';
  return 'pending';
}

router.param('token', (req, res, next, token) => {
  if (!TOKEN_RE.test(token)) return res.status(404).json({ error: 'Link not found' });
  next();
});

router.get('/:token', async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT p.*, st.name AS new_staff_name FROM reschedule_proposals p
       LEFT JOIN staff st ON st.id = p.staff_id WHERE p.token = $1`, [req.params.token]);
    if (!rows.length) return res.status(404).json({ error: 'Link not found' });
    const p = rows[0];
    const b = await getBooking(p.appointment_id);
    res.set('Cache-Control', 'no-store');
    res.json({
      state: stateOf(p, b.status),
      old_start_time: p.old_start_time,
      new_start_time: p.start_time,
      service_name: b.service_label,
      staff_name: p.new_staff_name || b.staff_name,
      salon_name: b.salon_name,
      salon_phone: b.salon_phone,
      timezone: b.salon_tz,
    });
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:token/:answer', async (req, res) => {
  const { token, answer } = req.params;
  if (answer !== 'accept' && answer !== 'decline') return res.status(404).json({ error: 'Not found' });
  const accepted = answer === 'accept';
  const wanted = accepted ? 'accepted' : 'declined';

  let client;
  let proposal;
  let oldStart;
  try {
    client = await db.connect();
    await client.query('BEGIN');
    const found = await client.query('SELECT * FROM reschedule_proposals WHERE token = $1', [token]);
    if (!found.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Link not found' });
    }
    // Lock the booking first, then re-read the proposal, so a double tap or a
    // change by the salon at the same moment cannot apply twice.
    const appt = (await client.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [found.rows[0].appointment_id])).rows[0];
    proposal = (await client.query('SELECT * FROM reschedule_proposals WHERE token = $1 FOR UPDATE', [token])).rows[0];

    const state = stateOf(proposal, appt.status);
    if (state !== 'pending') {
      await client.query('ROLLBACK');
      return state === wanted ? res.json({ state }) : res.status(409).json({ state, error: 'This request is no longer open' });
    }

    oldStart = appt.start_time;
    if (accepted) {
      const start = new Date(proposal.start_time);
      const end = new Date(start.getTime() + (new Date(appt.end_time) - new Date(appt.start_time)));
      // One staff member at a time, so two accepts cannot take the same slot.
      await client.query('SELECT id FROM staff WHERE id = $1 FOR UPDATE', [proposal.staff_id]);
      if (await hasConflict(client, { staffId: proposal.staff_id, appointmentId: appt.id, start, end })) {
        await client.query('ROLLBACK');
        return res.status(409).json({ state: 'taken', error: 'That time is no longer available' });
      }
      await client.query(
        'UPDATE appointments SET start_time = $1, end_time = $2, staff_id = $3, reminder_sent = false WHERE id = $4',
        [start.toISOString(), end.toISOString(), proposal.staff_id, appt.id]);
    }
    await client.query('UPDATE reschedule_proposals SET status = $1, responded_at = NOW() WHERE id = $2', [wanted, proposal.id]);
    await client.query('COMMIT');
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('[ERROR]', err.message);
    return res.status(500).json({ error: 'Internal server error' });
  } finally {
    if (client) client.release();
  }

  res.json({ state: wanted });

  // The answer is saved. Emails must not delay or undo it.
  try {
    const b = await getBooking(proposal.appointment_id);
    await Promise.all([
      notifySalonOfReply(b, accepted, oldStart, proposal.start_time),
      accepted ? notifyRescheduled(b, oldStart) : null,
    ]);
  } catch (e) { console.error('[EMAIL] Reschedule reply error:', e.message); }
});

module.exports = router;
