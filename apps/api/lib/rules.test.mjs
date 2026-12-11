import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ApiError, addDaysToKey, ageFromBirthDate, appointmentStartTimes, appointmentTransitionAllowed, buildCheckInUrl, clinicNow,
  intakeStatus, isDateKey, laneForAge, nextQueueState, normalizeName, onlineBookingError, parseBooking, parseBookingDays,
  parseCheckIn, parseDateRange, parseIntakeAction, parseManualEntry, parsePatientLookup, parseQueuePatch, phoneDigits, queueSummary,
  ticketNumber, parseChartPush, parseChartsQuery, chartPushOutcome, CHART_PAGE_DEFAULT, CHART_PAGE_MAX,
} from './rules.mjs'

const today = '2026-12-08'
const validCheckIn = { name: 'Ana Cruz', phone: '0917 000 0001', birthDate: '1990-05-01', sex: 'Female', allergyStatus: 'none' }
const rejects = (action, field) => assert.throws(action, (error) => error instanceof ApiError && error.status === 400 && (!field || error.extra.field === field))

describe('dates and clinic time', () => {
  it('validates calendar dates, including leap days and impossible days', () => {
    assert.equal(isDateKey('2028-02-29'), true)
    for (const bad of ['2027-02-29', '2026-13-01', '2026-1-1', '', null, 20260101]) assert.equal(isDateKey(bad), false)
  })
  it('adds days across month and year boundaries', () => {
    assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01')
    assert.equal(addDaysToKey('2026-03-01', -1), '2026-02-28')
  })
  it('computes the clinic date and minutes in the configured timezone, not the server timezone', () => {
    const instant = new Date('2026-12-08T17:30:00Z')
    assert.deepEqual(clinicNow('Asia/Manila', instant), { date: '2026-12-09', minutes: 90 })
    assert.deepEqual(clinicNow('UTC', instant), { date: '2026-12-08', minutes: 17 * 60 + 30 })
  })
  it('computes age at the clinic date and refuses future or invalid birth dates', () => {
    assert.equal(ageFromBirthDate('1966-12-08', today), 60)
    assert.equal(ageFromBirthDate('1966-12-09', today), 59)
    assert.equal(ageFromBirthDate('2026-12-09', today), null)
    assert.equal(ageFromBirthDate('nope', today), null)
  })
})

describe('lanes and ticket numbers', () => {
  it('puts seniors (60+) and pediatric patients (under 18) in the priority lane, adults in regular', () => {
    assert.equal(laneForAge(60), 'priority')
    assert.equal(laneForAge(59), 'regular')
    assert.equal(laneForAge(18), 'regular')
    assert.equal(laneForAge(17), 'priority')
    assert.equal(laneForAge(0), 'priority')
    assert.equal(laneForAge(null), 'regular')
  })
  it('zero-pads ticket numbers with a lane prefix', () => {
    assert.equal(ticketNumber('urgent', 1), 'U-001')
    assert.equal(ticketNumber('priority', 12), 'P-012')
    assert.equal(ticketNumber('regular', 1000), 'R-1000')
  })
})

describe('identity normalization', () => {
  it('ignores case, outer and repeated whitespace in names, and phone formatting', () => {
    assert.equal(normalizeName('  Ana   CRUZ '), normalizeName('ana cruz'))
    assert.notEqual(normalizeName('Ana Cruz'), normalizeName('Ana Cruzz'))
    assert.equal(phoneDigits('+63 (917) 000-0001'), '639170000001')
  })
})

describe('check-in validation', () => {
  it('accepts a complete check-in and trims text', () => {
    const parsed = parseCheckIn({ ...validCheckIn, name: '  Ana Cruz ', reason: ' cough ', symptoms: '' }, today)
    assert.equal(parsed.name, 'Ana Cruz')
    assert.equal(parsed.reason, 'cough')
    assert.equal(parsed.symptoms, null)
    assert.equal(parsed.allergy, '')
  })
  it('rejects each missing or invalid required field', () => {
    rejects(() => parseCheckIn(null, today))
    rejects(() => parseCheckIn({ ...validCheckIn, name: '   ' }, today), 'name')
    rejects(() => parseCheckIn({ ...validCheckIn, name: 42 }, today), 'name')
    rejects(() => parseCheckIn({ ...validCheckIn, phone: 'none' }, today), 'phone')
    rejects(() => parseCheckIn({ ...validCheckIn, phone: '' }, today), 'phone')
    rejects(() => parseCheckIn({ ...validCheckIn, birthDate: '2026-12-09' }, today), 'birthDate')
    rejects(() => parseCheckIn({ ...validCheckIn, birthDate: '1990-02-30' }, today), 'birthDate')
    rejects(() => parseCheckIn({ ...validCheckIn, sex: '' }, today), 'sex')
    rejects(() => parseCheckIn({ ...validCheckIn, sex: 'Robot' }, today), 'sex')
    rejects(() => parseCheckIn({ ...validCheckIn, allergyStatus: undefined }, today), 'allergyStatus')
    rejects(() => parseCheckIn({ ...validCheckIn, allergyStatus: 'maybe' }, today), 'allergyStatus')
  })
  it('requires details for a known allergy and drops details otherwise', () => {
    rejects(() => parseCheckIn({ ...validCheckIn, allergyStatus: 'known', allergy: ' ' }, today), 'allergy')
    assert.equal(parseCheckIn({ ...validCheckIn, allergyStatus: 'known', allergy: ' Penicillin ' }, today).allergy, 'Penicillin')
    assert.equal(parseCheckIn({ ...validCheckIn, allergyStatus: 'none', allergy: 'ignored' }, today).allergy, '')
  })
  it('enforces the reason and symptom length limits at their boundaries', () => {
    assert.equal(parseCheckIn({ ...validCheckIn, reason: 'a'.repeat(160) }, today).reason.length, 160)
    rejects(() => parseCheckIn({ ...validCheckIn, reason: 'a'.repeat(161) }, today), 'reason')
    assert.equal(parseCheckIn({ ...validCheckIn, symptoms: 'a'.repeat(500) }, today).symptoms.length, 500)
    rejects(() => parseCheckIn({ ...validCheckIn, symptoms: 'a'.repeat(501) }, today), 'symptoms')
  })
})

describe('manual queue entry validation', () => {
  const entry = { name: 'Ben Reyes', birthDate: '1990-01-01', sex: 'Male', addedBy: 'Attendant' }
  it('chooses the lane from the date of birth unless staff flag the patient urgent', () => {
    assert.equal(parseManualEntry(entry, today).lane, 'regular')
    assert.equal(parseManualEntry({ ...entry, birthDate: '1950-01-01' }, today).lane, 'priority')
    assert.equal(parseManualEntry({ ...entry, urgent: true, reason: 'Chest pain' }, today).lane, 'urgent')
  })
  it('requires a reason for urgent tickets and a known actor, but not a phone', () => {
    rejects(() => parseManualEntry({ ...entry, urgent: true }, today), 'reason')
    rejects(() => parseManualEntry({ ...entry, addedBy: 'Patient' }, today), 'addedBy')
    rejects(() => parseManualEntry({ ...entry, urgent: 'yes' }, today), 'urgent')
    rejects(() => parseManualEntry({ ...entry, sex: '' }, today), 'sex')
    assert.equal(parseManualEntry(entry, today).phone, '')
  })
})

describe('intake', () => {
  it('derives the status like the browser: ended/closed first, then expiry, then paused/open', () => {
    const open = { status: 'open', ended: false }
    assert.equal(intakeStatus(open, 600), 'open')
    assert.equal(intakeStatus({ status: 'paused', ended: false }, 600), 'paused')
    assert.equal(intakeStatus({ status: 'closed', ended: false }, 600), 'closed')
    assert.equal(intakeStatus({ status: 'closed', ended: true }, 600), 'closed')
    assert.equal(intakeStatus({ ...open, closesAt: '10:00' }, 599), 'open')
    assert.equal(intakeStatus({ ...open, closesAt: '10:00' }, 600), 'expired')
    assert.equal(intakeStatus({ status: 'paused', ended: false, closesAt: '10:00' }, 700), 'expired')
    assert.equal(intakeStatus({ status: 'closed', ended: true, closesAt: '10:00' }, 700), 'closed')
  })
  it('validates actions and closing times', () => {
    for (const action of ['open', 'pause', 'close', 'rotate', 'end']) assert.equal(parseIntakeAction({ action }).action, action)
    rejects(() => parseIntakeAction({ action: 'explode' }), 'action')
    rejects(() => parseIntakeAction(undefined))
    assert.equal(parseIntakeAction({ action: 'set-closing-time', closesAt: '17:30' }).closesAt, '17:30')
    assert.equal(parseIntakeAction({ action: 'set-closing-time', closesAt: '' }).closesAt, null)
    assert.equal(parseIntakeAction({ action: 'open' }).closesAt, undefined)
    rejects(() => parseIntakeAction({ action: 'set-closing-time', closesAt: '24:00' }), 'closesAt')
    rejects(() => parseIntakeAction({ action: 'set-closing-time', closesAt: '9:00' }), 'closesAt')
    rejects(() => parseIntakeAction({ action: 'set-closing-time' }), 'closesAt')
  })
  it('builds the QR link in the ?queue=<token> format and falls back to null', () => {
    assert.equal(buildCheckInUrl('http://192.168.1.20:5173', 'abc'), 'http://192.168.1.20:5173/?queue=abc')
    assert.equal(buildCheckInUrl('http://192.168.1.20:5173/app?x=1#h', 'abc'), 'http://192.168.1.20:5173/app?queue=abc')
    assert.equal(buildCheckInUrl('', 'abc'), null)
    assert.equal(buildCheckInUrl(null, 'abc'), null)
    assert.equal(buildCheckInUrl('not a url', 'abc'), null)
    assert.equal(buildCheckInUrl('javascript:alert(1)', 'abc'), null)
  })
})

describe('booking validation', () => {
  const base = { date: '2027-01-20', time: '09:00', duration: 30, name: 'Cy Lim', phone: '09170000000', birthDate: '1980-01-01' }
  it('accepts patient details or a patient id and defaults to a staff booking', () => {
    const byDetails = parseBooking(base)
    assert.equal(byDetails.source, 'staff')
    assert.equal(byDetails.patient.sex, 'Unknown')
    const byId = parseBooking({ date: base.date, time: base.time, duration: 45, patientId: '11111111-1111-4111-8111-111111111111' })
    assert.equal(byId.patient, null)
  })
  it('rejects bad dates, times, durations, sources and patient ids', () => {
    rejects(() => parseBooking({ ...base, date: '2027-02-30' }), 'date')
    rejects(() => parseBooking({ ...base, time: '9:00' }), 'time')
    rejects(() => parseBooking({ ...base, time: '24:00' }), 'time')
    rejects(() => parseBooking({ ...base, duration: 0 }), 'duration')
    rejects(() => parseBooking({ ...base, duration: 481 }), 'duration')
    rejects(() => parseBooking({ ...base, duration: 30.5 }), 'duration')
    rejects(() => parseBooking({ ...base, duration: undefined }), 'duration')
    rejects(() => parseBooking({ ...base, source: 'kiosk' }), 'source')
    rejects(() => parseBooking({ date: base.date, time: base.time, duration: 30, patientId: 'p-1001' }), 'patientId')
    rejects(() => parseBooking({ ...base, name: '' }), 'name')
    rejects(() => parseBooking({ ...base, phone: 'abc' }), 'phone')
    rejects(() => parseBooking({ ...base, reason: 'a'.repeat(161) }), 'reason')
  })
  it('uses the 30 minute visit for online bookings when no duration is given', () => {
    assert.equal(parseBooking({ ...base, duration: undefined, source: 'online' }).duration, 30)
  })
  it('offers half-hour start times from 08:00 to 17:30', () => {
    const times = appointmentStartTimes()
    assert.equal(times.length, 20)
    assert.deepEqual([times[0], times.at(-1)], ['08:00', '17:30'])
  })
  const state = { today, nowMinutes: 10 * 60, acceptingDates: ['2026-12-08', '2026-12-20', '2027-02-06', '2027-02-07'] }
  const online = { date: '2026-12-20', time: '09:00', duration: 30, reason: '' }
  it('applies the online window, opened-days, slot-list and passed-time rules', () => {
    assert.equal(onlineBookingError(online, state), null)
    assert.match(onlineBookingError({ ...online, date: '2026-12-07' }, state), /today or a later/)
    assert.equal(onlineBookingError({ ...online, date: '2027-02-06' }, state), null)
    assert.match(onlineBookingError({ ...online, date: '2027-02-07' }, state), /60 days/)
    assert.match(onlineBookingError({ ...online, date: '2026-12-21' }, state), /not open/)
    assert.match(onlineBookingError({ ...online, time: '09:15' }, state), /from the list/)
    assert.match(onlineBookingError({ ...online, duration: 45 }, state), /30 minutes/)
    assert.match(onlineBookingError({ ...online, date: today, time: '10:00' }, state), /already passed/)
    assert.equal(onlineBookingError({ ...online, date: today, time: '10:30' }, state), null)
  })
  it('only allows forward appointment status changes', () => {
    assert.equal(appointmentTransitionAllowed('scheduled', 'confirmed'), true)
    assert.equal(appointmentTransitionAllowed('confirmed', 'checked_in'), true)
    assert.equal(appointmentTransitionAllowed('checked_in', 'no_show'), false)
    for (const terminal of ['completed', 'cancelled', 'no_show']) assert.equal(appointmentTransitionAllowed(terminal, 'scheduled'), false)
    assert.equal(appointmentTransitionAllowed('scheduled', 'scheduled'), false)
  })
})

describe('booking days and date ranges', () => {
  it('sorts and de-duplicates dates, and rejects invalid lists', () => {
    assert.deepEqual(parseBookingDays({ dates: ['2026-12-10', '2026-12-09', '2026-12-10'] }), ['2026-12-09', '2026-12-10'])
    assert.deepEqual(parseBookingDays({ dates: [] }), [])
    rejects(() => parseBookingDays({ dates: ['2026-12-32'] }), 'dates')
    rejects(() => parseBookingDays({ dates: 'x' }), 'dates')
    rejects(() => parseBookingDays({ dates: Array.from({ length: 401 }, (_, i) => addDaysToKey('2026-01-01', i)) }), 'dates')
  })
  it('defaults the range to a month from today and caps it at 366 days', () => {
    assert.deepEqual(parseDateRange(new URLSearchParams(), today), { from: today, to: '2027-01-08' })
    assert.deepEqual(parseDateRange(new URLSearchParams('from=2026-12-01&to=2026-12-01'), today), { from: '2026-12-01', to: '2026-12-01' })
    rejects(() => parseDateRange(new URLSearchParams('from=2026-12-02&to=2026-12-01'), today))
    rejects(() => parseDateRange(new URLSearchParams('from=2026-12-01&to=2028-12-01'), today))
    rejects(() => parseDateRange(new URLSearchParams('from=bad'), today))
  })
})

describe('queue transitions', () => {
  const ready = { status: 'waiting', stage: 'ready' }
  it('derives the paired field so status completed and stage complete travel together', () => {
    assert.deepEqual(nextQueueState(ready, { status: 'completed' }), { status: 'completed', stage: 'complete' })
    assert.deepEqual(nextQueueState(ready, { stage: 'complete' }), { status: 'completed', stage: 'complete' })
    assert.deepEqual(nextQueueState({ status: 'called', stage: 'consulting' }, { status: 'completed', stage: 'complete' }), { status: 'completed', stage: 'complete' })
  })
  it('supports call, release and consultation moves used by the UI', () => {
    assert.deepEqual(nextQueueState(ready, { status: 'called' }), { status: 'called', stage: 'ready' })
    assert.deepEqual(nextQueueState({ status: 'called', stage: 'ready' }, { status: 'waiting' }), { status: 'waiting', stage: 'ready' })
    assert.deepEqual(nextQueueState(ready, { stage: 'consulting' }), { status: 'waiting', stage: 'consulting' })
    assert.deepEqual(nextQueueState({ status: 'called', stage: 'consulting' }, { status: 'waiting', stage: 'ready' }), { status: 'waiting', stage: 'ready' })
    assert.deepEqual(nextQueueState({ status: 'waiting', stage: 'triage' }, { stage: 'ready' }), { status: 'waiting', stage: 'ready' })
  })
  it('rejects completed tickets changing again and mismatched status and stage', () => {
    const done = { status: 'completed', stage: 'complete' }
    for (const patch of [{ status: 'waiting' }, { stage: 'ready' }, { status: 'completed' }]) {
      assert.throws(() => nextQueueState(done, patch), (error) => error.status === 409 && error.code === 'invalid_transition')
    }
    assert.throws(() => nextQueueState(ready, { status: 'completed', stage: 'ready' }), (error) => error.code === 'invalid_transition')
    assert.throws(() => nextQueueState(ready, { status: 'waiting', stage: 'complete' }), (error) => error.code === 'invalid_transition')
    assert.throws(() => nextQueueState({ status: 'waiting', stage: 'consulting' }, { stage: 'triage' }), (error) => error.code === 'invalid_transition')
  })
  it('validates patches', () => {
    assert.deepEqual(parseQueuePatch({ stage: 'consulting', encounterId: ' e-1 ' }), { stage: 'consulting', encounterId: 'e-1' })
    rejects(() => parseQueuePatch({}))
    rejects(() => parseQueuePatch({ status: 'seen' }), 'status')
    rejects(() => parseQueuePatch({ stage: 'done' }), 'stage')
    rejects(() => parseQueuePatch({ encounterId: '' }), 'encounterId')
    rejects(() => parseQueuePatch([]))
  })
})

describe('patient-facing views without names', () => {
  it('summarizes the queue as the number being served and the waiting count', () => {
    const rows = [
      { number: 'R-001', status: 'completed', stage: 'complete' },
      { number: 'R-002', status: 'called', stage: 'ready' },
      { number: 'P-001', status: 'waiting', stage: 'consulting' },
      { number: 'R-003', status: 'waiting', stage: 'ready' },
      { number: 'R-004', status: 'waiting', stage: 'triage' },
    ]
    // Consultation wins over a called ticket; only waiting tickets ready for the doctor are counted.
    assert.deepEqual(queueSummary(rows), { serving: 'P-001', waiting: 2 })
    assert.deepEqual(queueSummary(rows.filter((row) => row.stage !== 'consulting')), { serving: 'R-002', waiting: 2 })
    assert.deepEqual(queueSummary([]), { serving: null, waiting: 0 })
  })
  it('requires name, a phone with a digit and a valid date of birth to look up own bookings', () => {
    assert.deepEqual(parsePatientLookup({ name: ' Sofia Reyes ', phone: '0917 555 0101', birthDate: '1988-04-12' }),
      { name: 'Sofia Reyes', phone: '0917 555 0101', birthDate: '1988-04-12' })
    rejects(() => parsePatientLookup({ phone: '0917', birthDate: '1988-04-12' }), 'name')
    rejects(() => parsePatientLookup({ name: 'Sofia', phone: 'none', birthDate: '1988-04-12' }), 'phone')
    rejects(() => parsePatientLookup({ name: 'Sofia', phone: '0917', birthDate: '1988-02-30' }), 'birthDate')
    rejects(() => parsePatientLookup(null))
  })
})

describe('offline chart sync', () => {
  const chart = (overrides = {}) => ({ id: 'p-1001', name: 'Synthetic Chart', records: [], prescriptions: [], ...overrides })
  const push = (overrides = {}) => ({
    changeId: '6f1c2b8e-4a5d-4c3b-9e2f-1a2b3c4d5e6f', deviceId: 'device-abc12345', baseVersion: 0, chart: chart(), ...overrides,
  })

  it('accepts a whole chart upload and normalizes the change id', () => {
    const parsed = parseChartPush('p-1001', push({ changeId: '6F1C2B8E-4A5D-4C3B-9E2F-1A2B3C4D5E6F', baseVersion: 3 }))
    assert.deepEqual(parsed, {
      id: 'p-1001', changeId: '6f1c2b8e-4a5d-4c3b-9e2f-1a2b3c4d5e6f', deviceId: 'device-abc12345', baseVersion: 3, chart: chart(),
    })
  })
  it('keeps chart fields the server does not inspect, such as handwriting and documents', () => {
    const full = chart({ notesInk: { strokes: [] }, documents: [{ id: 'd1', text: 'x' }] })
    assert.deepEqual(parseChartPush('p-1001', push({ chart: full })).chart, full)
  })
  it('rejects chart ids outside the safe pattern, at both length boundaries', () => {
    rejects(() => parseChartPush('', push()), 'id')
    rejects(() => parseChartPush('a'.repeat(65), push({ chart: chart({ id: 'a'.repeat(65) }) })), 'id')
    rejects(() => parseChartPush('p 1001', push({ chart: chart({ id: 'p 1001' }) })), 'id')
    rejects(() => parseChartPush('../x', push({ chart: chart({ id: '../x' }) })), 'id')
    assert.equal(parseChartPush('a'.repeat(64), push({ chart: chart({ id: 'a'.repeat(64) }) })).id, 'a'.repeat(64))
  })
  it('requires a UUID change id and a safe device label of 8 to 64 characters', () => {
    rejects(() => parseChartPush('p-1001', push({ changeId: 'not-a-uuid' })), 'changeId')
    rejects(() => parseChartPush('p-1001', push({ changeId: undefined })), 'changeId')
    rejects(() => parseChartPush('p-1001', push({ deviceId: 'short12' })), 'deviceId')
    rejects(() => parseChartPush('p-1001', push({ deviceId: 'd'.repeat(65) })), 'deviceId')
    rejects(() => parseChartPush('p-1001', push({ deviceId: 'device with spaces' })), 'deviceId')
    assert.equal(parseChartPush('p-1001', push({ deviceId: 'd'.repeat(8) })).deviceId, 'd'.repeat(8))
  })
  it('requires a whole, non-negative base version', () => {
    for (const bad of [-1, 1.5, '1', null, undefined, 2 ** 31]) rejects(() => parseChartPush('p-1001', push({ baseVersion: bad })), 'baseVersion')
    assert.equal(parseChartPush('p-1001', push({ baseVersion: 0 })).baseVersion, 0)
  })
  it('rejects a chart that is missing, belongs to another id, has no name, or lacks its lists', () => {
    rejects(() => parseChartPush('p-1001', push({ chart: undefined })), 'chart')
    rejects(() => parseChartPush('p-1001', push({ chart: [] })), 'chart')
    rejects(() => parseChartPush('p-1001', push({ chart: chart({ id: 'p-1002' }) })), 'chart')
    rejects(() => parseChartPush('p-1001', push({ chart: chart({ name: '   ' }) })), 'chart')
    rejects(() => parseChartPush('p-1001', push({ chart: chart({ records: undefined }) })), 'chart')
    rejects(() => parseChartPush('p-1001', push({ chart: chart({ prescriptions: {} }) })), 'chart')
    rejects(() => parseChartPush('p-1001', 'text'))
  })
  it('reads the pull cursor and page size with defaults and limits', () => {
    assert.deepEqual(parseChartsQuery(new URLSearchParams()), { since: 0, limit: CHART_PAGE_DEFAULT })
    assert.deepEqual(parseChartsQuery(new URLSearchParams(`since=42&limit=${CHART_PAGE_MAX}`)), { since: 42, limit: CHART_PAGE_MAX })
    for (const bad of ['since=-1', 'since=abc', 'since=1.5', 'limit=0', `limit=${CHART_PAGE_MAX + 1}`, 'limit=x']) {
      rejects(() => parseChartsQuery(new URLSearchParams(bad)))
    }
  })
  it('applies a new chart, an upload on the current version, and a retry of the same device’s own earlier upload', () => {
    assert.equal(chartPushOutcome({ current: 0, baseVersion: 0, otherDeviceWroteSince: false }), 'applied')
    // The cloud lost the chart (fresh database) while the device still remembers a version: nothing to conflict with.
    assert.equal(chartPushOutcome({ current: 0, baseVersion: 4, otherDeviceWroteSince: false }), 'applied')
    assert.equal(chartPushOutcome({ current: 3, baseVersion: 3, otherDeviceWroteSince: false }), 'applied')
    assert.equal(chartPushOutcome({ current: 3, baseVersion: 2, otherDeviceWroteSince: false }), 'applied')
  })
  it('refuses as a conflict an upload made without seeing another device’s newer version, or one ahead of the cloud', () => {
    assert.equal(chartPushOutcome({ current: 3, baseVersion: 2, otherDeviceWroteSince: true }), 'conflict')
    assert.equal(chartPushOutcome({ current: 1, baseVersion: 0, otherDeviceWroteSince: true }), 'conflict')
    assert.equal(chartPushOutcome({ current: 2, baseVersion: 5, otherDeviceWroteSince: false }), 'conflict')
  })
})
