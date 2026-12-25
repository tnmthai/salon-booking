/**
 * Saving a salon's first services and opening hours. Used by the guided setup
 * for existing accounts and by signup, which does everything in one go.
 */
const { validateName, validateText, validatePositiveNumber, validateInt } = require('./validation');

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_SERVICES = 40;

/** @returns {string|null} what is wrong with the list, if anything */
function checkServices(list) {
  if (!Array.isArray(list) || !list.length) return 'Choose at least one service';
  if (list.length > MAX_SERVICES) return `Add up to ${MAX_SERVICES} services at a time`;
  for (const s of list) {
    const error = validateName(s?.name) || validateInt(s.duration_min, 'Duration', 5, 600)
      || validatePositiveNumber(s.price, 'Price') || validateText(s.category, 'Category', 50);
    if (error) return error;
  }
  return null;
}

function checkHours({ days, start_time, end_time }) {
  if (!cleanDays(days).length) return 'Choose at least one day';
  if (!TIME_RE.test(start_time) || !TIME_RE.test(end_time) || start_time >= end_time) return 'Closing time must be after opening time';
  return null;
}

/** Whole numbers 0 (Sunday) to 6, without repeats. */
function cleanDays(days) {
  return [...new Set(Array.isArray(days) ? days : [])].filter(d => Number.isInteger(d) && d >= 0 && d <= 6);
}

async function saveServices(client, salonId, list) {
  for (const s of list) {
    await client.query(
      `INSERT INTO services (salon_id, name, duration_min, price, category)
       SELECT $1, $2::varchar, $3::int, $4::numeric, $5::varchar
       WHERE NOT EXISTS (SELECT 1 FROM services
         WHERE salon_id = $1 AND active = true AND LOWER(name) = LOWER($2::varchar) AND duration_min = $3::int)`,
      [salonId, s.name.trim().slice(0, 100), parseInt(s.duration_min, 10), parseFloat(s.price), s.category?.trim() || null]);
  }
}

/** Bookings belong to a person, so a salon without staff gets its owner. */
async function saveHours(client, salonId, { staffName, days, start_time, end_time }) {
  const staff = await client.query('SELECT id FROM staff WHERE salon_id = $1 AND active = true', [salonId]);
  if (!staff.rows.length) {
    await client.query('INSERT INTO staff (salon_id, name) VALUES ($1, $2)', [salonId, (staffName || 'Owner').slice(0, 100)]);
  }
  // Only people without hours. Never overwrite a roster someone has set.
  await client.query(
    `INSERT INTO working_hours (staff_id, day_of_week, start_time, end_time, is_active)
     SELECT st.id, d, $3::time, $4::time, true FROM staff st CROSS JOIN unnest($2::int[]) AS d
     WHERE st.salon_id = $1 AND st.active = true
       AND NOT EXISTS (SELECT 1 FROM working_hours wh WHERE wh.staff_id = st.id AND wh.is_active = true)`,
    [salonId, cleanDays(days), start_time, end_time]);
}

module.exports = { checkServices, checkHours, saveServices, saveHours };
