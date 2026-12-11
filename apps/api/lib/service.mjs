import { randomBytes } from 'node:crypto'
import {
  ApiError, ageFromBirthDate, appointmentTransitionAllowed, buildCheckInUrl, clinicNow, intakeStatus, isTokenShape, isUuid,
  laneForAge, nextQueueState, normalizeName, onlineBookingError, onlineReason, parseAppointmentPatch, parseBooking,
  parseBookingDays, parseCheckIn, parseDateRange, parseIntakeAction, parseManualEntry, parsePatientLookup, parseQueuePatch, phoneDigits,
  queueSummary, ticketNumber, ACTIVE_APPOINTMENT_STATUSES, chartPushOutcome, parseChartPush, parseChartsQuery,
} from './rules.mjs'

// Fixed ids seeded by apps/api/db/init.sql. The demo has one sample clinician and no authentication.
export const DEMO_DOCTOR_ID = '00000000-0000-4000-8000-0000000000d1'

const SESSION_COLUMNS = `id, to_char(clinic_date, 'YYYY-MM-DD') AS date, token, status, ended, rotated_at,
  to_char(closes_at, 'HH24:MI') AS closes_at`
const ENTRY_COLUMNS = `id, number, name, phone, joined_at, status, stage, lane, patient_id, to_char(birth_date, 'YYYY-MM-DD') AS birth_date,
  reported_allergy_status, reported_allergy, reported_reason, reported_symptoms, added_by, encounter_id`
const APPOINTMENT_SELECT = `SELECT a.id, a.patient_id, p.full_name AS patient_name, p.patient_number,
    to_char(a.start_time AT TIME ZONE $1::text, 'YYYY-MM-DD') AS date,
    to_char(a.start_time AT TIME ZONE $1::text, 'HH24:MI') AS time,
    (extract(epoch FROM a.end_time - a.start_time) / 60)::int AS duration,
    a.reason, a.status, u.full_name AS clinician, a.source
  FROM appointments a
  JOIN patients p ON p.id = a.patient_id
  JOIN users u ON u.id = a.clinician_id`

function presentEntry(row) {
  return {
    id: row.id, number: row.number, name: row.name, phone: row.phone, joinedAt: row.joined_at.toISOString(),
    status: row.status, stage: row.stage, lane: row.lane, patientId: row.patient_id, birthDate: row.birth_date,
    reportedAllergyStatus: row.reported_allergy_status, reportedAllergy: row.reported_allergy,
    ...(row.reported_reason ? { reportedReason: row.reported_reason } : {}),
    ...(row.reported_symptoms ? { reportedSymptoms: row.reported_symptoms } : {}),
    ...(row.added_by ? { addedBy: row.added_by } : {}),
    ...(row.encounter_id ? { encounterId: row.encounter_id } : {}),
  }
}

function presentAppointment(row) {
  return {
    id: row.id, patientId: row.patient_id, patientName: row.patient_name, patientNumber: row.patient_number,
    date: row.date, time: row.time, duration: row.duration, reason: row.reason, status: row.status,
    clinician: row.clinician, source: row.source,
  }
}

export function createClinicService({ pool, timeZone, publicAppUrl = null, now = () => new Date() }) {
  const clinicToday = () => clinicNow(timeZone, now())

  async function withTransaction(work) {
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const result = await work(client)
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  // Serializes work on one key until the transaction ends (identity matching, per-patient booking checks).
  const advisoryLock = (client, key) => client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))', [key])

  function presentSession(row) {
    const closesAt = row.closes_at ?? undefined
    const stored = { status: row.status, ended: row.ended, closesAt }
    return {
      date: row.date,
      token: row.token,
      isOpen: row.status === 'open',
      ended: row.ended,
      ...(closesAt ? { closesAt } : {}),
      status: intakeStatus(stored, clinicToday().minutes),
      rotatedAt: row.rotated_at ? row.rotated_at.toISOString() : null,
    }
  }

  // The same refusal before and inside the check-in transaction, so a pause, end or closing time is reported as itself.
  function assertCheckInOpen(status) {
    if (status === 'open') return
    throw new ApiError(409, `intake_${status}`, {
      paused: 'Check-in is paused. Please ask the clinic staff.',
      closed: 'Check-in has ended for today. Please ask the clinic staff.',
      expired: 'Check-in has closed for today. Please ask the clinic staff.',
    }[status])
  }

  const sessionResponse = (row) => row
    ? { session: presentSession(row), checkInUrl: buildCheckInUrl(publicAppUrl, row.token) }
    : { session: null, checkInUrl: null }

  // Same patient = same normalized name and date of birth. A phone number alone never matches.
  async function findOrCreatePatient(client, { name, birthDate, phone, sex }) {
    await advisoryLock(client, `identity:${normalizeName(name)}|${birthDate}`)
    const candidates = await client.query(
      'SELECT id, full_name FROM patients WHERE date_of_birth = $1 ORDER BY created_at, id', [birthDate])
    const wanted = normalizeName(name)
    const match = candidates.rows.find((row) => normalizeName(row.full_name) === wanted)
    if (match) return match.id
    const created = await client.query(
      `INSERT INTO patients (patient_number, full_name, date_of_birth, sex, contact_number)
       VALUES ('PT-' || lpad(nextval('patient_number_seq')::text, 5, '0'), $1, $2, $3, $4) RETURNING id`,
      [name, birthDate, sex, phone])
    return created.rows[0].id
  }

  async function insertTicket(client, { date, lane, patientId, name, phone, birthDate, allergyStatus, allergy, reason, symptoms, addedBy }) {
    const counter = await client.query(
      `INSERT INTO queue_counters (clinic_date, lane, last_number) VALUES ($1, $2, 1)
       ON CONFLICT (clinic_date, lane) DO UPDATE SET last_number = queue_counters.last_number + 1
       RETURNING last_number`, [date, lane])
    const sequence = counter.rows[0].last_number
    const inserted = await client.query(
      `INSERT INTO queue_entries (clinic_date, lane, lane_seq, number, patient_id, name, phone, birth_date,
         reported_allergy_status, reported_allergy, reported_reason, reported_symptoms, added_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING ${ENTRY_COLUMNS}`,
      [date, lane, sequence, ticketNumber(lane, sequence), patientId, name, phone, birthDate,
        allergyStatus, allergy, reason, symptoms, addedBy])
    return presentEntry(inserted.rows[0])
  }

  // A patient already holding an open ticket today is the same arrival: same name, phone digits and birth date.
  async function findOpenTicket(client, date, { name, phone, birthDate }) {
    const open = await client.query(
      `SELECT ${ENTRY_COLUMNS} FROM queue_entries WHERE clinic_date = $1 AND birth_date = $2 AND status <> 'completed' ORDER BY seq`,
      [date, birthDate])
    return open.rows.find((row) => normalizeName(row.name) === normalizeName(name) && phoneDigits(row.phone) === phoneDigits(phone))
  }

  async function sessionForToday(client) {
    const result = await client.query(`SELECT ${SESSION_COLUMNS} FROM intake_sessions WHERE clinic_date = $1`, [clinicToday().date])
    return result.rows[0]
  }

  return {
    // --- booking days -------------------------------------------------------------------------
    async listBookingDays() {
      const result = await pool.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day FROM booking_days ORDER BY day`)
      return { dates: result.rows.map((row) => row.day) }
    },

    async replaceBookingDays(body) {
      const dates = parseBookingDays(body)
      await withTransaction(async (client) => {
        await client.query('DELETE FROM booking_days')
        if (dates.length) await client.query('INSERT INTO booking_days (day) SELECT unnest($1::date[])', [dates])
      })
      return { dates }
    },

    // --- appointments ---------------------------------------------------------------------------
    async listAppointments(query) {
      const { from, to } = parseDateRange(query, clinicToday().date)
      const result = await pool.query(
        `${APPOINTMENT_SELECT}
         WHERE a.start_time >= ($2::date)::timestamp AT TIME ZONE $1::text
           AND a.start_time < (($3::date + 1)::timestamp AT TIME ZONE $1::text)
         ORDER BY a.start_time, a.id`, [timeZone, from, to])
      return { appointments: result.rows.map(presentAppointment) }
    },

    // Public: the booked times in a range, for patients choosing a slot. Only date, time and length; never who or why.
    async listAvailability(query) {
      const { from, to } = parseDateRange(query, clinicToday().date)
      const result = await pool.query(
        `SELECT to_char(start_time AT TIME ZONE $1::text, 'YYYY-MM-DD') AS date,
                to_char(start_time AT TIME ZONE $1::text, 'HH24:MI') AS time,
                (extract(epoch FROM end_time - start_time) / 60)::int AS duration
           FROM appointments
          WHERE status = ANY($4::text[])
            AND start_time >= ($2::date)::timestamp AT TIME ZONE $1::text
            AND start_time < (($3::date + 1)::timestamp AT TIME ZONE $1::text)
          ORDER BY start_time`, [timeZone, from, to, ACTIVE_APPOINTMENT_STATUSES])
      return { booked: result.rows.map((row) => ({ date: row.date, time: row.time, duration: row.duration })) }
    },

    // Public: one patient's own bookings from today on. Name and date of birth identify the patient, and the contact
    // number on file must also match. No match returns an empty list, so the answer never confirms who is a patient.
    async findOwnAppointments(body) {
      const lookup = parsePatientLookup(body)
      const candidates = await pool.query('SELECT id, full_name, contact_number FROM patients WHERE date_of_birth = $1', [lookup.birthDate])
      const wanted = normalizeName(lookup.name)
      const digits = phoneDigits(lookup.phone)
      const ids = candidates.rows
        .filter((row) => normalizeName(row.full_name) === wanted && phoneDigits(row.contact_number) === digits)
        .map((row) => row.id)
      if (!ids.length) return { appointments: [] }
      const result = await pool.query(
        `${APPOINTMENT_SELECT}
         WHERE a.patient_id = ANY($2::uuid[]) AND a.start_time >= ($3::date)::timestamp AT TIME ZONE $1::text
         ORDER BY a.start_time, a.id LIMIT 100`, [timeZone, ids, clinicToday().date])
      return { appointments: result.rows.map(presentAppointment) }
    },

    async createAppointment(body) {
      const booking = parseBooking(body)
      const today = clinicToday()
      if (booking.patient && ageFromBirthDate(booking.patient.birthDate, today.date) === null) {
        throw new ApiError(400, 'invalid_input', 'Date of birth cannot be in the future.', { field: 'birthDate' })
      }
      const id = await withTransaction(async (client) => {
        let patientId = booking.patientId
        if (patientId) {
          const found = await client.query('SELECT 1 FROM patients WHERE id = $1', [patientId])
          if (!found.rowCount) throw new ApiError(404, 'patient_not_found', 'No patient with that id.')
        } else {
          patientId = await findOrCreatePatient(client, booking.patient)
        }
        if (booking.source === 'online') {
          const days = await client.query(`SELECT to_char(day, 'YYYY-MM-DD') AS day FROM booking_days WHERE day = $1`, [booking.date])
          const problem = onlineBookingError(booking, { today: today.date, nowMinutes: today.minutes, acceptingDates: days.rows.map((row) => row.day) })
          if (problem) throw new ApiError(problem.includes('not open') ? 409 : 400, problem.includes('not open') ? 'booking_not_open' : 'invalid_input', problem)
          // One active booking per patient per day, whether staff or online booked.
          await advisoryLock(client, `booking:${patientId}`)
          const existing = await client.query(
            `SELECT 1 FROM appointments WHERE patient_id = $2 AND status <> 'cancelled'
               AND (start_time AT TIME ZONE $1::text)::date = $3::date`, [timeZone, patientId, booking.date])
          if (existing.rowCount) throw new ApiError(409, 'already_booked_that_day', 'This patient already has an appointment on that day.')
        }
        let inserted
        try {
          inserted = await client.query(
          `INSERT INTO appointments (patient_id, clinician_id, start_time, end_time, reason, source)
           VALUES ($1, $2, ($3::date + $4::time) AT TIME ZONE $6::text,
                   (($3::date + $4::time) AT TIME ZONE $6::text) + make_interval(mins => $5::int), $7, $8)
           RETURNING id`,
          [patientId, DEMO_DOCTOR_ID, booking.date, booking.time, booking.duration, timeZone,
            booking.source === 'online' ? onlineReason(booking.reason) : booking.reason, booking.source])
        } catch (error) {
          // The exclusion constraint is the authority on overlap, including concurrent bookings.
          if (error.code === '23P01') throw new ApiError(409, 'slot_taken', 'That time overlaps an existing appointment. Choose another slot.')
          throw error
        }
        return inserted.rows[0].id
      })
      const row = await pool.query(`${APPOINTMENT_SELECT} WHERE a.id = $2`, [timeZone, id])
      return presentAppointment(row.rows[0])
    },

    async patchAppointment(id, body) {
      if (!isUuid(id)) throw new ApiError(404, 'not_found', 'Appointment not found.')
      const { status } = parseAppointmentPatch(body)
      await withTransaction(async (client) => {
        const current = await client.query('SELECT status FROM appointments WHERE id = $1 FOR UPDATE', [id])
        if (!current.rowCount) throw new ApiError(404, 'not_found', 'Appointment not found.')
        if (!appointmentTransitionAllowed(current.rows[0].status, status)) {
          throw new ApiError(409, 'invalid_transition', `A ${current.rows[0].status} appointment cannot become ${status}.`)
        }
        await client.query('UPDATE appointments SET status = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1', [id, status])
      })
      const row = await pool.query(`${APPOINTMENT_SELECT} WHERE a.id = $2`, [timeZone, id])
      return presentAppointment(row.rows[0])
    },

    // --- intake session -------------------------------------------------------------------------
    async getTodaySession() {
      return sessionResponse(await sessionForToday(pool))
    },

    async applyIntakeAction(body) {
      const { action, closesAt } = parseIntakeAction(body)
      const date = clinicToday().date
      const row = await withTransaction(async (client) => {
        if (action === 'open') {
          const token = randomBytes(16).toString('hex')
          const result = await client.query(
            `INSERT INTO intake_sessions (clinic_date, token, status, closes_at) VALUES ($1, $2, 'open', $3::time)
             ON CONFLICT (clinic_date) DO UPDATE SET status = 'open', ended = FALSE,
               closes_at = CASE WHEN $4::boolean THEN $3::time ELSE intake_sessions.closes_at END, updated_at = CURRENT_TIMESTAMP
             RETURNING ${SESSION_COLUMNS}`, [date, token, closesAt ?? null, closesAt !== undefined])
          return result.rows[0]
        }
        const existing = await client.query('SELECT 1 FROM intake_sessions WHERE clinic_date = $1 FOR UPDATE', [date])
        if (!existing.rowCount) throw new ApiError(404, 'no_session', "Open today's intake first.")
        // Fixed statements per action; only the token and closing time are bound parameters.
        const statements = {
          pause: [`status = 'paused'`, []],
          close: [`status = 'closed'`, []],
          end: [`status = 'closed', ended = TRUE`, []],
          rotate: ['token = $2, rotated_at = CURRENT_TIMESTAMP', [randomBytes(16).toString('hex')]],
          'set-closing-time': ['closes_at = $2::time', [closesAt]],
        }
        const [assignments, params] = statements[action]
        const result = await client.query(
          `UPDATE intake_sessions SET ${assignments}, updated_at = CURRENT_TIMESTAMP
           WHERE clinic_date = $1 RETURNING ${SESSION_COLUMNS}`, [date, ...params])
        return result.rows[0]
      })
      return sessionResponse(row)
    },

    // Public. Tells the phone whether the code works and nothing else.
    async getPublicIntake(token) {
      if (!isTokenShape(token)) throw new ApiError(404, 'invalid_token', 'This check-in code is not valid.')
      const today = clinicToday()
      const row = await sessionForToday(pool)
      if (!row || row.token !== token) throw new ApiError(404, 'invalid_token', 'This check-in code is not valid.')
      const status = presentSession(row).status
      return { checkInAllowed: status === 'open', status, clinicDate: today.date }
    },

    // Public. Issues a ticket immediately (demo simplification of SRS INT-03/04) and returns only the ticket.
    async checkIn(token, body) {
      if (!isTokenShape(token)) throw new ApiError(404, 'invalid_token', 'This check-in code is not valid.')
      const today = clinicToday()
      const details = await (async () => {
        const row = await sessionForToday(pool)
        if (!row || row.token !== token) throw new ApiError(404, 'invalid_token', 'This check-in code is not valid.')
        assertCheckInOpen(presentSession(row).status)
        return parseCheckIn(body, today.date)
      })()
      const { entry, created } = await withTransaction(async (client) => {
        // Re-check inside the transaction so a pause or rotation that just happened is honoured.
        const current = await client.query(`SELECT ${SESSION_COLUMNS} FROM intake_sessions WHERE clinic_date = $1 FOR SHARE`, [today.date])
        if (!current.rowCount || current.rows[0].token !== token) throw new ApiError(404, 'invalid_token', 'This check-in code is not valid.')
        assertCheckInOpen(presentSession(current.rows[0]).status)
        const patientId = await findOrCreatePatient(client, details)
        const duplicate = await findOpenTicket(client, today.date, details)
        if (duplicate) return { entry: presentEntry(duplicate), created: false }
        const lane = laneForAge(ageFromBirthDate(details.birthDate, today.date))
        const ticket = await insertTicket(client, {
          date: today.date, lane, patientId, ...details, allergyStatus: details.allergyStatus, allergy: details.allergy, addedBy: null,
        })
        return { entry: ticket, created: true }
      })
      return { created, body: { ticket: { number: entry.number, lane: entry.lane, joinedAt: entry.joinedAt } } }
    },

    // --- queue ----------------------------------------------------------------------------------
    async listTodayQueue() {
      const date = clinicToday().date
      const result = await pool.query(`SELECT ${ENTRY_COLUMNS} FROM queue_entries WHERE clinic_date = $1 ORDER BY joined_at, seq`, [date])
      return { date, entries: result.rows.map(presentEntry) }
    },

    // Public: the number being served and how many are waiting, never names (SRS QUE-04).
    async todayQueueSummary() {
      const date = clinicToday().date
      const result = await pool.query('SELECT number, status, stage FROM queue_entries WHERE clinic_date = $1 ORDER BY joined_at, seq', [date])
      return { date, ...queueSummary(result.rows) }
    },

    async addManualEntry(body) {
      const today = clinicToday()
      const entry = parseManualEntry(body, today.date)
      return withTransaction(async (client) => {
        const patientId = await findOrCreatePatient(client, entry)
        const duplicate = await findOpenTicket(client, today.date, entry)
        if (duplicate) throw new ApiError(409, 'already_queued', `This patient is already in today's queue as ${duplicate.number}.`, { number: duplicate.number })
        return insertTicket(client, {
          date: today.date, lane: entry.lane, patientId, name: entry.name, phone: entry.phone, birthDate: entry.birthDate,
          // Allergies are never assumed: they are confirmed at triage or at the consultation.
          allergyStatus: 'unknown', allergy: '', reason: entry.reason, symptoms: null, addedBy: entry.addedBy,
        })
      })
    },

    async patchQueueEntry(id, body) {
      if (!isUuid(id)) throw new ApiError(404, 'not_found', 'Ticket not found.')
      const patch = parseQueuePatch(body)
      return withTransaction(async (client) => {
        const current = await client.query('SELECT status, stage FROM queue_entries WHERE id = $1 FOR UPDATE', [id])
        if (!current.rowCount) throw new ApiError(404, 'not_found', 'Ticket not found.')
        const next = nextQueueState(current.rows[0], patch)
        try {
          const updated = await client.query(
            `UPDATE queue_entries SET status = $2, stage = $3, encounter_id = COALESCE($4, encounter_id), updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 RETURNING ${ENTRY_COLUMNS}`, [id, next.status, next.stage, patch.encounterId ?? null])
          return presentEntry(updated.rows[0])
        } catch (error) {
          if (error.code === '23505') throw new ApiError(409, 'another_ticket_active', 'Another ticket is already being called or consulted.')
          throw error
        }
      })
    },

    // --- offline chart sync -----------------------------------------------------------------------
    // Charts changed since the cursor, oldest write first. The cursor is the last write sequence returned.
    async listCharts(query) {
      const { since, limit } = parseChartsQuery(query)
      const result = await pool.query(
        `SELECT id, version, data, seq, updated_at FROM charts WHERE seq > $1 ORDER BY seq LIMIT $2`, [since, limit + 1])
      const rows = result.rows.slice(0, limit)
      return {
        charts: rows.map((row) => ({ id: row.id, version: row.version, chart: row.data, updatedAt: row.updated_at.toISOString() })),
        cursor: rows.length ? Number(rows[rows.length - 1].seq) : since,
        more: result.rows.length > limit,
      }
    },

    // Stores a device's whole chart as the next version, or keeps it as a conflict copy when another device changed the
    // chart since the version the device last saw. Every upload is recorded under its change id, so a retry is answered
    // with the original outcome and never stored twice.
    async pushChart(id, body) {
      const push = parseChartPush(id, body)
      return withTransaction(async (client) => {
        // One chart writer at a time keeps the write sequence in commit order for GET /api/charts?since=.
        await advisoryLock(client, 'charts')
        const current = await client.query('SELECT version, data FROM charts WHERE id = $1', [push.id])
        const stored = current.rows[0]
        const replay = await client.query('SELECT chart_id, outcome, version FROM chart_changes WHERE change_id = $1', [push.changeId])
        if (replay.rowCount) {
          const earlier = replay.rows[0]
          if (earlier.chart_id !== push.id) throw new ApiError(409, 'change_id_reused', 'That change id was already used for another chart.')
          // A conflict is only ever recorded against a stored chart, and charts are never deleted.
          return earlier.outcome === 'applied' ? { outcome: 'applied', version: earlier.version } : { conflict: stored }
        }
        const currentVersion = stored ? stored.version : 0
        const others = push.baseVersion < currentVersion
          ? await client.query(
            `SELECT 1 FROM chart_changes WHERE chart_id = $1 AND outcome = 'applied' AND version > $2 AND device_id <> $3 LIMIT 1`,
            [push.id, push.baseVersion, push.deviceId])
          : { rowCount: 0 }
        const outcome = chartPushOutcome({ current: currentVersion, baseVersion: push.baseVersion, otherDeviceWroteSince: others.rowCount > 0 })
        if (outcome === 'conflict') {
          await client.query(
            `INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, data) VALUES ($1, $2, $3, $4, 'conflict', $5)`,
            [push.changeId, push.id, push.deviceId, push.baseVersion, push.chart])
          // The refusal is the reply, but the conflict copy must be kept, so commit before answering.
          return { conflict: stored }
        }
        const version = currentVersion + 1
        await client.query(
          `INSERT INTO charts (id, version, data, updated_by_device) VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, data = EXCLUDED.data, seq = nextval('chart_seq'),
             updated_by_device = EXCLUDED.updated_by_device, updated_at = CURRENT_TIMESTAMP`,
          [push.id, version, push.chart, push.deviceId])
        await client.query(
          `INSERT INTO chart_changes (change_id, chart_id, device_id, base_version, outcome, version, data)
           VALUES ($1, $2, $3, $4, 'applied', $5, $6)`, [push.changeId, push.id, push.deviceId, push.baseVersion, version, push.chart])
        return { outcome: 'applied', version }
      }).then((result) => {
        if (result.conflict) {
          throw new ApiError(409, 'chart_conflict',
            'This chart was changed on another device. Both versions are kept; choose which one to continue with.',
            { serverVersion: result.conflict.version, serverChart: result.conflict.data })
        }
        return result
      })
    },
  }
}
