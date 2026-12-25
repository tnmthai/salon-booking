/**
 * Guided setup for a new salon. Each step saves on its own, so an owner who
 * leaves halfway comes back to the first step that is still missing.
 */
const router = require('express').Router();
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { validateName, validateText, validatePhone, validatePositiveNumber, validateInt } = require('../utils/validation');

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_SERVICES = 40;

router.use(authMiddleware, (req, res, next) => {
  if (req.user.role !== 'owner' || !req.user.salon_id) return res.status(403).json({ error: 'Only the salon owner can do this' });
  next();
});

/** Run `work` in a transaction. */
async function inTransaction(work) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

function fail(res, err) {
  console.error('[SETUP]', err.message);
  res.status(500).json({ error: 'Internal server error' });
}

router.get('/', async (req, res) => {
  try {
    const { rows } = await db.query(
      `SELECT s.name, s.slug, s.address, s.phone,
        (SELECT COUNT(*)::int FROM services WHERE salon_id = s.id AND active = true) AS services,
        (SELECT COUNT(*)::int FROM staff WHERE salon_id = s.id AND active = true) AS staff,
        (SELECT COUNT(DISTINCT st.id)::int FROM staff st JOIN working_hours wh ON wh.staff_id = st.id AND wh.is_active = true
          WHERE st.salon_id = s.id AND st.active = true) AS staff_with_hours,
        (SELECT name FROM users WHERE id = $2) AS owner_name
       FROM salons s WHERE s.id = $1`, [req.user.salon_id, req.user.id]);
    if (!rows.length) return res.status(404).json({ error: 'Salon not found' });
    res.json(rows[0]);
  } catch (err) { fail(res, err); }
});

// Step 1: several services at once
router.post('/services', async (req, res) => {
  const list = req.body.services;
  if (!Array.isArray(list) || !list.length) return res.status(400).json({ error: 'Choose at least one service' });
  if (list.length > MAX_SERVICES) return res.status(400).json({ error: `Add up to ${MAX_SERVICES} services at a time` });
  for (const s of list) {
    const error = validateName(s?.name) || validateInt(s.duration_min, 'Duration', 5, 600)
      || validatePositiveNumber(s.price, 'Price') || validateText(s.category, 'Category', 50);
    if (error) return res.status(400).json({ error });
  }
  try {
    await inTransaction(async (client) => {
      // Lock the salon, so a double tap cannot add the same list twice.
      await client.query('SELECT id FROM salons WHERE id = $1 FOR UPDATE', [req.user.salon_id]);
      for (const s of list) {
        await client.query(
          `INSERT INTO services (salon_id, name, duration_min, price, category)
           SELECT $1, $2::varchar, $3::int, $4::numeric, $5::varchar
           WHERE NOT EXISTS (SELECT 1 FROM services
             WHERE salon_id = $1 AND active = true AND LOWER(name) = LOWER($2::varchar) AND duration_min = $3::int)`,
          [req.user.salon_id, s.name.trim().slice(0, 100), parseInt(s.duration_min, 10), parseFloat(s.price), s.category?.trim() || null]);
      }
    });
    res.status(201).json({ message: 'Saved' });
  } catch (err) { fail(res, err); }
});

// Step 2: the owner becomes the first staff member, with opening hours
router.post('/hours', async (req, res) => {
  const { salon_name, staff_name, days, start_time, end_time, address, phone } = req.body;
  const cleanDays = [...new Set(Array.isArray(days) ? days : [])].filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
  if (!cleanDays.length) return res.status(400).json({ error: 'Choose at least one day' });
  if (!TIME_RE.test(start_time) || !TIME_RE.test(end_time) || start_time >= end_time) {
    return res.status(400).json({ error: 'Closing time must be after opening time' });
  }
  const error = validateName(salon_name, false) || validateName(staff_name, false) || validateText(address, 'Address', 500) || validatePhone(phone);
  if (error) return res.status(400).json({ error });

  try {
    await inTransaction(async (client) => {
      const salonId = req.user.salon_id;
      await client.query('SELECT id FROM salons WHERE id = $1 FOR UPDATE', [salonId]);
      if (salon_name?.trim()) await client.query('UPDATE salons SET name = $1 WHERE id = $2', [salon_name.trim().slice(0, 100), salonId]);
      if (address?.trim()) await client.query('UPDATE salons SET address = $1 WHERE id = $2', [address.trim(), salonId]);
      if (phone?.trim()) await client.query('UPDATE salons SET phone = $1 WHERE id = $2', [phone.trim(), salonId]);

      const staff = await client.query('SELECT id FROM staff WHERE salon_id = $1 AND active = true', [salonId]);
      if (!staff.rows.length) {
        const owner = await client.query('SELECT name FROM users WHERE id = $1', [req.user.id]);
        const name = (staff_name?.trim() || owner.rows[0]?.name || 'Owner').slice(0, 100);
        await client.query('INSERT INTO staff (salon_id, name) VALUES ($1, $2)', [salonId, name]);
      }
      // Only people without hours. Never overwrite a roster someone has set.
      await client.query(
        `INSERT INTO working_hours (staff_id, day_of_week, start_time, end_time, is_active)
         SELECT st.id, d, $3::time, $4::time, true FROM staff st CROSS JOIN unnest($2::int[]) AS d
         WHERE st.salon_id = $1 AND st.active = true
           AND NOT EXISTS (SELECT 1 FROM working_hours wh WHERE wh.staff_id = st.id AND wh.is_active = true)`,
        [salonId, cleanDays, start_time, end_time]);
    });
    res.status(201).json({ message: 'Saved' });
  } catch (err) { fail(res, err); }
});

module.exports = router;
