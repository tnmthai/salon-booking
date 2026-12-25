/**
 * Guided setup for a new salon. Each step saves on its own, so an owner who
 * leaves halfway comes back to the first step that is still missing.
 */
const router = require('express').Router();
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { validateName, validateText, validatePhone } = require('../utils/validation');
const { checkServices, checkHours, saveServices, saveHours } = require('../utils/salon-setup');
const { inTransaction } = db;

router.use(authMiddleware, (req, res, next) => {
  if (req.user.role !== 'owner' || !req.user.salon_id) return res.status(403).json({ error: 'Only the salon owner can do this' });
  next();
});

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
  const error = checkServices(req.body.services);
  if (error) return res.status(400).json({ error });
  try {
    await inTransaction(async (client) => {
      // Lock the salon, so a double tap cannot add the same list twice.
      await client.query('SELECT id FROM salons WHERE id = $1 FOR UPDATE', [req.user.salon_id]);
      await saveServices(client, req.user.salon_id, req.body.services);
    });
    res.status(201).json({ message: 'Saved' });
  } catch (err) { fail(res, err); }
});

// Step 2: the owner becomes the first staff member, with opening hours
router.post('/hours', async (req, res) => {
  const { salon_name, staff_name, days, start_time, end_time, address, phone } = req.body;
  const error = checkHours(req.body) || validateName(salon_name, false) || validateName(staff_name, false) || validateText(address, 'Address', 500) || validatePhone(phone);
  if (error) return res.status(400).json({ error });

  try {
    await inTransaction(async (client) => {
      const salonId = req.user.salon_id;
      await client.query('SELECT id FROM salons WHERE id = $1 FOR UPDATE', [salonId]);
      if (salon_name?.trim()) await client.query('UPDATE salons SET name = $1 WHERE id = $2', [salon_name.trim().slice(0, 100), salonId]);
      if (address?.trim()) await client.query('UPDATE salons SET address = $1 WHERE id = $2', [address.trim(), salonId]);
      if (phone?.trim()) await client.query('UPDATE salons SET phone = $1 WHERE id = $2', [phone.trim(), salonId]);

      const owner = await client.query('SELECT name FROM users WHERE id = $1', [req.user.id]);
      await saveHours(client, salonId, { staffName: staff_name?.trim() || owner.rows[0]?.name, days, start_time, end_time });
    });
    res.status(201).json({ message: 'Saved' });
  } catch (err) { fail(res, err); }
});

module.exports = router;
