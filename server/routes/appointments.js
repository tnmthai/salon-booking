const router = require('express').Router();
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { validateName, validatePhone, validateEmail, validateText } = require('../utils/validation');

const { isSuperAdmin } = require('../middleware/auth');
const {
  getBooking, hasConflict, newToken, withdrawProposal,
  notifyCancelledBySalon, notifyRescheduled, notifyProposal,
} = require('../utils/booking-changes');

async function getSalonTimezone(salonId) {
  if (!salonId) return 'Pacific/Auckland';
  try {
    const result = await db.query('SELECT timezone FROM salons WHERE id = $1', [salonId]);
    return result.rows[0]?.timezone || 'Pacific/Auckland';
  } catch { return 'Pacific/Auckland'; }
}

// GET appointments (super admin: all shops, normal: own salon)
router.get('/', authMiddleware, async (req, res) => {
  try {
    const { date, status, staff_id, from } = req.query;
    let where = [];
    let params = [];
    let idx = 1;

    // Get salon timezone for date filtering
    let tz = 'Pacific/Auckland';
    if (req.user.salon_id) {
      const salonResult = await db.query('SELECT timezone FROM salons WHERE id = $1', [req.user.salon_id]);
      if (salonResult.rows[0]?.timezone) tz = salonResult.rows[0].timezone;
    }

    if (!isSuperAdmin(req.user.email)) {
      where.push(`a.salon_id = $${idx++}`);
      params.push(req.user.salon_id);
    }
    if (date) {
      // Use PostgreSQL AT TIME ZONE for correct date filtering
      // This converts the appointment's UTC timestamp to the salon's timezone
      // before comparing with the date
      where.push(`(a.start_time AT TIME ZONE 'UTC' AT TIME ZONE $${idx++})::date = $${idx++}::date`);
      params.push(tz, date);
    }
    // `from` = ISO timestamp; used by the dashboard's "upcoming" view so the
    // owner lands on the bookings that are still ahead of them, not on an empty
    // today.
    if (from && !isNaN(Date.parse(from))) {
      where.push(`a.start_time >= $${idx++}`);
      params.push(new Date(from).toISOString());
    }
    if (status) {
      where.push(`a.status = $${idx++}`);
      params.push(status);
    }
    if (staff_id) {
      where.push(`a.staff_id = $${idx++}`);
      params.push(staff_id);
    }

    const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';
    const { rows } = await db.query(`
      SELECT a.*, 
        c.name as customer_name, c.phone as customer_phone, c.email as customer_email,
        COALESCE(a.service_name, s.name) as service_name, s.price as service_price,
        st.name as staff_name,
        sal.name as salon_name,
        p.status as proposal_status, p.start_time as proposed_start_time
      FROM appointments a
      LEFT JOIN customers c ON a.customer_id = c.id
      LEFT JOIN services s ON a.service_id = s.id
      LEFT JOIN staff st ON a.staff_id = st.id
      LEFT JOIN salons sal ON a.salon_id = sal.id
      LEFT JOIN LATERAL (
        SELECT status, start_time FROM reschedule_proposals
        WHERE appointment_id = a.id ORDER BY id DESC LIMIT 1
      ) p ON true
      ${whereClause}
      ORDER BY a.start_time ASC
    `, params);
    res.json(rows);
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Helper: generate slots for a single staff member
async function generateStaffSlots(staffId, salonId, date, duration, tz) {
  // Check for working hours overrides first
  const override = await db.query(
    'SELECT is_active, start_time, end_time FROM working_hours_overrides WHERE staff_id = $1 AND date = $2',
    [staffId, date]
  );

  let workRanges;
  if (override.rows.length > 0) {
    if (!override.rows[0].is_active) return []; // Day off override
    workRanges = [{ start_time: override.rows[0].start_time, end_time: override.rows[0].end_time }];
  } else {
    const dayOfWeek = new Date(date + 'T00:00:00').getDay();
    const wh = await db.query(
      'SELECT start_time, end_time FROM working_hours WHERE staff_id = $1 AND day_of_week = $2 AND is_active = true ORDER BY start_time',
      [staffId, dayOfWeek]
    );
    if (!wh.rows.length) return [];
    workRanges = wh.rows;
  }

  // Helper: get timezone offset in minutes for a given date string
  function getTzOffset(dateStr, timezone) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const ref = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    // Extract offset like 'GMT+12:00' or 'GMT-05:00'
    const parts = new Intl.DateTimeFormat('en', { timeZone: timezone, timeZoneName: 'longOffset' }).formatToParts(ref);
    let tzName = parts.find(p => p.type === 'timeZoneName')?.value || '';
    let match = tzName.match(/GMT([+-])(\d+)(?::(\d+))?/);
    if (!match) {
      const parts2 = new Intl.DateTimeFormat('en', { timeZone: timezone, timeZoneName: 'shortOffset' }).formatToParts(ref);
      tzName = parts2.find(p => p.type === 'timeZoneName')?.value || '';
      match = tzName.match(/([+-])(\d+)(?::(\d+))?/);
      if (!match) return 0; // fallback
    }
    const sign = match[1] === '+' ? 1 : -1;
    return (parseInt(match[2]) * 60 + parseInt(match[3] || '0')) * sign;
  }

  // Convert local date + time to UTC Date (timezone-independent)
  function localToUtc(dateStr, hours, minutes, timezone) {
    const [y, m, d] = dateStr.split('-').map(Number);
    const offsetMinutes = getTzOffset(dateStr, timezone);
    const localEpoch = Date.UTC(y, m - 1, d, hours, minutes, 0);
    return new Date(localEpoch - offsetMinutes * 60000);
  }

  // Get existing appointments for this staff on this date (in UTC)
  const utcStart = localToUtc(date, 0, 0, tz);
  const utcEnd = localToUtc(date, 23, 59, tz);
  const appts = await db.query(
    `SELECT start_time, end_time FROM appointments 
     WHERE staff_id = $1 AND start_time >= $2 AND start_time <= $3 AND status != 'cancelled'
     UNION ALL
     -- times offered to a customer and still waiting for an answer
     SELECT p.start_time, p.start_time + (a.end_time - a.start_time)
     FROM reschedule_proposals p JOIN appointments a ON a.id = p.appointment_id
     WHERE p.staff_id = $1 AND p.start_time >= $2 AND p.start_time <= $3
       AND p.status = 'pending' AND a.status = 'confirmed'`,
    [staffId, utcStart.toISOString(), utcEnd.toISOString()]
  );

  // Breaks the owner blocked out on the calendar. Until these were stored
  // server-side the calendar drew a lunch break that the booking page happily
  // sold to customers.
  let breaks = [];
  try {
    const { rows } = await db.query(
      'SELECT start_min, end_min FROM staff_breaks WHERE staff_id = $1 AND date = $2',
      [staffId, date]
    );
    breaks = rows.map(b => ({
      start: localToUtc(date, Math.floor(b.start_min / 60), b.start_min % 60, tz),
      end: localToUtc(date, Math.floor(b.end_min / 60), b.end_min % 60, tz),
    }));
  } catch (e) { /* table may not exist yet on an old deploy — fail open */ }

  const slots = [];
  const now = new Date();

  for (const range of workRanges) {
    const [startH, startM] = range.start_time.split(':').map(Number);
    const [endH, endM] = range.end_time.split(':').map(Number);
    let current = localToUtc(date, startH, startM, tz);
    const end = localToUtc(date, endH, endM, tz);

    while (current.getTime() + duration * 60000 <= end.getTime()) {
      const slotStart = new Date(current);
      const slotEnd = new Date(current.getTime() + duration * 60000);

      if (slotStart > now) {
        const overlaps = appts.rows.some(a => {
          const aStart = new Date(a.start_time);
          const aEnd = new Date(a.end_time);
          return slotStart < aEnd && slotEnd > aStart;
        }) || breaks.some(b => slotStart < b.end && slotEnd > b.start);

        if (!overlaps) {
          slots.push({ start: slotStart.toISOString(), end: slotEnd.toISOString() });
        }
      }

      current.setMinutes(current.getMinutes() + 30);
    }
  }

  return slots;
}

// GET available time slots for booking (supports staff_id='any')
router.get('/slots', async (req, res) => {
  try {
    const { slug, staff_id, service_id, date, duration: customDuration, service_ids } = req.query;
    if (!slug || !staff_id || !date) {
      return res.status(400).json({ error: 'Missing required params: slug, staff_id, date' });
    }

    const salonResult = await db.query('SELECT id, timezone FROM salons WHERE slug = $1', [slug]);
    const salonId = salonResult.rows[0]?.id;
    if (!salonId) return res.status(404).json({ error: 'Salon not found' });
    const tz = salonResult.rows[0]?.timezone || 'Pacific/Auckland';
    const salon_id = salonId;

    // Get service duration — support multiple services (Priority 6)
    let duration;
    if (customDuration) {
      duration = parseInt(customDuration);
    } else if (service_ids) {
      const ids = service_ids.split(',').map(Number);
      const svcs = await db.query('SELECT duration_min FROM services WHERE id = ANY($1) AND salon_id = $2', [ids, salon_id]);
      duration = svcs.rows.reduce((sum, s) => sum + s.duration_min, 0);
    } else if (service_id) {
      const svc = await db.query('SELECT duration_min FROM services WHERE id = $1 AND salon_id = $2', [service_id, salon_id]);
      if (!svc.rows.length) return res.status(404).json({ error: 'Service not found' });
      duration = svc.rows[0].duration_min;
    } else {
      return res.status(400).json({ error: 'Provide service_id, service_ids, or duration' });
    }

    // Support staff_id='any' — fetch slots for ALL active staff
    if (staff_id === 'any' || staff_id === '0') {
      const staffRows = await db.query('SELECT id, name FROM staff WHERE salon_id = $1 AND active = true', [salon_id]);
      const allSlots = [];
      for (const st of staffRows.rows) {
        const staffSlots = await generateStaffSlots(st.id, salon_id, date, duration, tz);
        for (const s of staffSlots) {
          s.staff_id = st.id;
          s.staff_name = st.name;
        }
        allSlots.push(...staffSlots);
      }
      // Sort by time, then group overlapping slots from different staff
      allSlots.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
      return res.json(allSlots);
    }

    // Single staff
    const slots = await generateStaffSlots(parseInt(staff_id), salon_id, date, duration, tz);
    res.json(slots);
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET appointments for a salon (by slug — public, for booking page)
router.get('/public/:slug', async (req, res) => {
  try {
    const salon = await db.query('SELECT id FROM salons WHERE slug = $1', [req.params.slug]);
    if (!salon.rows.length) return res.status(404).json({ error: 'Salon not found' });
    const { date, staff_id } = req.query;
    if (!date) return res.json([]);

    const tz = await getSalonTimezone(salon.rows[0].id);
    let query = `SELECT a.start_time, a.end_time, a.staff_id FROM appointments a WHERE a.salon_id = $1 AND (a.start_time AT TIME ZONE 'UTC' AT TIME ZONE $2)::date = $3::date AND a.status != 'cancelled'`;
    let params = [salon.rows[0].id, tz, date];
    if (staff_id) { query += ' AND a.staff_id = $4'; params.push(staff_id); }
    const { rows } = await db.query(query, params);
    res.json(rows);
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST create appointment (public — for booking page)
router.post('/public', async (req, res) => {
  const { salon_id, service_id, service_ids, staff_id, customer_name, customer_phone, customer_email, start_time, notes } = req.body;

  // Validation
  const errors = [
    validateName(customer_name, true),
    validateText(customer_phone, 'Customer phone', 20, true),
    customer_email ? validateEmail(customer_email) : null,
    notes ? validateText(notes, 'Notes', 1000) : null,
  ].filter(Boolean);
  if (errors.length) return res.status(400).json({ error: errors[0] });

  try {
    // Get salon timezone
    const tz = await getSalonTimezone(salon_id);

    // Support multiple services (Priority 6)
    const allServiceIds = service_ids && service_ids.length > 0 ? service_ids : [service_id];
    const svcs = await db.query('SELECT id, name, duration_min, price FROM services WHERE id = ANY($1)', [allServiceIds]);
    if (svcs.rows.length === 0) return res.status(400).json({ error: 'Service not found' });

    const totalDuration = svcs.rows.reduce((sum, s) => sum + s.duration_min, 0);
    const totalPrice = svcs.rows.reduce((sum, s) => sum + parseFloat(s.price), 0);
    const serviceName = svcs.rows.map(s => s.name).join(', ');
    const primaryService = svcs.rows[0];
    const duration_min = totalDuration;
    const price = totalPrice;
    const end_time = new Date(new Date(start_time).getTime() + totalDuration * 60000).toISOString();

    // Get staff name
    const staffResult = await db.query('SELECT name FROM staff WHERE id = $1', [staff_id]);
    const staffName = staffResult.rows[0]?.name || 'Staff';

    // Get salon info
    const salonResult = await db.query('SELECT name, address, email FROM salons WHERE id = $1', [salon_id]);
    const salon = salonResult.rows[0] || {};

    let customer = await db.query('SELECT id FROM customers WHERE salon_id = $1 AND phone = $2', [salon_id, customer_phone]);
    if (!customer.rows.length) {
      customer = await db.query('INSERT INTO customers (salon_id, name, phone, email) VALUES ($1, $2, $3, $4) RETURNING id', [salon_id, customer_name, customer_phone, customer_email]);
    }
    const customer_id = customer.rows[0].id;

    // Check appointment limit for free plan
    const PLAN_APPT_LIMITS = { free: 40, starter: -1, growth: -1 };
    const salonPlan = await db.query('SELECT plan FROM salons WHERE id = $1', [salon_id]);
    const plan = salonPlan.rows[0]?.plan || 'free';
    const apptLimit = PLAN_APPT_LIMITS[plan] ?? 40;
    if (apptLimit > 0) {
      const now = new Date();
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const count = await db.query('SELECT COUNT(*) as c FROM appointments WHERE salon_id = $1 AND created_at >= $2', [salon_id, monthStart]);
      if (parseInt(count.rows[0].c) >= apptLimit) {
        return res.status(403).json({ error: `Monthly appointment limit (${apptLimit}) reached. Upgrade your plan for unlimited bookings.` });
      }
    }

    // Generate unique booking code (8 chars, alphanumeric)
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let bookingCode;
    for (let i = 0; i < 10; i++) {
      bookingCode = Array.from({length: 8}, () => chars[Math.floor(Math.random() * chars.length)]).join('');
      const exists = await db.query('SELECT id FROM appointments WHERE booking_code = $1', [bookingCode]);
      if (!exists.rows.length) break;
    }

    const { rows } = await db.query(
      'INSERT INTO appointments (salon_id, service_id, staff_id, customer_id, start_time, end_time, price, status, booking_code, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *',
      [salon_id, primaryService.id, staff_id, customer_id, start_time, end_time, price, 'confirmed', bookingCode, notes ? notes.replace(/[<>]/g, '') : null]
    );

    // Store multiple services in junction table (Priority 6)
    if (allServiceIds.length > 1) {
      for (const svc of svcs.rows) {
        await db.query(
          'INSERT INTO appointment_services (appointment_id, service_id, price, duration_min) VALUES ($1, $2, $3, $4)',
          [rows[0].id, svc.id, svc.price, svc.duration_min]
        );
      }
    } else {
      await db.query(
        'INSERT INTO appointment_services (appointment_id, service_id, price, duration_min) VALUES ($1, $2, $3, $4)',
        [rows[0].id, primaryService.id, primaryService.price, primaryService.duration_min]
      );
    }

    // Send email notifications (non-blocking)
    const bookingDate = new Date(start_time);
    const dateStr = bookingDate.toLocaleDateString('en-NZ', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    const timeStr = bookingDate.toLocaleTimeString('en-NZ', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
    const emailData = { customerName: customer_name, salonName: salon.name || 'Salon', serviceName, staffName, date: dateStr, time: timeStr, duration: duration_min, price, address: salon.address, customerPhone: customer_phone, customerEmail: customer_email, notes, bookingCode };

    try {
      const { sendEmail, bookingConfirmationEmail, shopOwnerNotificationEmail } = require('../utils/email');

      // Email to customer
      if (customer_email) {
        console.log(`[EMAIL] Sending confirmation to customer: ${customer_email}`);
        sendEmail(customer_email, `Booking Confirmed - ${salon.name}`, bookingConfirmationEmail(emailData))
          .then(r => { if(r) console.log(`[EMAIL] ✅ Customer email sent`); else console.log(`[EMAIL] ⚠️ Customer email skipped/failed`); })
          .catch(e => console.error(`[EMAIL] ❌ Customer email error:`, e.message));
      }

      // Email to shop owner
      if (salon.email) {
        console.log(`[EMAIL] Sending notification to owner: ${salon.email}`);
        sendEmail(salon.email, `New Booking - ${customer_name} on ${dateStr}`, shopOwnerNotificationEmail(emailData))
          .then(r => { if(r) console.log(`[EMAIL] ✅ Owner email sent`); else console.log(`[EMAIL] ⚠️ Owner email skipped/failed`); })
          .catch(e => console.error(`[EMAIL] ❌ Owner email error:`, e.message));
      }
    } catch (emailErr) {
      console.error(`[EMAIL] ❌ Email module error:`, emailErr.message);
    }

    res.status(201).json(rows[0]);
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET public lookup by booking code or phone
router.get('/lookup', async (req, res) => {
  const { code, phone } = req.query;
  if (!code && !phone) return res.status(400).json({ error: 'Provide code or phone' });
  try {
    let query, params;
    if (code) {
      query = `
        SELECT a.*, s.name as service_name, st.name as staff_name,
               sal.name as salon_name, sal.address as salon_address,
               c.name as customer_name, c.phone as customer_phone, c.email as customer_email
        FROM appointments a
        JOIN services s ON a.service_id = s.id
        JOIN staff st ON a.staff_id = st.id
        JOIN salons sal ON a.salon_id = sal.id
        JOIN customers c ON a.customer_id = c.id
        WHERE a.booking_code = $1
        ORDER BY a.start_time DESC`;
      params = [code.toUpperCase()];
    } else {
      query = `
        SELECT a.*, s.name as service_name, st.name as staff_name,
               sal.name as salon_name, sal.address as salon_address,
               c.name as customer_name, c.phone as customer_phone, c.email as customer_email
        FROM appointments a
        JOIN services s ON a.service_id = s.id
        JOIN staff st ON a.staff_id = st.id
        JOIN salons sal ON a.salon_id = sal.id
        JOIN customers c ON a.customer_id = c.id
        WHERE c.phone = $1
        ORDER BY a.start_time DESC`;
      params = [phone];
    }
    const { rows } = await db.query(query, params);
    if (!rows.length) return res.status(404).json({ error: 'No bookings found' });
    res.json(rows);
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT cancel appointment (public — by booking_code or phone)
router.put('/:id/cancel', async (req, res) => {
  const { booking_code, phone } = req.body;
  if (!booking_code && !phone) return res.status(400).json({ error: 'Provide booking_code or phone' });
  try {
    let tz = 'Pacific/Auckland';
    // Verify ownership
    let verifyQuery, verifyParams;
    if (booking_code) {
      verifyQuery = `SELECT a.*, c.phone as customer_phone, c.email as customer_email, c.name as customer_name,
        s.name as service_name, st.name as staff_name, sal.name as salon_name, sal.address as salon_address, sal.email as salon_email
        FROM appointments a
        JOIN customers c ON a.customer_id = c.id
        JOIN services s ON a.service_id = s.id
        JOIN staff st ON a.staff_id = st.id
        JOIN salons sal ON a.salon_id = sal.id
        WHERE a.id = $1 AND a.booking_code = $2`;
      verifyParams = [req.params.id, booking_code.toUpperCase()];
    } else {
      verifyQuery = `SELECT a.*, c.phone as customer_phone, c.email as customer_email, c.name as customer_name,
        s.name as service_name, st.name as staff_name, sal.name as salon_name, sal.address as salon_address, sal.email as salon_email
        FROM appointments a
        JOIN customers c ON a.customer_id = c.id
        JOIN services s ON a.service_id = s.id
        JOIN staff st ON a.staff_id = st.id
        JOIN salons sal ON a.salon_id = sal.id
        WHERE a.id = $1 AND c.phone = $2`;
      verifyParams = [req.params.id, phone];
    }
    const verify = await db.query(verifyQuery, verifyParams);
    if (!verify.rows.length) return res.status(404).json({ error: 'Appointment not found or credentials do not match' });

    const appt = verify.rows[0];
    tz = await getSalonTimezone(appt.salon_id);

    // Check 3-hour rule
    const now = new Date();
    const startTime = new Date(appt.start_time);
    const hoursUntil = (startTime - now) / (1000 * 60 * 60);
    if (hoursUntil < 3) {
      return res.status(400).json({ error: 'Cannot cancel less than 3 hours before appointment' });
    }

    if (appt.status === 'cancelled') {
      return res.status(400).json({ error: 'Appointment is already cancelled' });
    }

    const { rows } = await db.query(
      "UPDATE appointments SET status = 'cancelled' WHERE id = $1 RETURNING *",
      [req.params.id]
    );
    await withdrawProposal(req.params.id);

    // Send cancellation email (non-blocking)
    try {
      const { sendEmail, cancellationEmail, cancellationOwnerEmail } = require('../utils/email');
      const bookingDate = new Date(appt.start_time);
      const dateStr = bookingDate.toLocaleDateString('en-NZ', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
      const timeStr = bookingDate.toLocaleTimeString('en-NZ', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
      if (appt.customer_email) {
        sendEmail(appt.customer_email, `Booking Cancelled - ${appt.salon_name}`,
          cancellationEmail({ customerName: appt.customer_name, salonName: appt.salon_name, serviceName: appt.service_name, staffName: appt.staff_name, date: dateStr, time: timeStr })
        ).catch(e => console.error('[EMAIL] Cancel email error:', e.message));
      }
      // Notify shop owner
      if (appt.salon_email) {
        sendEmail(appt.salon_email, `Booking Cancelled - ${appt.customer_name} on ${dateStr}`,
          cancellationOwnerEmail({ salonName: appt.salon_name, customerName: appt.customer_name, customerPhone: appt.customer_phone, serviceName: appt.service_name, staffName: appt.staff_name, date: dateStr, time: timeStr })
        ).catch(e => console.error('[EMAIL] Cancel owner email error:', e.message));
      }
    } catch (e) { console.error('[EMAIL] Cancel module error:', e.message); }

    res.json(rows[0]);
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT reschedule appointment (public — by booking_code or phone)
router.put('/:id/reschedule', async (req, res) => {
  const { booking_code, phone, start_time } = req.body;
  if (!booking_code && !phone) return res.status(400).json({ error: 'Provide booking_code or phone' });
  if (!start_time) return res.status(400).json({ error: 'Provide new start_time' });
  try {
    // Verify ownership
    let verifyQuery, verifyParams;
    if (booking_code) {
      verifyQuery = `SELECT a.*, c.phone as customer_phone, c.email as customer_email, c.name as customer_name,
        s.name as service_name, s.duration_min, st.name as staff_name, sal.name as salon_name, sal.address as salon_address
        FROM appointments a
        JOIN customers c ON a.customer_id = c.id
        JOIN services s ON a.service_id = s.id
        JOIN staff st ON a.staff_id = st.id
        JOIN salons sal ON a.salon_id = sal.id
        WHERE a.id = $1 AND a.booking_code = $2`;
      verifyParams = [req.params.id, booking_code.toUpperCase()];
    } else {
      verifyQuery = `SELECT a.*, c.phone as customer_phone, c.email as customer_email, c.name as customer_name,
        s.name as service_name, s.duration_min, st.name as staff_name, sal.name as salon_name, sal.address as salon_address
        FROM appointments a
        JOIN customers c ON a.customer_id = c.id
        JOIN services s ON a.service_id = s.id
        JOIN staff st ON a.staff_id = st.id
        JOIN salons sal ON a.salon_id = sal.id
        WHERE a.id = $1 AND c.phone = $2`;
      verifyParams = [req.params.id, phone];
    }
    const verify = await db.query(verifyQuery, verifyParams);
    if (!verify.rows.length) return res.status(404).json({ error: 'Appointment not found or credentials do not match' });

    const appt = verify.rows[0];
    tz = await getSalonTimezone(appt.salon_id);

    // Check 3-hour rule
    const now = new Date();
    const startTime = new Date(appt.start_time);
    const hoursUntil = (startTime - now) / (1000 * 60 * 60);
    if (hoursUntil < 3) {
      return res.status(400).json({ error: 'Cannot reschedule less than 3 hours before appointment' });
    }

    if (appt.status === 'cancelled') {
      return res.status(400).json({ error: 'Cannot reschedule a cancelled appointment' });
    }

    // Check for conflicts
    const newStart = new Date(start_time);
    const newEnd = new Date(newStart.getTime() + appt.duration_min * 60000);
    const conflicts = await db.query(
      `SELECT id FROM appointments WHERE staff_id = $1 AND status != 'cancelled' AND id != $2
       AND start_time < $3 AND end_time > $4`,
      [appt.staff_id, req.params.id, newEnd.toISOString(), newStart.toISOString()]
    );
    if (conflicts.rows.length) {
      return res.status(400).json({ error: 'Time slot is already booked' });
    }

    const { rows } = await db.query(
      'UPDATE appointments SET start_time = $1, end_time = $2 WHERE id = $3 RETURNING *',
      [newStart.toISOString(), newEnd.toISOString(), req.params.id]
    );
    await withdrawProposal(req.params.id);

    // Send reschedule email (non-blocking)
    try {
      const { sendEmail, rescheduleEmail } = require('../utils/email');
      if (appt.customer_email) {
        const oldDate = new Date(appt.start_time);
        const oldDateStr = oldDate.toLocaleDateString('en-NZ', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        const oldTimeStr = oldDate.toLocaleTimeString('en-NZ', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
        const newDateStr = newStart.toLocaleDateString('en-NZ', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
        const newTimeStr = newStart.toLocaleTimeString('en-NZ', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
        sendEmail(appt.customer_email, `Booking Rescheduled - ${appt.salon_name}`,
          rescheduleEmail({ customerName: appt.customer_name, salonName: appt.salon_name, serviceName: appt.service_name, staffName: appt.staff_name, oldDate: oldDateStr, oldTime: oldTimeStr, newDate: newDateStr, newTime: newTimeStr })
        ).catch(e => console.error('[EMAIL] Reschedule email error:', e.message));
      }
    } catch (e) { console.error('[EMAIL] Reschedule module error:', e.message); }

    res.json(rows[0]);
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET kiosk appointments — today's appointments for a salon by slug, filtered by phone or code
router.get('/kiosk/:slug', async (req, res) => {
  const { phone, code } = req.query;
  if (!phone && !code) return res.status(400).json({ error: 'Provide phone or code' });
  try {
    // Resolve salon slug to id + timezone
    const salonResult = await db.query('SELECT id, timezone FROM salons WHERE slug = $1', [req.params.slug]);
    if (!salonResult.rows.length) return res.status(404).json({ error: 'Salon not found' });
    const salonId = salonResult.rows[0].id;
    const tz = salonResult.rows[0].timezone || 'Pacific/Auckland';

    // Get "today" in salon's timezone
    const now = new Date();
    const todayStr = now.toLocaleDateString('en-CA', { timeZone: tz }); // YYYY-MM-DD

    let query, params;
    if (code) {
      // Code is unique — no date filter needed
      query = `
        SELECT a.id, a.start_time, a.end_time, a.status, a.booking_code,
          COALESCE(a.service_name, s.name) as service_name,
          st.name as staff_name,
          c.name as customer_name, c.phone as customer_phone
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN staff st ON a.staff_id = st.id
        LEFT JOIN customers c ON a.customer_id = c.id
        WHERE a.salon_id = $1
          AND a.booking_code = $2
          AND a.status != 'cancelled'
        ORDER BY a.start_time ASC`;
      params = [salonId, code.toUpperCase()];
    } else {
      // Normalize phone: strip all non-digit characters for flexible matching
      const normalizedPhone = phone.replace(/[^0-9]/g, '');
      query = `
        SELECT a.id, a.start_time, a.end_time, a.status, a.booking_code,
          COALESCE(a.service_name, s.name) as service_name,
          st.name as staff_name,
          c.name as customer_name, c.phone as customer_phone
        FROM appointments a
        LEFT JOIN services s ON a.service_id = s.id
        LEFT JOIN staff st ON a.staff_id = st.id
        LEFT JOIN customers c ON a.customer_id = c.id
        WHERE a.salon_id = $1
          AND regexp_replace(c.phone, '[^0-9]', '', 'g') = $2
          AND a.status NOT IN ('cancelled', 'completed')
        ORDER BY a.start_time ASC`;
      params = [salonId, normalizedPhone];
    }

    const { rows } = await db.query(query, params);
    res.json(rows);
  } catch (err) {
    console.error('[KIOSK] Error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT kiosk check-in — mark appointment as checked_in (no auth required)
router.put('/:id/kiosk-checkin', async (req, res) => {
  try {
    // Get the appointment
    const appt = await db.query(
      `SELECT a.*, sal.timezone FROM appointments a
       JOIN salons sal ON a.salon_id = sal.id
       WHERE a.id = $1`,
      [req.params.id]
    );
    if (!appt.rows.length) return res.status(404).json({ error: 'Appointment not found' });

    const a = appt.rows[0];
    const tz = a.timezone || 'Pacific/Auckland';

    // Verify appointment is today in salon's timezone
    const now = new Date();
    const todayStr = now.toLocaleDateString('en-CA', { timeZone: tz });
    const apptDate = new Date(a.start_time).toLocaleDateString('en-CA', { timeZone: tz });
    if (todayStr !== apptDate) {
      return res.status(400).json({ error: 'Appointment is not for today' });
    }

    // Only confirmed appointments can be checked in
    if (a.status !== 'confirmed') {
      return res.status(400).json({ error: `Cannot check in — current status is '${a.status}'` });
    }

    const { rows } = await db.query(
      "UPDATE appointments SET status = 'checked_in' WHERE id = $1 RETURNING *",
      [req.params.id]
    );

    res.json(rows[0]);
  } catch (err) {
    console.error('[KIOSK] Check-in error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT update appointment status
router.put('/:id', authMiddleware, async (req, res) => {
  const { status, start_time, end_time, staff_id, price, service_name } = req.body;
  try {
    let query, params;
    const updates = [];
    const values = [];
    let idx = 1;

    if (status) { updates.push(`status=$${idx++}`); values.push(status); }
    if (start_time) { updates.push(`start_time=$${idx++}`); values.push(start_time); }
    if (end_time) { updates.push(`end_time=$${idx++}`); values.push(end_time); }
    if (staff_id) { updates.push(`staff_id=$${idx++}`); values.push(staff_id); }
    if (price !== undefined) { updates.push(`price=$${idx++}`); values.push(price); }
    if (service_name) { updates.push(`service_name=$${idx++}`); values.push(service_name); }

    if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });

    const before = await getBooking(req.params.id);
    if (!before || (!isSuperAdmin(req.user.email) && before.salon_id !== req.user.salon_id)) {
      return res.status(404).json({ error: 'Appointment not found' });
    }
    const isCancelling = status === 'cancelled' && before.status !== 'cancelled';
    const isMoving = !!start_time && new Date(start_time).getTime() !== new Date(before.start_time).getTime();
    if (isMoving) updates.push('reminder_sent=false');

    if (isSuperAdmin(req.user.email)) {
      query = `UPDATE appointments SET ${updates.join(', ')} WHERE id=$${idx++} RETURNING *`;
      values.push(req.params.id);
    } else {
      query = `UPDATE appointments SET ${updates.join(', ')} WHERE id=$${idx++} AND salon_id=$${idx++} RETURNING *`;
      values.push(req.params.id, req.user.salon_id);
    }
    params = values;
    const { rows } = await db.query(query, params);
    if (!rows.length) return res.status(404).json({ error: 'Appointment not found' });

    if (isCancelling || isMoving || (status && status !== before.status)) await withdrawProposal(req.params.id);

    // Tell the customer. Skipped for bookings already in the past, where the
    // owner is only tidying up records.
    let customer_notified;
    if (isCancelling && new Date(before.start_time) > new Date()) {
      customer_notified = await notifyCancelledBySalon(before);
    } else if (isMoving && rows[0].status === 'confirmed' && new Date(rows[0].start_time) > new Date()) {
      customer_notified = await notifyRescheduled(await getBooking(req.params.id), before.start_time);
    }
    res.json({ ...rows[0], customer_notified });
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST propose a new time. The booking only moves once the customer accepts.
router.post('/:id/propose-time', authMiddleware, async (req, res) => {
  try {
    const start = new Date(req.body.start_time);
    if (!req.body.start_time || isNaN(start)) return res.status(400).json({ error: 'Pick a new date and time' });
    if (start <= new Date()) return res.status(400).json({ error: 'The new time must be in the future' });

    const booking = await getBooking(req.params.id);
    if (!booking || (!isSuperAdmin(req.user.email) && booking.salon_id !== req.user.salon_id)) {
      return res.status(404).json({ error: 'Appointment not found' });
    }
    if (booking.status !== 'confirmed') return res.status(400).json({ error: 'Only confirmed bookings can be moved' });
    if (!booking.customer_email) return res.status(400).json({ error: 'This customer has no email address' });

    const staffId = req.body.staff_id || booking.staff_id;
    const staff = await db.query('SELECT name FROM staff WHERE id = $1 AND salon_id = $2', [staffId, booking.salon_id]);
    if (!staff.rows.length) return res.status(400).json({ error: 'Staff member not found' });
    if (start.getTime() === new Date(booking.start_time).getTime()) {
      return res.status(400).json({ error: 'The new time is the same as the current time' });
    }

    const end = new Date(start.getTime() + (new Date(booking.end_time) - new Date(booking.start_time)));
    if (await hasConflict(db, { staffId, appointmentId: booking.id, start, end })) {
      return res.status(409).json({ error: 'That time clashes with another booking' });
    }

    await withdrawProposal(booking.id);
    const { rows } = await db.query(
      `INSERT INTO reschedule_proposals (appointment_id, staff_id, token, old_start_time, start_time)
       SELECT id, $2, $3, start_time, $4 FROM appointments WHERE id = $1 RETURNING *`,
      [booking.id, staffId, newToken(), start.toISOString()]
    );

    const customer_notified = await notifyProposal(booking, rows[0], staff.rows[0].name);
    if (customer_notified === 'failed') {
      await withdrawProposal(booking.id);
      return res.status(502).json({ error: 'The email could not be sent, so nothing was changed. Please try again or call the customer.' });
    }
    res.status(201).json({ proposed_start_time: rows[0].start_time, customer_notified });
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE withdraw an unanswered proposal and release the held slot
router.delete('/:id/propose-time', authMiddleware, async (req, res) => {
  try {
    const booking = await getBooking(req.params.id);
    if (!booking || (!isSuperAdmin(req.user.email) && booking.salon_id !== req.user.salon_id)) {
      return res.status(404).json({ error: 'Appointment not found' });
    }
    await withdrawProposal(booking.id);
    res.json({ message: 'Withdrawn' });
  } catch (err) {
    console.error('[ERROR]', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
