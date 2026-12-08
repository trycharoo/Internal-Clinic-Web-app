// Pure clinic rules for the API. They are ports of the browser rules in apps/frontend/src/clinic.ts and
// workflow.ts so the server and the demo UI agree. No database, clock or network access happens here.

export const REASON_MAX_LENGTH = 160
export const SYMPTOMS_MAX_LENGTH = 500
export const NAME_MAX_LENGTH = 120
export const PHONE_MAX_LENGTH = 40
export const ALLERGY_MAX_LENGTH = 300
export const ONLINE_BOOKING_DAYS = 60
export const ONLINE_VISIT_MINUTES = 30
export const MIN_DURATION_MINUTES = 5
export const MAX_DURATION_MINUTES = 480
export const MAX_BOOKING_DAYS = 400
export const SENIOR_MIN_AGE = 60
export const PEDIATRIC_MAX_AGE = 17

export const SEX_VALUES = ['Female', 'Male', 'Intersex', 'Other', 'Unknown', 'Prefer not to say']
export const ALLERGY_STATUSES = ['unknown', 'none', 'known']
export const LANES = ['urgent', 'priority', 'regular']
export const APPOINTMENT_STATUSES = ['scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show']
export const ACTIVE_APPOINTMENT_STATUSES = ['scheduled', 'confirmed', 'checked_in']

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

export class ApiError extends Error {
  constructor(status, code, detail, extra = {}) {
    super(detail)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

export const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
export const isUuid = (value) => typeof value === 'string' && UUID_PATTERN.test(value)
export const isTokenShape = (value) => typeof value === 'string' && TOKEN_PATTERN.test(value)
export const isClockTime = (value) => typeof value === 'string' && TIME_PATTERN.test(value)

// --- Dates and clinic time -------------------------------------------------------------------

export function isDateKey(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export function addDaysToKey(key, days) {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

export function minutesOf(time) {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

export function assertTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone })
  } catch {
    throw new Error(`Invalid CLINIC_TIMEZONE: ${timeZone}`)
  }
  return timeZone
}

// The clinic's local calendar date and minutes since midnight at a given instant.
export function clinicNow(timeZone, instant = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(instant).map((part) => [part.type, part.value]))
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) }
}

export function ageFromBirthDate(birthDate, today) {
  if (!isDateKey(birthDate) || !isDateKey(today) || birthDate > today) return null
  const [by, bm, bd] = birthDate.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  let age = ty - by
  if (tm < bm || (tm === bm && td < bd)) age--
  return age
}

// Half-hour start times offered by the booking form, 08:00 to 17:30.
export function appointmentStartTimes() {
  return Array.from({ length: 20 }, (_, index) => {
    const minutes = 8 * 60 + index * 30
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
  })
}

// --- Text helpers -----------------------------------------------------------------------------

export const normalizeName = (name) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
export const phoneDigits = (value) => value.replace(/\D/g, '')

function text(body, key, { required = false, max, label = key } = {}) {
  const value = body[key]
  if (value === undefined || value === null) {
    if (required) throw new ApiError(400, 'invalid_input', `${label} is required.`, { field: key })
    return ''
  }
  if (typeof value !== 'string') throw new ApiError(400, 'invalid_input', `${label} must be text.`, { field: key })
  const trimmed = value.trim()
  if (required && !trimmed) throw new ApiError(400, 'invalid_input', `${label} is required.`, { field: key })
  if (max && trimmed.length > max) throw new ApiError(400, 'invalid_input', `${label} must be at most ${max} characters.`, { field: key })
  return trimmed
}

function birthDateField(body, today) {
  const value = text(body, 'birthDate', { required: true, label: 'Date of birth' })
  if (!isDateKey(value)) throw new ApiError(400, 'invalid_input', 'Enter a valid date of birth (YYYY-MM-DD).', { field: 'birthDate' })
  if (ageFromBirthDate(value, today) === null) throw new ApiError(400, 'invalid_input', 'Date of birth cannot be in the future.', { field: 'birthDate' })
  return value
}

function sexField(body, { required }) {
  const value = text(body, 'sex', { required, label: 'Sex' })
  if (value && !SEX_VALUES.includes(value)) throw new ApiError(400, 'invalid_input', `Sex must be one of: ${SEX_VALUES.join(', ')}.`, { field: 'sex' })
  return value
}

function requireObject(body) {
  if (!isObject(body)) throw new ApiError(400, 'invalid_input', 'Send a JSON object.')
  return body
}

// --- Lanes and ticket numbers (workflow.ts: laneForAge, ticketNumber) ---------------------------

export function laneForAge(age) {
  if (age === null) return 'regular'
  return age >= SENIOR_MIN_AGE || age <= PEDIATRIC_MAX_AGE ? 'priority' : 'regular'
}

const LANE_PREFIX = { urgent: 'U', priority: 'P', regular: 'R' }
export function ticketNumber(lane, sequence) {
  return `${LANE_PREFIX[lane]}-${String(sequence).padStart(3, '0')}`
}

// --- Public check-in (workflow.ts: checkInError, reportedTextError) ----------------------------

export function parseCheckIn(input, today) {
  const body = requireObject(input)
  const name = text(body, 'name', { required: true, max: NAME_MAX_LENGTH, label: 'Name' })
  const phone = text(body, 'phone', { required: true, max: PHONE_MAX_LENGTH, label: 'Phone' })
  if (!/\d/.test(phone)) throw new ApiError(400, 'invalid_input', 'Phone must contain a digit.', { field: 'phone' })
  const birthDate = birthDateField(body, today)
  const sex = sexField(body, { required: true })
  const allergyStatus = text(body, 'allergyStatus', { required: true, label: 'Allergy status' })
  if (!ALLERGY_STATUSES.includes(allergyStatus)) throw new ApiError(400, 'invalid_input', 'Allergy status must be unknown, none or known.', { field: 'allergyStatus' })
  const allergy = text(body, 'allergy', { max: ALLERGY_MAX_LENGTH, label: 'Allergy details' })
  if (allergyStatus === 'known' && !allergy) throw new ApiError(400, 'invalid_input', 'Enter the allergy details when an allergy is known.', { field: 'allergy' })
  const reason = text(body, 'reason', { max: REASON_MAX_LENGTH, label: 'Reason' })
  const symptoms = text(body, 'symptoms', { max: SYMPTOMS_MAX_LENGTH, label: 'Symptoms' })
  return {
    name, phone, birthDate, sex, allergyStatus,
    allergy: allergyStatus === 'known' ? allergy : '',
    reason: reason || null, symptoms: symptoms || null,
  }
}

// --- Manual queue entry by staff (workflow.ts: manualQueueError, manualQueueLane) ----------------

export function parseManualEntry(input, today) {
  const body = requireObject(input)
  const name = text(body, 'name', { required: true, max: NAME_MAX_LENGTH, label: 'Name' })
  const birthDate = birthDateField(body, today)
  const sex = sexField(body, { required: true })
  const phone = text(body, 'phone', { max: PHONE_MAX_LENGTH, label: 'Phone' })
  const reason = text(body, 'reason', { max: REASON_MAX_LENGTH, label: 'Reason' })
  const urgent = body.urgent === undefined ? false : body.urgent
  if (typeof urgent !== 'boolean') throw new ApiError(400, 'invalid_input', 'Urgent must be true or false.', { field: 'urgent' })
  if (urgent && !reason) throw new ApiError(400, 'invalid_input', 'Enter why this patient is urgent.', { field: 'reason' })
  const addedBy = body.addedBy
  if (addedBy !== 'Doctor' && addedBy !== 'Attendant') throw new ApiError(400, 'invalid_input', 'addedBy must be Doctor or Attendant.', { field: 'addedBy' })
  const lane = urgent ? 'urgent' : laneForAge(ageFromBirthDate(birthDate, today))
  return { name, birthDate, sex, phone, reason: reason || null, lane, addedBy }
}

// --- Intake session -------------------------------------------------------------------------------

// open | paused | closed | expired, as the browser's IntakeStatus. `stored` is the intake_sessions row.
export function intakeStatus(stored, nowMinutes) {
  if (stored.ended || stored.status === 'closed') return 'closed'
  if (stored.closesAt && nowMinutes >= minutesOf(stored.closesAt)) return 'expired'
  return stored.status === 'open' ? 'open' : 'paused'
}

export const INTAKE_ACTIONS = ['open', 'pause', 'close', 'rotate', 'end', 'set-closing-time']

export function parseIntakeAction(input) {
  const body = requireObject(input)
  if (!INTAKE_ACTIONS.includes(body.action)) throw new ApiError(400, 'invalid_input', `action must be one of: ${INTAKE_ACTIONS.join(', ')}.`, { field: 'action' })
  let closesAt
  if (body.action === 'set-closing-time' || (body.action === 'open' && body.closesAt !== undefined)) {
    const value = body.closesAt
    if (value === null || value === '') closesAt = null
    else if (isClockTime(value)) closesAt = value
    else throw new ApiError(400, 'invalid_input', 'closesAt must be HH:MM (24-hour) or empty.', { field: 'closesAt' })
  }
  return { action: body.action, closesAt }
}

// The QR link. The frontend reads `?queue=<token>` from whatever page it is served on.
export function buildCheckInUrl(publicAppUrl, token) {
  if (!publicAppUrl) return null
  let url
  try { url = new URL(publicAppUrl) } catch { return null }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  url.search = ''
  url.hash = ''
  url.searchParams.set('queue', token)
  return url.toString()
}

// --- Booking days ---------------------------------------------------------------------------------

export function parseBookingDays(input) {
  const body = requireObject(input)
  if (!Array.isArray(body.dates)) throw new ApiError(400, 'invalid_input', 'dates must be a list of YYYY-MM-DD dates.', { field: 'dates' })
  if (body.dates.length > MAX_BOOKING_DAYS) throw new ApiError(400, 'invalid_input', `At most ${MAX_BOOKING_DAYS} dates are accepted.`, { field: 'dates' })
  if (!body.dates.every(isDateKey)) throw new ApiError(400, 'invalid_input', 'Every date must be a valid YYYY-MM-DD date.', { field: 'dates' })
  return [...new Set(body.dates)].sort()
}

// --- Appointments ----------------------------------------------------------------------------------

export function parseDateRange(query, today) {
  const from = query.get('from') ?? today
  if (!isDateKey(from)) throw new ApiError(400, 'invalid_input', 'from and to must be YYYY-MM-DD dates.')
  const to = query.get('to') ?? addDaysToKey(from, 31)
  if (!isDateKey(to)) throw new ApiError(400, 'invalid_input', 'from and to must be YYYY-MM-DD dates.')
  if (to < from) throw new ApiError(400, 'invalid_input', 'to must not be before from.')
  if (addDaysToKey(from, 366) < to) throw new ApiError(400, 'invalid_input', 'The range cannot exceed 366 days.')
  return { from, to }
}

export function parseBooking(input) {
  const body = requireObject(input)
  const source = body.source === undefined ? 'staff' : body.source
  if (source !== 'staff' && source !== 'online') throw new ApiError(400, 'invalid_input', 'source must be staff or online.', { field: 'source' })
  const date = text(body, 'date', { required: true, label: 'Date' })
  if (!isDateKey(date)) throw new ApiError(400, 'invalid_input', 'Choose a valid appointment date.', { field: 'date' })
  const time = text(body, 'time', { required: true, label: 'Start time' })
  if (!isClockTime(time)) throw new ApiError(400, 'invalid_input', 'Choose a valid start time (HH:MM).', { field: 'time' })
  let duration = body.duration === undefined ? (source === 'online' ? ONLINE_VISIT_MINUTES : undefined) : body.duration
  if (!Number.isInteger(duration) || duration < MIN_DURATION_MINUTES || duration > MAX_DURATION_MINUTES) {
    throw new ApiError(400, 'invalid_input', `Duration must be a whole number of minutes between ${MIN_DURATION_MINUTES} and ${MAX_DURATION_MINUTES}.`, { field: 'duration' })
  }
  const reason = text(body, 'reason', { max: REASON_MAX_LENGTH, label: 'Reason' })
  const patientId = body.patientId
  let patient = null
  if (patientId !== undefined && patientId !== null) {
    if (!isUuid(patientId)) throw new ApiError(400, 'invalid_input', 'patientId must be a patient UUID.', { field: 'patientId' })
  } else {
    patient = {
      name: text(body, 'name', { required: true, max: NAME_MAX_LENGTH, label: 'Name' }),
      phone: text(body, 'phone', { required: true, max: PHONE_MAX_LENGTH, label: 'Phone' }),
      birthDate: undefined,
      sex: sexField(body, { required: false }) || 'Unknown',
    }
    if (!/\d/.test(patient.phone)) throw new ApiError(400, 'invalid_input', 'Phone must contain a digit.', { field: 'phone' })
    patient.birthDate = text(body, 'birthDate', { required: true, label: 'Date of birth' })
    if (!isDateKey(patient.birthDate)) throw new ApiError(400, 'invalid_input', 'Enter a valid date of birth (YYYY-MM-DD).', { field: 'birthDate' })
  }
  return { source, date, time, duration, reason, patientId: patientId ?? null, patient }
}

// Rules that only need the clock and the opened days (workflow.ts: onlineBookingError).
export function onlineBookingError(candidate, state) {
  const { date, time, duration, reason } = candidate
  if (date < state.today) return 'Choose today or a later date.'
  if (date > addDaysToKey(state.today, ONLINE_BOOKING_DAYS)) return `Online booking opens up to ${ONLINE_BOOKING_DAYS} days ahead.`
  if (!state.acceptingDates.includes(date)) return 'Online booking is not open on that date. Please call the clinic or ask reception.'
  if (duration !== ONLINE_VISIT_MINUTES) return `Online visits are ${ONLINE_VISIT_MINUTES} minutes.`
  if (!appointmentStartTimes().includes(time)) return 'Choose a time from the list.'
  if (date === state.today && minutesOf(time) <= state.nowMinutes) return 'That time has already passed. Choose a later time.'
  if (reason.length > REASON_MAX_LENGTH) return `Keep the reason for your visit under ${REASON_MAX_LENGTH} characters.`
  return null
}

// A patient finding their own bookings without an account: the same name and date of birth that identify a patient,
// plus the contact number on file. All three must match; nothing about other patients is ever returned.
export function parsePatientLookup(input) {
  const body = requireObject(input)
  const name = text(body, 'name', { required: true, max: NAME_MAX_LENGTH, label: 'Name' })
  const phone = text(body, 'phone', { required: true, max: PHONE_MAX_LENGTH, label: 'Phone' })
  if (!/\d/.test(phone)) throw new ApiError(400, 'invalid_input', 'Phone must contain a digit.', { field: 'phone' })
  const birthDate = text(body, 'birthDate', { required: true, label: 'Date of birth' })
  if (!isDateKey(birthDate)) throw new ApiError(400, 'invalid_input', 'Enter a valid date of birth (YYYY-MM-DD).', { field: 'birthDate' })
  return { name, phone, birthDate }
}

// Decorates an online reason the way the browser demo does, so calendars read the same.
export function onlineReason(reason) {
  return reason ? `Online booking · ${reason}` : 'Online booking'
}

const APPOINTMENT_TRANSITIONS = {
  scheduled: ['confirmed', 'checked_in', 'completed', 'cancelled', 'no_show'],
  confirmed: ['checked_in', 'completed', 'cancelled', 'no_show'],
  checked_in: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_show: [],
}

export function appointmentTransitionAllowed(from, to) {
  return (APPOINTMENT_TRANSITIONS[from] ?? []).includes(to)
}

export function parseAppointmentPatch(input) {
  const body = requireObject(input)
  if (!APPOINTMENT_STATUSES.includes(body.status)) throw new ApiError(400, 'invalid_input', `status must be one of: ${APPOINTMENT_STATUSES.join(', ')}.`, { field: 'status' })
  return { status: body.status }
}

// --- Queue ticket transitions (workflow.ts: queueRowAction, releaseConsultation, completeQueueVisit) -

const STATUS_TRANSITIONS = { waiting: ['called', 'completed'], called: ['waiting', 'completed'], completed: [] }
const STAGE_TRANSITIONS = { triage: ['ready', 'consulting', 'complete'], ready: ['consulting', 'complete'], consulting: ['ready', 'complete'], complete: [] }

export function parseQueuePatch(input) {
  const body = requireObject(input)
  const patch = {}
  if (body.status !== undefined) {
    if (!Object.keys(STATUS_TRANSITIONS).includes(body.status)) throw new ApiError(400, 'invalid_input', 'status must be waiting, called or completed.', { field: 'status' })
    patch.status = body.status
  }
  if (body.stage !== undefined) {
    if (!Object.keys(STAGE_TRANSITIONS).includes(body.stage)) throw new ApiError(400, 'invalid_input', 'stage must be triage, ready, consulting or complete.', { field: 'stage' })
    patch.stage = body.stage
  }
  if (body.encounterId !== undefined) {
    if (typeof body.encounterId !== 'string' || !body.encounterId.trim() || body.encounterId.length > 100) throw new ApiError(400, 'invalid_input', 'encounterId must be a short, non-empty string.', { field: 'encounterId' })
    patch.encounterId = body.encounterId.trim()
  }
  if (Object.keys(patch).length === 0) throw new ApiError(400, 'invalid_input', 'Send status, stage or encounterId.')
  return patch
}

// What any patient may see of today's line (SRS QUE-04): the number being served and how many are waiting. No names.
// Mirrors the browser's nowServing and waitingOrder: the ticket in consultation, else the called one, is being served;
// waiting tickets that are ready for the doctor are counted.
export function queueSummary(rows) {
  const serving = rows.find((row) => row.stage === 'consulting') ?? rows.find((row) => row.status === 'called')
  const waiting = rows.filter((row) => row.status === 'waiting' && (row.stage === 'ready' || row.stage === 'triage')).length
  return { serving: serving ? serving.number : null, waiting }
}

// Returns the resulting { status, stage } or throws a 409 for a transition the workflow does not allow.
// A completed ticket is terminal; status "completed" and stage "complete" always travel together.
export function nextQueueState(current, patch) {
  const fail = (detail) => new ApiError(409, 'invalid_transition', detail)
  if (current.status === 'completed' || current.stage === 'complete') throw fail('A completed ticket cannot be changed.')
  let status = patch.status ?? current.status
  let stage = patch.stage ?? current.stage
  if (patch.status === 'completed' && patch.stage === undefined) stage = 'complete'
  if (patch.stage === 'complete' && patch.status === undefined) status = 'completed'
  if ((status === 'completed') !== (stage === 'complete')) throw fail('A ticket is completed only when its stage is complete.')
  if (status !== current.status && !STATUS_TRANSITIONS[current.status].includes(status)) throw fail(`A ${current.status} ticket cannot become ${status}.`)
  if (stage !== current.stage && !STAGE_TRANSITIONS[current.stage].includes(stage)) throw fail(`A ticket in stage ${current.stage} cannot move to ${stage}.`)
  return { status, stage }
}

// --- Offline chart sync (frontend chartSync.ts) ------------------------------------------------

export const CHART_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
export const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
export const MAX_CHART_VERSION = 2_147_483_647
export const CHART_PAGE_DEFAULT = 50
export const CHART_PAGE_MAX = 200
// A chart upload is a whole chart, including handwriting and extracted document text.
export const MAX_CHART_BYTES = 2 * 1024 * 1024

export const isChartId = (value) => typeof value === 'string' && CHART_ID_PATTERN.test(value)

// PUT /api/charts/:id. The chart itself is the browser's chart format; only what the server relies on is checked here.
export function parseChartPush(id, input) {
  if (!isChartId(id)) throw new ApiError(400, 'invalid_input', 'The chart id must be 1-64 letters, digits, dashes or underscores.', { field: 'id' })
  const body = requireObject(input)
  if (!isUuid(body.changeId)) throw new ApiError(400, 'invalid_input', 'changeId must be a UUID.', { field: 'changeId' })
  if (typeof body.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(body.deviceId)) {
    throw new ApiError(400, 'invalid_input', 'deviceId must be 8-64 letters, digits, dashes or underscores.', { field: 'deviceId' })
  }
  const base = body.baseVersion
  if (!Number.isInteger(base) || base < 0 || base > MAX_CHART_VERSION) {
    throw new ApiError(400, 'invalid_input', 'baseVersion must be a whole number of at least 0.', { field: 'baseVersion' })
  }
  const chart = body.chart
  if (!isObject(chart)) throw new ApiError(400, 'invalid_input', 'chart must be an object.', { field: 'chart' })
  if (chart.id !== id) throw new ApiError(400, 'invalid_input', 'The chart id must match the address.', { field: 'chart' })
  if (typeof chart.name !== 'string' || !chart.name.trim()) throw new ApiError(400, 'invalid_input', 'The chart needs a patient name.', { field: 'chart' })
  if (!Array.isArray(chart.records) || !Array.isArray(chart.prescriptions)) {
    throw new ApiError(400, 'invalid_input', 'The chart needs records and prescriptions lists.', { field: 'chart' })
  }
  return { id, changeId: body.changeId.toLowerCase(), deviceId: body.deviceId, baseVersion: base, chart }
}

// GET /api/charts?since=&limit=. since is the cursor the previous page returned (0 for everything).
export function parseChartsQuery(query) {
  const since = query.get('since') ?? '0'
  const limit = query.get('limit') ?? String(CHART_PAGE_DEFAULT)
  if (!/^\d{1,15}$/.test(since)) throw new ApiError(400, 'invalid_input', 'since must be a whole number of at least 0.', { field: 'since' })
  if (!/^\d{1,4}$/.test(limit) || Number(limit) < 1 || Number(limit) > CHART_PAGE_MAX) {
    throw new ApiError(400, 'invalid_input', `limit must be between 1 and ${CHART_PAGE_MAX}.`, { field: 'limit' })
  }
  return { since: Number(since), limit: Number(limit) }
}

// Whether an upload based on `baseVersion` becomes the next version or is kept as a conflict copy.
// current: the stored version (0 when the cloud has no such chart). otherDeviceWroteSince: whether a device other than the
// uploader created any version after baseVersion. A device never conflicts with itself, so a retry after a lost reply
// (the cloud already holds the device's earlier upload) is applied rather than reported as a conflict.
export function chartPushOutcome({ current, baseVersion, otherDeviceWroteSince }) {
  if (current === 0) return 'applied'
  if (baseVersion === current) return 'applied'
  if (baseVersion < current && !otherDeviceWroteSince) return 'applied'
  return 'conflict'
}
