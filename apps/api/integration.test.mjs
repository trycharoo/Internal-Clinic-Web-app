// API integration tests against a real, disposable PostgreSQL behind a running API.
// Run them with `sh scripts/test-stack.sh`, or point API_BASE_URL at a stack started from a fresh volume.
// They use synthetic people only and must never target a database that holds real patient data.
import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'

const base = process.env.API_BASE_URL
if (!base) throw new Error('Set API_BASE_URL to the API of a disposable test stack (see docs/TESTING.md).')
// Same value the stack script gives the API as PUBLIC_APP_URL, or unset when the API has none.
const expectedPublicUrl = process.env.EXPECT_PUBLIC_APP_URL || null

async function call(method, path, body, { raw, headers } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined && raw === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}

const unique = Math.random().toString(36).slice(2, 8)
let counter = 0
// A new synthetic adult each call, so repeated runs never collide on identity.
const person = (overrides = {}) => {
  counter += 1
  return {
    name: `Synthetic ${unique} ${counter}`, phone: `0917${String(counter).padStart(7, '0')}`,
    birthDate: `1990-03-${String((counter % 27) + 1).padStart(2, '0')}`, sex: 'Female', allergyStatus: 'none', ...overrides,
  }
}
const number = (ticket) => Number(ticket.number.split('-')[1])
// Resolved up front: the describe blocks below compute dates while the test tree is being built.
const today = (await call('GET', '/api/queue/today')).body.date
const daysFromToday = (days) => {
  const [y, m, d] = today.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}
// Days far in the future that have no bookings yet, handed out once each, so reruns on one database stay independent.
const occupied = new Set((await call('GET', `/api/appointments?from=${daysFromToday(200)}&to=${daysFromToday(560)}`)).body.appointments.map((item) => item.date))
const freeFarDates = Array.from({ length: 361 }, (_, index) => daysFromToday(200 + index)).filter((day) => !occupied.has(day)).sort(() => Math.random() - 0.5)
const farDate = () => {
  const day = freeFarDates.pop()
  assert.ok(day, 'no free future day left; use a fresh database')
  return day
}

describe('health and parser proxy', () => {
  it('keeps /health and the parser route working', async () => {
    assert.deepEqual((await call('GET', '/health')).body, { status: 'ok', service: 'clinic-api' })
    const parse = await call('POST', '/api/documents/parse', undefined, { raw: '', headers: {} })
    assert.equal(parse.status, 503)
    assert.equal(parse.body.detail, 'Document parsing is not configured')
  })
  it('answers unknown routes with 404 and wrong methods with 405', async () => {
    assert.equal((await call('GET', '/api/nope')).status, 404)
    assert.equal((await call('DELETE', '/api/appointments')).status, 405)
  })
})

describe('booking days', () => {
  it('stores a sorted, de-duplicated list and replaces it on each PUT', async () => {
    const [a, b] = [daysFromToday(3), daysFromToday(4)]
    const put = await call('PUT', '/api/booking-days', { dates: [b, a, b] })
    assert.equal(put.status, 200)
    assert.deepEqual(put.body.dates, [a, b])
    assert.deepEqual((await call('GET', '/api/booking-days')).body.dates, [a, b])
    assert.deepEqual((await call('PUT', '/api/booking-days', { dates: [a] })).body.dates, [a])
    assert.deepEqual((await call('GET', '/api/booking-days')).body.dates, [a])
  })
  it('rejects invalid input and leaves the stored days unchanged', async () => {
    const before = (await call('GET', '/api/booking-days')).body.dates
    for (const body of [{ dates: ['2026-02-30'] }, { dates: 'x' }, {}, { dates: [1] }]) {
      const response = await call('PUT', '/api/booking-days', body)
      assert.equal(response.status, 400)
      assert.equal(response.body.code, 'invalid_input')
    }
    assert.deepEqual((await call('GET', '/api/booking-days')).body.dates, before)
  })
})

describe('appointments', () => {
  const date = farDate()
  let first
  const book = (overrides = {}) => call('POST', '/api/appointments', { ...person(), date, time: '09:00', duration: 30, reason: 'Follow-up', source: 'staff', ...overrides })

  it('creates a booking from patient details and lists it in the frontend Appointment shape', async () => {
    const created = await book()
    assert.equal(created.status, 201)
    first = created.body.appointment
    assert.match(first.id, /^[0-9a-f-]{36}$/)
    assert.match(first.patientNumber, /^PT-\d{5}$/)
    assert.deepEqual({ date: first.date, time: first.time, duration: first.duration, reason: first.reason, status: first.status, source: first.source },
      { date, time: '09:00', duration: 30, reason: 'Follow-up', status: 'scheduled', source: 'staff' })
    assert.equal(first.clinician, 'Dr. Maya Reyes (sample clinician)')
    const list = await call('GET', `/api/appointments?from=${date}&to=${date}`)
    assert.equal(list.status, 200)
    assert.deepEqual(list.body.appointments.map((item) => item.id), [first.id])
  })
  it('limits the list to the requested range, ordered by time', async () => {
    const next = await book({ time: '08:00' })
    assert.equal(next.status, 201)
    const day = await call('GET', `/api/appointments?from=${date}&to=${date}`)
    assert.deepEqual(day.body.appointments.map((item) => item.time), ['08:00', '09:00'])
    assert.equal((await call('GET', `/api/appointments?from=${daysFromToday(1)}&to=${daysFromToday(2)}`)).body.appointments.some((item) => item.date === date), false)
  })
  it('rejects an overlapping booking with 409 and keeps the original', async () => {
    for (const [time, duration] of [['09:00', 30], ['09:15', 30], ['08:45', 30], ['08:30', 90]]) {
      const clash = await book({ time, duration })
      assert.equal(clash.status, 409, `${time} for ${duration} minutes`)
      assert.equal(clash.body.code, 'slot_taken')
    }
    const day = await call('GET', `/api/appointments?from=${date}&to=${date}`)
    assert.deepEqual(day.body.appointments.map((item) => item.time), ['08:00', '09:00'])
  })
  it('allows an appointment that starts exactly when another ends', async () => {
    assert.equal((await book({ time: '09:30' })).status, 201)
  })
  it('shows patients only the booked times, never who booked or why, and frees a cancelled time', async () => {
    const day = farDate()
    const booked = (await call('POST', '/api/appointments', { ...person(), date: day, time: '10:00', duration: 45, reason: 'Private reason' })).body.appointment
    await call('POST', '/api/appointments', { ...person(), date: day, time: '11:00', duration: 30 })
    const availability = await call('GET', `/api/availability?from=${day}&to=${day}`)
    assert.equal(availability.status, 200)
    assert.deepEqual(availability.body, { booked: [{ date: day, time: '10:00', duration: 45 }, { date: day, time: '11:00', duration: 30 }] })
    assert.equal(JSON.stringify(availability.body).includes('Synthetic'), false)
    assert.equal(JSON.stringify(availability.body).includes('Private reason'), false)
    await call('PATCH', `/api/appointments/${booked.id}`, { status: 'cancelled' })
    assert.deepEqual((await call('GET', `/api/availability?from=${day}&to=${day}`)).body.booked.map((item) => item.time), ['11:00'])
    assert.equal((await call('GET', '/api/availability?from=2027-02-30')).status, 400)
  })
  it('returns a patient their own bookings only when name, date of birth and phone all match', async () => {
    const day = farDate()
    const me = person()
    const mine = (await call('POST', '/api/appointments', { ...me, date: day, time: '13:00', duration: 30 })).body.appointment
    await call('POST', '/api/appointments', { ...person(), date: day, time: '14:00', duration: 30 })
    const lookup = (overrides = {}) => call('POST', '/api/appointments/mine', { name: me.name, phone: me.phone, birthDate: me.birthDate, ...overrides })
    const found = await lookup({ name: `  ${me.name.toUpperCase()} `, phone: me.phone.replace(/(\d{4})/, '$1 ') })
    assert.equal(found.status, 200)
    assert.deepEqual(found.body.appointments.map((item) => item.id), [mine.id])
    // A different phone or birth date reveals nothing, not even whether the patient exists.
    assert.deepEqual((await lookup({ phone: '0999 000 0000' })).body, { appointments: [] })
    assert.deepEqual((await lookup({ birthDate: '1970-01-01' })).body, { appointments: [] })
    assert.equal((await lookup({ phone: 'none' })).status, 400)
    assert.equal((await call('GET', '/api/appointments/mine')).status, 405)
  })
  it('lets only one of several simultaneous bookings for a slot succeed', async () => {
    const slot = farDate()
    const results = await Promise.all(Array.from({ length: 6 }, () => call('POST', '/api/appointments', { ...person(), date: slot, time: '14:00', duration: 30 })))
    assert.deepEqual(results.map((item) => item.status).sort(), [201, 409, 409, 409, 409, 409])
  })
  it('rejects invalid input with 400 and creates nothing', async () => {
    const cases = [
      { date: '2027-02-30' }, { time: '25:00' }, { time: '9:00' }, { duration: 0 }, { duration: -30 }, { duration: 'long' },
      { source: 'kiosk' }, { name: '' }, { phone: 'abc' }, { birthDate: '2999-01-01' }, { birthDate: 'x' }, { reason: 'a'.repeat(161) },
      { patientId: 'p-1001', name: undefined, phone: undefined, birthDate: undefined },
    ]
    for (const overrides of cases) {
      const response = await book({ ...overrides, date: overrides.date ?? daysFromToday(30) })
      assert.equal(response.status, 400, JSON.stringify(overrides))
      assert.equal(response.body.code, 'invalid_input')
    }
    assert.equal((await call('GET', `/api/appointments?from=${daysFromToday(30)}&to=${daysFromToday(30)}`)).body.appointments.length, 0)
    assert.equal((await call('POST', '/api/appointments', undefined, { raw: '{oops', headers: { 'content-type': 'application/json' } })).status, 400)
    assert.equal((await call('POST', '/api/appointments', undefined, { raw: 'x', headers: { 'content-type': 'text/plain' } })).status, 415)
    assert.equal((await call('GET', '/api/appointments?from=2026-12-02&to=2026-12-01')).status, 400)
  })
  it('books an existing patient by id and 404s an unknown patient', async () => {
    const byId = await call('POST', '/api/appointments', { patientId: first.patientId, date, time: '11:00', duration: 45, reason: 'Review' })
    assert.equal(byId.status, 201)
    assert.equal(byId.body.appointment.patientId, first.patientId)
    assert.equal(byId.body.appointment.duration, 45)
    const missing = await call('POST', '/api/appointments', { patientId: '99999999-9999-4999-8999-999999999999', date, time: '13:00', duration: 30 })
    assert.equal(missing.status, 404)
    assert.equal(missing.body.code, 'patient_not_found')
  })
  it('matches an existing patient by normalized name and date of birth, never by phone alone', async () => {
    const someone = person()
    const one = await book({ ...someone, time: '15:00' })
    const same = await book({ ...someone, name: `  ${someone.name.toUpperCase()}  `, phone: '0999 000 0000', time: '15:30' })
    assert.equal(same.body.appointment.patientId, one.body.appointment.patientId)
    const otherName = await book({ ...someone, name: `${someone.name} Jr`, time: '16:00' })
    assert.notEqual(otherName.body.appointment.patientId, one.body.appointment.patientId)
    const otherBirthDate = await book({ ...someone, birthDate: '1971-07-07', time: '16:30' })
    assert.notEqual(otherBirthDate.body.appointment.patientId, one.body.appointment.patientId)
  })
  it('applies forward-only status changes and frees the slot when cancelled', async () => {
    assert.equal((await call('PATCH', `/api/appointments/${first.id}`, { status: 'confirmed' })).body.appointment.status, 'confirmed')
    assert.equal((await call('PATCH', `/api/appointments/${first.id}`, { status: 'cancelled' })).body.appointment.status, 'cancelled')
    const back = await call('PATCH', `/api/appointments/${first.id}`, { status: 'scheduled' })
    assert.equal(back.status, 409)
    assert.equal(back.body.code, 'invalid_transition')
    assert.equal((await call('PATCH', `/api/appointments/${first.id}`, { status: 'completed' })).status, 409)
    assert.equal((await book({ time: '09:00' })).status, 201)
    assert.equal((await call('PATCH', `/api/appointments/${first.id}`, { status: 'bogus' })).status, 400)
    assert.equal((await call('PATCH', `/api/appointments/${first.id}`, {})).status, 400)
    assert.equal((await call('PATCH', '/api/appointments/99999999-9999-4999-8999-999999999999', { status: 'confirmed' })).status, 404)
    assert.equal((await call('PATCH', '/api/appointments/not-a-uuid', { status: 'confirmed' })).status, 404)
  })

  describe('online booking', () => {
    // A day inside the 60-day online window that has no bookings yet, so a rerun on the same database stays independent.
    let openDay
    const online = (overrides = {}) => call('POST', '/api/appointments', { ...person(), date: openDay, time: '10:00', reason: 'Cough', source: 'online', ...overrides })
    before(async () => {
      const booked = new Set((await call('GET', `/api/appointments?from=${daysFromToday(5)}&to=${daysFromToday(55)}`)).body.appointments.map((item) => item.date))
      openDay = Array.from({ length: 51 }, (_, index) => daysFromToday(5 + index)).find((day) => !booked.has(day))
      assert.ok(openDay, 'no free day left in the online window; use a fresh database')
      await call('PUT', '/api/booking-days', { dates: [openDay] })
    })

    it('refuses a day the doctor has not opened', async () => {
      const closed = await online({ date: daysFromToday(59) })
      assert.equal(closed.status, 409)
      assert.equal(closed.body.code, 'booking_not_open')
    })
    it('books a 30 minute online appointment with the online source on an opened day', async () => {
      const response = await online()
      assert.equal(response.status, 201)
      assert.deepEqual({ source: response.body.appointment.source, duration: response.body.appointment.duration, reason: response.body.appointment.reason },
        { source: 'online', duration: 30, reason: 'Online booking · Cough' })
    })
    it('refuses a second booking for the same patient on that day, whoever booked it', async () => {
      const someone = person()
      assert.equal((await online({ ...someone, time: '11:00' })).status, 201)
      const again = await online({ ...someone, time: '12:00' })
      assert.equal(again.status, 409)
      assert.equal(again.body.code, 'already_booked_that_day')
      const staffFirst = person()
      assert.equal((await book({ ...staffFirst, date: openDay, time: '13:00' })).status, 201)
      assert.equal((await online({ ...staffFirst, time: '13:30' })).body.code, 'already_booked_that_day')
    })
    it('applies the same overlap rule as staff bookings', async () => {
      const clash = await online({ time: '10:00' })
      assert.equal(clash.status, 409)
      assert.equal(clash.body.code, 'slot_taken')
    })
    it('rejects off-list times, other durations, past dates, far-future dates and over-long reasons', async () => {
      await call('PUT', '/api/booking-days', { dates: [openDay, daysFromToday(-1), daysFromToday(61)] })
      for (const overrides of [{ time: '10:15' }, { time: '07:30' }, { duration: 45 }, { date: daysFromToday(-1) }, { date: daysFromToday(61) }, { reason: 'a'.repeat(161) }]) {
        const response = await online(overrides)
        assert.equal(response.status, 400, JSON.stringify(overrides))
        assert.equal(response.body.code, 'invalid_input')
      }
      await call('PUT', '/api/booking-days', { dates: [] })
    })
  })
})

describe('intake session', () => {
  let token
  const checkInBody = (overrides = {}) => ({ ...person(), ...overrides })

  it('has no public access without the current token', async () => {
    for (const wrong of ['0'.repeat(32), 'short', 'x'.repeat(200), 'abc%20def']) {
      const info = await call('GET', `/api/intake/${wrong}`)
      assert.equal(info.status, 404)
      assert.equal(info.body.code, 'invalid_token')
      const checkIn = await call('POST', `/api/intake/${wrong}/check-in`, checkInBody())
      assert.equal(checkIn.status, 404)
      assert.equal(checkIn.body.code, 'invalid_token')
    }
  })
  it('refuses actions before today has a session', async () => {
    const today = await call('GET', '/api/intake/today')
    if (today.body.session) return // an earlier run on this database already opened it
    const response = await call('POST', '/api/intake/today', { action: 'pause' })
    assert.equal(response.status, 404)
    assert.equal(response.body.code, 'no_session')
  })
  it('opens today with an unguessable token and a check-in link in the ?queue= format', async () => {
    const opened = await call('POST', '/api/intake/today', { action: 'open' })
    assert.equal(opened.status, 200)
    token = opened.body.session.token
    assert.match(token, /^[0-9a-f]{32,}$/)
    assert.deepEqual({ date: opened.body.session.date, isOpen: opened.body.session.isOpen, ended: opened.body.session.ended, status: opened.body.session.status },
      { date: today, isOpen: true, ended: false, status: 'open' })
    const expectedUrl = expectedPublicUrl ? `${new URL(expectedPublicUrl).origin}${new URL(expectedPublicUrl).pathname}?queue=${token}` : null
    assert.equal(opened.body.checkInUrl, expectedUrl)
    assert.deepEqual((await call('GET', '/api/intake/today')).body.session.token, token)
  })
  it('reopening keeps the same session and token', async () => {
    assert.equal((await call('POST', '/api/intake/today', { action: 'open' })).body.session.token, token)
  })
  it('tells the phone only whether check-in is allowed and the clinic date', async () => {
    const info = await call('GET', `/api/intake/${token}`)
    assert.equal(info.status, 200)
    assert.deepEqual(Object.keys(info.body).sort(), ['checkInAllowed', 'clinicDate', 'status'])
    assert.deepEqual(info.body, { checkInAllowed: true, status: 'open', clinicDate: today })
  })
  it('rotation invalidates the old token at once and keeps the queue', async () => {
    const queueBefore = (await call('GET', '/api/queue/today')).body.entries.length
    const rotated = await call('POST', '/api/intake/today', { action: 'rotate' })
    const fresh = rotated.body.session.token
    assert.notEqual(fresh, token)
    assert.ok(rotated.body.session.rotatedAt)
    const old = await call('POST', `/api/intake/${token}/check-in`, checkInBody())
    assert.equal(old.status, 404)
    assert.equal(old.body.code, 'invalid_token')
    assert.equal((await call('GET', `/api/intake/${token}`)).status, 404)
    assert.equal((await call('GET', `/api/intake/${fresh}`)).status, 200)
    assert.equal((await call('GET', '/api/queue/today')).body.entries.length, queueBefore)
    token = fresh
  })
  it('rejects check-in while paused, closed, ended or past the closing time, and resumes when reopened', async () => {
    const expectRefused = async (code) => {
      const info = await call('GET', `/api/intake/${token}`)
      assert.equal(info.body.checkInAllowed, false)
      const checkIn = await call('POST', `/api/intake/${token}/check-in`, checkInBody())
      assert.equal(checkIn.status, 409)
      assert.equal(checkIn.body.code, code)
      assert.equal(Object.keys(checkIn.body).includes('ticket'), false)
    }
    const queueBefore = (await call('GET', '/api/queue/today')).body.entries.length
    await call('POST', '/api/intake/today', { action: 'pause' })
    await expectRefused('intake_paused')
    await call('POST', '/api/intake/today', { action: 'open' })
    await call('POST', '/api/intake/today', { action: 'close' })
    await expectRefused('intake_closed')
    await call('POST', '/api/intake/today', { action: 'open' })
    await call('POST', '/api/intake/today', { action: 'end' })
    const ended = await call('GET', '/api/intake/today')
    assert.equal(ended.body.session.ended, true)
    await expectRefused('intake_closed')
    await call('POST', '/api/intake/today', { action: 'open' })
    // 00:00 has always passed, so intake counts as expired until the closing time is cleared.
    const expired = await call('POST', '/api/intake/today', { action: 'set-closing-time', closesAt: '00:00' })
    assert.equal(expired.body.session.closesAt, '00:00')
    assert.equal(expired.body.session.status, 'expired')
    await expectRefused('intake_expired')
    const cleared = await call('POST', '/api/intake/today', { action: 'set-closing-time', closesAt: '' })
    assert.equal(cleared.body.session.closesAt, undefined)
    assert.equal(cleared.body.session.status, 'open')
    assert.equal((await call('GET', '/api/queue/today')).body.entries.length, queueBefore)
    assert.equal((await call('POST', `/api/intake/${token}/check-in`, checkInBody())).status, 201)
  })
  it('rejects unknown actions and malformed closing times', async () => {
    for (const body of [{ action: 'explode' }, {}, { action: 'set-closing-time', closesAt: '25:61' }, { action: 'set-closing-time' }]) {
      const response = await call('POST', '/api/intake/today', body)
      assert.equal(response.status, 400, JSON.stringify(body))
      assert.equal(response.body.code, 'invalid_input')
    }
  })

  describe('check-in', () => {
    it('issues sequential, lane-prefixed ticket numbers and returns only the ticket', async () => {
      const first = await call('POST', `/api/intake/${token}/check-in`, checkInBody())
      const second = await call('POST', `/api/intake/${token}/check-in`, checkInBody())
      assert.equal(first.status, 201)
      assert.deepEqual(Object.keys(first.body), ['ticket'])
      assert.deepEqual(Object.keys(first.body.ticket).sort(), ['joinedAt', 'lane', 'number'])
      assert.match(first.body.ticket.number, /^R-\d{3}$/)
      assert.equal(first.body.ticket.lane, 'regular')
      assert.ok(!Number.isNaN(Date.parse(first.body.ticket.joinedAt)))
      assert.equal(number(second.body.ticket), number(first.body.ticket) + 1)
    })
    it('puts seniors and children in the priority lane, counted separately from the regular lane', async () => {
      const senior = await call('POST', `/api/intake/${token}/check-in`, checkInBody({ birthDate: '1950-01-01' }))
      const child = await call('POST', `/api/intake/${token}/check-in`, checkInBody({ birthDate: daysFromToday(-365 * 5) }))
      assert.equal(senior.body.ticket.lane, 'priority')
      assert.match(senior.body.ticket.number, /^P-\d{3}$/)
      assert.equal(number(child.body.ticket), number(senior.body.ticket) + 1)
    })
    it('does not leak other patients: neither the response nor the public info carries identities', async () => {
      const secret = checkInBody({ name: `Leak Check ${unique}`, reason: 'private reason' })
      await call('POST', `/api/intake/${token}/check-in`, secret)
      const response = await call('POST', `/api/intake/${token}/check-in`, checkInBody())
      const serialized = JSON.stringify(response.body) + JSON.stringify((await call('GET', `/api/intake/${token}`)).body)
      for (const fragment of [secret.name, secret.phone, 'private reason', 'patientId', 'birthDate', 'Synthetic']) assert.equal(serialized.includes(fragment), false, fragment)
    })
    it('returns the existing ticket for a repeated check-in with the same identity', async () => {
      const someone = checkInBody()
      const first = await call('POST', `/api/intake/${token}/check-in`, someone)
      const repeat = await call('POST', `/api/intake/${token}/check-in`, { ...someone, name: someone.name.toLowerCase(), phone: `+${someone.phone.slice(0, 4)}-${someone.phone.slice(4)}` })
      assert.equal(repeat.status, 200)
      assert.deepEqual(repeat.body, first.body)
    })
    it('links a check-in to an existing patient with the same name and date of birth', async () => {
      const someone = checkInBody()
      const booked = await call('POST', '/api/appointments', { ...someone, date: farDate(), time: '09:00', duration: 30 })
      await call('POST', `/api/intake/${token}/check-in`, { ...someone, phone: '09990009999' })
      const queue = (await call('GET', '/api/queue/today')).body.entries
      assert.equal(queue.find((entry) => entry.name === someone.name).patientId, booked.body.appointment.patientId)
    })
    it('rejects invalid input with 400 and issues no ticket', async () => {
      const before = (await call('GET', '/api/queue/today')).body.entries.length
      const cases = [
        { name: '' }, { name: '   ' }, { name: 7 }, { phone: '' }, { phone: 'call me' }, { birthDate: '2999-01-01' }, { birthDate: '1990-02-30' },
        { birthDate: undefined }, { sex: '' }, { sex: 'Robot' }, { allergyStatus: 'maybe' }, { allergyStatus: undefined },
        { allergyStatus: 'known', allergy: '  ' }, { reason: 'a'.repeat(161) }, { symptoms: 'a'.repeat(501) },
      ]
      for (const overrides of cases) {
        const response = await call('POST', `/api/intake/${token}/check-in`, checkInBody(overrides))
        assert.equal(response.status, 400, JSON.stringify(overrides))
        assert.equal(response.body.code, 'invalid_input')
      }
      assert.equal((await call('POST', `/api/intake/${token}/check-in`, undefined, { raw: '[]', headers: { 'content-type': 'application/json' } })).status, 400)
      assert.equal((await call('POST', `/api/intake/${token}/check-in`, undefined, { raw: JSON.stringify({ name: 'x'.repeat(70_000) }), headers: { 'content-type': 'application/json' } })).status, 413)
      assert.equal((await call('GET', '/api/queue/today')).body.entries.length, before)
    })
    it('stores what the patient reported, unchanged and unconfirmed', async () => {
      const details = checkInBody({ allergyStatus: 'known', allergy: 'Penicillin', reason: 'Fever', symptoms: 'Hot since last night' })
      await call('POST', `/api/intake/${token}/check-in`, details)
      const entry = (await call('GET', '/api/queue/today')).body.entries.find((item) => item.name === details.name)
      assert.deepEqual({ status: entry.status, stage: entry.stage, reportedAllergyStatus: entry.reportedAllergyStatus, reportedAllergy: entry.reportedAllergy, reportedReason: entry.reportedReason, reportedSymptoms: entry.reportedSymptoms, addedBy: entry.addedBy },
        { status: 'waiting', stage: 'ready', reportedAllergyStatus: 'known', reportedAllergy: 'Penicillin', reportedReason: 'Fever', reportedSymptoms: 'Hot since last night', addedBy: undefined })
    })
    it('gives ten simultaneous check-ins distinct, consecutive ticket numbers', async () => {
      const results = await Promise.all(Array.from({ length: 10 }, () => call('POST', `/api/intake/${token}/check-in`, checkInBody())))
      assert.deepEqual(results.map((item) => item.status), Array(10).fill(201))
      const numbers = results.map((item) => number(item.body.ticket)).sort((a, b) => a - b)
      assert.equal(new Set(numbers).size, 10)
      assert.deepEqual(numbers, Array.from({ length: 10 }, (_, index) => numbers[0] + index))
      const queueNumbers = (await call('GET', '/api/queue/today')).body.entries.map((entry) => entry.number)
      assert.equal(new Set(queueNumbers).size, queueNumbers.length)
    })
    it('issues one ticket when the same person checks in ten times at once', async () => {
      const someone = checkInBody()
      const results = await Promise.all(Array.from({ length: 10 }, () => call('POST', `/api/intake/${token}/check-in`, someone)))
      assert.equal(new Set(results.map((item) => item.body.ticket.number)).size, 1)
      assert.equal(results.filter((item) => item.status === 201).length, 1)
    })
  })
})

describe('queue', () => {
  let ticket
  const manual = (overrides = {}) => call('POST', '/api/queue/today', { ...person(), addedBy: 'Attendant', ...overrides })
  const patch = (id, body) => call('PATCH', `/api/queue/${id}`, body)

  it('lists today in arrival order with the frontend QueueEntry shape', async () => {
    const queue = await call('GET', '/api/queue/today')
    assert.equal(queue.status, 200)
    assert.equal(queue.body.date, today)
    assert.ok(queue.body.entries.length > 0)
    ticket = queue.body.entries.find((entry) => entry.lane === 'regular')
    assert.deepEqual(Object.keys(ticket).sort(), ['birthDate', 'id', 'joinedAt', 'lane', 'name', 'number', 'patientId', 'phone', 'reportedAllergy', 'reportedAllergyStatus', 'stage', 'status'])
    const joined = queue.body.entries.map((entry) => Date.parse(entry.joinedAt))
    assert.deepEqual(joined, [...joined].sort((a, b) => a - b))
  })
  it('lets staff add an urgent ticket, even while intake is paused, and records who added it', async () => {
    await call('POST', '/api/intake/today', { action: 'pause' })
    const urgent = await manual({ urgent: true, reason: 'Chest pain', addedBy: 'Doctor' })
    assert.equal(urgent.status, 201)
    assert.match(urgent.body.entry.number, /^U-\d{3}$/)
    assert.deepEqual({ lane: urgent.body.entry.lane, addedBy: urgent.body.entry.addedBy, status: urgent.body.entry.status, stage: urgent.body.entry.stage, reportedReason: urgent.body.entry.reportedReason, reportedAllergyStatus: urgent.body.entry.reportedAllergyStatus },
      { lane: 'urgent', addedBy: 'Doctor', status: 'waiting', stage: 'ready', reportedReason: 'Chest pain', reportedAllergyStatus: 'unknown' })
    const second = await manual({ urgent: true, reason: 'Bleeding' })
    assert.equal(number(second.body.entry), number(urgent.body.entry) + 1)
    await call('POST', '/api/intake/today', { action: 'open' })
  })
  it('lanes a non-urgent manual ticket by date of birth and refuses invalid manual entries', async () => {
    assert.equal((await manual({ birthDate: '1940-01-01' })).body.entry.lane, 'priority')
    assert.equal((await manual()).body.entry.lane, 'regular')
    const before = (await call('GET', '/api/queue/today')).body.entries.length
    for (const overrides of [{ urgent: true }, { addedBy: 'Patient' }, { addedBy: undefined }, { sex: '' }, { name: ' ' }, { birthDate: '2999-01-01' }, { urgent: 'yes', reason: 'x' }]) {
      const response = await manual(overrides)
      assert.equal(response.status, 400, JSON.stringify(overrides))
    }
    assert.equal((await call('GET', '/api/queue/today')).body.entries.length, before)
  })
  it('refuses a patient who already holds an open ticket, naming that ticket', async () => {
    const someone = person()
    const added = await manual(someone)
    const duplicate = await manual(someone)
    assert.equal(duplicate.status, 409)
    assert.equal(duplicate.body.code, 'already_queued')
    assert.equal(duplicate.body.number, added.body.entry.number)
  })
  it('calls a ticket, only one at a time, and releases it back to waiting', async () => {
    const [a, b] = [(await manual()).body.entry, (await manual()).body.entry]
    const called = await patch(a.id, { status: 'called' })
    assert.equal(called.status, 200)
    assert.equal(called.body.entry.status, 'called')
    const second = await patch(b.id, { status: 'called' })
    assert.equal(second.status, 409)
    assert.equal(second.body.code, 'another_ticket_active')
    assert.equal((await patch(a.id, { status: 'waiting' })).body.entry.status, 'waiting')
    assert.equal((await patch(b.id, { status: 'called' })).status, 200)
    assert.equal((await patch(b.id, { status: 'waiting' })).status, 200)
    ticket = a
  })
  it('gives patients a names-free summary: the number being served and how many are waiting', async () => {
    const next = (await manual()).body.entry
    await patch(next.id, { status: 'called' })
    const summary = await call('GET', '/api/queue/today/summary')
    assert.equal(summary.status, 200)
    assert.deepEqual(Object.keys(summary.body).sort(), ['date', 'serving', 'waiting'])
    const entries = (await call('GET', '/api/queue/today')).body.entries
    const consulting = entries.find((entry) => entry.stage === 'consulting')
    const waiting = entries.filter((entry) => entry.status === 'waiting' && ['ready', 'triage'].includes(entry.stage)).length
    assert.deepEqual(summary.body, { date: today, serving: consulting ? consulting.number : next.number, waiting })
    await patch(next.id, { status: 'waiting' })
  })
  it('moves a ticket through consultation and completes it with its encounter id', async () => {
    const consulting = await patch(ticket.id, { stage: 'consulting' })
    assert.equal(consulting.status, 200)
    assert.equal(consulting.body.entry.stage, 'consulting')
    const other = (await manual()).body.entry
    const blocked = await patch(other.id, { stage: 'consulting' })
    assert.equal(blocked.status, 409)
    assert.equal(blocked.body.code, 'another_ticket_active')
    const released = await patch(ticket.id, { stage: 'ready', status: 'waiting' })
    assert.deepEqual([released.body.entry.stage, released.body.entry.status], ['ready', 'waiting'])
    await patch(ticket.id, { stage: 'consulting' })
    const done = await patch(ticket.id, { status: 'completed', encounterId: 'e-demo-1' })
    assert.equal(done.status, 200)
    assert.deepEqual([done.body.entry.status, done.body.entry.stage, done.body.entry.encounterId], ['completed', 'complete', 'e-demo-1'])
    assert.equal((await patch(other.id, { stage: 'consulting' })).status, 200)
    assert.equal((await patch(other.id, { stage: 'complete' })).body.entry.status, 'completed')
  })
  it('rejects invalid transitions and leaves the ticket unchanged', async () => {
    const entry = (await manual()).body.entry
    await patch(entry.id, { status: 'completed' })
    for (const body of [{ status: 'waiting' }, { status: 'called' }, { stage: 'ready' }, { stage: 'consulting' }]) {
      const response = await patch(entry.id, body)
      assert.equal(response.status, 409, JSON.stringify(body))
      assert.equal(response.body.code, 'invalid_transition')
    }
    const fresh = (await manual()).body.entry
    assert.equal((await patch(fresh.id, { status: 'completed', stage: 'ready' })).status, 409)
    assert.equal((await patch(fresh.id, { status: 'waiting', stage: 'complete' })).status, 409)
    const stored = (await call('GET', '/api/queue/today')).body.entries.find((item) => item.id === fresh.id)
    assert.deepEqual([stored.status, stored.stage], ['waiting', 'ready'])
  })
  it('rejects malformed patches and unknown tickets', async () => {
    const entry = (await manual()).body.entry
    for (const body of [{}, { status: 'seen' }, { stage: 'done' }, { encounterId: '' }, { encounterId: 5 }, []]) {
      assert.equal((await patch(entry.id, body)).status, 400, JSON.stringify(body))
    }
    assert.equal((await patch('99999999-9999-4999-8999-999999999999', { status: 'called' })).status, 404)
    assert.equal((await patch('not-a-uuid', { status: 'called' })).status, 404)
  })
})

describe('offline chart sync', () => {
  const deviceA = `device-a-${unique}`
  const deviceB = `device-b-${unique}`
  let chartCounter = 0
  const chartId = () => `it-${unique}-${++chartCounter}`
  const chart = (id, overrides = {}) => ({ id, name: `Synthetic chart ${unique}`, records: [], prescriptions: [], notes: '', ...overrides })
  const push = (id, { device = deviceA, baseVersion = 0, changeId = crypto.randomUUID(), body = chart(id) } = {}) =>
    call('PUT', `/api/charts/${id}`, { changeId, deviceId: device, baseVersion, chart: body })
  // Every chart written after `since`, following the cursor until the last page.
  async function pullAll(since) {
    const charts = []
    let cursor = since
    for (;;) {
      const page = await call('GET', `/api/charts?since=${cursor}&limit=200`)
      assert.equal(page.status, 200)
      charts.push(...page.body.charts)
      cursor = page.body.cursor
      if (!page.body.more) return { charts, cursor }
    }
  }
  const startCursor = async () => (await pullAll(0)).cursor

  it('stores a new chart as version 1 and returns it to other devices after their cursor', async () => {
    const since = await startCursor()
    const id = chartId()
    const created = await push(id, { body: chart(id, { notes: 'Written offline' }) })
    assert.deepEqual([created.status, created.body], [200, { outcome: 'applied', version: 1 }])
    const { charts, cursor } = await pullAll(since)
    const pulled = charts.find((item) => item.id === id)
    assert.equal(pulled.version, 1)
    assert.equal(pulled.chart.notes, 'Written offline')
    assert.ok(cursor > since)
    // Nothing new after the returned cursor.
    assert.equal((await pullAll(cursor)).charts.some((item) => item.id === id), false)
  })

  it('applies an edit on the current version as the next version, and the pull shows only the newest', async () => {
    const id = chartId()
    await push(id)
    const since = await startCursor()
    const edited = await push(id, { baseVersion: 1, body: chart(id, { notes: 'Second visit' }) })
    assert.deepEqual(edited.body, { outcome: 'applied', version: 2 })
    const pulled = (await pullAll(since)).charts.filter((item) => item.id === id)
    assert.equal(pulled.length, 1)
    assert.deepEqual([pulled[0].version, pulled[0].chart.notes], [2, 'Second visit'])
  })

  it('answers a retried upload with its original outcome and never stores it twice', async () => {
    const id = chartId()
    const changeId = crypto.randomUUID()
    const first = await push(id, { changeId })
    const retry = await push(id, { changeId })
    assert.deepEqual([first.body, retry.body], [{ outcome: 'applied', version: 1 }, { outcome: 'applied', version: 1 }])
    const next = await push(id, { baseVersion: 1 })
    assert.equal(next.body.version, 2)
  })

  it('applies a device’s upload based on its own earlier version when the reply to that upload was lost', async () => {
    const id = chartId()
    await push(id)
    // The device sent version 2 but never saw the reply, so it still believes the chart is at version 1.
    await push(id, { baseVersion: 1, body: chart(id, { notes: 'Lost reply' }) })
    const again = await push(id, { baseVersion: 1, body: chart(id, { notes: 'Lost reply, then more' }) })
    assert.deepEqual(again.body, { outcome: 'applied', version: 3 })
  })

  it('refuses an upload that did not see another device’s newer version, keeps both, and lets the device continue from the newer one', async () => {
    const id = chartId()
    await push(id, { device: deviceA, body: chart(id, { notes: 'Original' }) })
    await push(id, { device: deviceB, baseVersion: 1, body: chart(id, { notes: 'Edited on the tablet' }) })
    const stale = await push(id, { device: deviceA, baseVersion: 1, body: chart(id, { notes: 'Edited offline on the laptop' }) })
    assert.equal(stale.status, 409)
    assert.equal(stale.body.code, 'chart_conflict')
    assert.equal(stale.body.serverVersion, 2)
    assert.equal(stale.body.serverChart.notes, 'Edited on the tablet')
    // The cloud version is unchanged by the refused upload.
    const since = (await pullAll(0)).charts.find((item) => item.id === id)
    assert.deepEqual([since.version, since.chart.notes], [2, 'Edited on the tablet'])
    // Keeping the laptop's copy: upload it again on top of the version the conflict reported.
    const kept = await push(id, { device: deviceA, baseVersion: 2, body: chart(id, { notes: 'Edited offline on the laptop' }) })
    assert.deepEqual(kept.body, { outcome: 'applied', version: 3 })
  })

  it('answers a retried conflicting upload with the conflict again and the current cloud chart', async () => {
    const id = chartId()
    await push(id, { device: deviceA })
    await push(id, { device: deviceB, baseVersion: 1 })
    const changeId = crypto.randomUUID()
    const first = await push(id, { device: deviceA, baseVersion: 1, changeId })
    const retry = await push(id, { device: deviceA, baseVersion: 1, changeId })
    assert.deepEqual([first.status, retry.status], [409, 409])
    assert.equal(retry.body.serverVersion, 2)
  })

  it('treats a second device creating a chart id that already exists as a conflict, not an overwrite', async () => {
    const id = chartId()
    await push(id, { device: deviceA, body: chart(id, { notes: 'First device' }) })
    const second = await push(id, { device: deviceB, baseVersion: 0, body: chart(id, { notes: 'Second device' }) })
    assert.equal(second.status, 409)
    assert.equal(second.body.serverChart.notes, 'First device')
  })

  it('gives distinct, consecutive versions to simultaneous uploads from one device', async () => {
    const id = chartId()
    await push(id)
    const results = await Promise.all(Array.from({ length: 5 }, (_, index) => push(id, { baseVersion: 1, body: chart(id, { notes: `Edit ${index}` }) })))
    assert.deepEqual(results.map((result) => result.status), [200, 200, 200, 200, 200])
    assert.deepEqual(results.map((result) => result.body.version).sort(), [2, 3, 4, 5, 6])
  })

  it('pages through charts with a cursor without skipping or repeating any', async () => {
    const since = await startCursor()
    const ids = [chartId(), chartId(), chartId()]
    for (const id of ids) await push(id)
    const first = await call('GET', `/api/charts?since=${since}&limit=2`)
    assert.deepEqual([first.body.charts.length, first.body.more], [2, true])
    const second = await call('GET', `/api/charts?since=${first.body.cursor}&limit=2`)
    const seen = [...first.body.charts, ...second.body.charts].map((item) => item.id).filter((id) => ids.includes(id))
    assert.deepEqual(seen, ids)
  })

  it('rejects invalid uploads with 400 and stores nothing', async () => {
    const id = chartId()
    assert.equal((await call('PUT', `/api/charts/${id}`, { changeId: 'nope', deviceId: deviceA, baseVersion: 0, chart: chart(id) })).body.field, 'changeId')
    assert.equal((await call('PUT', `/api/charts/${id}`, { changeId: crypto.randomUUID(), deviceId: 'x', baseVersion: 0, chart: chart(id) })).body.field, 'deviceId')
    assert.equal((await call('PUT', `/api/charts/${id}`, { changeId: crypto.randomUUID(), deviceId: deviceA, baseVersion: -1, chart: chart(id) })).body.field, 'baseVersion')
    assert.equal((await push(id, { body: chart('someone-else') })).body.field, 'chart')
    assert.equal((await call('PUT', '/api/charts/bad%20id', { changeId: crypto.randomUUID(), deviceId: deviceA, baseVersion: 0, chart: chart('bad id') })).body.field, 'id')
    assert.equal((await call('GET', '/api/charts?since=-4')).status, 400)
    assert.equal((await pullAll(0)).charts.some((item) => item.id === id), false)
  })

  it('refuses a change id reused for another chart', async () => {
    const changeId = crypto.randomUUID()
    await push(chartId(), { changeId })
    const reused = await push(chartId(), { changeId })
    assert.deepEqual([reused.status, reused.body.code], [409, 'change_id_reused'])
  })

  it('accepts a chart larger than the usual 64 KiB body limit, such as handwriting, and refuses one over 2 MiB', async () => {
    const id = chartId()
    const large = await push(id, { body: chart(id, { notes: 'x'.repeat(200_000) }) })
    assert.deepEqual(large.body, { outcome: 'applied', version: 1 })
    const huge = await push(id, { baseVersion: 1, body: chart(id, { notes: 'x'.repeat(2_200_000) }) })
    assert.equal(huge.status, 413)
  })
})
