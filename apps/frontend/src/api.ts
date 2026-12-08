// Typed client for the demo clinic API (docs/API.md). Every path is relative, so the Vite proxy (or nginx in the
// container) forwards it. Errors use the documented {code, detail, field} shape and are mapped to user-facing text here.
// There is no authentication: this client is for synthetic demo data only.

export type IntakeStatusValue = 'open' | 'paused' | 'closed' | 'expired'
export type IntakeAction = 'open' | 'pause' | 'close' | 'rotate' | 'end' | 'set-closing-time'

export type IntakeSession = {
  date: string
  token: string
  isOpen: boolean
  ended: boolean
  closesAt?: string
  status: IntakeStatusValue
  rotatedAt: string | null
}
export type IntakeToday = { session: IntakeSession | null; checkInUrl: string | null }
export type CheckInStatus = { checkInAllowed: boolean; status: IntakeStatusValue; clinicDate: string }

export type AppointmentStatus = 'scheduled' | 'confirmed' | 'checked_in' | 'completed' | 'cancelled' | 'no_show'
export type ServerAppointment = {
  id: string
  patientId: string
  patientName: string
  patientNumber: string
  date: string
  time: string
  duration: number
  reason: string
  status: AppointmentStatus
  clinician: string
  source: 'staff' | 'online'
}
export type AppointmentInput = {
  name: string
  phone: string
  birthDate: string
  date: string
  time: string
  duration: number
  reason?: string
  source: 'staff' | 'online'
}

export type BookedTime = { date: string; time: string; duration: number }
export type PatientIdentity = { name: string; phone: string; birthDate: string }
export type QueueSummary = { date: string; serving: string | null; waiting: number }

export type TicketLane = 'urgent' | 'priority' | 'regular'
export type TicketStage = 'triage' | 'ready' | 'consulting' | 'complete'
export type ServerTicket = {
  id: string
  number: string
  name: string
  phone?: string
  joinedAt: string
  status: 'waiting' | 'called' | 'completed'
  stage?: TicketStage
  lane?: TicketLane
  birthDate?: string
  reportedAllergyStatus?: 'unknown' | 'none' | 'known'
  reportedAllergy?: string
  reportedReason?: string
  reportedSymptoms?: string
  addedBy?: 'Doctor' | 'Attendant'
  encounterId?: string
}
export type TicketPatch = { status?: 'waiting' | 'called' | 'completed'; stage?: TicketStage; encounterId?: string }
export type ManualTicketInput = {
  name: string
  birthDate: string
  sex: string
  phone: string
  reason: string
  urgent: boolean
  addedBy: 'Doctor' | 'Attendant'
}
export type CheckInInput = {
  name: string
  phone: string
  birthDate: string
  sex: string
  allergyStatus: 'unknown' | 'none' | 'known'
  allergy?: string
  reason?: string
  symptoms?: string
}
export type CheckInReceipt = { number: string; lane: TicketLane; joinedAt: string }

// --- Errors ----------------------------------------------------------------------------------

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly field: string | undefined
  readonly number: string | undefined

  constructor(status: number, code: string, detail: string, extra: { field?: string; number?: string } = {}) {
    super(detail)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.field = extra.field
    this.number = extra.number
  }

  // The request never got an HTTP response (offline, server stopped, proxy refused).
  get unreachable(): boolean {
    return this.status === 0
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function errorFromResponse(status: number, payload: unknown): ApiError {
  if (isRecord(payload) && typeof payload.code === 'string') {
    return new ApiError(status, payload.code, typeof payload.detail === 'string' ? payload.detail : payload.code, {
      field: typeof payload.field === 'string' ? payload.field : undefined,
      number: typeof payload.number === 'string' ? payload.number : undefined,
    })
  }
  return status >= 500
    ? new ApiError(status, 'server_error', 'The clinic server had a problem.')
    : new ApiError(status, 'unexpected_response', `The clinic server sent an unexpected response (${status}).`)
}

export const UNREACHABLE_MESSAGE = 'The clinic server cannot be reached right now. Nothing has been saved to the server. Check the connection and try again.'
export const SERVER_ERROR_MESSAGE = 'The clinic server had a problem. Nothing has been confirmed. Try again in a moment.'
const GENERIC_MESSAGE = 'Something went wrong. Nothing has been confirmed. Try again.'

// User-facing text for each documented error code. Anything not listed shows the server's readable detail.
const CODE_MESSAGES: Record<string, string> = {
  slot_taken: 'That time overlaps an existing appointment. Choose another slot.',
  booking_not_open: 'Dr. Reyes is not accepting online bookings on that date. Please call the clinic or ask reception.',
  already_booked_that_day: 'You already have an appointment on this day.',
  intake_paused: 'Check-in is paused. Please ask the receptionist for help.',
  intake_closed: 'Check-in for today has ended. Please ask the receptionist for help.',
  intake_expired: 'Check-in closed at the clinic’s closing time. Please ask the receptionist for help.',
  invalid_token: 'This check-in link is no longer valid. Ask reception for today’s QR code.',
  no_session: 'Today’s intake has not been opened yet. Open it first.',
  not_found: 'That item was not found. It may have changed, so refresh and try again.',
  patient_not_found: 'That patient was not found. Refresh and try again.',
  invalid_transition: 'That change is not allowed for this ticket right now. Refresh the queue and try again.',
  another_ticket_active: 'Another patient is already called or in consultation. Finish that visit first.',
}

// Maps a failed call to the sentence shown to the user. Never returns an empty string.
export function userMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return GENERIC_MESSAGE
  if (error.unreachable) return UNREACHABLE_MESSAGE
  if (error.status >= 500) return SERVER_ERROR_MESSAGE
  if (error.code === 'already_queued') {
    return error.number ? `This patient is already in today’s queue as ${error.number}.` : 'This patient is already in today’s queue.'
  }
  return CODE_MESSAGES[error.code] ?? (error.message || GENERIC_MESSAGE)
}

// True when the failure means the server itself cannot be relied on right now, so the view should show a banner.
export function isServerFailure(error: unknown): boolean {
  return error instanceof ApiError && (error.unreachable || error.status >= 500)
}

// Text for a patient who opens a check-in link while intake is not accepting patients.
export function checkInStatusNotice(status: IntakeStatusValue): { title: string; text: string } | null {
  if (status === 'paused') return { title: 'Check-in is paused', text: 'The clinic has paused today’s queue. Please ask the receptionist for help.' }
  if (status === 'closed') return { title: 'Check-in for today has ended', text: 'The clinic has finished check-in for today. Please ask the receptionist for help.' }
  if (status === 'expired') return { title: 'Check-in has closed for today', text: 'Check-in closed at the clinic’s closing time. Please ask the receptionist for help.' }
  return null
}

// --- Parsing (defensive: a response that does not match the contract is an error, not bad data on screen) -------

function invalid(): never {
  throw new ApiError(200, 'invalid_response', 'The clinic server sent a response this app does not understand.')
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) invalid()
  return value
}

function str(value: unknown): string {
  if (typeof value !== 'string') invalid()
  return value
}

function optionalStr(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid()
  return value
}

const INTAKE_STATUSES: readonly string[] = ['open', 'paused', 'closed', 'expired']
const APPOINTMENT_STATUSES: readonly string[] = ['scheduled', 'confirmed', 'checked_in', 'completed', 'cancelled', 'no_show']
const TICKET_STATUSES: readonly string[] = ['waiting', 'called', 'completed']
const LANES: readonly string[] = ['urgent', 'priority', 'regular']
const STAGES: readonly string[] = ['triage', 'ready', 'consulting', 'complete']

function oneOf<T extends string>(value: unknown, allowed: readonly string[]): T {
  if (typeof value !== 'string' || !allowed.includes(value)) invalid()
  return value as T
}

export function parseIntakeSession(value: unknown): IntakeSession {
  const item = record(value)
  const session: IntakeSession = {
    date: str(item.date),
    token: str(item.token),
    isOpen: bool(item.isOpen),
    ended: bool(item.ended),
    status: oneOf<IntakeStatusValue>(item.status, INTAKE_STATUSES),
    rotatedAt: item.rotatedAt === null || item.rotatedAt === undefined ? null : str(item.rotatedAt),
  }
  return typeof item.closesAt === 'string' ? { ...session, closesAt: item.closesAt } : session
}

export function parseIntakeToday(value: unknown): IntakeToday {
  const item = record(value)
  const session = item.session === null || item.session === undefined ? null : parseIntakeSession(item.session)
  const checkInUrl = item.checkInUrl === null || item.checkInUrl === undefined ? null : str(item.checkInUrl)
  return { session, checkInUrl }
}

export function parseAppointment(value: unknown): ServerAppointment {
  const item = record(value)
  return {
    id: str(item.id),
    patientId: str(item.patientId),
    patientName: str(item.patientName),
    patientNumber: str(item.patientNumber),
    date: str(item.date),
    time: str(item.time),
    duration: typeof item.duration === 'number' ? item.duration : invalid(),
    reason: typeof item.reason === 'string' ? item.reason : '',
    status: oneOf<AppointmentStatus>(item.status, APPOINTMENT_STATUSES),
    clinician: typeof item.clinician === 'string' ? item.clinician : '',
    source: item.source === 'online' ? 'online' : 'staff',
  }
}

export function parseTicket(value: unknown): ServerTicket {
  const item = record(value)
  const stage = item.stage === undefined ? undefined : oneOf<TicketStage>(item.stage, STAGES)
  const lane = item.lane === undefined ? undefined : oneOf<TicketLane>(item.lane, LANES)
  return {
    id: str(item.id),
    number: str(item.number),
    name: str(item.name),
    phone: optionalStr(item.phone),
    joinedAt: str(item.joinedAt),
    status: oneOf<ServerTicket['status']>(item.status, TICKET_STATUSES),
    stage,
    lane,
    birthDate: optionalStr(item.birthDate),
    reportedAllergyStatus: item.reportedAllergyStatus === undefined ? undefined : oneOf<NonNullable<ServerTicket['reportedAllergyStatus']>>(item.reportedAllergyStatus, ['unknown', 'none', 'known']),
    reportedAllergy: optionalStr(item.reportedAllergy),
    reportedReason: optionalStr(item.reportedReason),
    reportedSymptoms: optionalStr(item.reportedSymptoms),
    addedBy: item.addedBy === 'Doctor' || item.addedBy === 'Attendant' ? item.addedBy : undefined,
    encounterId: optionalStr(item.encounterId),
  }
}

function parseCheckInStatus(value: unknown): CheckInStatus {
  const item = record(value)
  return { checkInAllowed: bool(item.checkInAllowed), status: oneOf<IntakeStatusValue>(item.status, INTAKE_STATUSES), clinicDate: str(item.clinicDate) }
}

function parseReceipt(value: unknown): CheckInReceipt {
  const ticket = record(record(value).ticket)
  return { number: str(ticket.number), lane: oneOf<TicketLane>(ticket.lane, LANES), joinedAt: str(ticket.joinedAt) }
}

// --- Transport -------------------------------------------------------------------------------

// recover: turns a documented non-2xx reply into a result instead of an error (a chart conflict is a normal sync outcome).
async function request<T>(
  method: string, path: string, parse: (payload: unknown) => T, body?: unknown,
  recover?: (status: number, payload: unknown) => T | undefined,
): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  let response: Response
  let text: string
  try {
    response = await globalThis.fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    })
    text = await response.text()
  } catch {
    throw new ApiError(0, 'network_error', UNREACHABLE_MESSAGE)
  }
  let payload: unknown = undefined
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = undefined
    }
  }
  try {
    if (!response.ok) {
      const recovered = recover?.(response.status, payload)
      if (recovered !== undefined) return recovered
      throw errorFromResponse(response.status, payload)
    }
    return parse(payload)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(response.status, 'invalid_response', 'The clinic server sent a response this app does not understand.')
  }
}

const enc = encodeURIComponent

export function getBookingDays(): Promise<string[]> {
  return request('GET', '/api/booking-days', (payload) => {
    const dates = record(payload).dates
    if (!Array.isArray(dates) || !dates.every((date) => typeof date === 'string')) invalid()
    return dates as string[]
  })
}

export function saveBookingDays(dates: string[]): Promise<string[]> {
  return request('PUT', '/api/booking-days', (payload) => {
    const saved = record(payload).dates
    if (!Array.isArray(saved) || !saved.every((date) => typeof date === 'string')) invalid()
    return saved as string[]
  }, { dates })
}

export function listAppointments(from: string, to: string): Promise<ServerAppointment[]> {
  return request('GET', `/api/appointments?from=${enc(from)}&to=${enc(to)}`, (payload) => {
    const list = record(payload).appointments
    if (!Array.isArray(list)) invalid()
    return list.map(parseAppointment)
  })
}

// Booked times only (no names, reasons or ids), for patients choosing a slot.
export function getAvailability(from: string, to: string): Promise<BookedTime[]> {
  return request('GET', `/api/availability?from=${enc(from)}&to=${enc(to)}`, (payload) => {
    const list = record(payload).booked
    if (!Array.isArray(list)) invalid()
    return list.map((value) => {
      const item = record(value)
      return { date: str(item.date), time: str(item.time), duration: typeof item.duration === 'number' ? item.duration : invalid() }
    })
  })
}

// A patient's own upcoming bookings. The server answers only when name, date of birth and phone all match.
export function findOwnAppointments(identity: PatientIdentity): Promise<ServerAppointment[]> {
  return request('POST', '/api/appointments/mine', (payload) => {
    const list = record(payload).appointments
    if (!Array.isArray(list)) invalid()
    return list.map(parseAppointment)
  }, identity)
}

export function createAppointment(input: AppointmentInput): Promise<ServerAppointment> {
  return request('POST', '/api/appointments', (payload) => parseAppointment(record(payload).appointment), input)
}

export function getIntakeToday(): Promise<IntakeToday> {
  return request('GET', '/api/intake/today', parseIntakeToday)
}

export function intakeAction(action: IntakeAction, closesAt?: string): Promise<IntakeToday> {
  const body: Record<string, string> = { action }
  if (closesAt !== undefined) body.closesAt = closesAt
  return request('POST', '/api/intake/today', parseIntakeToday, body)
}

export function listQueue(): Promise<{ date: string; entries: ServerTicket[] }> {
  return request('GET', '/api/queue/today', (payload) => {
    const item = record(payload)
    if (!Array.isArray(item.entries)) invalid()
    return { date: str(item.date), entries: item.entries.map(parseTicket) }
  })
}

// Today's line as any patient may see it: the number being served and how many are waiting. No names.
export function getQueueSummary(): Promise<QueueSummary> {
  return request('GET', '/api/queue/today/summary', (payload) => {
    const item = record(payload)
    const serving = item.serving === null ? null : str(item.serving)
    if (typeof item.waiting !== 'number') invalid()
    return { date: str(item.date), serving, waiting: item.waiting }
  })
}

export function addQueueEntry(input: ManualTicketInput): Promise<ServerTicket> {
  return request('POST', '/api/queue/today', (payload) => parseTicket(record(payload).entry), input)
}

export function updateQueueEntry(id: string, patch: TicketPatch): Promise<ServerTicket> {
  return request('PATCH', `/api/queue/${enc(id)}`, (payload) => parseTicket(record(payload).entry), patch)
}

export function getCheckInStatus(token: string): Promise<CheckInStatus> {
  return request('GET', `/api/intake/${enc(token)}`, parseCheckInStatus)
}

export function checkIn(token: string, input: CheckInInput): Promise<CheckInReceipt> {
  return request('POST', `/api/intake/${enc(token)}/check-in`, parseReceipt, input)
}

// --- Offline chart sync (docs/API.md "Charts") ----------------------------------------------------
// Charts travel whole, in the browser's own chart format. The caller validates a pulled chart before using it.

export type ChartPushInput = { id: string; changeId: string; deviceId: string; baseVersion: number; chart: unknown }
export type ChartPushResult =
  | { outcome: 'applied'; version: number }
  | { outcome: 'conflict'; serverVersion: number; serverChart: unknown }
export type PulledChart = { id: string; version: number; chart: unknown }
export type ChartPage = { charts: PulledChart[]; cursor: number; more: boolean }

function wholeNumber(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min) invalid()
  return value
}

export function pushChart(input: ChartPushInput): Promise<ChartPushResult> {
  const { id, ...body } = input
  return request<ChartPushResult>('PUT', `/api/charts/${enc(id)}`, (payload) => {
    const item = record(payload)
    if (item.outcome !== 'applied') invalid()
    return { outcome: 'applied', version: wholeNumber(item.version, 1) }
  }, body, (status, payload) => {
    if (status !== 409 || !isRecord(payload) || payload.code !== 'chart_conflict') return undefined
    return { outcome: 'conflict', serverVersion: wholeNumber(payload.serverVersion, 1), serverChart: payload.serverChart }
  })
}

export function pullCharts(since: number): Promise<ChartPage> {
  return request('GET', `/api/charts?since=${enc(String(since))}`, (payload) => {
    const item = record(payload)
    if (!Array.isArray(item.charts) || typeof item.more !== 'boolean') invalid()
    return {
      charts: item.charts.map((value) => {
        const chart = record(value)
        return { id: str(chart.id), version: wholeNumber(chart.version, 1), chart: chart.chart }
      }),
      cursor: wholeNumber(item.cursor, 0),
      more: item.more,
    }
  })
}
