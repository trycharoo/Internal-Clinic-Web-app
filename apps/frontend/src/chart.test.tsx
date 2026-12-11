import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { dateKey } from './clinic'
import { MAX_DOCUMENT_BYTES } from './workflow'
import { patient, storageKeys } from './test/fixtures'
import { testClinic } from './test/testClinic'
import { createUser, openChart, prescriptionTab, renderDemo, savedPatients, savedQueue, secondPatient, seedBaseStorage, seedQueue, signIntoDemo, startVisit } from './test/helpers'

beforeEach(() => {
  seedBaseStorage()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('patient registration', () => {
  it.each([
    ['unknown', 'Not recorded'],
    ['none', 'No known allergies'],
    ['known', 'Latex'],
  ])('registers a patient with explicit %s allergy status and persists their chart', async (status, allergy) => {
    const user = createUser()
    renderDemo()
    await user.click(screen.getByRole('button', { name: 'New walk-in' }))
    const dialog = within(screen.getByRole('dialog', { name: 'New walk-in patient' }))
    await user.type(dialog.getByRole('textbox', { name: /Patient name/ }), '  Carla Diaz  ')
    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '1995-04-03' } })
    await user.selectOptions(dialog.getByRole('combobox', { name: /Sex/ }), 'Female')
    await user.type(dialog.getByRole('textbox', { name: /Email address/ }), 'carla@example.test')
    await user.selectOptions(dialog.getByRole('combobox', { name: /Allergy status/ }), status)
    if (status === 'known') await user.type(dialog.getByRole('textbox', { name: /^Known allergies/ }), '  Latex  ')
    await user.click(dialog.getByRole('button', { name: 'Register & open chart' }))
    expect(screen.getByRole('heading', { level: 1, name: 'Carla Diaz' })).toBeInTheDocument()
    expect(savedPatients()[0]).toMatchObject({ name: 'Carla Diaz', birthDate: '1995-04-03', sex: 'Female', email: 'carla@example.test', allergyStatus: status, allergy })
    expect(savedPatients()[0].records).toEqual([])
  })

  it('rejects invalid walk-in submissions and cancel without creating a chart', async () => {
    const user = createUser()
    renderDemo()
    await user.click(screen.getByRole('button', { name: 'New walk-in' }))
    const dialog = within(screen.getByRole('dialog'))
    await user.type(dialog.getByRole('textbox', { name: /Patient name/ }), 'Carla Diaz')
    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '1995-04-03' } })
    await user.selectOptions(dialog.getByRole('combobox', { name: /Sex/ }), 'Prefer not to say')
    await user.selectOptions(dialog.getByRole('combobox', { name: /Allergy status/ }), 'known')
    await user.type(dialog.getByRole('textbox', { name: /^Known allergies/ }), '   ')
    await user.click(dialog.getByRole('button', { name: 'Register & open chart' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter the known allergy')
    expect(savedPatients()).toHaveLength(2)

    await user.selectOptions(dialog.getByRole('combobox', { name: /Allergy status/ }), 'none')
    await user.type(dialog.getByRole('textbox', { name: /Email address/ }), 'carla-at-example')
    fireEvent.submit(dialog.getByRole('button', { name: 'Register & open chart' }).closest('form')!)
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address or leave it blank.')
    expect(savedPatients()).toHaveLength(2)

    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '2999-01-01' } })
    fireEvent.submit(dialog.getByRole('button', { name: 'Register & open chart' }).closest('form')!)
    expect(screen.getByRole('alert')).toHaveTextContent('Date of birth cannot be in the future')
    expect(savedPatients()).toHaveLength(2)

    await user.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(savedPatients()).toHaveLength(2)
  })

  it('registers a patient at reception without opening a doctor chart or changing existing histories', async () => {
    const originalPatients = [patient({
      notes: 'Original synthetic interview note',
      records: [{ id: 'old-visit', date: '2026-01-10', signs: 'Original signs', symptoms: 'Original symptoms', diagnosis: 'Original assessment' }],
      prescriptions: [{ id: 'old-rx', date: '2026-01-10', medication: 'Synthetic original medication', strength: 'Original strength', instructions: 'Original directions', duration: 'Original duration', notes: 'Original prescription note' }],
    }), secondPatient()]
    localStorage.setItem(storageKeys.patients, JSON.stringify(originalPatients))

    const user = createUser()
    render(<App />)
    await signIntoDemo(user, 'Attendant')
    await user.click(screen.getByRole('button', { name: 'New walk-in' }))
    const dialog = within(screen.getByRole('dialog', { name: 'New walk-in patient' }))
    await user.type(dialog.getByRole('textbox', { name: /Patient name/ }), 'Carla Diaz')
    fireEvent.change(dialog.getByLabelText('Date of birth'), { target: { value: '1995-04-03' } })
    await user.selectOptions(dialog.getByRole('combobox', { name: /Sex/ }), 'Female')
    await user.type(dialog.getByRole('textbox', { name: /Contact number/ }), '09175550123')
    await user.selectOptions(dialog.getByRole('combobox', { name: /Allergy status/ }), 'known')
    await user.type(dialog.getByRole('textbox', { name: /^Known allergies/ }), 'Synthetic latex allergy')
    await user.click(dialog.getByRole('button', { name: /^Register/ }))

    expect(window.location.pathname).toBe('/demo/attendant')
    expect(screen.getByRole('heading', { name: 'Reception workspace' })).toBeInTheDocument()
    const demographics = within(screen.getByRole('region', { name: 'Today’s patient details' }))
    expect(demographics.getByText('Carla Diaz')).toBeVisible()
    expect(screen.queryByRole('heading', { level: 1, name: 'Carla Diaz' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Clinical notes|Prescriptions|View history/ })).not.toBeInTheDocument()
    const patients = savedPatients()
    expect(patients).toHaveLength(3)
    expect(patients.slice(1)).toEqual(originalPatients)
  })
})

describe('patient directory', () => {
  it('shows the year of the last visit in the patient list and the chart, so visits from earlier years are not mistaken for this year', async () => {
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient({ lastVisit: '2024-02-13' }), secondPatient()]))
    const user = createUser()
    renderDemo()
    await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Patients/ }))
    const row = screen.getByRole('row', { name: /Alice Santos/ })
    expect(within(row).getByText('Feb 13, 2024')).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /Bea Cruz/ })).getByText('New patient')).toBeInTheDocument()
    await openChart(user)
    expect(screen.getByText('Last visit:').parentElement).toHaveTextContent('Last visit: Feb 13, 2024')
  })

  it('filters by search and allergy status, sorts, paginates, resets filters, and opens charts via keyboard', async () => {
    const directoryPatients = [
      patient({ id: 'p-1', name: 'Alice Santos', patientNumber: 'PT-10001', joined: '2026-01-01', allergyStatus: 'known', allergy: 'Penicillin' }),
      patient({ id: 'p-2', name: 'Bea Cruz', patientNumber: 'PT-10002', joined: '2026-02-01', allergyStatus: 'none', allergy: 'No known allergies' }),
      patient({ id: 'p-3', name: 'Carla Diaz', patientNumber: 'PT-10003', joined: '2026-03-01', allergyStatus: 'unknown', allergy: 'Not recorded' }),
      patient({ id: 'p-4', name: 'Danilo Reyes', patientNumber: 'PT-10004', joined: '2026-04-01', allergyStatus: 'none', allergy: 'No known allergies' }),
      patient({ id: 'p-5', name: 'Elena Bautista', patientNumber: 'PT-10005', joined: '2026-05-01', allergyStatus: 'known', allergy: 'Sulfa' }),
    ]
    localStorage.setItem(storageKeys.patients, JSON.stringify(directoryPatients))
    const user = createUser()
    renderDemo()

    await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Patients/ }))
    expect(screen.getByRole('heading', { level: 1, name: 'Patients' })).toBeInTheDocument()
    expect(document.querySelector('.table-footer')).toHaveTextContent('Showing 1–4 of 5 patients')

    await user.click(screen.getByRole('button', { name: 'Next patient page' }))
    expect(document.querySelector('.table-footer')).toHaveTextContent('Showing 5–5 of 5 patients')
    expect(screen.getByRole('row', { name: /Elena Bautista/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Previous patient page' }))
    expect(document.querySelector('.table-footer')).toHaveTextContent('Showing 1–4 of 5 patients')

    await user.click(screen.getByRole('button', { name: 'Recently added' }))
    expect(screen.getAllByRole('row')[1]).toHaveTextContent('Elena Bautista')

    await user.click(screen.getByRole('button', { name: /^Filters/ }))
    const popover = within(screen.getByRole('dialog', { name: 'Patient filters' }))
    await user.selectOptions(popover.getByLabelText('Allergy status'), 'unrecorded')
    expect(screen.getByRole('row', { name: /Carla Diaz/ })).toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /Alice Santos/ })).not.toBeInTheDocument()

    await popover.getByRole('button', { name: 'Clear' }).click()
    await user.type(screen.getByPlaceholderText('Search by name, patient ID, or phone'), 'nobody-matches')
    expect(screen.getByText('No patients match your search and filters.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'More patient list options' }))
    await user.click(screen.getByRole('menuitem', { name: 'Reset search and filters' }))
    expect(screen.getByPlaceholderText('Search by name, patient ID, or phone')).toHaveValue('')
    expect(screen.getByRole('row', { name: /Alice Santos/ })).toBeInTheDocument()

    const aliceRow = screen.getByRole('row', { name: /Alice Santos/ })
    aliceRow.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('heading', { level: 1, name: 'Alice Santos' })).toBeInTheDocument()
  })
})

describe('clinical documentation and isolation', () => {
  it('snapshots interview-only notes into visit history, preserves them after reload, and rejects empty visits', async () => {
    const user = createUser()
    const view = renderDemo()
    await openChart(user)
    await startVisit(user)
    await user.click(screen.getByRole('button', { name: 'Save visit to chart' }))
    expect(screen.getByText('Add a note, signs, symptoms, or diagnosis before saving.')).toBeInTheDocument()
    expect(savedPatients()[0].records).toHaveLength(0)

    await user.type(screen.getByLabelText(/Interview notes/), 'Patient reports symptoms since yesterday.')
    await user.click(screen.getByRole('button', { name: 'Save visit to chart' }))
    expect(savedPatients()[0]).toMatchObject({ notes: '', lastVisit: dateKey(new Date()), records: [{ notes: 'Patient reports symptoms since yesterday.', signs: '', symptoms: '', diagnosis: '' }] })
    view.unmount()

    renderDemo()
    await openChart(user)
    await user.click(screen.getByRole('button', { name: /^Medical history/ }))
    expect(screen.getByText('Patient reports symptoms since yesterday.')).toBeInTheDocument()
  })

  it('edits a saved visit from the medical history, stamps the edit time, and keeps it after reload', async () => {
    const triage = { complaint: 'Cough', notes: 'Since Monday', bloodPressure: '', weight: '', temperature: '' }
    const saved = { id: 'r-old', date: '2026-11-02', signs: 'Temp 37.1', symptoms: 'Dry cough', diagnosis: 'URTI', notes: 'First note', encounterId: 'enc-1', triage }
    const other = { id: 'r-other', date: '2026-10-01', signs: '', symptoms: '', diagnosis: 'Older visit', notes: '' }
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient({ records: [saved, other], lastVisit: '2026-11-02' }), secondPatient()]))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-09T14:05:00'))
    const user = createUser()
    const view = renderDemo()
    await openChart(user)
    await user.click(screen.getByRole('button', { name: /^Medical history/ }))
    expect(screen.queryByText(/Last edited/)).not.toBeInTheDocument()

    // Cancelling discards the draft.
    await user.click(screen.getByRole('button', { name: /^Edit visit of .*URTI/ }))
    const cancelled = within(screen.getByRole('form', { name: 'Edit visit note' }))
    expect(cancelled.getByText('Not edited since it was saved')).toBeInTheDocument()
    await user.clear(cancelled.getByRole('textbox', { name: 'Assessment / diagnosis' }))
    await user.type(cancelled.getByRole('textbox', { name: 'Assessment / diagnosis' }), 'Discarded')
    await user.click(cancelled.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText('Discarded')).not.toBeInTheDocument()
    expect(savedPatients()[0].records[0]).toEqual(saved)

    // An edit that empties the visit is refused and changes nothing.
    await user.click(screen.getByRole('button', { name: /^Edit visit of .*URTI/ }))
    let form = within(screen.getByRole('form', { name: 'Edit visit note' }))
    expect(form.getByText(/Attendant triage/)).toBeInTheDocument()
    for (const name of ['Assessment / diagnosis', /^Signs/, /^Symptoms/, 'Interview notes']) await user.clear(form.getByRole('textbox', { name }))
    await user.click(form.getByRole('button', { name: 'Save changes' }))
    expect(form.getByRole('alert')).toHaveTextContent('Keep a note, signs, symptoms, or diagnosis in this visit.')
    expect(savedPatients()[0].records[0]).toEqual(saved)
    await user.click(form.getByRole('button', { name: 'Cancel' }))

    // A real edit is saved with its time; the date, triage, encounter and the other visit are kept.
    await user.click(screen.getByRole('button', { name: /^Edit visit of .*URTI/ }))
    form = within(screen.getByRole('form', { name: 'Edit visit note' }))
    await user.clear(form.getByRole('textbox', { name: 'Assessment / diagnosis' }))
    await user.type(form.getByRole('textbox', { name: 'Assessment / diagnosis' }), '  Acute bronchitis  ')
    await user.type(form.getByRole('textbox', { name: 'Interview notes' }), ' and wheeze')
    await user.click(form.getByRole('button', { name: 'Save changes' }))
    expect(screen.queryByRole('form', { name: 'Edit visit note' })).not.toBeInTheDocument()
    const updatedAt = new Date('2026-11-09T14:05:00').toISOString()
    expect(savedPatients()[0]).toMatchObject({ lastVisit: '2026-11-02', records: [{ ...saved, diagnosis: 'Acute bronchitis', notes: 'First note and wheeze', updatedAt }, other] })
    expect(savedPatients()[1].records).toEqual(secondPatient().records)
    expect(screen.getByText('Visit note updated in the patient history.')).toBeInTheDocument()
    expect(screen.getByText('Acute bronchitis')).toBeInTheDocument()
    expect(screen.getByText('Last edited').closest('.record-summary')).toHaveTextContent('Acute bronchitis')
    expect(screen.getByText(/Last edited/)).toHaveTextContent(/Last edited Nov 9, 2026, 2:05\sPM/)
    expect(screen.getAllByText(/Last edited/)).toHaveLength(1)

    // Saving without changes keeps the earlier edit time.
    vi.setSystemTime(new Date('2026-11-09T16:00:00'))
    await user.click(screen.getByRole('button', { name: /^Edit visit of .*Acute bronchitis/ }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(screen.getByText('No changes to save.')).toBeInTheDocument()
    expect(savedPatients()[0].records[0].updatedAt).toBe(updatedAt)
    view.unmount()

    renderDemo()
    await openChart(user)
    await user.click(screen.getByRole('button', { name: /^Medical history/ }))
    expect(screen.getByText(/Last edited/)).toHaveTextContent(/Nov 9, 2026, 2:05\sPM/)
    expect(screen.getByText('First note and wheeze')).toBeInTheDocument()
    vi.useRealTimers()
  })
  it('writes visit notes on a tablet in a full-screen notebook that autosaves, saves to history, and edits saved visits', async () => {
    const saved = { id: 'r-old', date: '2026-11-02', signs: 'Temp 37.1', symptoms: 'Dry cough', diagnosis: 'URTI', notes: 'First note' }
    localStorage.setItem(storageKeys.patients, JSON.stringify([patient({ records: [saved], lastVisit: '2026-11-02' }), secondPatient()]))
    const user = createUser()
    renderDemo()
    await openChart(user)
    await startVisit(user)

    // A finger tap on the interview note opens the notebook; what is written there is live-saved like typing.
    fireEvent.pointerDown(screen.getByLabelText(/Interview notes/), { pointerType: 'touch' })
    let page = screen.getByRole('textbox', { name: 'Interview notes, notebook page' })
    expect(screen.getByRole('dialog', { name: 'Interview notes notebook' })).toBeInTheDocument()
    await user.type(page, 'Cough for three days, worse at night.')
    await waitFor(() => expect(savedPatients()[0].notes).toBe('Cough for three days, worse at night.'))
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.queryByRole('dialog', { name: 'Interview notes notebook' })).not.toBeInTheDocument()

    // A pen tap on Signs opens its own notebook page.
    fireEvent.pointerDown(screen.getByRole('textbox', { name: /^Signs/ }), { pointerType: 'pen' })
    await user.type(screen.getByRole('textbox', { name: 'Signs, notebook page' }), 'Wheeze on auscultation')
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('textbox', { name: /^Signs/ })).toHaveValue('Wheeze on auscultation')

    await user.click(screen.getByRole('button', { name: 'Save visit to chart' }))
    expect(savedPatients()[0].records[0]).toMatchObject({ notes: 'Cough for three days, worse at night.', signs: 'Wheeze on auscultation' })
    expect(savedPatients()[0].records[1]).toEqual(saved)

    // Editing a saved visit: Escape closes only the notebook, and the editor keeps the written change.
    await user.click(screen.getByRole('button', { name: /^Medical history/ }))
    await user.click(screen.getByRole('button', { name: /^Edit visit of .*URTI/ }))
    const form = within(screen.getByRole('form', { name: 'Edit visit note' }))
    fireEvent.pointerDown(form.getByRole('textbox', { name: 'Interview notes' }), { pointerType: 'touch' })
    page = screen.getByRole('textbox', { name: 'Interview notes, notebook page' })
    await user.type(page, ' and wheeze')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Interview notes notebook' })).not.toBeInTheDocument()
    expect(screen.getByRole('form', { name: 'Edit visit note' })).toBeInTheDocument()
    await user.click(form.getByRole('button', { name: 'Save changes' }))
    expect(savedPatients()[0].records[1]).toMatchObject({ id: 'r-old', notes: 'First note and wheeze', diagnosis: 'URTI' })
  })


  it('keeps a handwritten visit note as written: live-saved draft, reload, save to history, and edit', async () => {
    const user = createUser()
    const view = renderDemo()
    await openChart(user)
    await startVisit(user)
    const drawOn = (name: string, points: Array<[number, number]>) => {
      const page = screen.getByRole('application', { name })
      fireEvent.pointerDown(page, { pointerId: 1, pointerType: 'pen', clientX: points[0][0], clientY: points[0][1], pressure: 0.5, button: 0 })
      for (const [x, y] of points.slice(1)) fireEvent.pointerMove(page, { pointerId: 1, pointerType: 'pen', clientX: x, clientY: y, pressure: 0.5 })
      fireEvent.pointerUp(page, { pointerId: 1, pointerType: 'pen' })
    }

    fireEvent.pointerDown(screen.getByLabelText(/Interview notes/), { pointerType: 'pen' })
    await user.click(screen.getByRole('button', { name: 'Write' }))
    drawOn('Interview notes, handwriting page', [[100, 100], [160, 120], [220, 100]])
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(savedPatients()[0].notesInk).toEqual([{ w: expect.any(Number), p: [100, 100, 160, 120, 220, 100] }])
    expect(savedPatients()[0].notes).toBe('')
    view.unmount()

    // The handwritten draft survives a reload, like a typed draft.
    renderDemo()
    await openChart(user)
    await startVisit(user)
    expect(screen.getByRole('img', { name: 'Handwritten interview notes' })).toBeInTheDocument()
    fireEvent.pointerDown(screen.getByRole('textbox', { name: /^Signs/ }), { pointerType: 'pen' })
    expect(screen.getByRole('button', { name: 'Write' })).toHaveAttribute('aria-pressed', 'true')
    drawOn('Signs, handwriting page', [[50, 50], [90, 90]])
    await user.click(screen.getByRole('button', { name: 'Done' }))

    // Handwriting alone is enough to save the visit; the draft is then cleared from the chart.
    await user.click(screen.getByRole('button', { name: 'Save visit to chart' }))
    const [record] = savedPatients()[0].records
    expect(record).toMatchObject({ notes: '', signs: '', symptoms: '', diagnosis: '' })
    expect(record.handwriting).toEqual({ notes: [{ w: expect.any(Number), p: [100, 100, 160, 120, 220, 100] }], signs: [{ w: expect.any(Number), p: [50, 50, 90, 90] }] })
    expect(savedPatients()[0].notesInk).toBeUndefined()
    expect(screen.getByRole('img', { name: 'Handwritten interview notes' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Handwritten signs' })).toBeInTheDocument()
    expect(screen.queryByText('No signs or symptoms recorded.')).not.toBeInTheDocument()
    expect(savedPatients()[1].records).toEqual(secondPatient().records)

    // Clearing the handwritten signs from the saved visit keeps the handwritten note.
    await user.click(screen.getAllByRole('button', { name: /^Edit visit of/ })[0])
    const form = within(screen.getByRole('form', { name: 'Edit visit note' }))
    await user.click(form.getByRole('button', { name: 'Open Signs handwriting' }))
    await user.click(screen.getByRole('button', { name: 'Clear page' }))
    await user.click(screen.getByRole('button', { name: 'Done' }))
    await user.click(form.getByRole('button', { name: 'Save changes' }))
    expect(savedPatients()[0].records[0].handwriting).toEqual({ notes: record.handwriting!.notes })
    expect(savedPatients()[0].records[0].updatedAt).toEqual(expect.any(String))
    expect(screen.queryByRole('img', { name: 'Handwritten signs' })).not.toBeInTheDocument()
  })

  it('assigns distinct record IDs when multiple records are saved in the same millisecond', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-09T10:00:00'))
    const user = createUser()
    renderDemo()
    await openChart(user)
    await startVisit(user)
    await user.type(screen.getByPlaceholderText('Add a working diagnosis'), 'First note')
    await user.click(screen.getByRole('button', { name: 'Save visit to chart' }))
    await user.click(screen.getByRole('button', { name: 'Add visit note' }))
    await user.type(screen.getByPlaceholderText('Add a working diagnosis'), 'Second note')
    await user.click(screen.getByRole('button', { name: 'Save visit to chart' }))
    const records = savedPatients()[0].records
    expect(records).toHaveLength(2)
    expect(new Set(records.map((record) => record.id)).size).toBe(2)
  })

  it('isolates unsaved visit/prescription drafts across charts and labels draft printouts', async () => {
    const user = createUser()
    renderDemo()
    await openChart(user)
    await startVisit(user)
    await user.type(screen.getByPlaceholderText('Add a working diagnosis'), 'Alice only')
    await user.type(screen.getByLabelText(/Interview notes/), 'Alice draft')
    await prescriptionTab(user)
    await user.type(screen.getByRole('textbox', { name: /Medication name/ }), '  Demo Rx  ')
    await user.type(screen.getByRole('textbox', { name: 'Directions for use' }), 'Once daily')
    await user.click(screen.getByRole('button', { name: 'Add to chart' }))

    const preview = document.getElementById('print-prescription')!
    expect(preview).toHaveTextContent('DEMO DRAFT — not a finalized prescription')
    expect(preview).toHaveTextContent('Rx · DRAFT')
    expect(preview).toHaveTextContent('Dr. Maya Reyes (sample clinician)')
    expect(preview).toHaveTextContent('Sample identity · not authenticated')
    expect(preview).toHaveTextContent('Alice Santos')

    await user.type(screen.getByRole('textbox', { name: /Medication name/ }), 'Unsaved Rx')
    await openChart(user, 'Bea Cruz')
    await startVisit(user)
    expect(screen.getByPlaceholderText('Add a working diagnosis')).toHaveValue('')
    expect(screen.getByLabelText(/Interview notes/)).toHaveValue('')
    await prescriptionTab(user)
    expect(screen.getByRole('textbox', { name: /Medication name/ })).toHaveValue('')
    expect(screen.queryByText('Demo Rx')).not.toBeInTheDocument()
    expect(savedPatients()[1].prescriptions).toEqual([])
  })
})

// Parser calls get the scripted responses in order. Clinic calls (the queue poll, for example) go to the clinic fake.
function parserFetch(...responses: Array<() => Response>) {
  const remaining = [...responses]
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith('/api/documents/')) return testClinic.fetch(input, init)
    const next = remaining.shift()
    if (!next) throw new Error('Unexpected parser call')
    return next()
  })
}

describe('document upload and review', () => {
  it('reviews editable extracted text before saving it to only the active patient chart', async () => {
    const fetchMock = parserFetch(() => new Response(JSON.stringify({ filename: 'lab-result.pdf', file_type: 'pdf', page_count: 2, ocr_pages_used: [2], text: 'Original extracted result', processing_time_ms: 120 }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const user = createUser()
    renderDemo()
    await openChart(user)
    await user.upload(screen.getByLabelText('Choose a patient document'), new File(['synthetic pdf'], 'lab-result.pdf', { type: 'application/pdf' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/documents/parse', expect.objectContaining({ method: 'POST' }))

    const review = screen.getByRole('textbox', { name: /Extracted text/ })
    await user.clear(review)
    await user.type(review, '   ')
    await user.click(screen.getByRole('button', { name: 'Save to patient chart' }))
    expect(within(screen.getByRole('dialog', { name: 'Review extracted text' })).getByRole('alert')).toHaveTextContent('Review the extracted text before saving. The text cannot be empty.')
    expect(savedPatients()[0].documents).toEqual([])

    await user.clear(review)
    await user.type(review, 'Doctor corrected result')
    await user.click(screen.getByRole('button', { name: 'Save to patient chart' }))
    expect(savedPatients()[0].documents).toMatchObject([{ filename: 'lab-result.pdf', pageCount: 2, ocrPagesUsed: [2], text: 'Doctor corrected result' }])
    expect(savedPatients()[1].documents).toEqual([])
    expect(screen.getByText('Doctor corrected result')).toBeInTheDocument()
  })

  it('shows a reading status for as long as the parser takes, then clears it on success or failure', async () => {
    // The API keeps the request open while a paused parser host wakes, so the doctor only sees a longer read.
    const pending: Array<(response: Response) => void> = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).startsWith('/api/documents/')
      ? new Promise<Response>((resolve) => pending.push(resolve))
      : testClinic.fetch(input, init)))
    const user = createUser()
    renderDemo()
    await openChart(user)
    expect(screen.queryByText('Reading document…')).not.toBeInTheDocument()
    const input = screen.getByLabelText('Choose a patient document')

    fireEvent.change(input, { target: { files: [new File(['synthetic pdf'], 'referral.pdf', { type: 'application/pdf' })] } })
    const status = await screen.findByText('Reading document…')
    expect(status.closest('[role="status"]')).toHaveTextContent('This can take a few seconds.')
    expect(screen.getByRole('button', { name: 'Parsing…' })).toBeDisabled()
    expect(screen.queryByRole('dialog', { name: 'Review extracted text' })).not.toBeInTheDocument()

    pending.shift()!(new Response(JSON.stringify({ filename: 'referral.pdf', file_type: 'pdf', page_count: 1, ocr_pages_used: [], text: 'Synthetic referral text', processing_time_ms: 6 }), { status: 200, headers: { 'content-type': 'application/json' } }))
    expect(await screen.findByRole('dialog', { name: 'Review extracted text' })).toBeInTheDocument()
    expect(screen.queryByText('Reading document…')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload document' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Discard' }))

    fireEvent.change(input, { target: { files: [new File(['synthetic pdf'], 'second.pdf', { type: 'application/pdf' })] } })
    expect(await screen.findByText('Reading document…')).toBeInTheDocument()
    pending.shift()!(new Response(JSON.stringify({ detail: 'The document reader is not available right now. Please try again in a moment.' }), { status: 503, headers: { 'content-type': 'application/json' } }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The document reader is not available right now. Please try again in a moment.')
    expect(screen.queryByText('Reading document…')).not.toBeInTheDocument()
    expect(savedPatients()[0].documents).toEqual([])
  })

  it('rejects oversized uploads client-side and handles JSON and non-JSON parser error responses cleanly', async () => {
    const fetchMock = parserFetch(
      () => new Response(JSON.stringify({ detail: 'Unsupported file type' }), { status: 415, headers: { 'content-type': 'application/json' } }),
      () => new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const user = createUser()
    renderDemo()
    await openChart(user)
    const input = screen.getByLabelText('Choose a patient document')

    const oversized = new File(['x'], 'huge.pdf', { type: 'application/pdf' })
    Object.defineProperty(oversized, 'size', { value: MAX_DOCUMENT_BYTES + 1 })
    fireEvent.change(input, { target: { files: [oversized] } })
    expect(screen.getByRole('alert')).toHaveTextContent('File exceeds 25MB limit.')
    expect(fetchMock).not.toHaveBeenCalledWith('/api/documents/parse', expect.anything())

    fireEvent.change(input, { target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Unsupported file type')
    expect(screen.queryByRole('dialog', { name: 'Review extracted text' })).not.toBeInTheDocument()

    fireEvent.change(input, { target: { files: [new File(['x'], 'scan.png', { type: 'image/png' })] } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to parse document.')
    expect(savedPatients()[0].documents).toEqual([])
  })
})

describe('browser storage resilience and global search', () => {
  it.each(['{}', 'null', '{'])('recovers from invalid stored patient and queue overlay data %s', (raw) => {
    localStorage.setItem(storageKeys.patients, raw)
    localStorage.setItem(storageKeys.queueOverlay, raw)
    renderDemo()
    expect(screen.getByRole('heading', { level: 1, name: /Good morning/ })).toBeInTheDocument()
    expect(savedPatients()).toHaveLength(5)
  })

  it('warns when browser storage is full in the workspace, and public check-in still works because the queue is on the server', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    const view = renderDemo()
    expect(screen.getByRole('alert')).toHaveTextContent('Browser storage is unavailable. Changes to charts may be lost when you reload.')
    view.unmount()
    vi.restoreAllMocks()

    seedQueue({})
    window.history.replaceState({}, '', '/?queue=test-daily-token')
    const user = createUser()
    renderDemo()
    await user.type(await screen.findByRole('textbox', { name: /Full name/ }), 'Test arrival')
    await user.type(screen.getByRole('textbox', { name: /Phone number/ }), '09171234567')
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="date"]')!, { target: { value: '1990-05-10' } })
    await user.selectOptions(screen.getByRole('combobox', { name: /Sex/ }), 'Female')
    await user.selectOptions(screen.getByRole('combobox', { name: /Allergy status/ }), 'none')
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('Full', 'QuotaExceededError') })
    await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('R-001'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(savedQueue().entries).toHaveLength(1)
  })

  it('trims outer spaces in global patient searches and focuses search on Ctrl/Cmd+K', async () => {
    const user = createUser()
    renderDemo()
    const searchField = screen.getByRole('textbox', { name: 'Search patients' })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(searchField).toHaveFocus()
    await user.type(searchField, '  Bea Cruz  ')
    expect(within(searchField.parentElement!).getByRole('button', { name: /Bea Cruz/ })).toBeInTheDocument()
  })
})
