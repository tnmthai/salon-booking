/**
 * Telling customers when the salon moves or cancels their booking.
 *
 * A salon can propose a new time. The booking stays where it is until the
 * customer accepts, and the proposed slot is held so nobody else can book it.
 */
const crypto = require('crypto');
const db = require('../db');
const emails = require('./email');

const APP_URL = (process.env.APP_URL || 'https://www.timia.nz').replace(/\/$/, '');
const EMAIL_TIMEOUT_MS = 8000;

// Demo customers have made-up addresses on a real domain. Never email them.
const DEMO_SLUG = 'demo-salon';

const BOOKING_SQL = `
  SELECT a.*, COALESCE(a.service_name, s.name) AS service_label, st.name AS staff_name,
    c.name AS customer_name, c.email AS customer_email, c.phone AS customer_phone,
    sal.name AS salon_name, sal.slug AS salon_slug, sal.phone AS salon_phone,
    sal.email AS salon_email, COALESCE(sal.timezone, 'Pacific/Auckland') AS salon_tz
  FROM appointments a
  LEFT JOIN customers c ON a.customer_id = c.id
  LEFT JOIN services s ON a.service_id = s.id
  LEFT JOIN staff st ON a.staff_id = st.id
  LEFT JOIN salons sal ON a.salon_id = sal.id
  WHERE a.id = $1`;

async function getBooking(id) {
  const { rows } = await db.query(BOOKING_SQL, [id]);
  return rows[0] || null;
}

function formatWhen(value, tz) {
  const d = new Date(value);
  return {
    date: d.toLocaleDateString('en-NZ', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
    time: d.toLocaleTimeString('en-NZ', { timeZone: tz, hour: '2-digit', minute: '2-digit' }),
  };
}

/** Send, and report whether the provider accepted it. Never throws. */
async function deliver(booking, to, subject, html) {
  if (!to) return 'no_email';
  if (booking.salon_slug === DEMO_SLUG) return 'demo';
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), EMAIL_TIMEOUT_MS); });
  try {
    const result = await Promise.race([emails.sendEmail(to, subject, html), timeout]);
    return result && !result.error ? 'sent' : 'failed';
  } catch (e) {
    console.error('[EMAIL] Booking change error:', e.message);
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

function baseFields(b) {
  return {
    customerName: b.customer_name, salonName: b.salon_name,
    serviceName: b.service_label, staffName: b.staff_name,
  };
}

function notifyCancelledBySalon(b) {
  return deliver(b, b.customer_email, `Booking Cancelled - ${b.salon_name}`,
    emails.salonCancelledEmail({
      ...baseFields(b), ...formatWhen(b.start_time, b.salon_tz),
      salonPhone: b.salon_phone, bookingUrl: `${APP_URL}/${b.salon_slug}/book`,
    }));
}

function notifyRescheduled(b, oldStart) {
  const before = formatWhen(oldStart, b.salon_tz);
  const after = formatWhen(b.start_time, b.salon_tz);
  return deliver(b, b.customer_email, `Booking Rescheduled - ${b.salon_name}`,
    emails.rescheduleEmail({
      ...baseFields(b), oldDate: before.date, oldTime: before.time, newDate: after.date, newTime: after.time,
    }));
}

function notifyProposal(b, proposal, staffName) {
  const before = formatWhen(b.start_time, b.salon_tz);
  const after = formatWhen(proposal.start_time, b.salon_tz);
  return deliver(b, b.customer_email, `Please confirm a new time - ${b.salon_name}`,
    emails.rescheduleProposalEmail({
      ...baseFields(b), staffName: staffName || b.staff_name,
      oldDate: before.date, oldTime: before.time, newDate: after.date, newTime: after.time,
      salonPhone: b.salon_phone, respondUrl: `${APP_URL}/reschedule/${proposal.token}`,
    }));
}

function notifySalonOfReply(b, accepted, oldStart, proposedStart) {
  const before = formatWhen(oldStart, b.salon_tz);
  const after = formatWhen(proposedStart, b.salon_tz);
  return deliver(b, b.salon_email,
    `${accepted ? 'New time accepted' : 'New time declined'} - ${b.customer_name}`,
    emails.proposalReplyEmail({
      ...baseFields(b), accepted, customerPhone: b.customer_phone,
      oldDate: before.date, oldTime: before.time, newDate: after.date, newTime: after.time,
      calendarUrl: `${APP_URL}/admin/calendar`,
    }));
}

/** Drop any unanswered proposal, which also releases the held slot. */
function withdrawProposal(appointmentId) {
  return db.query(
    "UPDATE reschedule_proposals SET status = 'withdrawn', responded_at = NOW() WHERE appointment_id = $1 AND status = 'pending'",
    [appointmentId]
  );
}

/** True if another booking, or another customer's held slot, overlaps. */
async function hasConflict(client, { staffId, appointmentId, start, end }) {
  const { rows } = await client.query(
    `SELECT 1 FROM appointments
      WHERE staff_id = $1 AND id <> $2 AND status <> 'cancelled' AND start_time < $4 AND end_time > $3
     UNION ALL
     SELECT 1 FROM reschedule_proposals p JOIN appointments a ON a.id = p.appointment_id
      WHERE p.staff_id = $1 AND a.id <> $2 AND p.status = 'pending' AND a.status = 'confirmed'
        AND p.start_time < $4 AND p.start_time + (a.end_time - a.start_time) > $3
     LIMIT 1`,
    [staffId, appointmentId, start.toISOString(), end.toISOString()]
  );
  return rows.length > 0;
}

function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

module.exports = {
  getBooking, hasConflict, newToken, withdrawProposal,
  notifyCancelledBySalon, notifyRescheduled, notifyProposal, notifySalonOfReply,
};
