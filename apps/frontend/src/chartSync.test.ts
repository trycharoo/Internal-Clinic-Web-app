import { describe, expect, it } from 'vitest'
import {
  applyPulled, applyUploadResult, chartHash, createChangeId, createDeviceId, deviceCopyIsStored, initialSyncState, keepDeviceVersion,
  parseServerChart, parseSyncState, reconcile, syncCounts, takeServerVersion, uploadsDue, type ChartSyncState,
} from './chartSync'
import { patient } from './test/fixtures'

const NOW = '2026-11-09T01:00:00.000Z'
const LATER = '2026-11-09T02:00:00.000Z'
const DEVICE = 'device-test-0001'

function ids() {
  let count = 0
  return () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`
}

const alice = patient()
const bea = patient({ id: 'patient-b', name: 'Bea Cruz', initials: 'BC' })

// A device on which both charts are confirmed by the server at the given versions.
function syncedState(versions: Record<string, number> = { 'patient-a': 1, 'patient-b': 1 }, charts = [alice, bea]): ChartSyncState {
  const synced = Object.fromEntries(charts.map((chart) => [chart.id, { version: versions[chart.id] ?? 1, hash: chartHash(chart) }]))
  return { deviceId: DEVICE, cursor: 10, synced, pending: {}, lastSyncedAt: NOW }
}

describe('identifiers and hashing', () => {
  it('creates RFC 4122 version 4 change ids and safe device labels that differ each time', () => {
    const first = createChangeId()
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(createChangeId()).not.toBe(first)
    expect(createDeviceId()).toMatch(/^device-[0-9a-f]{24}$/)
    expect(createDeviceId()).not.toBe(createDeviceId())
  })

  it('hashes the same chart content the same, whatever the key order (as after a round trip through the server)', () => {
    const reordered = Object.fromEntries(Object.entries(alice).reverse()) as typeof alice
    expect(chartHash(reordered)).toBe(chartHash({ ...alice }))
    expect(chartHash(patient({ notes: 'changed' }))).not.toBe(chartHash(alice))
    // A field that is absent and one that is undefined are the same content once saved as JSON.
    expect(chartHash({ ...alice, notesInk: undefined })).toBe(chartHash({ ...alice }))
  })

  it('hashes a chart saved without a documents list the same as after storage fills one in (regression: sample charts looked edited after a reload)', () => {
    const { documents: _omitted, ...withoutDocuments } = alice
    expect(chartHash(withoutDocuments as typeof alice)).toBe(chartHash({ ...alice, documents: [] }))
    expect(chartHash({ ...alice, documents: [{ id: 'd', filename: 'f.pdf', fileType: 'pdf', pageCount: 1, ocrPagesUsed: [], extractedAt: NOW, text: 't' }] })).not.toBe(chartHash(alice))
  })

  it('accepts a server chart only when it is a valid chart with the expected id', () => {
    expect(parseServerChart('patient-a', alice)?.name).toBe('Alice Santos')
    expect(parseServerChart('patient-b', alice)).toBeNull()
    expect(parseServerChart('patient-a', { ...alice, records: 'none' })).toBeNull()
    expect(parseServerChart('patient-a', null)).toBeNull()
  })
})

describe('starting a device', () => {
  it('treats a fresh browser’s sample charts as a local starting set that does not upload', () => {
    const state = initialSyncState(DEVICE, [alice, bea], { baseline: true })
    expect(state.synced['patient-a']).toEqual({ version: 0, hash: chartHash(alice) })
    expect(uploadsDue(reconcile(state, [alice, bea], NOW), [alice, bea])).toEqual([])
  })

  it('queues every chart already saved on a device from before sync, as a new chart for the server', () => {
    const state = reconcile(initialSyncState(DEVICE, [alice, bea], { baseline: false }), [alice, bea], NOW, ids())
    expect(uploadsDue(state, [alice, bea]).map((upload) => [upload.id, upload.baseVersion])).toEqual([['patient-a', 0], ['patient-b', 0]])
  })

  it('uploads a sample chart once it is edited', () => {
    const edited = patient({ notes: 'Seen today' })
    const state = reconcile(initialSyncState(DEVICE, [alice], { baseline: true }), [edited], NOW, ids())
    expect(uploadsDue(state, [edited])).toEqual([expect.objectContaining({ id: 'patient-a', baseVersion: 0, chart: edited })])
  })

  it('reads back a stored state and refuses malformed ones', () => {
    const edited = patient({ notes: 'x' })
    const withConflict = applyUploadResult(reconcile(syncedState(), [edited, bea], NOW, ids()), uploadsDue(reconcile(syncedState(), [edited, bea], NOW, ids()), [edited, bea])[0],
      { outcome: 'conflict', serverVersion: 2, serverChart: patient({ notes: 'other' }) }, NOW)
    const roundTrip = JSON.parse(JSON.stringify(withConflict))
    expect(parseSyncState(roundTrip)).toEqual(withConflict)
    for (const bad of [
      null, [], { ...roundTrip, deviceId: 'short' }, { ...roundTrip, cursor: -1 }, { ...roundTrip, cursor: 1.5 },
      { ...roundTrip, synced: { a: { version: 'one', hash: 'h' } } }, { ...roundTrip, pending: { a: { changeId: 'x' } } },
      { ...roundTrip, lastSyncedAt: 'yesterday' },
      { ...roundTrip, pending: { 'patient-a': { ...roundTrip.pending['patient-a'], conflict: { ...roundTrip.pending['patient-a'].conflict, serverChart: { id: 'patient-a' } } } } },
    ]) expect(parseSyncState(bad)).toBeNull()
  })
})

describe('the outbox', () => {
  it('queues an edited chart against the version it was based on, and leaves unchanged charts alone', () => {
    const edited = patient({ notes: 'Offline note' })
    const state = reconcile(syncedState({ 'patient-a': 4 }), [edited, bea], NOW, ids())
    expect(Object.keys(state.pending)).toEqual(['patient-a'])
    expect(state.pending['patient-a']).toEqual({ changeId: '00000000-0000-4000-8000-000000000001', baseVersion: 4, hash: chartHash(edited), queuedAt: NOW })
  })

  it('returns the same state when nothing changed, so it is not saved again', () => {
    const state = syncedState()
    expect(reconcile(state, [alice, bea], NOW)).toBe(state)
    const queued = reconcile(state, [patient({ notes: 'a' }), bea], NOW, ids())
    expect(reconcile(queued, [patient({ notes: 'a' }), bea], LATER)).toBe(queued)
  })

  it('gives a further edit a new change id but keeps the base version and when it was first queued', () => {
    const next = ids()
    const first = reconcile(syncedState({ 'patient-a': 2 }), [patient({ notes: 'a' }), bea], NOW, next)
    const second = reconcile(first, [patient({ notes: 'ab' }), bea], LATER, next)
    expect(second.pending['patient-a']).toEqual({ changeId: '00000000-0000-4000-8000-000000000002', baseVersion: 2, hash: chartHash(patient({ notes: 'ab' })), queuedAt: NOW })
  })

  it('drops the outbox entry when a chart is edited back to what the server holds', () => {
    const queued = reconcile(syncedState(), [patient({ notes: 'typo' }), bea], NOW, ids())
    expect(reconcile(queued, [alice, bea], LATER).pending).toEqual({})
  })

  it('drops the outbox entry for a chart no longer on the device', () => {
    const queued = reconcile(syncedState(), [patient({ notes: 'a' }), bea], NOW, ids())
    expect(reconcile(queued, [bea], LATER).pending).toEqual({})
  })

  it('counts waiting charts and conflicts', () => {
    const edited = patient({ notes: 'a' })
    const queued = reconcile(syncedState(), [edited, patient({ ...bea, notes: 'b' })], NOW, ids())
    expect(syncCounts(queued)).toEqual({ waiting: 2, conflicts: 0 })
    const upload = uploadsDue(queued, [edited])[0]
    expect(syncCounts(applyUploadResult(queued, upload, { outcome: 'conflict', serverVersion: 2, serverChart: patient({ notes: 'z' }) }, NOW))).toEqual({ waiting: 2, conflicts: 1 })
  })
})

describe('upload results', () => {
  const edited = patient({ notes: 'Offline note' })

  it('confirms an applied upload: the chart leaves the outbox and the new version is remembered', () => {
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [edited, bea], NOW, ids())
    const [upload] = uploadsDue(queued, [edited, bea])
    const done = applyUploadResult(queued, upload, { outcome: 'applied', version: 2 }, NOW)
    expect(done.pending).toEqual({})
    expect(done.synced['patient-a']).toEqual({ version: 2, hash: chartHash(edited) })
    expect(uploadsDue(reconcile(done, [edited, bea], NOW), [edited, bea])).toEqual([])
  })

  it('keeps an edit made while the upload was on its way, now based on the version the upload created', () => {
    const next = ids()
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [edited, bea], NOW, next)
    const [upload] = uploadsDue(queued, [edited, bea])
    const newer = patient({ notes: 'Offline note, more' })
    const editedInFlight = reconcile(queued, [newer, bea], NOW, next)
    const done = applyUploadResult(editedInFlight, upload, { outcome: 'applied', version: 2 }, NOW)
    expect(done.pending['patient-a']).toMatchObject({ baseVersion: 2, hash: chartHash(newer) })
    expect(uploadsDue(done, [newer, bea])).toEqual([expect.objectContaining({ id: 'patient-a', baseVersion: 2, chart: newer })])
  })

  it('also handles an edit made in flight that the outbox has not seen yet', () => {
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [edited, bea], NOW, ids())
    const [upload] = uploadsDue(queued, [edited, bea])
    const done = applyUploadResult(queued, upload, { outcome: 'applied', version: 2 }, NOW)
    const newer = patient({ notes: 'typed during upload' })
    expect(reconcile(done, [newer, bea], NOW, ids()).pending['patient-a']).toMatchObject({ baseVersion: 2 })
  })

  it('records a conflict with the other device’s version and stops re-sending the same copy', () => {
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [edited, bea], NOW, ids())
    const [upload] = uploadsDue(queued, [edited, bea])
    const other = patient({ notes: 'Edited on the tablet' })
    const conflicted = applyUploadResult(queued, upload, { outcome: 'conflict', serverVersion: 2, serverChart: other }, LATER)
    expect(conflicted.pending['patient-a'].conflict).toEqual({ serverVersion: 2, serverChart: other, localHash: chartHash(edited), detectedAt: LATER })
    expect(conflicted.synced['patient-a'].version).toBe(1)
    expect(uploadsDue(conflicted, [edited, bea])).toEqual([])
    expect(deviceCopyIsStored(conflicted.pending['patient-a'])).toBe(true)
  })

  it('sends a conflicted chart again when it is edited further, so the server always holds the device’s latest copy', () => {
    const next = ids()
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [edited, bea], NOW, next)
    const conflicted = applyUploadResult(queued, uploadsDue(queued, [edited])[0], { outcome: 'conflict', serverVersion: 2, serverChart: patient({ notes: 'x' }) }, NOW)
    const newer = patient({ notes: 'still offline' })
    const editedAgain = reconcile(conflicted, [newer, bea], LATER, next)
    expect(deviceCopyIsStored(editedAgain.pending['patient-a'])).toBe(false)
    expect(editedAgain.pending['patient-a'].conflict?.serverVersion).toBe(2)
    expect(uploadsDue(editedAgain, [newer, bea])).toEqual([expect.objectContaining({ id: 'patient-a', baseVersion: 1, chart: newer })])
  })

  it('ignores a conflict reply whose server chart is not a valid chart, leaving the change queued', () => {
    const queued = reconcile(syncedState(), [edited, bea], NOW, ids())
    const [upload] = uploadsDue(queued, [edited])
    expect(applyUploadResult(queued, upload, { outcome: 'conflict', serverVersion: 2, serverChart: { id: 'patient-a' } }, NOW)).toBe(queued)
  })
})

describe('downloads', () => {
  it('replaces an unchanged chart with the server’s newer version and adds charts new to this device', () => {
    const newer = patient({ notes: 'Written on the tablet' })
    const carlo = patient({ id: 'patient-c', name: 'Carlo Reyes' })
    const result = applyPulled(syncedState({ 'patient-a': 1 }), [alice, bea], [
      { id: 'patient-a', version: 2, chart: newer }, { id: 'patient-c', version: 1, chart: carlo },
    ], 14)
    expect(result.patients.map((item) => item.notes)).toEqual(['Written on the tablet', '', ''])
    expect(result.patients.map((item) => item.id)).toEqual(['patient-a', 'patient-b', 'patient-c'])
    expect(result.state.synced['patient-a']).toEqual({ version: 2, hash: chartHash(newer) })
    expect(result.state.cursor).toBe(14)
    expect(reconcile(result.state, result.patients, NOW).pending).toEqual({})
  })

  it('never overwrites a chart with changes waiting to upload', () => {
    const local = patient({ notes: 'Offline note' })
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [local, bea], NOW, ids())
    const result = applyPulled(queued, [local, bea], [{ id: 'patient-a', version: 2, chart: patient({ notes: 'Tablet note' }) }], 12)
    expect(result.patients[0]).toBe(local)
    expect(result.state.pending['patient-a']).toEqual(queued.pending['patient-a'])
    expect(result.state.synced['patient-a'].version).toBe(1)
  })

  it('never overwrites an edit the outbox has not recorded yet', () => {
    const local = patient({ notes: 'just typed' })
    const result = applyPulled(syncedState({ 'patient-a': 1 }), [local, bea], [{ id: 'patient-a', version: 2, chart: patient({ notes: 'Tablet note' }) }], 12)
    expect(result.patients[0]).toBe(local)
  })

  it('confirms a waiting chart the server already holds exactly (an upload whose reply was lost)', () => {
    const local = patient({ notes: 'Sent, reply lost' })
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [local, bea], NOW, ids())
    const roundTripped = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(local).reverse())))
    const result = applyPulled(queued, [local, bea], [{ id: 'patient-a', version: 2, chart: roundTripped }], 12)
    expect(result.state.pending).toEqual({})
    expect(result.state.synced['patient-a'].version).toBe(2)
    expect(result.patients[0]).toBe(local)
  })

  it('updates a recorded conflict when the other device saves an even newer version', () => {
    const local = patient({ notes: 'mine' })
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [local, bea], NOW, ids())
    const conflicted = applyUploadResult(queued, uploadsDue(queued, [local])[0], { outcome: 'conflict', serverVersion: 2, serverChart: patient({ notes: 'v2' }) }, NOW)
    const result = applyPulled(conflicted, [local, bea], [{ id: 'patient-a', version: 3, chart: patient({ notes: 'v3' }) }], 20)
    expect(result.state.pending['patient-a'].conflict).toMatchObject({ serverVersion: 3, serverChart: patient({ notes: 'v3' }) })
    expect(result.patients[0]).toBe(local)
  })

  it('skips charts it cannot read, still advances the cursor, and ignores versions it already has', () => {
    const state = syncedState({ 'patient-a': 3 })
    const result = applyPulled(state, [alice, bea], [
      { id: 'patient-x', version: 1, chart: { id: 'patient-x', name: 'Broken' } },
      { id: 'patient-a', version: 2, chart: patient({ notes: 'older' }) },
    ], 30)
    expect(result.skipped).toBe(1)
    expect(result.patients).toEqual([alice, bea])
    expect(result.state.cursor).toBe(30)
  })

  it('never moves the cursor backwards', () => {
    expect(applyPulled(syncedState(), [alice], [], 2).state.cursor).toBe(10)
  })

  it('replaces a sample chart with the cloud’s copy of the same chart', () => {
    const state = initialSyncState(DEVICE, [alice], { baseline: true })
    const cloud = patient({ notes: 'From the cloud' })
    const result = applyPulled(state, [alice], [{ id: 'patient-a', version: 5, chart: cloud }], 9)
    expect(result.patients[0].notes).toBe('From the cloud')
    expect(result.state.synced['patient-a'].version).toBe(5)
  })
})

describe('resolving a conflict', () => {
  const local = patient({ notes: 'Laptop, offline' })
  const other = patient({ notes: 'Tablet' })
  function conflicted() {
    const queued = reconcile(syncedState({ 'patient-a': 1 }), [local, bea], NOW, ids())
    return applyUploadResult(queued, uploadsDue(queued, [local])[0], { outcome: 'conflict', serverVersion: 2, serverChart: other }, NOW)
  }

  it('keeps this device’s version by uploading it again on top of the other device’s version', () => {
    const kept = keepDeviceVersion(conflicted(), 'patient-a', () => 'aaaaaaaa-0000-4000-8000-000000000000')
    expect(kept.pending['patient-a']).toEqual({ changeId: 'aaaaaaaa-0000-4000-8000-000000000000', baseVersion: 2, hash: chartHash(local), queuedAt: NOW })
    expect(uploadsDue(kept, [local, bea])).toEqual([expect.objectContaining({ id: 'patient-a', baseVersion: 2 })])
  })

  it('switches to the other device’s version once this device’s copy is stored in the cloud', () => {
    const result = takeServerVersion(conflicted(), [local, bea], 'patient-a')!
    expect(result.patients[0]).toEqual(other)
    expect(result.state.pending).toEqual({})
    expect(result.state.synced['patient-a']).toEqual({ version: 2, hash: chartHash(other) })
  })

  it('refuses to switch while this device’s latest copy has not reached the cloud', () => {
    const editedAgain = reconcile(conflicted(), [patient({ notes: 'more offline work' }), bea], LATER, ids())
    expect(takeServerVersion(editedAgain, [patient({ notes: 'more offline work' }), bea], 'patient-a')).toBeNull()
  })

  it('does nothing for a chart without a conflict', () => {
    const state = syncedState()
    expect(keepDeviceVersion(state, 'patient-a')).toBe(state)
    expect(takeServerVersion(state, [alice], 'patient-a')).toBeNull()
  })
})
