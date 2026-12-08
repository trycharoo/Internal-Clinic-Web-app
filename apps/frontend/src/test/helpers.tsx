import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect } from 'vitest'
import App from '../App'
import { dateKey, type Appointment, type Patient, type QueueEntry, type QueueSession } from '../clinic'
import { mergeQueueEntries, parseQueueOverlay, QUEUE_OVERLAY_KEY, type QueueOverlay } from '../queueOverlay'
import { patient, storageKeys } from './fixtures'
import { testClinic } from './testClinic'

export const secondPatient = () => patient({
  id: 'patient-b',
  name: 'Bea Cruz',
  initials: 'BC',
  patientNumber: 'PT-10002',
  phone: '09179876543',
  email: 'bea@example.test',
})

export const demoAccounts = {
  Doctor: { email: 'doctor@northstar.demo', password: 'DoctorDemo123!', path: '/demo/doctor', heading: /Good morning, Maya/ },
  Attendant: { email: 'secretary@northstar.demo', password: 'StaffDemo123!', path: '/demo/attendant', heading: /^Reception workspace$/ },
  Patient: { email: 'patient@northstar.demo', password: 'PatientDemo123!', path: '/demo/patient', heading: /^Welcome, Sofia\.$/ },
} as const

export type TestDemoRole = keyof typeof demoAccounts

export function createUser(options?: Parameters<typeof userEvent.setup>[0]) {
  return userEvent.setup({ delay: null, ...options })
}

export function seedBaseStorage() {
  localStorage.setItem(storageKeys.patients, JSON.stringify([patient(), secondPatient()]))
}

// The names and birth dates the fixture patients are booked under on the clinic server.
const bookingIdentity: Record<string, { name: string; birthDate: string; phone: string }> = {
  'patient-a': { name: 'Alice Santos', birthDate: '1990-05-10', phone: '09171234567' },
  'patient-b': { name: 'Bea Cruz', birthDate: '1990-05-10', phone: '09179876543' },
  'p-1001': { name: 'Sofia Reyes', birthDate: '1994-05-12', phone: '0917-555-0142' },
  'p-1003': { name: 'Elena Santos', birthDate: '1982-01-29', phone: '0917-555-0108' },
  'p-1005': { name: 'Liza Garcia', birthDate: '2001-03-17', phone: '0917-555-0112' },
}

// Seeds bookings on the clinic server, keeping each fixture's id so assertions can name them.
export function seedAppointments(appointments: Appointment[]) {
  for (const item of appointments) {
    const identity = bookingIdentity[item.patientId] ?? { name: 'Test patient', birthDate: '1980-01-01', phone: '0917 000 0000' }
    const created = testClinic.seedAppointment({
      name: identity.name, birthDate: identity.birthDate, phone: identity.phone, date: item.date, time: item.time,
      duration: item.duration, reason: item.reason, source: item.source,
    })
    testClinic.updateAppointment(created.id, { id: item.id, status: item.status })
  }
}

// Empties the clinic server and this browser's queue overlay, for a test that starts a second scenario.
export function resetClinicState() {
  testClinic.reset()
  localStorage.removeItem(QUEUE_OVERLAY_KEY)
}

// Stage, status and the local overlay for a ticket, as the doctor's browser keeps them.
export type SeedEntry = Partial<QueueEntry> & { id: string; number: string; name: string; joinedAt: string; status: QueueEntry['status'] }

export function seedQueue(partial: Omit<Partial<QueueSession>, 'entries'> & { entries?: SeedEntry[] } = {}) {
  const { entries = [], ...session } = partial
  // Replaces today's session, so nothing from an earlier seed (a closing time, a stale date) carries over.
  testClinic.setSession({
    date: session.date ?? dateKey(new Date()),
    token: session.token ?? 'test-daily-token',
    isOpen: session.isOpen ?? true,
    ended: session.ended ?? false,
    ...(session.closesAt ? { closesAt: session.closesAt } : {}),
  })
  const overlay: QueueOverlay = { ...(parseQueueOverlay(JSON.parse(localStorage.getItem(QUEUE_OVERLAY_KEY) ?? 'null')) ?? {}) }
  for (const entry of entries) {
    const { triage, allergyDiscrepancy, patientId, ...ticket } = entry
    testClinic.seedTicket({ ...ticket, stage: ticket.stage ?? 'ready', lane: ticket.lane ?? 'regular' } as Parameters<typeof testClinic.seedTicket>[0])
    if (triage || allergyDiscrepancy || patientId) overlay[entry.id] = { ...(patientId ? { patientId } : {}), ...(triage ? { triage } : {}), ...(allergyDiscrepancy ? { allergyDiscrepancy } : {}) }
  }
  localStorage.setItem(QUEUE_OVERLAY_KEY, JSON.stringify(overlay))
}

// The queue as the clinic server holds it, with this browser's overlay applied. Without an intake session for today the
// queue reads as empty with no token; tests that need to know whether a session exists check testClinic.state.session.
export function savedQueue(): QueueSession {
  const session = testClinic.state.session
  const overlay = parseQueueOverlay(JSON.parse(localStorage.getItem(QUEUE_OVERLAY_KEY) ?? 'null')) ?? {}
  const entries = mergeQueueEntries(testClinic.state.tickets as Parameters<typeof mergeQueueEntries>[0], overlay)
  if (!session) return { date: '', token: '', isOpen: false, entries }
  return { date: session.date, token: session.token, isOpen: session.isOpen, ended: session.ended, closesAt: session.closesAt, entries }
}

export function renderDemo() {
  const view = render(<App />)
  if (!new URLSearchParams(window.location.search).get('queue')) {
    fireEvent.click(screen.getByRole('button', { name: 'Explore demo workspace' }))
  }
  return view
}

export async function signIntoDemo(user: ReturnType<typeof createUser>, role: TestDemoRole) {
  await user.click(screen.getByRole('button', { name: role === 'Attendant' ? 'Attendant / Secretary' : role }))
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: demoAccounts[role].email } })
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: demoAccounts[role].password } })
  await user.click(screen.getByRole('button', { name: `Sign in as ${role}` }))
}

export function savedPatients(): Patient[] {
  return JSON.parse(localStorage.getItem(storageKeys.patients)!)
}

export function savedAppointments(): Appointment[] {
  return testClinic.state.appointments as Appointment[]
}

export async function openChart(user: ReturnType<typeof createUser>, name = 'Alice Santos') {
  const searchField = screen.getByRole('textbox', { name: 'Search patients' })
  fireEvent.change(searchField, { target: { value: name } })
  await user.click(within(searchField.parentElement!).getByRole('button', { name: new RegExp(name) }))
  expect(screen.getByRole('heading', { level: 1, name })).toBeInTheDocument()
}

export async function startVisit(user: ReturnType<typeof createUser>) {
  await user.click(screen.getAllByRole('button', { name: 'Start visit' })[0])
}

export async function prescriptionTab(user: ReturnType<typeof createUser>) {
  await user.click(screen.getByRole('button', { name: /^Prescriptions\s*\d+/ }))
}

export async function openQueue(user: ReturnType<typeof createUser>) {
  await user.click(within(screen.getByRole('navigation', { name: 'Main navigation' })).getByRole('button', { name: /^Daily queue/ }))
}

export async function fillCheckIn(user: ReturnType<typeof createUser>, name: string, reason = '', symptoms = '') {
  // The check-in form appears once the public page has read the link's status.
  await screen.findByRole('textbox', { name: /Full name/ })
  fireEvent.change(screen.getByRole('textbox', { name: /Full name/ }), { target: { value: name } })
  fireEvent.change(screen.getByRole('textbox', { name: /Phone number/ }), { target: { value: '09171234567' } })
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type="date"]')!, { target: { value: '1990-05-10' } })
  await user.selectOptions(screen.getByRole('combobox', { name: /Sex/ }), 'Female')
  await user.selectOptions(screen.getByRole('combobox', { name: /Allergy status/ }), 'none')
  if (reason) fireEvent.change(screen.getByRole('textbox', { name: /What brings you in today/ }), { target: { value: reason } })
  if (symptoms) fireEvent.change(screen.getByRole('textbox', { name: /How are you feeling/ }), { target: { value: symptoms } })
}

export async function joinPreview(user: ReturnType<typeof createUser>, name: string, phone: string, sex = 'Female', birthDate = '1990-05-10') {
  await user.click(screen.getByRole('button', { name: 'Preview patient check-in' }))
  await screen.findByRole('textbox', { name: /Full name/ })
  fireEvent.change(screen.getByRole('textbox', { name: /Full name/ }), { target: { value: name } })
  fireEvent.change(screen.getByRole('textbox', { name: /Phone number/ }), { target: { value: phone } })
  fireEvent.change(document.querySelector<HTMLInputElement>('input[type="date"]')!, { target: { value: birthDate } })
  await user.selectOptions(screen.getByRole('combobox', { name: /Sex/ }), sex)
  await user.selectOptions(screen.getByRole('combobox', { name: /Allergy status/ }), 'none')
  await user.click(screen.getByRole('button', { name: 'Get my queue number' }))
}

// Books through the debounced patient search: types `query`, waits for the debounced matches, and picks `name`.
export async function pickPatient(user: ReturnType<typeof createUser>, dialog: ReturnType<typeof within>, query: string, name: string) {
  await user.type(dialog.getByRole('combobox', { name: /^Patient/ }), query)
  await user.click(await within(await dialog.findByRole('listbox', { name: 'Matching patients' })).findByRole('option', { name: new RegExp(name) }))
  expect(dialog.getByRole('button', { name: `Change patient (${name})` })).toBeVisible()
}
