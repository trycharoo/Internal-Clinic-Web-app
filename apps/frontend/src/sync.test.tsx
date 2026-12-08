import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { CHART_SYNC_KEY, parseSyncState } from './chartSync'
import { syncLabel, syncSentence } from './SyncStatus'
import { patient, storageKeys } from './test/fixtures'
import { createUser, openChart, renderDemo, savedPatients, secondPatient, seedBaseStorage, signIntoDemo, startVisit } from './test/helpers'
import { testClinic } from './test/testClinic'

beforeEach(() => {
  seedBaseStorage()
})

let online = true
function setConnection(value: boolean) {
  online = value
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online)
  act(() => { window.dispatchEvent(new Event(value ? 'online' : 'offline')) })
}

const syncButton = (label: string | RegExp) => screen.findByRole('button', { name: typeof label === 'string' ? `Cloud sync: ${label}` : label }, { timeout: 4000 })
const cloudChart = (id: string) => testClinic.state.charts.find((chart) => chart.id === id)
const storedSync = () => parseSyncState(JSON.parse(localStorage.getItem(CHART_SYNC_KEY) ?? 'null'))

async function saveVisit(user: ReturnType<typeof createUser>, note: string) {
  await startVisit(user)
  await user.type(screen.getByLabelText(/Interview notes/), note)
  await user.click(screen.getByRole('button', { name: 'Save visit to chart' }))
}

describe('offline-first charts', () => {
  it('uploads the charts already in this browser when the workspace opens, then clears the outbox', async () => {
    renderDemo()
    await syncButton('Saved to cloud')
    expect(testClinic.state.charts.map((chart) => [chart.id, chart.version])).toEqual([['patient-a', 1], ['patient-b', 1]])
    expect(cloudChart('patient-a')!.chart).toEqual(savedPatients()[0])
    expect(storedSync()!.pending).toEqual({})
    expect(storedSync()!.synced['patient-a'].version).toBe(1)
  })

  it('saves a visit made without internet on this device, shows it waiting, and uploads it when the connection returns', async () => {
    const user = createUser()
    renderDemo()
    await syncButton('Saved to cloud')
    setConnection(false)
    await syncButton('Offline · saved on this device')

    await openChart(user)
    await saveVisit(user, 'Written with no connection.')
    // Saved on the device straight away, with nothing sent to the cloud.
    expect(savedPatients()[0].records[0].notes).toBe('Written with no connection.')
    await syncButton('Offline · 1 waiting')
    expect(cloudChart('patient-a')!.version).toBe(1)
    expect(Object.keys(storedSync()!.pending)).toEqual(['patient-a'])

    setConnection(true)
    await syncButton('Saved to cloud')
    expect(cloudChart('patient-a')!.version).toBe(2)
    expect((cloudChart('patient-a')!.chart as { records: Array<{ notes: string }> }).records[0].notes).toBe('Written with no connection.')
    // Once the cloud confirms it, the change leaves the outbox. The chart itself stays on this device.
    expect(storedSync()!.pending).toEqual({})
    expect(savedPatients()[0].records[0].notes).toBe('Written with no connection.')
  })

  it('keeps several offline edits to one chart as a single upload of the latest version', async () => {
    const user = createUser()
    renderDemo()
    await syncButton('Saved to cloud')
    setConnection(false)
    await openChart(user)
    await saveVisit(user, 'First offline visit.')
    await saveVisit(user, 'Second offline visit.')
    await syncButton('Offline · 1 waiting')
    const before = testClinic.state.chartChanges.length
    setConnection(true)
    await syncButton('Saved to cloud')
    expect(testClinic.state.chartChanges.length - before).toBe(1)
    expect((cloudChart('patient-a')!.chart as { records: unknown[] }).records).toHaveLength(2)
  })

  it('treats a request that cannot reach the server as offline, keeps the change, and retries on “Sync now”', async () => {
    const user = createUser()
    renderDemo()
    await syncButton('Saved to cloud')
    await openChart(user)
    testClinic.failNext('GET', '/api/charts')
    await saveVisit(user, 'Network dropped.')
    await syncButton('Offline · 1 waiting')
    expect(cloudChart('patient-a')!.version).toBe(1)

    await user.click(screen.getByRole('button', { name: /^Cloud sync:/ }))
    const panel = within(screen.getByRole('dialog', { name: 'Charts on this device' }))
    expect(panel.getByRole('status')).toHaveTextContent('No connection. 1 chart is saved on this device')
    expect(within(panel.getByRole('region', { name: 'Charts waiting to upload' })).getByText('Alice Santos')).toBeInTheDocument()
    await user.click(panel.getByRole('button', { name: 'Sync now' }))
    await waitFor(() => expect(panel.getByRole('status')).toHaveTextContent('Every chart change on this device is saved in the cloud.'))
    expect(cloudChart('patient-a')!.version).toBe(2)
  })

  it('reports a server error, keeps the change waiting, and uploads it on the next attempt', async () => {
    const user = createUser()
    renderDemo()
    await syncButton('Saved to cloud')
    await openChart(user)
    testClinic.failNext('PUT', '/api/charts/patient-a', { status: 500, body: { code: 'internal_error', detail: 'Something went wrong.' } })
    await saveVisit(user, 'Server hiccup.')
    await syncButton('Sync problem · 1 waiting')
    await user.click(screen.getByRole('button', { name: /^Cloud sync:/ }))
    const panel = within(screen.getByRole('dialog', { name: 'Charts on this device' }))
    expect(panel.getByRole('alert')).toHaveTextContent('The clinic server had a problem')
    await user.click(panel.getByRole('button', { name: 'Sync now' }))
    await waitFor(() => expect(cloudChart('patient-a')!.version).toBe(2))
  })

  it('downloads a chart created on another device, and a newer version of a chart this device has not changed', async () => {
    testClinic.seedChart(patient({ id: 'patient-c', name: 'Carlo Reyes', initials: 'CR' }))
    renderDemo()
    await syncButton('Saved to cloud')
    expect(savedPatients().map((item) => item.id)).toEqual(['patient-a', 'patient-b', 'patient-c'])

    testClinic.seedChart(patient({ id: 'patient-b', name: 'Bea Cruz', initials: 'BC', patientNumber: 'PT-10002', phone: '09179876543', email: 'bea@example.test', notes: 'Updated on the tablet' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Cloud sync:/ })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Sync now' })) })
    await waitFor(() => expect(savedPatients()[1].notes).toBe('Updated on the tablet'))
    // A downloaded chart is not uploaded back.
    expect(testClinic.state.charts.find((chart) => chart.id === 'patient-b')!.version).toBe(2)
    expect(storedSync()!.pending).toEqual({})
  })

  it('never lets a download overwrite a chart with offline changes: both versions are kept and the doctor chooses', async () => {
    const user = createUser()
    renderDemo()
    await syncButton('Saved to cloud')
    setConnection(false)
    await openChart(user)
    await saveVisit(user, 'Laptop visit, offline.')
    // Meanwhile another device edits the same chart.
    testClinic.seedChart({ ...patient({ notes: 'Tablet note' }) }, 'device-clinic-tablet')
    setConnection(true)
    await syncButton('1 chart needs review')
    expect(savedPatients()[0].records[0].notes).toBe('Laptop visit, offline.')
    // The cloud keeps the tablet's version as current and this device's copy as a conflict copy.
    expect(cloudChart('patient-a')).toMatchObject({ version: 2, device: 'device-clinic-tablet' })
    const conflictCopy = testClinic.state.chartChanges.find((change) => change.chartId === 'patient-a' && change.outcome === 'conflict')!
    expect((conflictCopy.data as { records: Array<{ notes: string }> }).records[0].notes).toBe('Laptop visit, offline.')

    await user.click(screen.getByRole('button', { name: 'Cloud sync: 1 chart needs review' }))
    const panel = within(screen.getByRole('dialog', { name: 'Charts on this device' }))
    const conflicts = within(panel.getByRole('region', { name: 'Charts that need review' }))
    expect(conflicts.getByText('Alice Santos')).toBeInTheDocument()
    await user.click(conflicts.getByRole('button', { name: "Keep this device's version" }))
    await waitFor(() => expect(cloudChart('patient-a')!.version).toBe(3))
    expect((cloudChart('patient-a')!.chart as { records: Array<{ notes: string }> }).records[0].notes).toBe('Laptop visit, offline.')
    expect(storedSync()!.pending).toEqual({})
  })

  it('switches to the other device’s version only after this device’s copy is in the cloud', async () => {
    const user = createUser()
    renderDemo()
    await syncButton('Saved to cloud')
    setConnection(false)
    await openChart(user)
    await saveVisit(user, 'Laptop visit, offline.')
    testClinic.seedChart({ ...patient({ notes: 'Tablet note' }) }, 'device-clinic-tablet')
    setConnection(true)
    await syncButton('1 chart needs review')
    await user.click(screen.getByRole('button', { name: 'Cloud sync: 1 chart needs review' }))
    const panel = within(screen.getByRole('dialog', { name: 'Charts on this device' }))
    await user.click(panel.getByRole('button', { name: "Use the other device's version" }))
    expect(savedPatients()[0]).toMatchObject({ notes: 'Tablet note', records: [] })
    await syncButton('Saved to cloud')
    expect(cloudChart('patient-a')!.version).toBe(2)
    expect(testClinic.state.chartChanges.some((change) => change.outcome === 'conflict'
      && (change.data as { records: Array<{ notes: string }> }).records[0]?.notes === 'Laptop visit, offline.')).toBe(true)
  })

  it('refuses a demo reset while changes are waiting to upload, and keeps them', async () => {
    const user = createUser()
    renderDemo()
    await syncButton('Saved to cloud')
    setConnection(false)
    await openChart(user)
    await saveVisit(user, 'Not uploaded yet.')
    await user.click(screen.getByRole('button', { name: 'Reset demo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Some chart changes have not reached the cloud yet')
    expect(savedPatients()[0].records[0].notes).toBe('Not uploaded yet.')
    expect(savedPatients()).toHaveLength(2)
  })

  it('remembers waiting changes across a reload and uploads them when the workspace opens again', async () => {
    const user = createUser()
    const view = renderDemo()
    await syncButton('Saved to cloud')
    setConnection(false)
    await openChart(user)
    await saveVisit(user, 'Before reload.')
    await syncButton('Offline · 1 waiting')
    view.unmount()

    setConnection(true)
    renderDemo()
    await syncButton('Saved to cloud')
    expect(cloudChart('patient-a')!.version).toBe(2)
  })

  it('uploads a patient registered at reception', async () => {
    const user = createUser()
    render(<App />)
    await signIntoDemo(user, 'Attendant')
    await syncButton('Saved to cloud')
    await user.click(screen.getByRole('button', { name: 'New walk-in' }))
    const dialog = within(screen.getByRole('dialog', { name: 'New walk-in patient' }))
    await user.type(dialog.getByRole('textbox', { name: /Patient name/ }), 'Carla Diaz')
    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '1995-04-03' } })
    await user.selectOptions(dialog.getByRole('combobox', { name: /Sex/ }), 'Female')
    await user.selectOptions(dialog.getByRole('combobox', { name: /Allergy status/ }), 'none')
    await user.click(dialog.getByRole('button', { name: /^Register/ }))
    await waitFor(() => expect(testClinic.state.charts.some((chart) => (chart.chart as { name: string }).name === 'Carla Diaz')).toBe(true), { timeout: 4000 })
  })

  it('does not sync or download charts on the patient view', async () => {
    const user = createUser()
    render(<App />)
    await signIntoDemo(user, 'Patient')
    await screen.findByRole('heading', { name: /^Welcome, Sofia\.$/ })
    expect(testClinic.state.requests.some((request) => request.path.startsWith('/api/charts'))).toBe(false)
    expect(screen.queryByRole('button', { name: /^Cloud sync:/ })).not.toBeInTheDocument()
  })

  it('starts a fresh browser from the sample charts without uploading them', async () => {
    localStorage.removeItem(storageKeys.patients)
    renderDemo()
    await syncButton('Saved to cloud')
    expect(testClinic.state.charts).toEqual([])
    expect(savedPatients()).toHaveLength(5)
  })

  it('does not upload a fresh browser’s sample charts after a visit that stopped at the sign-in page (regression)', async () => {
    localStorage.removeItem(storageKeys.patients)
    // The first visit never opens a workspace, so no sync runs.
    const first = render(<App />)
    expect(screen.getByRole('button', { name: 'Explore demo workspace' })).toBeInTheDocument()
    first.unmount()
    renderDemo()
    await syncButton('Saved to cloud')
    expect(storedSync()!.pending).toEqual({})
    expect(testClinic.state.charts).toEqual([])
  })

  it('replaces malformed stored sync state with a fresh one that uploads the charts on this device', async () => {
    localStorage.setItem(CHART_SYNC_KEY, '{"deviceId": 1}')
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient(), secondPatient()]))
    renderDemo()
    await syncButton('Saved to cloud')
    expect(testClinic.state.charts).toHaveLength(2)
  })
})

describe('sync status text', () => {
  const view = { phase: 'idle' as const, waiting: 0, conflicts: [], lastSyncedAt: '2026-11-09T01:00:00.000Z' }
  const conflict = { id: 'a', name: 'A', serverVersion: 2, detectedAt: '2026-11-09T01:00:00.000Z', deviceCopyStored: true }

  it('labels each state, with conflicts first', () => {
    expect(syncLabel(view)).toBe('Saved to cloud')
    expect(syncLabel({ ...view, lastSyncedAt: null })).toBe('Not synced yet')
    expect(syncLabel({ ...view, phase: 'syncing' })).toBe('Syncing…')
    expect(syncLabel({ ...view, phase: 'offline' })).toBe('Offline · saved on this device')
    expect(syncLabel({ ...view, phase: 'offline', waiting: 3 })).toBe('Offline · 3 waiting')
    expect(syncLabel({ ...view, waiting: 2 })).toBe('2 waiting to sync')
    expect(syncLabel({ ...view, phase: 'error' })).toBe('Sync problem')
    expect(syncLabel({ ...view, phase: 'error', waiting: 1 })).toBe('Sync problem · 1 waiting')
    expect(syncLabel({ ...view, phase: 'offline', waiting: 2, conflicts: [conflict] })).toBe('1 chart needs review')
    expect(syncLabel({ ...view, conflicts: [conflict, { ...conflict, id: 'b' }] })).toBe('2 charts need review')
  })

  it('explains each state in a sentence', () => {
    expect(syncSentence(view)).toBe('Every chart change on this device is saved in the cloud.')
    expect(syncSentence({ ...view, waiting: 1 })).toBe('1 chart has changes that have not reached the cloud yet.')
    expect(syncSentence({ ...view, phase: 'offline', waiting: 2 })).toMatch(/^No connection\. 2 charts are saved on this device/)
    expect(syncSentence({ ...view, phase: 'offline' })).toMatch(/Everything is saved on this device/)
    expect(syncSentence({ ...view, phase: 'error', waiting: 1 })).toMatch(/1 chart is still saved on this device/)
    expect(syncSentence({ ...view, phase: 'error' })).toMatch(/Nothing is waiting/)
  })
})
