import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ApiError, checkIn, checkInStatusNotice, errorFromResponse, getBookingDays, getCheckInStatus, getIntakeToday, intakeAction,
  isServerFailure, listAppointments, listQueue, parseAppointment, parseIntakeToday, parseTicket, SERVER_ERROR_MESSAGE,
  UNREACHABLE_MESSAGE, updateQueueEntry, userMessage, createAppointment, addQueueEntry, saveBookingDays, pullCharts, pushChart,
} from './api'

// The client is tested against stubbed responses: each case states the documented error or success body it expects.

function json(status: number, body: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function stubFetch(...responses: Array<Response | Error>) {
  const mock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const next = responses.shift()
    if (next === undefined) throw new Error('No stubbed response left')
    if (next instanceof Error) throw next
    return next
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

describe('error shape and user-facing messages', () => {
  it('reads the documented {code, detail, field} error shape', () => {
    const error = errorFromResponse(400, { code: 'invalid_input', detail: 'Phone must contain a digit.', field: 'phone' })
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 400, code: 'invalid_input', message: 'Phone must contain a digit.', field: 'phone', unreachable: false })
  })

  it('keeps the number an already-queued refusal names', () => {
    const error = errorFromResponse(409, { code: 'already_queued', detail: 'Already queued.', number: 'R-004' })
    expect(error.number).toBe('R-004')
    expect(userMessage(error)).toBe('This patient is already in today’s queue as R-004.')
  })

  it.each([
    ['slot_taken', 'That time overlaps an existing appointment. Choose another slot.'],
    ['booking_not_open', 'Dr. Reyes is not accepting online bookings on that date. Please call the clinic or ask reception.'],
    ['already_booked_that_day', 'You already have an appointment on this day.'],
    ['intake_paused', 'Check-in is paused. Please ask the receptionist for help.'],
    ['intake_closed', 'Check-in for today has ended. Please ask the receptionist for help.'],
    ['intake_expired', 'Check-in closed at the clinic’s closing time. Please ask the receptionist for help.'],
    ['invalid_token', 'This check-in link is no longer valid. Ask reception for today’s QR code.'],
    ['invalid_transition', 'That change is not allowed for this ticket right now. Refresh the queue and try again.'],
    ['another_ticket_active', 'Another patient is already called or in consultation. Finish that visit first.'],
  ])('maps %s to the existing user-facing message', (code, message) => {
    expect(userMessage(new ApiError(409, code, 'server detail'))).toBe(message)
  })

  it('shows the readable server detail for input errors it has no sentence for', () => {
    expect(userMessage(new ApiError(400, 'invalid_input', 'Duration must be a whole number of minutes between 5 and 480.'))).toBe('Duration must be a whole number of minutes between 5 and 480.')
  })

  it('says the server cannot be reached when there was no response', () => {
    const error = new ApiError(0, 'network_error', 'x')
    expect(error.unreachable).toBe(true)
    expect(userMessage(error)).toBe(UNREACHABLE_MESSAGE)
    expect(isServerFailure(error)).toBe(true)
  })

  it('treats 5xx as a server failure with a message that claims nothing was confirmed', () => {
    const error = errorFromResponse(503, { code: 'database_unavailable', detail: 'The clinic database is unavailable.' })
    expect(userMessage(error)).toBe(SERVER_ERROR_MESSAGE)
    expect(isServerFailure(error)).toBe(true)
  })

  it('does not treat a 4xx as a server failure, so it is shown inline rather than as a banner', () => {
    expect(isServerFailure(new ApiError(409, 'slot_taken', 'x'))).toBe(false)
  })

  it('falls back to a generic message for anything that is not an API error', () => {
    expect(userMessage(new TypeError('boom'))).toBe('Something went wrong. Nothing has been confirmed. Try again.')
  })

  it('describes a response with no documented body as unexpected, not as a crash', () => {
    const error = errorFromResponse(404, '<html>not found</html>')
    expect(error.code).toBe('unexpected_response')
    expect(error.status).toBe(404)
  })

  it('gives each check-in status its notice, and none for an open check-in', () => {
    expect(checkInStatusNotice('paused')?.title).toBe('Check-in is paused')
    expect(checkInStatusNotice('closed')?.title).toBe('Check-in for today has ended')
    expect(checkInStatusNotice('expired')?.title).toBe('Check-in has closed for today')
    expect(checkInStatusNotice('open')).toBeNull()
  })
})

describe('response parsing', () => {
  it('parses an intake session and treats the closing time as optional', () => {
    const parsed = parseIntakeToday({ session: { date: '2026-12-08', token: 't', isOpen: true, ended: false, status: 'open', rotatedAt: null }, checkInUrl: null })
    expect(parsed.session).toEqual({ date: '2026-12-08', token: 't', isOpen: true, ended: false, status: 'open', rotatedAt: null })
    expect(parseIntakeToday({ session: null, checkInUrl: 'http://192.0.2.10:5173/?queue=t' }).checkInUrl).toBe('http://192.0.2.10:5173/?queue=t')
    expect(parseIntakeToday({ session: { date: '2026-12-08', token: 't', isOpen: false, ended: false, closesAt: '17:00', status: 'paused', rotatedAt: '2026-12-08T01:00:00.000Z' }, checkInUrl: null }).session?.closesAt).toBe('17:00')
  })

  it('rejects a session with an unknown status rather than showing it', () => {
    expect(() => parseIntakeToday({ session: { date: '2026-12-08', token: 't', isOpen: true, ended: false, status: 'sometimes', rotatedAt: null }, checkInUrl: null })).toThrow(ApiError)
  })

  it('parses appointments with the patient name and number the calendar shows', () => {
    const parsed = parseAppointment({
      id: 'a1', patientId: 'p1', patientName: 'Ana Cruz', patientNumber: 'PT-10502', date: '2026-12-20', time: '09:00', duration: 30,
      reason: 'Follow-up', status: 'scheduled', clinician: 'Dr. Maya Reyes (sample clinician)', source: 'online',
    })
    expect(parsed).toMatchObject({ patientName: 'Ana Cruz', patientNumber: 'PT-10502', source: 'online' })
  })

  it('defaults a missing appointment source to a staff booking and rejects an unknown status', () => {
    const base = { id: 'a1', patientId: 'p1', patientName: 'Ana', patientNumber: 'PT-1', date: '2026-12-20', time: '09:00', duration: 30, status: 'scheduled' }
    expect(parseAppointment(base).source).toBe('staff')
    expect(() => parseAppointment({ ...base, status: 'floating' })).toThrow(ApiError)
  })

  it('reads tickets, keeping optional fields absent when the server omits them', () => {
    const ticket = parseTicket({ id: 't1', number: 'R-001', name: 'Ana', joinedAt: '2026-12-08T02:35:34.295Z', status: 'waiting', stage: 'ready', lane: 'regular' })
    expect(ticket.phone).toBeUndefined()
    expect(ticket.addedBy).toBeUndefined()
    expect(parseTicket({ ...ticket, addedBy: 'Attendant' }).addedBy).toBe('Attendant')
  })
})

describe('requests', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses relative /api paths and sends JSON with the documented content type', async () => {
    const fetchMock = stubFetch(json(200, { dates: ['2026-12-10'] }), json(200, { dates: ['2026-12-11'] }))
    await expect(getBookingDays()).resolves.toEqual(['2026-12-10'])
    await expect(saveBookingDays(['2026-12-11'])).resolves.toEqual(['2026-12-11'])
    expect(fetchMock.mock.calls[0][0]).toBe('/api/booking-days')
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ dates: ['2026-12-11'] }) })
    expect((fetchMock.mock.calls[1][1] as RequestInit).headers).toMatchObject({ 'content-type': 'application/json' })
  })

  it('encodes the date range and the check-in token in the path', async () => {
    const fetchMock = stubFetch(json(200, { appointments: [] }), json(200, { checkInAllowed: false, status: 'paused', clinicDate: '2026-12-08' }))
    await listAppointments('2026-12-08', '2026-12-09')
    await getCheckInStatus('tok en/1')
    expect(fetchMock.mock.calls[0][0]).toBe('/api/appointments?from=2026-12-08&to=2026-12-09')
    expect(fetchMock.mock.calls[1][0]).toBe('/api/intake/tok%20en%2F1')
  })

  it('sends appointment bookings with the source and the patient details the server matches on', async () => {
    const fetchMock = stubFetch(json(201, { appointment: { id: 'a1', patientId: 'p1', patientName: 'Ana Cruz', patientNumber: 'PT-10500', date: '2026-12-20', time: '09:00', duration: 30, reason: 'Follow-up', status: 'scheduled', clinician: 'Dr', source: 'staff' } }))
    const created = await createAppointment({ name: 'Ana Cruz', phone: '0917 000 0001', birthDate: '1990-05-01', date: '2026-12-20', time: '09:00', duration: 30, reason: 'Follow-up', source: 'staff' })
    expect(created.patientNumber).toBe('PT-10500')
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))).toEqual({ name: 'Ana Cruz', phone: '0917 000 0001', birthDate: '1990-05-01', date: '2026-12-20', time: '09:00', duration: 30, reason: 'Follow-up', source: 'staff' })
  })

  it('surfaces a documented conflict as an ApiError carrying the code', async () => {
    stubFetch(json(409, { code: 'slot_taken', detail: 'Overlaps.' }))
    await expect(createAppointment({ name: 'A', phone: '1', birthDate: '1990-01-01', date: '2026-12-20', time: '09:00', duration: 30, source: 'staff' }))
      .rejects.toMatchObject({ status: 409, code: 'slot_taken' })
  })

  it('reports an unreachable server as status 0, not as a bad response', async () => {
    stubFetch(new TypeError('Failed to fetch'))
    const failure = await getIntakeToday().catch((error: unknown) => error)
    expect(failure).toMatchObject({ status: 0, code: 'network_error', unreachable: true })
  })

  it('reports a body that cannot be parsed as an invalid response, not as data', async () => {
    stubFetch(new Response('not json', { status: 200 }))
    await expect(listQueue()).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('reports a 5xx with a non-JSON body as a server failure', async () => {
    stubFetch(new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }))
    const failure = await listQueue().catch((error: unknown) => error)
    expect(failure).toMatchObject({ status: 502, code: 'server_error' })
    expect(isServerFailure(failure)).toBe(true)
  })

  it('sends intake actions and reads the session they return', async () => {
    const fetchMock = stubFetch(json(200, { session: null, checkInUrl: null }), json(200, { session: null, checkInUrl: null }))
    await intakeAction('open')
    await intakeAction('set-closing-time', '')
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))).toEqual({ action: 'open' })
    expect(JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))).toEqual({ action: 'set-closing-time', closesAt: '' })
  })

  it('sends queue patches to the ticket id and manual tickets to the queue', async () => {
    const fetchMock = stubFetch(
      json(200, { entry: { id: 'q1', number: 'R-001', name: 'Ana', joinedAt: '2026-12-08T02:35:34.295Z', status: 'called', stage: 'ready', lane: 'regular' } }),
      json(201, { entry: { id: 'q2', number: 'U-001', name: 'Ben', joinedAt: '2026-12-08T02:36:00.000Z', status: 'waiting', stage: 'ready', lane: 'urgent', addedBy: 'Doctor' } }),
    )
    await expect(updateQueueEntry('q1', { status: 'called' })).resolves.toMatchObject({ status: 'called' })
    await expect(addQueueEntry({ name: 'Ben', birthDate: '1948-02-03', sex: 'Male', phone: '', reason: 'Chest pain', urgent: true, addedBy: 'Doctor' })).resolves.toMatchObject({ number: 'U-001' })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/queue/q1')
    expect((fetchMock.mock.calls[0][1] as RequestInit).method).toBe('PATCH')
  })

  it('posts a check-in and returns only the ticket number, lane and time', async () => {
    const fetchMock = stubFetch(json(201, { ticket: { number: 'P-001', lane: 'priority', joinedAt: '2026-12-08T02:35:34.295Z' } }))
    const receipt = await checkIn('tok', { name: 'Ana', phone: '0917', birthDate: '1948-01-01', sex: 'Female', allergyStatus: 'unknown' })
    expect(receipt).toEqual({ number: 'P-001', lane: 'priority', joinedAt: '2026-12-08T02:35:34.295Z' })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/intake/tok/check-in')
  })
})

describe('chart sync requests', () => {
  const upload = { id: 'p-1001', changeId: '6f1c2b8e-4a5d-4c3b-9e2f-1a2b3c4d5e6f', deviceId: 'device-abc12345', baseVersion: 2, chart: { id: 'p-1001' } }

  it('uploads a whole chart with PUT to the chart’s own path and reads the new version', async () => {
    const mock = stubFetch(json(200, { outcome: 'applied', version: 3 }))
    await expect(pushChart({ ...upload, id: 'p 1/x' })).resolves.toEqual({ outcome: 'applied', version: 3 })
    const [path, init] = mock.mock.calls[0]
    expect(path).toBe('/api/charts/p%201%2Fx')
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body))).toEqual({ changeId: upload.changeId, deviceId: upload.deviceId, baseVersion: 2, chart: { id: 'p-1001' } })
  })

  it('returns a chart conflict as a result carrying the other device’s version, not as an error', async () => {
    stubFetch(json(409, { code: 'chart_conflict', detail: 'Changed elsewhere.', serverVersion: 4, serverChart: { id: 'p-1001', notes: 'tablet' } }))
    await expect(pushChart(upload)).resolves.toEqual({ outcome: 'conflict', serverVersion: 4, serverChart: { id: 'p-1001', notes: 'tablet' } })
  })

  it('throws other refusals, server errors, unreachable servers and malformed replies', async () => {
    stubFetch(json(409, { code: 'change_id_reused', detail: 'Reused.' }))
    await expect(pushChart(upload)).rejects.toMatchObject({ status: 409, code: 'change_id_reused' })
    stubFetch(json(409, { code: 'chart_conflict', serverVersion: 0, serverChart: {} }))
    await expect(pushChart(upload)).rejects.toMatchObject({ code: 'invalid_response' })
    stubFetch(json(500, { code: 'internal_error', detail: 'x' }))
    await expect(pushChart(upload)).rejects.toMatchObject({ status: 500 })
    stubFetch(new TypeError('Failed to fetch'))
    await expect(pushChart(upload)).rejects.toMatchObject({ unreachable: true })
    stubFetch(json(200, { outcome: 'conflict' }))
    await expect(pushChart(upload)).rejects.toMatchObject({ code: 'invalid_response' })
    stubFetch(json(200, { outcome: 'applied', version: 0 }))
    await expect(pushChart(upload)).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('pulls charts after a cursor and validates the page shape', async () => {
    const mock = stubFetch(json(200, { charts: [{ id: 'p-1001', version: 2, chart: { id: 'p-1001' }, updatedAt: '2026-11-09T01:00:00Z' }], cursor: 9, more: false }))
    await expect(pullCharts(7)).resolves.toEqual({ charts: [{ id: 'p-1001', version: 2, chart: { id: 'p-1001' } }], cursor: 9, more: false })
    expect(mock.mock.calls[0][0]).toBe('/api/charts?since=7')
    for (const bad of [{ charts: {}, cursor: 1, more: false }, { charts: [], cursor: -1, more: false }, { charts: [], cursor: 1 }, { charts: [{ id: 'x', version: 0 }], cursor: 1, more: false }]) {
      stubFetch(json(200, bad))
      await expect(pullCharts(0)).rejects.toMatchObject({ code: 'invalid_response' })
    }
  })
})
