import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import QRCode from 'qrcode'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { patient, storageKeys } from './test/fixtures'
import { testClinic } from './test/testClinic'
import { createUser, fillCheckIn, joinPreview, openQueue, renderDemo, resetClinicState, savedPatients, savedQueue, secondPatient, seedBaseStorage, seedQueue, signIntoDemo, type SeedEntry } from './test/helpers'

// The queue, intake session and check-in are on the clinic server. These tests read and change them through the
// contract fake, and check what the browser shows, including the chart each consultation links in this browser.

beforeEach(() => {
  seedBaseStorage()
})

describe('daily walk-in queue and check-in boundaries', () => {
  it('links check-in, consultation, prescription, and history to one encounter without triage', async () => {
    const user = createUser()
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient({ notes: 'Existing live-saved interview draft.' }), secondPatient()]))
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Generate today’s QR' }))
    await screen.findByAltText('QR code for today’s patient check-in')

    await joinPreview(user, 'Alice Santos', '0917-123-4567')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('R-001'))
    expect(savedPatients()).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))

    await joinPreview(user, 'alice santos', '09171234567')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('R-001'))
    expect(savedQueue().entries).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))

    await joinPreview(user, 'Unknown Sex Demo', '0917-987-6543', 'Unknown')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('R-002'))
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))

    expect(await screen.findByText('Alice Santos')).toBeInTheDocument()
    expect(savedQueue().entries.map((entry) => entry.stage)).toEqual(['ready', 'ready'])
    await user.click(screen.getAllByRole('button', { name: 'Start consultation' })[0])
    const consultation = await screen.findByRole('dialog', { name: 'Complete visit' })
    // Starting the consultation links this ticket to a local chart. Check-in itself never creates one.
    const linked = savedPatients().find((item) => item.name === 'Alice Santos')!
    expect(linked).toMatchObject({ allergyStatus: 'unknown', allergy: 'Not recorded', phone: '09171234567' })
    expect(savedQueue().entries[0].patientId).toBe(linked.id)

    await user.type(within(consultation).getByRole('textbox', { name: /Assessment \/ diagnosis/ }), 'Tension headache')
    await user.type(within(consultation).getByRole('textbox', { name: /Consultation notes/ }), 'Rest and hydration discussed')
    await user.click(within(consultation).getByRole('checkbox', { name: /reviewed the allergy information/ }))
    await user.click(within(consultation).getByText('Add prescription to this encounter (optional draft)'))
    await user.type(within(consultation).getByRole('textbox', { name: 'Medication' }), 'Demo analgesic')
    await user.type(within(consultation).getByRole('textbox', { name: 'Directions' }), 'Take as directed in this synthetic demo')
    expect(within(consultation).getByRole('button', { name: 'Save visit to patient history' })).toBeDisabled()

    await user.selectOptions(within(consultation).getByRole('combobox', { name: /Confirmed allergy status/ }), 'none')
    await user.click(within(consultation).getByRole('button', { name: 'Save visit to patient history' }))
    await waitFor(() => expect(savedQueue().entries.map((entry) => entry.stage)).toEqual(['complete', 'ready']))
    expect(savedQueue().entries[0]).toMatchObject({ status: 'completed', encounterId: savedQueue().entries[0].id })

    const linkedPatient = savedPatients().find((item) => item.id === savedQueue().entries[0].patientId)!
    expect(linkedPatient).toMatchObject({ allergyStatus: 'none', allergy: 'No known allergies', notes: '' })
    expect(linkedPatient.records[0]).toMatchObject({ diagnosis: 'Tension headache', notes: 'Existing live-saved interview draft.\n\nRest and hydration discussed', encounterId: savedQueue().entries[0].id })
    expect(linkedPatient.prescriptions[0]).toMatchObject({ medication: 'Demo analgesic', encounterId: savedQueue().entries[0].id })

    await user.click(screen.getByRole('button', { name: 'View history' }))
    expect(screen.getByRole('heading', { level: 1, name: linkedPatient.name })).toBeInTheDocument()
    expect(screen.getByText(/Tension headache/)).toBeInTheDocument()
  })

  it('enforces one active consultation and returns a set-aside or called patient to ready waiting', async () => {
    const readyEntry = (id: string, number: string, name: string, patientId: string): SeedEntry => ({
      id, number, name, phone: '09171234567', joinedAt: new Date().toISOString(), status: 'waiting',
      patientId, birthDate: '1990-05-10', reportedAllergyStatus: 'none', reportedAllergy: '', stage: 'ready',
    })
    seedQueue({ entries: [
      { ...readyEntry('q-1', 'R-001', 'Alice Santos', 'patient-a'), status: 'called' },
      readyEntry('q-2', 'R-002', 'Bea Cruz', 'patient-b'),
    ] })
    const user = createUser()
    renderDemo()
    await openQueue(user)

    await user.click((await screen.findAllByRole('button', { name: 'Start consultation' }))[0])
    expect(await screen.findByRole('dialog', { name: 'Complete visit' })).toBeInTheDocument()
    // Once the server confirms the consultation, the first row shows "In consultation" and the other start is blocked.
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Start consultation' })).toHaveLength(1))
    expect(screen.getByRole('button', { name: 'Start consultation' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Continue later' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(savedQueue().entries[0]).toMatchObject({ status: 'waiting', stage: 'ready' }))
    expect(screen.getByRole('button', { name: 'Call next' })).toBeEnabled()
    screen.getAllByRole('button', { name: 'Start consultation' }).forEach((button) => expect(button).toBeEnabled())
  })

  it('rejects invalid check-in inputs, expired/wrong tokens, and midnight rollover without issuing tickets', async () => {
    seedQueue({ date: '2000-01-01' })
    window.history.replaceState({}, '', '/?queue=test-daily-token')
    const view = renderDemo()
    expect(await screen.findByRole('alert')).toHaveTextContent('This check-in link isn’t valid')
    expect(screen.queryByRole('button', { name: 'Get my queue number' })).not.toBeInTheDocument()
    view.unmount()

    seedQueue({})
    window.history.replaceState({}, '', '/?queue=not-the-token')
    const wrongView = renderDemo()
    expect(await screen.findByRole('alert')).toHaveTextContent('This check-in link isn’t valid')
    wrongView.unmount()

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-09T23:59:00'))
    seedQueue({})
    window.history.replaceState({}, '', '/?queue=test-daily-token')
    const user = createUser()
    renderDemo()

    await user.type(await screen.findByRole('textbox', { name: /Full name/ }), 'Late arrival')
    await user.type(screen.getByRole('textbox', { name: /Phone number/ }), 'no-digits')
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="date"]')!, { target: { value: '1990-05-10' } })
    await user.selectOptions(screen.getByRole('combobox', { name: /Sex/ }), 'Female')
    await user.selectOptions(screen.getByRole('combobox', { name: /Allergy status/ }), 'none')
    fireEvent.submit(screen.getByRole('button', { name: 'Get my queue number' }).closest('form')!)
    expect(screen.getByRole('alert')).toHaveTextContent('Enter your name, phone, valid date of birth, sex, and allergy details when known.')
    expect(testClinic.state.tickets).toHaveLength(0)
    expect(savedPatients()).toHaveLength(2)

    await user.clear(screen.getByRole('textbox', { name: /Phone number/ }))
    await user.type(screen.getByRole('textbox', { name: /Phone number/ }), '09171234567')
    vi.setSystemTime(new Date('2026-11-10T00:01:00'))
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This check-in link isn’t valid')
    expect(testClinic.state.tickets).toHaveLength(0)
  })

  it('shows tickets another device adds on the next poll, without a reload', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date(2026, 10, 9, 9, 0, 0))
    seedQueue({})
    const user = createUser()
    renderDemo()
    await openQueue(user)
    expect(await screen.findByText('No patients in line yet')).toBeInTheDocument()

    // Another device checks a patient in through the public link.
    testClinic.handle('POST', '/api/intake/test-daily-token/check-in', JSON.stringify({
      name: 'Remote Arrival', phone: '0917 000 1111', birthDate: '1990-05-10', sex: 'Female', allergyStatus: 'unknown',
    }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000)
    })
    await vi.waitFor(() => expect(screen.getByText('Remote Arrival')).toBeInTheDocument())
    expect(document.querySelector('.queue-number')).toHaveTextContent('R-001')
  })

  it('shows the QR code for the server-reported check-in address, and falls back to this page’s origin without one', async () => {
    testClinic.setPublicAppUrl('http://192.0.2.10:5173')
    const user = createUser()
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Generate today’s QR' }))
    await screen.findByAltText('QR code for today’s patient check-in')
    const encoded = `http://192.0.2.10:5173/?queue=${savedQueue().token}`
    expect(QRCode.toDataURL).toHaveBeenLastCalledWith(encoded, expect.anything())
    expect(document.querySelector('#print-daily-qr > small')).toHaveTextContent(encoded)
    cleanup()

    testClinic.setPublicAppUrl(null)
    testClinic.reset()
    seedBaseStorage()
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Generate today’s QR' }))
    await screen.findByAltText('QR code for today’s patient check-in')
    expect(QRCode.toDataURL).toHaveBeenLastCalledWith(`${window.location.origin}/?queue=${savedQueue().token}`, expect.anything())
  })

  it('shows a visible banner and no queue when the clinic server cannot be reached, and retries on request', async () => {
    seedQueue({})
    testClinic.failNext('GET', '/api/queue/today')
    const user = createUser()
    renderDemo()
    await openQueue(user)
    const banner = await screen.findByRole('alert')
    expect(banner).toHaveTextContent('Today’s queue can’t be loaded')
    expect(banner).toHaveTextContent('cannot be reached right now')
    expect(document.querySelector('.queue-table')).toBeNull()
    expect(screen.queryByText('No patients in line yet')).not.toBeInTheDocument()

    await user.click(within(banner).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
    expect(screen.getByText('No patients in line yet')).toBeInTheDocument()
  })

  it('reports a server failure as a banner, never as the last good list', async () => {
    seedQueue({ entries: [{ id: 'q-live', number: 'R-001', name: 'Live Patient', joinedAt: new Date().toISOString(), status: 'waiting' }] })
    const user = createUser()
    renderDemo()
    await openQueue(user)
    expect(await screen.findByText('Live Patient')).toBeInTheDocument()

    testClinic.failNext('GET', '/api/queue/today', { status: 503, body: { code: 'database_unavailable', detail: 'The clinic database is unavailable.' } })
    // Re-opening the view reads the queue again at once, which hits the failure.
    await user.click(screen.getByRole('button', { name: /^Overview/ }))
    await user.click(screen.getByRole('button', { name: /^Daily queue/ }))
    // The queue is read by the app-level poll, which may run first; wait for the failure it reports.
    expect(await screen.findByRole('alert', undefined, { timeout: 5000 })).toHaveTextContent('The clinic server had a problem')
    expect(screen.queryByText('Live Patient')).not.toBeInTheDocument()
  })
})

describe('SRS INT-01 and QUE-01: intake controls, QR rotation, and closing times', () => {
  it('pauses/resumes intake, rotates QR while keeping tickets and pause state, and keeps current QR on cancel', async () => {
    const user = createUser()
    const view = renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Generate today’s QR' }))
    await joinPreview(user, 'Alice Santos', '09171234567')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('R-001'))
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))
    const previousToken = savedQueue().token

    await user.click(await screen.findByRole('button', { name: 'Pause check-in' }))
    await waitFor(() => expect(savedQueue().isOpen).toBe(false))
    await user.click(screen.getByRole('button', { name: 'Preview patient check-in' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Check-in is paused'))
    expect(screen.queryByRole('button', { name: 'Get my queue number' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))

    await user.click(screen.getByRole('button', { name: 'Rotate QR' }))
    await user.click(screen.getByRole('button', { name: 'Keep current QR' }))
    expect(savedQueue().token).toBe(previousToken)

    await user.click(screen.getByRole('button', { name: 'Rotate QR' }))
    await user.click(screen.getByRole('button', { name: 'Replace QR code' }))
    await waitFor(() => expect(savedQueue().token).not.toBe(previousToken))
    const rotated = savedQueue()
    expect(rotated.isOpen).toBe(false)
    expect(rotated.entries).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Reopen check-in' }))
    await waitFor(() => expect(savedQueue().isOpen).toBe(true))
    await user.click(screen.getByRole('button', { name: 'Preview patient check-in' }))
    expect(await screen.findByRole('button', { name: 'Get my queue number' })).toBeEnabled()
    view.unmount()

    window.history.replaceState({}, '', `/?queue=${previousToken}`)
    renderDemo()
    expect(await screen.findByRole('alert')).toHaveTextContent('This check-in link isn’t valid')
  })

  it('closes on the clock, lets the doctor extend closing time, and displays expired state at reception', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(new Date(2026, 10, 9, 16, 50, 0))
    seedQueue({ closesAt: '17:00' })
    const view = renderDemo()
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Daily queue/ }))
    await vi.waitFor(() => expect(screen.getByText('Accepting check-ins')).toBeInTheDocument())

    await act(async () => {
      vi.setSystemTime(new Date(2026, 10, 9, 17, 0, 30))
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await vi.waitFor(() => expect(screen.getByText('Closed at 17:00')).toBeInTheDocument())

    fireEvent.change(screen.getByRole('combobox', { name: 'Closing time' }), { target: { value: '18:00' } })
    await vi.waitFor(() => expect(screen.getByText('Accepting check-ins')).toBeInTheDocument())
    expect(savedQueue().closesAt).toBe('18:00')

    await act(async () => {
      vi.setSystemTime(new Date(2026, 10, 9, 18, 5, 0))
      await vi.advanceTimersByTimeAsync(30_000)
    })
    await vi.waitFor(() => expect(screen.getByText('Closed at 18:00')).toBeInTheDocument())
    view.unmount()

    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 9, 18, 5, 0))
    const user = createUser()
    render(<App />)
    await signIntoDemo(user, 'Attendant')
    expect(await screen.findByText('Closed at 18:00')).toBeInTheDocument()
    expect(screen.getByText(/Only the doctor can change the closing time/)).toBeInTheDocument()
  })

  it('ends and reopens intake accurately across open, paused, and expired states and restricts Attendant controls', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 9, 17, 30, 0))
    seedQueue({ ended: true, closesAt: '17:00' })
    const user = createUser()
    render(<App />)
    await signIntoDemo(user, 'Attendant')
    expect(await screen.findByText('Intake is closed for today. Only the doctor can reopen it.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Resume check-in|Pause check-in|Reopen intake/ })).not.toBeInTheDocument()
    cleanup()

    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Reopen intake' }))
    expect(await screen.findByText(/Intake reopened, but the closing time has passed/)).toBeInTheDocument()
    expect(savedQueue().ended).toBe(false)
    cleanup()

    // The contract's "open" resumes a paused day as well, so a reopened day reads as open unless its closing time has passed.
    seedQueue({ ended: true, isOpen: false })
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Reopen intake' }))
    expect(await screen.findByText('Intake reopened. Patients can check in again.')).toBeInTheDocument()
    expect(savedQueue().isOpen).toBe(true)
    cleanup()

    vi.setSystemTime(new Date(2026, 10, 9, 9, 0, 0))
    seedQueue({})
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'End today’s intake' }))
    await user.click(screen.getByRole('button', { name: 'End intake for today' }))
    await waitFor(() => expect(savedQueue().token).toBeTruthy())
    await user.click(screen.getByRole('button', { name: 'Preview patient check-in' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Check-in for today has ended'))
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))
    await user.click(await screen.findByRole('button', { name: 'Reopen intake' }))
    await user.click(screen.getByRole('button', { name: 'Preview patient check-in' }))
    expect(await screen.findByRole('button', { name: 'Get my queue number' })).toBeEnabled()
  })

  it('carries check-in reason and symptoms to the queue, optional triage, and consultation', async () => {
    const user = createUser()
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Generate today’s QR' }))
    await user.click(screen.getByRole('button', { name: 'Preview patient check-in' }))
    await fillCheckIn(user, 'Alice Santos', 'Headache', 'Throbbing pain')
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    expect(await screen.findByTestId('check-in-receipt')).toHaveTextContent('R-001')
    expect(savedQueue().entries[0]).toMatchObject({ reportedReason: 'Headache', reportedSymptoms: 'Throbbing pain' })
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))

    expect(await screen.findByText(/Reported: Headache — Throbbing pain/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Start consultation' }))
    const consult = within(await screen.findByRole('dialog', { name: 'Complete visit' }))
    expect(consult.getByText('Headache')).toBeInTheDocument()
    expect(consult.getByRole('textbox', { name: 'Symptoms' })).toHaveValue('Throbbing pain')
    await user.click(consult.getByRole('button', { name: 'Continue later' }))
    cleanup()

    render(<App />)
    await signIntoDemo(user, 'Attendant')
    await user.click(await screen.findByRole('button', { name: 'Record triage' }))
    const triage = within(screen.getByRole('dialog', { name: 'Record triage' }))
    expect(triage.getByLabelText(/Chief complaint/)).toHaveValue('Headache')
    await user.clear(triage.getByLabelText(/Chief complaint/))
    await user.type(triage.getByLabelText(/Blood pressure/), '120/80')
    await user.selectOptions(triage.getByRole('combobox', { name: /Confirmed allergy status/ }), 'none')
    await user.click(triage.getByRole('checkbox', { name: /confirmed their identity/ }))
    await user.click(triage.getByRole('button', { name: 'Save triage & hand off' }))
    await waitFor(() => expect(savedQueue().entries[0].triage).toMatchObject({ complaint: '', bloodPressure: '120/80' }))
  })
})

describe('SRS ALL-01 and TRI-01: allergy reconciliation across triage and consultation', () => {
  const triageDone = { complaint: 'Headache', notes: '', bloodPressure: '', weight: '', temperature: '' }
  const allergyEntry = (overrides: Partial<SeedEntry> = {}): SeedEntry => ({
    id: 'q-allergy', number: 'R-001', name: 'Alice Santos', phone: '09171234567', joinedAt: new Date().toISOString(),
    status: 'waiting', patientId: 'patient-a', stage: 'triage', reportedAllergyStatus: 'none', reportedAllergy: '', ...overrides,
  })
  const documentedPatient = () => [patient({ allergy: 'Penicillin', allergyStatus: 'known' }), secondPatient()]

  async function recordTriage(user: ReturnType<typeof createUser>, status: string, details?: string) {
    await user.click(await screen.findByRole('button', { name: 'Record triage' }))
    const dialog = within(screen.getByRole('dialog', { name: 'Record triage' }))
    await user.type(dialog.getByLabelText(/Chief complaint/), 'Headache')
    await user.selectOptions(dialog.getByRole('combobox', { name: /Confirmed allergy status/ }), status)
    if (details) await user.type(dialog.getByRole('textbox', { name: /Confirmed allergies/ }), details)
    await user.click(dialog.getByRole('checkbox', { name: /verified the allergy status/ }))
    await user.click(dialog.getByRole('button', { name: 'Save triage & hand off' }))
  }

  it('requires details for known allergies at triage, merges new ones, and flags discrepancies for the doctor', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify(documentedPatient()))
    seedQueue({ entries: [allergyEntry()] })
    const user = createUser()
    const view = render(<App />)
    await signIntoDemo(user, 'Attendant')
    await recordTriage(user, 'known', '   ')
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent('Enter the confirmed allergy details')
    await user.clear(within(screen.getByRole('dialog')).getByRole('textbox', { name: /Confirmed allergies/ }))
    await user.type(within(screen.getByRole('dialog')).getByRole('textbox', { name: /Confirmed allergies/ }), 'Latex, penicillin')
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save triage & hand off' }))
    await waitFor(() => expect(savedPatients().find((item) => item.id === 'patient-a')).toMatchObject({ allergyStatus: 'known', allergy: 'Penicillin, Latex' }))
    view.unmount()
    resetClinicState()
    localStorage.setItem(storageKeys.patients, JSON.stringify(documentedPatient()))
    seedQueue({ entries: [allergyEntry()] })
    render(<App />)
    await signIntoDemo(user, 'Attendant')
    await recordTriage(user, 'none')
    await waitFor(() => expect(savedQueue().entries[0]).toMatchObject({ allergyDiscrepancy: { reportedStatus: 'none', documentedAllergy: 'Penicillin' } }))
    expect(savedPatients().find((item) => item.id === 'patient-a')).toMatchObject({ allergyStatus: 'known', allergy: 'Penicillin' })
  })

  it('requires doctor keep/remove decision with reason on conflict, skips confirmation when triaged, and supports non-FIFO start', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify(documentedPatient()))
    seedQueue({ entries: [
      allergyEntry({ id: 'q-1', stage: 'ready', triage: triageDone, allergyDiscrepancy: { reportedStatus: 'none', documentedAllergy: 'Penicillin' } }),
      allergyEntry({ id: 'q-2', number: 'R-002', name: 'Bea Cruz', patientId: 'patient-b', stage: 'ready', reportedAllergyStatus: 'known', reportedAllergy: 'Latex', reportedReason: 'Chest tightness' }),
    ] })
    const user = createUser()
    renderDemo()
    await openQueue(user)

    await user.click((await screen.findAllByRole('button', { name: 'Start consultation' }))[1])
    const consultDialog = await screen.findByRole('dialog', { name: 'Complete visit' })
    expect(consultDialog).toHaveTextContent('Bea Cruz')
    let dialog = within(consultDialog)
    await user.type(dialog.getByRole('textbox', { name: /Assessment \/ diagnosis/ }), 'Chest review')
    await user.type(dialog.getByRole('textbox', { name: /Consultation notes/ }), 'Checked')
    await user.click(dialog.getByRole('checkbox', { name: /reviewed the allergy information/ }))
    await user.selectOptions(dialog.getByRole('combobox', { name: /Confirmed allergy status/ }), 'known')
    await user.type(dialog.getByRole('textbox', { name: /Confirmed allergies/ }), 'Latex')
    await user.click(dialog.getByRole('button', { name: 'Save visit to patient history' }))
    await waitFor(() => expect(savedPatients().find((item) => item.name === 'Bea Cruz')).toMatchObject({ allergyStatus: 'known', allergy: 'Latex' }))

    await user.click(screen.getByRole('button', { name: 'Start consultation' }))
    dialog = within(await screen.findByRole('dialog', { name: 'Complete visit' }))
    expect(dialog.queryByRole('combobox', { name: /Confirmed allergy status/ })).not.toBeInTheDocument()
    await user.type(dialog.getByRole('textbox', { name: /Assessment \/ diagnosis/ }), 'Allergic rhinitis')
    await user.type(dialog.getByRole('textbox', { name: /Consultation notes/ }), 'Reviewed skin test')
    await user.click(dialog.getByRole('checkbox', { name: /reviewed the allergy information/ }))
    expect(dialog.getByRole('button', { name: 'Save visit to patient history' })).toBeDisabled()

    await user.click(dialog.getByRole('radio', { name: /Remove documented allergy/ }))
    expect(dialog.getByRole('button', { name: 'Save visit to patient history' })).toBeDisabled()
    await user.type(dialog.getByRole('textbox', { name: /Reason for removing/ }), 'Penicillin ruled out by clinical history')
    await user.click(dialog.getByRole('button', { name: 'Save visit to patient history' }))
    await waitFor(() => expect(savedPatients().find((item) => item.id === 'patient-a')).toMatchObject({ allergyStatus: 'none', allergy: 'No known allergies' }))
    const chart = savedPatients().find((item) => item.id === 'patient-a')!
    expect(chart.records[0].allergyReview).toEqual({ decision: 'removed', reportedStatus: 'none', documentedAllergy: 'Penicillin', reason: 'Penicillin ruled out by clinical history' })
  })

  it('reconciles untriaged doctor allergy confirmation without erasing documented allergies', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify(documentedPatient()))
    seedQueue({ entries: [allergyEntry({ stage: 'ready' })] })
    const user = createUser()
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Start consultation' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Complete visit' }))
    await user.type(dialog.getByRole('textbox', { name: /Assessment \/ diagnosis/ }), 'Tension headache')
    await user.type(dialog.getByRole('textbox', { name: /Consultation notes/ }), 'Rest advised')
    await user.click(dialog.getByRole('checkbox', { name: /reviewed the allergy information/ }))

    await user.selectOptions(dialog.getByRole('combobox', { name: /Confirmed allergy status/ }), 'none')
    expect(dialog.getByText('Allergy difference to review')).toBeInTheDocument()
    await user.click(dialog.getByRole('radio', { name: /Keep documented allergy/ }))
    await user.click(dialog.getByRole('button', { name: 'Save visit to patient history' }))
    await waitFor(() => expect(savedPatients().find((item) => item.id === 'patient-a')!.records).toHaveLength(1))
    const chart = savedPatients().find((item) => item.id === 'patient-a')!
    expect(chart).toMatchObject({ allergyStatus: 'known', allergy: 'Penicillin' })
    expect(chart.records[0].allergyReview).toEqual({ decision: 'kept', reportedStatus: 'none', documentedAllergy: 'Penicillin', reason: '' })
  })
  it('completes a consultation with handwritten notes only and joins them with the handwritten interview draft', async () => {
    const draft = [{ w: 3, p: [10, 10, 200, 20] }]
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient({ notesInk: draft }), secondPatient()]))
    seedQueue({ entries: [allergyEntry({ id: 'q-1', stage: 'ready', triage: triageDone })] })
    const user = createUser()
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Start consultation' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Complete visit' }))
    await user.type(dialog.getByRole('textbox', { name: /Assessment \/ diagnosis/ }), 'Tension headache')
    expect(dialog.getByRole('textbox', { name: /Consultation notes/ })).toBeRequired()

    fireEvent.pointerDown(dialog.getByRole('textbox', { name: /Consultation notes/ }), { pointerType: 'pen' })
    await user.click(screen.getByRole('button', { name: 'Write' }))
    const page = screen.getByRole('application', { name: 'Consultation notes, handwriting page' })
    fireEvent.pointerDown(page, { pointerId: 1, pointerType: 'pen', clientX: 20, clientY: 30, pressure: 0.5, button: 0 })
    fireEvent.pointerMove(page, { pointerId: 1, pointerType: 'pen', clientX: 120, clientY: 40, pressure: 0.5 })
    fireEvent.pointerUp(page, { pointerId: 1, pointerType: 'pen' })
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(dialog.getByRole('textbox', { name: /Consultation notes/ })).not.toBeRequired()

    await user.click(dialog.getByRole('checkbox', { name: /reviewed the allergy information/ }))
    await user.click(dialog.getByRole('button', { name: 'Save visit to patient history' }))
    await waitFor(() => expect(savedPatients().find((item) => item.id === 'patient-a')!.records).toHaveLength(1))
    const chart = savedPatients().find((item) => item.id === 'patient-a')!
    expect(chart.records[0]).toMatchObject({ diagnosis: 'Tension headache', notes: '' })
    expect(chart.records[0].handwriting?.notes).toHaveLength(2)
    expect(chart.records[0].handwriting?.notes?.[0]).toEqual(draft[0])
    expect(chart.notesInk).toBeUndefined()
  })

  it('writes consultation notes in a tablet notebook without closing the consultation on Escape', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient(), secondPatient()]))
    seedQueue({ entries: [allergyEntry({ id: 'q-1', stage: 'ready', triage: triageDone })] })
    const user = createUser()
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Start consultation' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Complete visit' }))
    await user.type(dialog.getByRole('textbox', { name: /Assessment \/ diagnosis/ }), 'Tension headache')

    fireEvent.pointerDown(dialog.getByRole('textbox', { name: /Consultation notes/ }), { pointerType: 'pen' })
    await user.type(screen.getByRole('textbox', { name: 'Consultation notes, notebook page' }), 'Rest and hydration discussed')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Consultation notes notebook' })).not.toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Complete visit' })).toBeInTheDocument()
    expect(dialog.getByRole('textbox', { name: /Consultation notes/ })).toHaveValue('Rest and hydration discussed')

    await user.click(dialog.getByRole('checkbox', { name: /reviewed the allergy information/ }))
    await user.click(dialog.getByRole('button', { name: 'Save visit to patient history' }))
    await waitFor(() => expect(savedPatients().find((item) => item.id === 'patient-a')!.records[0]).toMatchObject({ diagnosis: 'Tension headache', notes: 'Rest and hydration discussed' }))
  })
})

describe('SRS QUE-04 and QUE-05: queue lanes and manual entry', () => {
  const waitingTicket = (overrides: Partial<SeedEntry>): SeedEntry => ({
    id: 'q-x', number: 'R-001', name: 'Alice Santos', phone: '09171234567', joinedAt: '2026-11-09T01:00:00.000Z',
    status: 'waiting', patientId: 'patient-a', stage: 'ready', lane: 'regular', ...overrides,
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 9, 9, 0, 0))
  })

  it('orders priority lane ahead of adults, updates patient queue standing without leaking names, and keeps legacy tickets working', async () => {
    seedQueue({ entries: [
      waitingTicket({ id: 'q-adult', number: 'R-001', name: 'Alice Santos', joinedAt: '2026-11-09T00:50:00.000Z' }),
      waitingTicket({ id: 'q-senior', number: 'P-001', name: 'Bea Cruz', patientId: 'patient-b', lane: 'priority', birthDate: '1950-01-01', joinedAt: '2026-11-09T00:55:00.000Z' }),
    ] })
    const user = createUser()
    renderDemo()
    await openQueue(user)
    await waitFor(() => expect(document.querySelectorAll('.queue-table-row')).toHaveLength(2))
    const rows = document.querySelectorAll('.queue-table-row')
    expect(rows[0]).toHaveTextContent('Bea Cruz')
    expect(rows[0]).toHaveTextContent('Senior')
    expect(rows[1]).toHaveTextContent('Alice Santos')
    await user.click(screen.getByRole('button', { name: 'Call next' }))
    await waitFor(() => expect(savedQueue().entries.map((entry) => entry.status)).toEqual(['waiting', 'called']))
    cleanup()

    render(<App />)
    await signIntoDemo(user, 'Patient')
    const summary = await screen.findByLabelText('Today’s queue')
    expect(within(summary).getByTestId('patient-serving-number')).toHaveTextContent('P-001')
    expect(within(summary).getByTestId('patient-waiting-count')).toHaveTextContent('1')
    expect(screen.queryByText(/Bea Cruz|Alice Santos/)).not.toBeInTheDocument()
    cleanup()

    resetClinicState()
    seedQueue({ entries: [{
      id: 'q-old', number: 'R-001', name: 'Alice Santos', phone: '09171234567', joinedAt: '2026-11-09T00:50:00.000Z', status: 'waiting', patientId: 'patient-a', stage: 'ready',
    }] })
    renderDemo()
    await openQueue(user)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Call next' })).toBeEnabled())
    expect(document.querySelector('.queue-lane-badge')).toBeNull()
  })

  it('allows manual urgent/non-urgent entry across intake states, rejects invalid or duplicate entries, and blocks patients', async () => {
    const user = createUser()
    renderDemo()
    await openQueue(user)
    await user.click(screen.getByRole('button', { name: 'Add patient manually' }))

    let dialog = within(screen.getByRole('dialog', { name: /Add patient to today’s queue/ }))
    await user.click(dialog.getByRole('checkbox', { name: /Urgent or emergency/ }))
    await user.type(dialog.getByRole('textbox', { name: /Patient name/ }), 'Emergency Case')
    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '1990-05-10' } })
    await user.selectOptions(dialog.getByRole('combobox', { name: /Sex/ }), 'Male')
    await user.click(dialog.getByRole('button', { name: 'Add as urgent' }))
    expect(dialog.getByRole('alert')).toHaveTextContent('Enter why this patient is urgent.')
    expect(testClinic.state.tickets).toHaveLength(0)

    await user.type(dialog.getByRole('textbox', { name: /Why is this urgent/ }), 'Chest pain')
    await user.click(dialog.getByRole('button', { name: 'Add as urgent' }))
    await waitFor(() => expect(savedQueue().entries[0]).toMatchObject({ number: 'U-001', lane: 'urgent', addedBy: 'Doctor', reportedReason: 'Chest pain' }))
    // No intake session was opened, and the server does not open one for a manual ticket.
    expect(testClinic.state.session).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Add patient manually' }))
    dialog = within(screen.getByRole('dialog', { name: /Add patient to today’s queue/ }))
    await user.type(dialog.getByRole('textbox', { name: /Patient name/ }), 'Alice Santos')
    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '1990-05-10' } })
    await user.selectOptions(dialog.getByRole('combobox', { name: /Sex/ }), 'Female')
    await user.type(dialog.getByRole('textbox', { name: /Phone/ }), '0917 123 4567')
    await user.click(dialog.getByRole('button', { name: 'Add to queue' }))
    await waitFor(() => expect(savedQueue().entries).toHaveLength(2))
    // Charts are linked when a consultation starts, not when a ticket is added by hand.
    expect(savedPatients()).toHaveLength(2)
    expect(savedQueue().entries[1].patientId).toBeUndefined()

    await user.click(screen.getByRole('button', { name: 'Add patient manually' }))
    dialog = within(screen.getByRole('dialog', { name: /Add patient to today’s queue/ }))
    await user.type(dialog.getByRole('textbox', { name: /Patient name/ }), 'alice santos')
    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '1990-05-10' } })
    await user.selectOptions(dialog.getByRole('combobox', { name: /Sex/ }), 'Female')
    await user.type(dialog.getByRole('textbox', { name: /Phone/ }), '09171234567')
    await user.click(dialog.getByRole('button', { name: 'Add to queue' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent('already in today’s queue as R-001')
    await user.click(dialog.getByRole('button', { name: 'Cancel' }))

    await user.click(screen.getByRole('button', { name: 'Call next' }))
    await waitFor(() => expect(savedQueue().entries.find((item) => item.status === 'called')?.number).toBe('U-001'))
    cleanup()

    render(<App />)
    await signIntoDemo(user, 'Attendant')
    await user.click(screen.getByRole('button', { name: 'Add to queue' }))
    dialog = within(screen.getByRole('dialog', { name: /Add patient to today’s queue/ }))
    await user.type(dialog.getByRole('textbox', { name: /Patient name/ }), 'Walk In Attendant')
    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '1990-05-10' } })
    await user.selectOptions(dialog.getByRole('combobox', { name: /Sex/ }), 'Female')
    await user.click(dialog.getByRole('button', { name: 'Add to queue' }))
    await waitFor(() => expect(savedQueue().entries.at(-1)).toMatchObject({ addedBy: 'Attendant', number: 'R-002' }))
    cleanup()

    render(<App />)
    await signIntoDemo(user, 'Patient')
    expect(screen.queryByRole('button', { name: /Add to queue|Add patient manually/ })).not.toBeInTheDocument()
  })

  it('sends the queue changes to the server and shows the result the server confirms', async () => {
    seedQueue({ entries: [waitingTicket({ id: 'q-call', number: 'R-001', name: 'Alice Santos' })] })
    const user = createUser()
    renderDemo()
    await openQueue(user)
    const patch = vi.spyOn(globalThis, 'fetch')
    await user.click(await screen.findByRole('button', { name: 'Call next' }))
    await waitFor(() => expect(savedQueue().entries[0].status).toBe('called'))
    const sent = patch.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(sent?.[0]).toBe('/api/queue/q-call')
    expect(JSON.parse(String(sent?.[1]?.body))).toEqual({ status: 'called' })
  })

  it('writes nothing to the chart when the server refuses to complete the visit', async () => {
    const user = createUser()
    renderDemo()
    await openQueue(user)
    await user.click(await screen.findByRole('button', { name: 'Generate today’s QR' }))
    await joinPreview(user, 'Alice Santos', '09171234567')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('R-001'))
    await user.click(screen.getByRole('button', { name: 'Back to clinic' }))
    await user.click(await screen.findByRole('button', { name: 'Start consultation' }))
    const consultation = within(await screen.findByRole('dialog', { name: 'Complete visit' }))
    const chartsBefore = savedPatients()
    await user.type(consultation.getByRole('textbox', { name: /Assessment \/ diagnosis/ }), 'Tension headache')
    await user.type(consultation.getByRole('textbox', { name: /Consultation notes/ }), 'Rest and hydration discussed')
    await user.click(consultation.getByRole('checkbox', { name: /reviewed the allergy information/ }))
    await user.selectOptions(consultation.getByRole('combobox', { name: /Confirmed allergy status/ }), 'none')
    expect(consultation.getByRole('button', { name: 'Save visit to patient history' })).toBeEnabled()

    // Another device finished this ticket first: the server refuses, and this browser must not record a visit.
    const ticketId = savedQueue().entries[0].id
    testClinic.failNext('PATCH', `/api/queue/${ticketId}`, { status: 409, body: { code: 'invalid_transition', detail: 'A completed ticket cannot be changed.' } })
    await user.click(consultation.getByRole('button', { name: 'Save visit to patient history' }))
    expect(await screen.findByText('That change is not allowed for this ticket right now. Refresh the queue and try again.')).toBeInTheDocument()
    expect(savedPatients()).toEqual(chartsBefore)
    expect(savedPatients().every((item) => item.records.every((record) => record.diagnosis !== 'Tension headache'))).toBe(true)
    expect(savedQueue().entries[0]).toMatchObject({ status: 'waiting', stage: 'consulting' })
  })

  it('keeps an error message on screen for its full time even when it follows an info message', async () => {
    // Regression: every message's timer cleared whichever message was showing, so an info message's 2.8 s timer hid a
    // later error after a fraction of its 5.2 s.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      const user = createUser({ advanceTimers: vi.advanceTimersByTime })
      renderDemo()
      await openQueue(user)
      await user.click(await screen.findByRole('button', { name: 'Generate today’s QR' }))
      expect(await screen.findByText('Today’s QR code is ready. Check-in is open.')).toBeInTheDocument()
      testClinic.failNext('POST', '/api/intake/today', { status: 500, body: { code: 'internal_error', detail: 'Something went wrong.' } })
      await user.click(await screen.findByRole('button', { name: 'Pause check-in' }))
      const message = 'The clinic server had a problem. Nothing has been confirmed. Try again in a moment.'
      expect(await screen.findByText(message)).toBeInTheDocument()

      await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
      expect(screen.getByText(message)).toBeInTheDocument()
      await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
      expect(screen.queryByText(message)).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
