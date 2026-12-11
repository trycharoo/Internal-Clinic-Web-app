import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, pullCharts, pushChart, userMessage } from './api'
import {
  applyPulled, applyUploadResult, CHART_SYNC_KEY, deviceCopyIsStored, keepDeviceVersion, reconcile, syncCounts, takeServerVersion,
  uploadsDue, type ChartSyncState,
} from './chartSync'
import { saveStored, type Patient } from './clinic'
import { requestPersistentStorage } from './pwa'

// How often an open staff workspace syncs on its own. A change is also uploaded shortly after it is made, and a sync
// starts as soon as the browser reports the connection is back.
export const SYNC_INTERVAL_MS = 30_000
export const SYNC_AFTER_CHANGE_MS = 1_500

type ChartsUpdate = Patient[] | ((current: Patient[]) => Patient[])

// The device's chart list. Every change goes through one synchronous ref, so a download that lands while the doctor is
// typing is merged into the latest charts and can never overwrite an edit that React has not rendered yet.
export function useChartStore(initial: () => Patient[]) {
  const [patients, setState] = useState<Patient[]>(initial)
  const ref = useRef(patients)
  const setPatients = useCallback((update: ChartsUpdate) => {
    const next = typeof update === 'function' ? update(ref.current) : update
    if (next === ref.current) return
    ref.current = next
    setState(next)
  }, [])
  return { patients, setPatients, chartsRef: ref }
}

export type SyncPhase = 'idle' | 'syncing' | 'offline' | 'error'
export type SyncConflict = { id: string; name: string; serverVersion: number; detectedAt: string; deviceCopyStored: boolean }
export type ChartSyncView = {
  phase: SyncPhase
  waiting: number
  waitingNames: string[]
  conflicts: SyncConflict[]
  lastSyncedAt: string | null
  errorMessage: string | null
  // Charts from the server this device could not read; they are left on the server untouched.
  skipped: number
  syncNow: () => void
  keepDevice: (id: string) => void
  takeServer: (id: string) => boolean
  // Starts this device again from a new chart set (the demo reset). Refused while changes are waiting to upload.
  restart: (charts: Patient[], fresh: ChartSyncState) => boolean
}

type Options = {
  // Sync runs only in the staff workspaces. The patient view never downloads charts.
  enabled: boolean
  patients: Patient[]
  chartsRef: { current: Patient[] }
  setPatients: (update: ChartsUpdate) => void
  initialState: () => ChartSyncState
  onStorageFailure: () => void
}

const nowIso = () => new Date().toISOString()
const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false

export function useChartSync({ enabled, patients, chartsRef, setPatients, initialState, onStorageFailure }: Options): ChartSyncView {
  const stateRef = useRef<ChartSyncState | null>(null)
  if (stateRef.current === null) stateRef.current = initialState()
  const [snapshot, setSnapshot] = useState<ChartSyncState>(stateRef.current)
  const [phase, setPhase] = useState<SyncPhase>('idle')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [skipped, setSkipped] = useState(0)
  const running = useRef(false)
  const again = useRef(false)
  const enabledRef = useRef(enabled)
  enabledRef.current = enabled
  const storageFailure = useRef(onStorageFailure)
  storageFailure.current = onStorageFailure

  // Saved as soon as it is created: a fresh browser's state records which charts are only the local starting set, and
  // without it the next load would treat those charts as earlier work and upload them.
  useEffect(() => {
    if (!saveStored(CHART_SYNC_KEY, stateRef.current)) storageFailure.current()
  }, [])

  const commit = useCallback((next: ChartSyncState) => {
    if (next === stateRef.current) return
    stateRef.current = next
    if (!saveStored(CHART_SYNC_KEY, next)) storageFailure.current()
    setSnapshot(next)
  }, [])

  const run = useCallback(async () => {
    if (!enabledRef.current) return
    if (running.current) {
      again.current = true
      return
    }
    if (isOffline()) {
      setPhase('offline')
      return
    }
    running.current = true
    setPhase('syncing')
    try {
      do {
        again.current = false
        // Download first, so this device sees other devices' newer versions before it uploads.
        let more = true
        while (more) {
          const page = await pullCharts(stateRef.current!.cursor)
          let pulledState = stateRef.current!
          let skippedHere = 0
          setPatients((current) => {
            const result = applyPulled(stateRef.current!, current, page.charts, page.cursor)
            pulledState = result.state
            skippedHere = result.skipped
            return result.patients
          })
          commit(pulledState)
          if (skippedHere) setSkipped((count) => count + skippedHere)
          more = page.more && page.charts.length > 0
        }
        commit(reconcile(stateRef.current!, chartsRef.current, nowIso()))
        for (const upload of uploadsDue(stateRef.current!, chartsRef.current)) {
          const result = await pushChart({ id: upload.id, changeId: upload.changeId, deviceId: stateRef.current!.deviceId, baseVersion: upload.baseVersion, chart: upload.chart })
          commit(applyUploadResult(stateRef.current!, upload, result, nowIso()))
        }
        commit({ ...stateRef.current!, lastSyncedAt: nowIso() })
      } while (again.current && enabledRef.current)
      setPhase('idle')
      setErrorMessage(null)
    } catch (error) {
      const unreachable = error instanceof ApiError && error.unreachable
      setPhase(unreachable ? 'offline' : 'error')
      setErrorMessage(unreachable ? null : userMessage(error))
    } finally {
      running.current = false
    }
  }, [chartsRef, commit, setPatients])

  // Every chart change updates the outbox at once; the upload follows shortly, batching quick successive edits.
  useEffect(() => {
    commit(reconcile(stateRef.current!, patients, nowIso()))
    if (!enabled || uploadsDue(stateRef.current!, patients).length === 0) return
    const timer = window.setTimeout(() => void run(), SYNC_AFTER_CHANGE_MS)
    return () => window.clearTimeout(timer)
  }, [patients, enabled, commit, run])

  useEffect(() => {
    if (!enabled) return
    // Charts waiting to upload live in this site's storage, so ask the browser not to clear it.
    void requestPersistentStorage()
    void run()
    const timer = window.setInterval(() => { if (!document.hidden) void run() }, SYNC_INTERVAL_MS)
    const online = () => void run()
    const offline = () => setPhase('offline')
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
    }
  }, [enabled, run])

  const keepDevice = useCallback((id: string) => {
    commit(keepDeviceVersion(stateRef.current!, id))
    void run()
  }, [commit, run])

  const takeServer = useCallback((id: string) => {
    let decided: ChartSyncState | null = null
    setPatients((current) => {
      const result = takeServerVersion(stateRef.current!, current, id)
      if (!result) return current
      decided = result.state
      return result.patients
    })
    if (!decided) return false
    commit(decided)
    return true
  }, [commit, setPatients])

  const restart = useCallback((charts: Patient[], fresh: ChartSyncState) => {
    commit(reconcile(stateRef.current!, chartsRef.current, nowIso()))
    if (syncCounts(stateRef.current!).waiting > 0) return false
    commit({ ...fresh, deviceId: stateRef.current!.deviceId })
    setPatients(charts)
    void run()
    return true
  }, [chartsRef, commit, run, setPatients])

  const names = new Map(patients.map((patient) => [patient.id, patient.name]))
  const pendingEntries = Object.entries(snapshot.pending)
  return {
    phase,
    waiting: pendingEntries.length,
    waitingNames: pendingEntries.map(([id]) => names.get(id) ?? id),
    conflicts: pendingEntries.filter(([, entry]) => entry.conflict).map(([id, entry]) => ({
      id, name: names.get(id) ?? id, serverVersion: entry.conflict!.serverVersion, detectedAt: entry.conflict!.detectedAt,
      deviceCopyStored: deviceCopyIsStored(entry),
    })),
    lastSyncedAt: snapshot.lastSyncedAt,
    errorMessage,
    skipped,
    syncNow: () => void run(),
    keepDevice,
    takeServer,
    restart,
  }
}
