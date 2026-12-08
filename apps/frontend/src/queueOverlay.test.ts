import { describe, expect, it } from 'vitest'
import type { ServerTicket } from './api'
import { mergeQueueEntries, parseQueueOverlay, updateOverlay } from './queueOverlay'

const ticket = (overrides: Partial<ServerTicket> = {}): ServerTicket => ({
  id: 't-1', number: 'R-001', name: 'Ana Cruz', joinedAt: '2026-12-08T02:35:34.295Z', status: 'waiting', stage: 'ready', lane: 'regular', ...overrides,
})

describe('parseQueueOverlay', () => {
  it('treats a missing value as an empty overlay and rejects anything that is not an object', () => {
    expect(parseQueueOverlay(null)).toEqual({})
    expect(parseQueueOverlay('ticket')).toBeNull()
    expect(parseQueueOverlay([])).toBeNull()
  })

  it('keeps well-formed entries and drops malformed ones rather than trusting them', () => {
    const overlay = parseQueueOverlay({
      't-1': { patientId: 'p-1', triage: { complaint: 'Headache', notes: '', bloodPressure: '', weight: '', temperature: '' } },
      't-2': { allergyDiscrepancy: { reportedStatus: 'none', documentedAllergy: 'Penicillin' } },
      't-3': { triage: { complaint: 'missing fields' } },
      't-4': 'not an object',
      't-5': {},
    })
    expect(overlay).toEqual({
      't-1': { patientId: 'p-1', triage: { complaint: 'Headache', notes: '', bloodPressure: '', weight: '', temperature: '' } },
      't-2': { allergyDiscrepancy: { reportedStatus: 'none', documentedAllergy: 'Penicillin' } },
    })
  })

  it('drops an allergy difference whose reported status is not none or unknown', () => {
    expect(parseQueueOverlay({ 't-1': { allergyDiscrepancy: { reportedStatus: 'known', documentedAllergy: 'x' } } })).toEqual({})
  })
})

describe('updateOverlay', () => {
  it('merges the patch into one ticket and leaves other tickets untouched', () => {
    const before = { 't-1': { patientId: 'p-1' }, 't-2': { patientId: 'p-2' } }
    const after = updateOverlay(before, 't-1', { allergyDiscrepancy: { reportedStatus: 'unknown', documentedAllergy: 'Latex' } })
    expect(after).toEqual({ 't-1': { patientId: 'p-1', allergyDiscrepancy: { reportedStatus: 'unknown', documentedAllergy: 'Latex' } }, 't-2': { patientId: 'p-2' } })
    expect(before['t-1']).toEqual({ patientId: 'p-1' })
  })
})

describe('mergeQueueEntries', () => {
  it('shows the server’s ticket and applies only this browser’s overlay', () => {
    const [entry] = mergeQueueEntries([ticket({ reportedReason: 'Cough', reportedAllergyStatus: 'known', reportedAllergy: 'Latex' })], {
      't-1': { patientId: 'local-chart-1', triage: { complaint: 'Cough', notes: '', bloodPressure: '120/80', weight: '', temperature: '' } },
    })
    expect(entry).toMatchObject({
      id: 't-1', number: 'R-001', name: 'Ana Cruz', status: 'waiting', stage: 'ready', lane: 'regular', reportedReason: 'Cough',
      reportedAllergyStatus: 'known', reportedAllergy: 'Latex', patientId: 'local-chart-1',
    })
    expect(entry.triage?.bloodPressure).toBe('120/80')
  })

  it('never takes a local chart link from the server, and leaves the link empty until a chart is made', () => {
    const [entry] = mergeQueueEntries([ticket()], {})
    expect(entry.patientId).toBeUndefined()
    expect(entry.triage).toBeUndefined()
  })

  it('treats a ticket without a stage as ready for the doctor and a missing phone as blank', () => {
    const [entry] = mergeQueueEntries([{ ...ticket(), stage: undefined, phone: undefined }], {})
    expect(entry).toMatchObject({ stage: 'ready', phone: '' })
  })

  it('keeps the order the server returned', () => {
    const entries = mergeQueueEntries([ticket({ id: 'b' }), ticket({ id: 'a' })], {})
    expect(entries.map((entry) => entry.id)).toEqual(['b', 'a'])
  })
})
