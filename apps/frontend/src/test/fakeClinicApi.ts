// An in-memory stand-in for the clinic API described in docs/API.md. Component tests stub fetch with it, and the browser
// suite routes /api through it. It follows the documented contract and the rules in apps/api/lib/rules.mjs, but it is
// not the server: the real PostgreSQL-backed API is covered by apps/api/integration.test.mjs and the cross-device spec.

export type FakeMethod = 'GET' | 'POST' | 'PUT' | 'PATCH'
export type FakeResponse = { status: number; body: unknown }

type FakeAppointment = {
  id: string; patientId: string; patientName: string; patientNumber: string; date: string; time: string; duration: number
  reason: string; status: 'scheduled' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled' | 'no_show'; clinician: string; source: 'staff' | 'online'
  birthDate: string; phone: string
}
type FakeTicket = {
  id: string; number: string; name: string; phone?: string; joinedAt: string; status: 'waiting' | 'called' | 'completed'
  stage: 'triage' | 'ready' | 'consulting' | 'complete'; lane: 'urgent' | 'priority' | 'regular'; birthDate?: string
  reportedAllergyStatus?: 'unknown' | 'none' | 'known'; reportedAllergy?: string; reportedReason?: string; reportedSymptoms?: string
  addedBy?: 'Doctor' | 'Attendant'; encounterId?: string; date: string; patientKey: string
}
type FakeSession = {
  date: string; token: string; isOpen: boolean; ended: boolean; closesAt?: string; rotatedAt: string | null
}

type FakeChart = { id: string; version: number; data: Record<string, unknown>; seq: number; device: string; updatedAt: string }
type FakeChartChange = { chartId: string; deviceId: string; outcome: 'applied' | 'conflict'; version?: number; data: Record<string, unknown> }

// A request the fake should fail once: a network error (`'network'`) or an HTTP status with a documented error body.
export type FakeFailure = { method: FakeMethod; path: string; response: 'network' | FakeResponse }

const SEX_VALUES = ['Female', 'Male', 'Intersex', 'Other', 'Unknown', 'Prefer not to say']
const LANE_PREFIX = { urgent: 'U', priority: 'P', regular: 'R' } as const
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
const MAX_REASON = 160
const MAX_SYMPTOMS = 500
const MAX_NAME = 120
const MAX_PHONE = 40
const MAX_ALLERGY = 300

// The clinic's date and minute of day for an instant. Without a time zone this is the machine's local time, as the
// browser demo reads it in component tests; the browser suite passes the clinic zone explicitly.
function clockParts(date: Date, timeZone?: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '00'
  return { key: `${part('year')}-${part('month')}-${part('day')}`, minutes: Number(part('hour')) * 60 + Number(part('minute')) }
}

function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function addDays(key: string, days: number) {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}

function minutesOf(time: string) {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

function normalizeName(name: string) {
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
}

function digits(value: string) {
  return value.replace(/\D/g, '')
}

function ageOn(birthDate: string, today: string) {
  const [by, bm, bd] = birthDate.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  let age = ty - by
  if (tm < bm || (tm === bm && td < bd)) age--
  return age
}

function laneFor(urgent: boolean, birthDate: string | undefined, today: string): FakeTicket['lane'] {
  if (urgent) return 'urgent'
  if (!birthDate) return 'regular'
  const age = ageOn(birthDate, today)
  return age >= 60 || age <= 17 ? 'priority' : 'regular'
}

function text(body: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = body[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw invalid(key, `${key} must be text.`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw invalid(key, `${key} must be at most ${max} characters.`)
  return trimmed || undefined
}

class Failure extends Error {
  constructor(readonly status: number, readonly code: string, detail: string, readonly extra: Record<string, unknown> = {}) {
    super(detail)
  }
}

function invalid(field: string, detail: string) {
  return new Failure(400, 'invalid_input', detail, { field })
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

let sequence = 0
function newId(prefix: string) {
  sequence += 1
  return `${prefix}-${sequence.toString(16).padStart(8, '0')}-0000-4000-8000-${sequence.toString(16).padStart(12, '0')}`
}

export function createFakeClinicApi(options: { now?: () => Date; timeZone?: string } = {}) {
  const now = options.now ?? (() => new Date())
  const zone = options.timeZone
  let bookingDays: string[] = []
  let appointments: FakeAppointment[] = []
  let patientKeys = new Map<string, { id: string; number: string }>()
  let patientNumbers = 0
  let session: FakeSession | null = null
  let tickets: FakeTicket[] = []
  let failures: FakeFailure[] = []
  let requests: Array<{ method: string; path: string }> = []
  // The phone-reachable base URL the server reports as checkInUrl (PUBLIC_APP_URL). Null reports no checkInUrl.
  let publicAppUrl: string | null = null
  // Charts as the server holds them, and every upload (applied or kept as a conflict copy) by change id.
  let charts = new Map<string, FakeChart>()
  let chartChanges = new Map<string, FakeChartChange>()
  let chartSeq = 0

  const today = () => clockParts(now(), zone).key

  function reset() {
    bookingDays = []
    appointments = []
    patientKeys = new Map()
    patientNumbers = 0
    session = null
    tickets = []
    failures = []
    requests = []
    charts = new Map()
    chartChanges = new Map()
    chartSeq = 0
  }

  // --- Charts (apps/api/lib/service.mjs pushChart/listCharts, rules.mjs chartPushOutcome) ---------------------------
  function listCharts(url: URL): FakeResponse {
    const since = url.searchParams.get('since') ?? '0'
    const limit = url.searchParams.get('limit') ?? '50'
    if (!/^\d{1,15}$/.test(since)) throw invalid('since', 'since must be a whole number of at least 0.')
    if (!/^\d{1,4}$/.test(limit) || Number(limit) < 1 || Number(limit) > 200) throw invalid('limit', 'limit must be between 1 and 200.')
    const rows = [...charts.values()].filter((chart) => chart.seq > Number(since)).sort((a, b) => a.seq - b.seq)
    const page = rows.slice(0, Number(limit))
    return {
      status: 200,
      body: {
        charts: page.map((chart) => ({ id: chart.id, version: chart.version, chart: structuredClone(chart.data), updatedAt: chart.updatedAt })),
        cursor: page.length ? page[page.length - 1].seq : Number(since),
        more: rows.length > page.length,
      },
    }
  }

  function storeChart(id: string, data: Record<string, unknown>, deviceId: string) {
    const version = (charts.get(id)?.version ?? 0) + 1
    chartSeq += 1
    charts.set(id, { id, version, data: structuredClone(data), seq: chartSeq, device: deviceId, updatedAt: now().toISOString() })
    return version
  }

  function pushChart(id: string, body: Record<string, unknown>): FakeResponse {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw invalid('id', 'The chart id must be 1-64 letters, digits, dashes or underscores.')
    const changeId = typeof body.changeId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.changeId) ? body.changeId.toLowerCase() : null
    if (!changeId) throw invalid('changeId', 'changeId must be a UUID.')
    if (typeof body.deviceId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(body.deviceId)) throw invalid('deviceId', 'deviceId must be 8-64 letters, digits, dashes or underscores.')
    const base = body.baseVersion
    if (typeof base !== 'number' || !Number.isInteger(base) || base < 0) throw invalid('baseVersion', 'baseVersion must be a whole number of at least 0.')
    const chart = body.chart
    if (!isObject(chart) || chart.id !== id || typeof chart.name !== 'string' || !chart.name.trim() || !Array.isArray(chart.records) || !Array.isArray(chart.prescriptions)) {
      throw invalid('chart', 'The chart is not valid.')
    }
    const conflict = () => {
      const stored = charts.get(id)!
      return { status: 409, body: { code: 'chart_conflict', detail: 'This chart was changed on another device.', serverVersion: stored.version, serverChart: structuredClone(stored.data) } }
    }
    const earlier = chartChanges.get(changeId)
    if (earlier) {
      if (earlier.chartId !== id) throw new Failure(409, 'change_id_reused', 'That change id was already used for another chart.')
      return earlier.outcome === 'applied' ? { status: 200, body: { outcome: 'applied', version: earlier.version } } : conflict()
    }
    const current = charts.get(id)?.version ?? 0
    const otherDeviceWroteSince = [...chartChanges.values()].some((change) => change.chartId === id && change.outcome === 'applied'
      && (change.version ?? 0) > base && change.deviceId !== body.deviceId)
    const applies = current === 0 || base === current || (base < current && !otherDeviceWroteSince)
    if (!applies) {
      chartChanges.set(changeId, { chartId: id, deviceId: body.deviceId, outcome: 'conflict', data: structuredClone(chart) })
      return conflict()
    }
    const version = storeChart(id, chart, body.deviceId)
    chartChanges.set(changeId, { chartId: id, deviceId: body.deviceId, outcome: 'applied', version, data: structuredClone(chart) })
    return { status: 200, body: { outcome: 'applied', version } }
  }

  // Matches an existing patient by normalized name and date of birth, as the server does, or creates one.
  function patientFor(name: string, birthDate: string) {
    const key = `${normalizeName(name)}|${birthDate}`
    const existing = patientKeys.get(key)
    if (existing) return existing
    patientNumbers += 1
    const created = { id: newId('patient'), number: `PT-${10500 + patientNumbers - 1}` }
    patientKeys.set(key, created)
    return created
  }

  function appointmentView(item: FakeAppointment) {
    const { birthDate: _birthDate, phone: _phone, ...rest } = item
    return rest
  }

  function sessionStatus(item: FakeSession, at: Date): 'open' | 'paused' | 'closed' | 'expired' {
    if (item.ended) return 'closed'
    if (item.closesAt && clockParts(at, zone).minutes >= minutesOf(item.closesAt)) return 'expired'
    return item.isOpen ? 'open' : 'paused'
  }

  function intakeToday() {
    if (!session) return { session: null, checkInUrl: null }
    const status = sessionStatus(session, now())
    const checkInUrl = publicAppUrl ? `${publicAppUrl}/?queue=${session.token}` : null
    const view = {
      date: session.date, token: session.token, isOpen: session.isOpen, ended: session.ended,
      ...(session.closesAt ? { closesAt: session.closesAt } : {}), status, rotatedAt: session.rotatedAt,
    }
    return { session: view, checkInUrl }
  }

  function ticketView(item: FakeTicket) {
    const { date: _date, patientKey: _patientKey, ...rest } = item
    return Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined))
  }

  function nextNumber(lane: FakeTicket['lane'], date: string) {
    const issued = tickets.filter((item) => item.date === date && item.lane === lane).length
    return `${LANE_PREFIX[lane]}-${String(issued + 1).padStart(3, '0')}`
  }

  function requireToday(): FakeSession {
    if (!session || session.date !== today()) throw new Failure(404, 'no_session', 'Today’s intake has not been opened.')
    return session
  }

  function overlaps(candidate: { date: string; time: string; duration: number }, excludeId?: string) {
    const start = minutesOf(candidate.time)
    return appointments.some((item) => item.id !== excludeId && item.date === candidate.date
      && ['scheduled', 'confirmed', 'checked_in'].includes(item.status)
      && start < minutesOf(item.time) + item.duration && start + candidate.duration > minutesOf(item.time))
  }

  function bookingBody(body: Record<string, unknown>) {
    const date = body.date
    if (!isDateKey(date)) throw invalid('date', 'date must be a valid YYYY-MM-DD date.')
    const time = body.time
    if (typeof time !== 'string' || !TIME_PATTERN.test(time)) throw invalid('time', 'time must be HH:MM.')
    const duration = body.duration
    if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 5 || duration > 480) {
      throw invalid('duration', 'Duration must be a whole number of minutes between 5 and 480.')
    }
    const source: 'staff' | 'online' = body.source === undefined || body.source === 'staff' ? 'staff' : body.source === 'online' ? 'online' : (() => { throw invalid('source', 'source must be staff or online.') })()
    const reason = text(body, 'reason', MAX_REASON)
    return { date, time, duration, source, reason }
  }

  function createAppointment(body: Record<string, unknown>): FakeResponse {
    const values = bookingBody(body)
    const name = text(body, 'name', MAX_NAME)
    const phone = text(body, 'phone', MAX_PHONE)
    const birthDate = body.birthDate
    if (!name) throw invalid('name', 'Name is required.')
    if (!phone || !/\d/.test(phone)) throw invalid('phone', 'Phone is required and must contain a digit.')
    if (!isDateKey(birthDate) || birthDate > today()) throw invalid('birthDate', 'Birth date must be a valid date that is not in the future.')
    const currentDay = today()
    if (values.source === 'online') {
      if (values.date < currentDay) throw invalid('date', 'Choose today or a later date.')
      if (values.date > addDays(currentDay, 60)) throw invalid('date', 'Online booking opens up to 60 days ahead.')
      if (!bookingDays.includes(values.date)) throw new Failure(409, 'booking_not_open', 'Online booking is not open on that date.')
      const startsAt = minutesOf(values.time)
      if (startsAt < 8 * 60 || startsAt > 17 * 60 + 30 || startsAt % 30 !== 0) throw invalid('time', 'Choose a time from 08:00 to 17:30 in half hours.')
      const nowMinutes = clockParts(now(), zone).minutes
      if (values.date === currentDay && startsAt <= nowMinutes) throw invalid('time', 'That time has already passed today.')
    }
    const { id: patientId, number: patientNumber } = patientFor(name, birthDate)
    if (values.source === 'online' && appointments.some((item) => item.patientId === patientId && item.date === values.date && item.status !== 'cancelled')) {
      throw new Failure(409, 'already_booked_that_day', 'The patient already has an appointment on this day.')
    }
    if (overlaps(values)) throw new Failure(409, 'slot_taken', 'That time overlaps an active appointment.')
    const appointment: FakeAppointment = {
      id: newId('appointment'), patientId, patientName: name, patientNumber, date: values.date, time: values.time,
      duration: values.duration, reason: values.source === 'online' ? `Online booking${values.reason ? ` · ${values.reason}` : ''}` : values.reason ?? '',
      status: 'scheduled', clinician: 'Dr. Maya Reyes (sample clinician)', source: values.source, birthDate, phone,
    }
    appointments = [...appointments, appointment]
    return { status: 201, body: { appointment: appointmentView(appointment) } }
  }

  function intakeAction(body: Record<string, unknown>): FakeResponse {
    const action = body.action
    const closesAt = body.closesAt
    if (typeof closesAt === 'string' && closesAt !== '' && !TIME_PATTERN.test(closesAt)) throw invalid('closesAt', 'closesAt must be HH:MM.')
    if (action === 'open') {
      const currentDay = today()
      if (!session || session.date !== currentDay) {
        session = { date: currentDay, token: newId('token').replace(/-/g, '').padEnd(32, '0').slice(0, 32), isOpen: true, ended: false, rotatedAt: null }
      } else {
        session = { ...session, isOpen: true, ended: false }
      }
      if (typeof closesAt === 'string') session = { ...session, closesAt: closesAt || undefined }
      if (session.closesAt === undefined) delete session.closesAt
    } else if (action === 'pause' || action === 'close') {
      const current = requireToday()
      session = { ...current, isOpen: false }
    } else if (action === 'end') {
      const current = requireToday()
      session = { ...current, isOpen: false, ended: true }
    } else if (action === 'rotate') {
      const current = requireToday()
      session = { ...current, token: newId('token').replace(/-/g, '').padEnd(32, '0').slice(0, 32), rotatedAt: now().toISOString() }
    } else if (action === 'set-closing-time') {
      const current = requireToday()
      session = { ...current }
      if (closesAt === '' || closesAt === null || closesAt === undefined) delete session.closesAt
      else session.closesAt = closesAt as string
    } else {
      throw invalid('action', 'Unknown action.')
    }
    return { status: 200, body: intakeToday() }
  }

  function checkInStatus(token: string): FakeResponse {
    if (!session || session.token !== token || session.date !== today()) throw new Failure(404, 'invalid_token', 'The check-in link is not valid.')
    const status = sessionStatus(session, now())
    return { status: 200, body: { checkInAllowed: status === 'open', status, clinicDate: session.date } }
  }

  function checkIn(token: string, body: Record<string, unknown>): FakeResponse {
    if (!session || session.token !== token || session.date !== today()) throw new Failure(404, 'invalid_token', 'The check-in link is not valid.')
    const status = sessionStatus(session, now())
    if (status !== 'open') throw new Failure(409, `intake_${status}`, `Check-in is ${status}.`)
    const name = text(body, 'name', MAX_NAME)
    const phone = text(body, 'phone', MAX_PHONE)
    if (!name) throw invalid('name', 'Name is required.')
    if (!phone || !/\d/.test(phone)) throw invalid('phone', 'Phone is required and must contain a digit.')
    if (!isDateKey(body.birthDate) || body.birthDate > today()) throw invalid('birthDate', 'Birth date must be a valid date that is not in the future.')
    if (typeof body.sex !== 'string' || !SEX_VALUES.includes(body.sex)) throw invalid('sex', 'Choose a sex option.')
    const allergyStatus = body.allergyStatus
    if (allergyStatus !== 'unknown' && allergyStatus !== 'none' && allergyStatus !== 'known') throw invalid('allergyStatus', 'Allergy status must be unknown, none or known.')
    const allergy = text(body, 'allergy', MAX_ALLERGY)
    if (allergyStatus === 'known' && !allergy) throw invalid('allergy', 'Enter the known allergy.')
    const reason = text(body, 'reason', MAX_REASON)
    const symptoms = text(body, 'symptoms', MAX_SYMPTOMS)
    const currentDay = today()
    const birthDate = body.birthDate as string
    const duplicate = tickets.find((item) => item.date === currentDay && item.status !== 'completed'
      && normalizeName(item.name) === normalizeName(name) && digits(item.phone ?? '') === digits(phone) && item.birthDate === birthDate)
    if (duplicate) return { status: 200, body: { ticket: { number: duplicate.number, lane: duplicate.lane, joinedAt: duplicate.joinedAt } } }
    const lane = laneFor(false, birthDate, currentDay)
    const ticket: FakeTicket = {
      id: newId('ticket'), number: nextNumber(lane, currentDay), name, phone, joinedAt: now().toISOString(), status: 'waiting',
      stage: 'ready', lane, birthDate, reportedAllergyStatus: allergyStatus, reportedAllergy: allergy, reportedReason: reason,
      reportedSymptoms: symptoms, date: currentDay, patientKey: normalizeName(name),
    }
    tickets = [...tickets, ticket]
    return { status: 201, body: { ticket: { number: ticket.number, lane: ticket.lane, joinedAt: ticket.joinedAt } } }
  }

  function addTicket(body: Record<string, unknown>): FakeResponse {
    const name = text(body, 'name', MAX_NAME)
    if (!name) throw invalid('name', 'Name is required.')
    if (!isDateKey(body.birthDate) || body.birthDate > today()) throw invalid('birthDate', 'Birth date must be a valid date that is not in the future.')
    if (typeof body.sex !== 'string' || !SEX_VALUES.includes(body.sex)) throw invalid('sex', 'Choose a sex option.')
    if (body.addedBy !== 'Doctor' && body.addedBy !== 'Attendant') throw invalid('addedBy', 'addedBy must be Doctor or Attendant.')
    const urgent = body.urgent === true
    const reason = text(body, 'reason', MAX_REASON)
    if (urgent && !reason) throw invalid('reason', 'An urgent ticket needs a reason.')
    const phone = text(body, 'phone', MAX_PHONE)
    const currentDay = today()
    const open = tickets.find((item) => item.date === currentDay && item.status !== 'completed' && normalizeName(item.name) === normalizeName(name)
      && item.birthDate === body.birthDate)
    if (open) throw new Failure(409, 'already_queued', 'This patient already holds an open ticket.', { number: open.number })
    const lane = laneFor(urgent, body.birthDate as string, currentDay)
    const ticket: FakeTicket = {
      id: newId('ticket'), number: nextNumber(lane, currentDay), name, phone, joinedAt: now().toISOString(), status: 'waiting',
      stage: 'ready', lane, birthDate: body.birthDate as string, reportedAllergyStatus: 'unknown', reportedReason: reason,
      addedBy: body.addedBy, date: currentDay, patientKey: normalizeName(name),
    }
    tickets = [...tickets, ticket]
    return { status: 201, body: { entry: ticketView(ticket) } }
  }

  function patchTicket(id: string, body: Record<string, unknown>): FakeResponse {
    const current = tickets.find((item) => item.id === id)
    if (!current) throw new Failure(404, 'not_found', 'That ticket was not found.')
    const patch: { status?: FakeTicket['status']; stage?: FakeTicket['stage']; encounterId?: string } = {}
    if (body.status !== undefined) {
      if (!['waiting', 'called', 'completed'].includes(body.status as string)) throw invalid('status', 'status must be waiting, called or completed.')
      patch.status = body.status as FakeTicket['status']
    }
    if (body.stage !== undefined) {
      if (!['triage', 'ready', 'consulting', 'complete'].includes(body.stage as string)) throw invalid('stage', 'stage must be triage, ready, consulting or complete.')
      patch.stage = body.stage as FakeTicket['stage']
    }
    if (body.encounterId !== undefined) {
      if (typeof body.encounterId !== 'string' || !body.encounterId.trim() || body.encounterId.length > 100) throw invalid('encounterId', 'encounterId must be a short, non-empty string.')
      patch.encounterId = body.encounterId.trim()
    }
    if (Object.keys(patch).length === 0) throw invalid('status', 'Send status, stage or encounterId.')
    const fail = (detail: string) => new Failure(409, 'invalid_transition', detail)
    if (current.status === 'completed' || current.stage === 'complete') throw fail('A completed ticket cannot be changed.')
    let status = patch.status ?? current.status
    let stage = patch.stage ?? current.stage
    if (patch.status === 'completed' && patch.stage === undefined) stage = 'complete'
    if (patch.stage === 'complete' && patch.status === undefined) status = 'completed'
    if ((status === 'completed') !== (stage === 'complete')) throw fail('A ticket is completed only when its stage is complete.')
    const statusOk = status === current.status || ({ waiting: ['called', 'completed'], called: ['waiting', 'completed'], completed: [] } as Record<string, string[]>)[current.status].includes(status)
    if (!statusOk) throw fail(`A ${current.status} ticket cannot become ${status}.`)
    const stageOk = stage === current.stage || ({ triage: ['ready', 'consulting', 'complete'], ready: ['consulting', 'complete'], consulting: ['ready', 'complete'], complete: [] } as Record<string, string[]>)[current.stage].includes(stage)
    if (!stageOk) throw fail(`A ticket in stage ${current.stage} cannot move to ${stage}.`)
    if (status === 'called' && tickets.some((item) => item.id !== id && item.date === current.date && item.status === 'called')) {
      throw new Failure(409, 'another_ticket_active', 'Another ticket is already called.')
    }
    if (stage === 'consulting' && tickets.some((item) => item.id !== id && item.date === current.date && item.stage === 'consulting')) {
      throw new Failure(409, 'another_ticket_active', 'Another ticket is already in consultation.')
    }
    const updated: FakeTicket = { ...current, status, stage, ...(patch.encounterId ? { encounterId: patch.encounterId } : {}) }
    tickets = tickets.map((item) => item.id === id ? updated : item)
    return { status: 200, body: { entry: ticketView(updated) } }
  }

  function rangeOf(url: URL) {
    const from = url.searchParams.get('from') ?? today()
    const to = url.searchParams.get('to') ?? addDays(today(), 31)
    if (!isDateKey(from) || !isDateKey(to) || to < from || (Date.parse(to) - Date.parse(from)) / 86_400_000 > 366) {
      throw invalid('from', 'Choose a valid date range of up to 366 days.')
    }
    return { from, to }
  }

  // Routes one request. Unknown routes answer 404 not_found, wrong methods 405, as the API does.
  function route(method: string, url: URL, bodyText: string | null): FakeResponse {
    const path = url.pathname
    let body: Record<string, unknown> = {}
    if (bodyText) {
      let parsed: unknown
      try {
        parsed = JSON.parse(bodyText)
      } catch {
        throw new Failure(400, 'invalid_json', 'The request body is not valid JSON.')
      }
      if (!isObject(parsed)) throw new Failure(400, 'invalid_input', 'The request body must be a JSON object.')
      body = parsed
    }
    if (path === '/api/booking-days') {
      if (method === 'GET') return { status: 200, body: { dates: [...bookingDays].sort() } }
      if (method === 'PUT') {
        if (!Array.isArray(body.dates) || !body.dates.every(isDateKey)) throw invalid('dates', 'dates must be valid YYYY-MM-DD dates.')
        if (body.dates.length > 400) throw invalid('dates', 'At most 400 dates are accepted.')
        bookingDays = [...new Set(body.dates as string[])].sort()
        return { status: 200, body: { dates: bookingDays } }
      }
    }
    if (path === '/api/availability' && method === 'GET') {
      const { from, to } = rangeOf(url)
      const booked = appointments
        .filter((item) => item.date >= from && item.date <= to && ['scheduled', 'confirmed', 'checked_in'].includes(item.status))
        .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`))
        .map((item) => ({ date: item.date, time: item.time, duration: item.duration }))
      return { status: 200, body: { booked } }
    }
    if (path === '/api/appointments/mine' && method === 'POST') {
      const name = text(body, 'name', MAX_NAME)
      const phone = text(body, 'phone', MAX_PHONE)
      if (!name) throw invalid('name', 'Name is required.')
      if (!phone || !/\d/.test(phone)) throw invalid('phone', 'Phone is required and must contain a digit.')
      if (!isDateKey(body.birthDate)) throw invalid('birthDate', 'Enter a valid date of birth (YYYY-MM-DD).')
      const birthDate = body.birthDate
      const own = appointments
        .filter((item) => normalizeName(item.patientName) === normalizeName(name) && item.birthDate === birthDate
          && digits(item.phone) === digits(phone) && item.date >= today())
        .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`))
      return { status: 200, body: { appointments: own.map(appointmentView) } }
    }
    if (path === '/api/queue/today/summary' && method === 'GET') {
      const rows = tickets.filter((item) => item.date === today())
      const serving = rows.find((item) => item.stage === 'consulting') ?? rows.find((item) => item.status === 'called')
      const waiting = rows.filter((item) => item.status === 'waiting' && (item.stage === 'ready' || item.stage === 'triage')).length
      return { status: 200, body: { date: today(), serving: serving ? serving.number : null, waiting } }
    }
    if (path === '/api/appointments') {
      if (method === 'GET') {
        const { from, to } = rangeOf(url)
        const list = appointments.filter((item) => item.date >= from && item.date <= to).sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`))
        return { status: 200, body: { appointments: list.map(appointmentView) } }
      }
      if (method === 'POST') return createAppointment(body)
    }
    if (path === '/api/intake/today') {
      if (method === 'GET') return { status: 200, body: intakeToday() }
      if (method === 'POST') return intakeAction(body)
    }
    if (path === '/api/queue/today') {
      if (method === 'GET') return { status: 200, body: { date: today(), entries: tickets.filter((item) => item.date === today()).map(ticketView) } }
      if (method === 'POST') return addTicket(body)
    }
    if (path === '/api/charts' && method === 'GET') return listCharts(url)
    const chartMatch = /^\/api\/charts\/([^/]+)$/.exec(path)
    if (chartMatch && method === 'PUT') return pushChart(decodeURIComponent(chartMatch[1]), body)
    const queueMatch = /^\/api\/queue\/([^/]+)$/.exec(path)
    if (queueMatch && method === 'PATCH') return patchTicket(decodeURIComponent(queueMatch[1]), body)
    const checkInMatch = /^\/api\/intake\/([^/]+)\/check-in$/.exec(path)
    if (checkInMatch && method === 'POST') return checkIn(decodeURIComponent(checkInMatch[1]), body)
    const statusMatch = /^\/api\/intake\/([^/]+)$/.exec(path)
    if (statusMatch && method === 'GET') return checkInStatus(decodeURIComponent(statusMatch[1]))
    throw new Failure(404, 'not_found', 'No such route.')
  }

  // The request handler used by tests and the browser suite. Failures scheduled with failNext take priority.
  function handle(method: string, rawUrl: string, bodyText: string | null = null): FakeResponse | 'network' {
    const url = new URL(rawUrl, 'http://clinic.test')
    requests = [...requests, { method, path: url.pathname }]
    const failureIndex = failures.findIndex((item) => item.method === method && url.pathname === item.path)
    if (failureIndex !== -1) {
      const [failure] = failures.splice(failureIndex, 1)
      failures = [...failures]
      return failure.response
    }
    try {
      return route(method, url, bodyText)
    } catch (error) {
      if (error instanceof Failure) return { status: error.status, body: { code: error.code, detail: error.message, ...error.extra } }
      throw error
    }
  }

  // Adapter for globalThis.fetch: resolves a Response, or rejects like a network failure.
  async function fetchAdapter(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const method = (init?.method ?? 'GET').toUpperCase()
    const body = typeof init?.body === 'string' ? init.body : null
    const result = handle(method, url, body)
    if (result === 'network') throw new TypeError('Failed to fetch')
    return new Response(result.status === 204 ? null : JSON.stringify(result.body), {
      status: result.status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    })
  }

  return {
    reset,
    handle,
    fetch: fetchAdapter,
    // Fails the next call to this method and path. Use `'network'` for an unreachable server.
    failNext(method: FakeMethod, path: string, response: 'network' | FakeResponse = 'network') {
      failures = [...failures, { method, path, response }]
    },
    // Sets PUBLIC_APP_URL for this fake, so checkInUrl is built the way the server builds it.
    setPublicAppUrl(url: string | null) {
      publicAppUrl = url
    },
    // Test-only views of the stored state, so assertions read what the server would hold.
    state: {
      get bookingDays() { return bookingDays },
      get appointments() { return appointments.map(appointmentView) },
      get tickets() { return tickets.map(ticketView) },
      get session() { return session },
      get requests() { return requests },
      get charts() { return [...charts.values()].map((chart) => ({ id: chart.id, version: chart.version, chart: structuredClone(chart.data), device: chart.device })) },
      get chartChanges() { return [...chartChanges.entries()].map(([changeId, change]) => ({ changeId, ...change })) },
    },
    // Stores a chart as if another device had uploaded it. Returns the new version.
    seedChart(chart: Record<string, unknown> & { id: string }, deviceId = 'device-other-tablet') {
      const version = storeChart(chart.id, chart, deviceId)
      chartChanges.set(`seed-${chart.id}-${version}`, { chartId: chart.id, deviceId, outcome: 'applied', version, data: structuredClone(chart) })
      return version
    },
    // Seeds a booking directly, as if another device had made it. The patient is matched like any other booking.
    seedAppointment(input: { name: string; birthDate: string; phone: string; date: string; time: string; duration?: number; reason?: string; source?: 'staff' | 'online' }) {
      const response = createAppointment({ name: input.name, phone: input.phone, birthDate: input.birthDate, date: input.date, time: input.time, duration: input.duration ?? 30, reason: input.reason ?? '', source: input.source ?? 'staff' })
      return (response.body as { appointment: ReturnType<typeof appointmentView> }).appointment
    },
    // Replaces an appointment's status or id in place, for tests of later states.
    updateAppointment(id: string, patch: { status?: FakeAppointment['status']; id?: string }) {
      appointments = appointments.map((item) => item.id === id ? { ...item, ...patch } : item)
    },
    // Seeds today's intake session with a known token, as if the doctor had opened it.
    openIntake(token = 'fake-token-for-tests-0000000000000000', closesAt?: string) {
      session = { date: today(), token, isOpen: true, ended: false, rotatedAt: null, ...(closesAt ? { closesAt } : {}) }
      return session
    },
    // Sets the session fields directly: pause, end, closing time, or a stale date.
    setSession(patch: Partial<FakeSession>) {
      session = { date: today(), token: 'test-daily-token', isOpen: true, ended: false, rotatedAt: null, ...patch }
      if (session.closesAt === undefined) delete session.closesAt
    },
    // Adds a ticket exactly as stored, for states the public API cannot reach directly (for example a called ticket).
    seedTicket(input: Partial<FakeTicket> & { id: string; number: string; name: string; joinedAt: string; status: FakeTicket['status'] }) {
      const ticket: FakeTicket = {
        phone: '', stage: 'ready', lane: 'regular', date: today(), patientKey: normalizeName(input.name), ...input,
      }
      tickets = [...tickets, ticket]
      return ticketView(ticket)
    },
  }
}

export type FakeClinicApi = ReturnType<typeof createFakeClinicApi>
