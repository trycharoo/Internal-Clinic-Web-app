// Offline-first chart sync. Charts are saved on this device first and uploaded whole when the clinic server can be
// reached (docs/SRS.md SYN-01..SYN-06, docs/API.md "Charts"). Nothing here touches the network or storage directly, so the
// rules are tested on their own; useChartSync wires them to React, localStorage and the API.
//
// A chart is "waiting" when its content differs from the content last confirmed by the server (compared by hash).
// The outbox entry for a waiting chart holds only what the upload needs: a change id (so a retry is never stored twice),
// the server version it was based on, and the hash of the content being uploaded. The chart itself is read from the
// device's chart store at upload time, so several edits made offline go up as one upload.

import { parseStoredPatients, type Patient } from './clinic'

export const CHART_SYNC_KEY = 'northstar-chart-sync-v1'

// What the server last confirmed for a chart: its version and the hash of that content. Version 0 means the content
// is only a starting point on this device (the demo's sample charts), not something the server holds.
export type SyncedChart = { version: number; hash: string }
// The server refused an upload because another device changed the chart first. Both versions are kept on the server.
// localHash is the hash of this device's copy the server stored as the conflict copy.
export type ChartConflict = { serverVersion: number; serverChart: Patient; localHash: string; detectedAt: string }
export type PendingChart = { changeId: string; baseVersion: number; hash: string; queuedAt: string; conflict?: ChartConflict }
export type ChartSyncState = {
  deviceId: string
  // The last server write sequence this device has pulled.
  cursor: number
  synced: Record<string, SyncedChart>
  pending: Record<string, PendingChart>
  // When the last full sync (upload and download) finished.
  lastSyncedAt: string | null
}
export type ChartUpload = { id: string; changeId: string; baseVersion: number; hash: string; chart: Patient }
export type UploadResult =
  | { outcome: 'applied'; version: number }
  | { outcome: 'conflict'; serverVersion: number; serverChart: unknown }

// --- Identifiers and hashing ---------------------------------------------------------------------

function randomBytes(count: number) {
  const bytes = new Uint8Array(count)
  // getRandomValues works on plain-http LAN addresses too, where crypto.randomUUID is unavailable.
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
  else bytes.forEach((_, index) => { bytes[index] = Math.floor(Math.random() * 256) })
  return bytes
}

export function createChangeId() {
  const bytes = randomBytes(16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

// A random label for this browser. It is not an identity: anyone can send any label to the demo API.
export function createDeviceId() {
  return `device-${Array.from(randomBytes(12), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

// JSON with object keys in a fixed order, so the same chart hashes the same after a round trip through PostgreSQL JSONB.
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => item === undefined ? 'null' : stableJson(item)).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

const hashCache = new WeakMap<object, string>()

// A 53-bit content hash (cyrb53) plus the length, cached per chart object. It detects change; it is not security.
export function chartHash(chart: Patient): string {
  const cached = hashCache.get(chart)
  if (cached) return cached
  // Reading a chart back from storage fills in an empty documents list (parseStoredPatients), so a chart saved without one
  // is the same content and must not look edited after a reload.
  const text = stableJson(chart.documents === undefined ? { ...chart, documents: [] } : chart)
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const hash = `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}-${text.length.toString(36)}`
  hashCache.set(chart, hash)
  return hash
}

// One chart from the server, checked with the same rules as charts read from this device's storage.
export function parseServerChart(id: string, value: unknown): Patient | null {
  const parsed = parseStoredPatients([value])
  return parsed && parsed[0].id === id ? parsed[0] : null
}

// --- State ---------------------------------------------------------------------------------------

// A device's first sync state. With `baseline`, the charts present are a starting set the server does not need (the
// demo's sample charts on a fresh browser) and are not uploaded unless edited. Without it, the charts are work done on
// this device before sync existed, and all of them wait to be uploaded.
export function initialSyncState(deviceId: string, patients: Patient[], { baseline }: { baseline: boolean }): ChartSyncState {
  const synced: Record<string, SyncedChart> = {}
  if (baseline) for (const patient of patients) synced[patient.id] = { version: 0, hash: chartHash(patient) }
  return { deviceId, cursor: 0, synced, pending: {}, lastSyncedAt: null }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const wholeNumber = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0
const isIsoTime = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value))

function parseConflict(id: string, value: unknown): ChartConflict | null {
  if (!isRecord(value) || !wholeNumber(value.serverVersion) || typeof value.localHash !== 'string' || !isIsoTime(value.detectedAt)) return null
  const serverChart = parseServerChart(id, value.serverChart)
  return serverChart ? { serverVersion: value.serverVersion as number, serverChart, localHash: value.localHash, detectedAt: value.detectedAt as string } : null
}

// Reads a stored sync state. Anything malformed returns null, and the caller starts again from the device's charts.
export function parseSyncState(value: unknown): ChartSyncState | null {
  if (!isRecord(value) || typeof value.deviceId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(value.deviceId)
    || !wholeNumber(value.cursor) || !isRecord(value.synced) || !isRecord(value.pending)
    || !(value.lastSyncedAt === null || isIsoTime(value.lastSyncedAt))) return null
  const synced: Record<string, SyncedChart> = {}
  for (const [id, item] of Object.entries(value.synced)) {
    if (!isRecord(item) || !wholeNumber(item.version) || typeof item.hash !== 'string') return null
    synced[id] = { version: item.version as number, hash: item.hash }
  }
  const pending: Record<string, PendingChart> = {}
  for (const [id, item] of Object.entries(value.pending)) {
    if (!isRecord(item) || typeof item.changeId !== 'string' || !wholeNumber(item.baseVersion) || typeof item.hash !== 'string' || !isIsoTime(item.queuedAt)) return null
    const conflict = item.conflict === undefined ? undefined : parseConflict(id, item.conflict)
    if (conflict === null) return null
    pending[id] = { changeId: item.changeId, baseVersion: item.baseVersion as number, hash: item.hash, queuedAt: item.queuedAt as string, ...(conflict ? { conflict } : {}) }
  }
  return { deviceId: value.deviceId, cursor: value.cursor as number, synced, pending, lastSyncedAt: value.lastSyncedAt as string | null }
}

// --- Outbox ----------------------------------------------------------------------------------------

const isWaiting = (state: ChartSyncState, patient: Patient) => state.synced[patient.id]?.hash !== chartHash(patient)

// Brings the outbox in line with the device's charts after any change. A chart whose content differs from what the
// server confirmed gets (or keeps) an outbox entry; editing it again gives the entry a new change id but keeps the
// version it was based on. A chart edited back to the confirmed content, or no longer on the device, leaves the outbox.
// Returns the same object when nothing changed.
export function reconcile(state: ChartSyncState, patients: Patient[], now: string, newChangeId: () => string = createChangeId): ChartSyncState {
  const pending: Record<string, PendingChart> = {}
  let changed = false
  for (const patient of patients) {
    const entry = state.pending[patient.id]
    if (!isWaiting(state, patient)) {
      if (entry) changed = true
      continue
    }
    const hash = chartHash(patient)
    if (entry && entry.hash === hash) {
      pending[patient.id] = entry
      continue
    }
    changed = true
    pending[patient.id] = {
      changeId: newChangeId(),
      baseVersion: entry?.baseVersion ?? state.synced[patient.id]?.version ?? 0,
      hash,
      queuedAt: entry?.queuedAt ?? now,
      ...(entry?.conflict ? { conflict: entry.conflict } : {}),
    }
  }
  if (!changed && Object.keys(state.pending).length === Object.keys(pending).length) return state
  return { ...state, pending }
}

// The uploads to send now. A chart in conflict is sent again only when it changed since the server stored its copy,
// so the server always holds this device's latest version; otherwise it waits for the doctor's decision.
export function uploadsDue(state: ChartSyncState, patients: Patient[]): ChartUpload[] {
  const uploads: ChartUpload[] = []
  for (const patient of patients) {
    const entry = state.pending[patient.id]
    if (!entry || entry.hash !== chartHash(patient)) continue
    if (entry.conflict && entry.conflict.localHash === entry.hash) continue
    uploads.push({ id: patient.id, changeId: entry.changeId, baseVersion: entry.baseVersion, hash: entry.hash, chart: patient })
  }
  return uploads
}

// Records the server's answer to one upload. Applied: the content is confirmed and leaves the outbox, unless the chart
// was edited while the upload was on its way, in which case the newer edit stays queued on top of the new version.
// Conflict: the entry keeps waiting with the server's version attached until the doctor chooses.
export function applyUploadResult(state: ChartSyncState, upload: ChartUpload, result: UploadResult, now: string): ChartSyncState {
  const entry = state.pending[upload.id]
  if (result.outcome === 'applied') {
    const synced = { ...state.synced, [upload.id]: { version: result.version, hash: upload.hash } }
    const pending = { ...state.pending }
    if (!entry || entry.hash === upload.hash) delete pending[upload.id]
    else {
      const { conflict: _resolved, ...rest } = entry
      pending[upload.id] = { ...rest, baseVersion: result.version }
    }
    return { ...state, synced, pending }
  }
  const serverChart = parseServerChart(upload.id, result.serverChart)
  if (!entry || !serverChart) return state
  const conflict: ChartConflict = { serverVersion: result.serverVersion, serverChart, localHash: upload.hash, detectedAt: now }
  return { ...state, pending: { ...state.pending, [upload.id]: { ...entry, conflict } } }
}

// --- Download --------------------------------------------------------------------------------------

export type PulledChart = { id: string; version: number; chart: unknown }

// Applies charts changed on the server. A chart with no local changes is replaced by the server's version (or added).
// A chart waiting to upload is never overwritten: if the server already holds exactly this content (an upload whose
// reply was lost) it is confirmed; if another device changed it, the upload will report the conflict. Charts that fail
// validation are skipped and the cursor still advances, so one bad chart cannot stop the rest.
export function applyPulled(state: ChartSyncState, patients: Patient[], pulled: PulledChart[], cursor: number): { state: ChartSyncState; patients: Patient[]; skipped: number } {
  let nextPatients = patients
  const synced = { ...state.synced }
  const pending = { ...state.pending }
  let skipped = 0
  for (const item of pulled) {
    const chart = parseServerChart(item.id, item.chart)
    if (!chart) {
      skipped += 1
      continue
    }
    const known = synced[item.id]
    if (known && known.version >= item.version && known.version > 0) continue
    const localIndex = nextPatients.findIndex((patient) => patient.id === item.id)
    const local = localIndex === -1 ? undefined : nextPatients[localIndex]
    const serverHash = chartHash(chart)
    const waiting = local !== undefined && known?.hash !== chartHash(local)
    if (waiting && chartHash(local) !== serverHash) {
      const entry = pending[item.id]
      if (entry?.conflict && item.version > entry.conflict.serverVersion) {
        pending[item.id] = { ...entry, conflict: { ...entry.conflict, serverVersion: item.version, serverChart: chart } }
      }
      continue
    }
    synced[item.id] = { version: item.version, hash: serverHash }
    delete pending[item.id]
    if (!waiting) {
      nextPatients = localIndex === -1 ? [...nextPatients, chart] : nextPatients.map((patient, index) => index === localIndex ? chart : patient)
    }
  }
  return { state: { ...state, synced, pending, cursor: Math.max(state.cursor, cursor) }, patients: nextPatients, skipped }
}

// --- Conflict decisions ----------------------------------------------------------------------------

// Continue with this device's copy: it is uploaded again on top of the server's newer version, which stays in the
// server's history.
export function keepDeviceVersion(state: ChartSyncState, id: string, newChangeId: () => string = createChangeId): ChartSyncState {
  const entry = state.pending[id]
  if (!entry?.conflict) return state
  const { conflict, ...rest } = entry
  return { ...state, pending: { ...state.pending, [id]: { ...rest, changeId: newChangeId(), baseVersion: conflict.serverVersion } } }
}

// Whether this device's latest copy is already stored on the server, so it can be replaced safely.
export function deviceCopyIsStored(entry: PendingChart | undefined): boolean {
  return Boolean(entry?.conflict && entry.conflict.localHash === entry.hash)
}

// Continue with the server's version: this device's copy is replaced. Refused (null) until the server holds this
// device's latest copy as a conflict copy, so choosing the server's version never loses the device's work.
export function takeServerVersion(state: ChartSyncState, patients: Patient[], id: string): { state: ChartSyncState; patients: Patient[] } | null {
  const entry = state.pending[id]
  if (!entry?.conflict || !deviceCopyIsStored(entry)) return null
  const { serverChart, serverVersion } = entry.conflict
  const pending = { ...state.pending }
  delete pending[id]
  return {
    state: { ...state, pending, synced: { ...state.synced, [id]: { version: serverVersion, hash: chartHash(serverChart) } } },
    patients: patients.some((patient) => patient.id === id) ? patients.map((patient) => patient.id === id ? serverChart : patient) : [...patients, serverChart],
  }
}

// --- Summary ---------------------------------------------------------------------------------------

export function syncCounts(state: ChartSyncState) {
  const entries = Object.values(state.pending)
  return { waiting: entries.length, conflicts: entries.filter((entry) => entry.conflict).length }
}
