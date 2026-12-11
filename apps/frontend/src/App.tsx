import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import {
  Activity, ArrowRight, ArrowUpRight, Bell, CalendarDays, CalendarPlus, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight,
  Clock3, Copy, FileText, LayoutDashboard, Menu, MoreHorizontal, Pill, Printer, QrCode, Search, ShieldCheck, UserRound, UserRoundPlus, Users,
} from 'lucide-react'
import QRCode from 'qrcode'
import LoginPage from './LoginPage'
import './clinic-review.css'
import { demoPath, type DemoRole } from './demoLogin'
import { PatientDemoPage, ReceptionDemoPage } from './DemoRoleViews'
import { PatientPicker } from './PatientPicker'
import { PublicCheckIn } from './PublicCheckIn'
import {
  ApiError, addQueueEntry, createAppointment, getBookingDays, getIntakeToday, getQueueSummary, intakeAction, listAppointments, listQueue,
  saveBookingDays, updateQueueEntry, userMessage, type CheckInReceipt, type IntakeToday, type ServerAppointment, type TicketPatch,
} from './api'
import { usePolledResource, type ServerView } from './serverState'
import { mergeQueueEntries, parseQueueOverlay, QUEUE_OVERLAY_KEY, updateOverlay, type QueueOverlay, type QueueTriage } from './queueOverlay'
import { Field, ServerErrorBanner, ServerLoading } from './ServerStatus'
import { SyncStatus } from './SyncStatus'
import { useChartStore, useChartSync } from './useChartSync'
import { CHART_SYNC_KEY, createDeviceId, initialSyncState, parseSyncState, type ChartSyncState } from './chartSync'
import {
  ageFromBirthDate, dateKey, isDateKey, parseStoredPatients, readStored, saveStored,
 type AllergyReview, type AllergyStatus, type MedicalRecord, type Patient, type PatientDocument,
  type Prescription, type QueueEntry, type QueueSession,
} from './clinic'
import {
 appointmentStartTimes, bookingError, findMatchingChart, patientNumberFor, phoneDigits, queueSnapshot,
 searchPatients, visibleDays, type IntakeStatus, type ManualQueueForm,
  formatTime, onlineBookingError, toggleOnlineDate, ONLINE_BOOKING_DAYS, ONLINE_VISIT_MINUTES, addDays, manualQueueError,
 REASON_MAX_LENGTH, queueRowAction, queueStatusLabel, entryLane, priorityReason, queueDisplayOrder,
  closingTimeOptions, allergyAfterReview, reconcileAllergy, visitAllergyOutcome,
  encounterPrescription, encounterRecord,
} from './workflow'
import {
  Avatar, ConsultationModal, EmptyState, MoreMenu, Modal, NavButton, PatientChart, PatientsPage, Sparkle, StatCard,
  StatusBadge, TriageModal, WalkInModal, clinicianName, createRandomToken, fullDate, initialsFromName, shortDate, todayLabel, toMinutes,
  type ChartTab, type ConsultationValues,
} from './chartViews'

type Page = 'dashboard' | 'patients' | 'appointments' | 'queue'
type ModalName = 'walk-in' | 'appointment' | 'queue-add' | null

const STORAGE_PATIENTS = 'northstar-demo-patients-v1'
// The synthetic patient the demo Patient view is signed in as. Sign-in is a demo; it is not authentication.
const PATIENT_DEMO_ID = 'p-1001'

// Bookings, booking days, the intake session and today's queue are on the clinic server. Charts stay in this browser.
export type ViewState = 'loading' | 'error' | 'ready'
export function viewState<T>(view: ServerView<T>): ViewState {
  if (view.error) return 'error'
  return view.data === undefined ? 'loading' : 'ready'
}

function createSeedPatients(): Patient[] {
  return [
    {
      id: 'p-1001', name: 'Sofia Reyes', initials: 'SR', birthDate: '1994-05-12', sex: 'Female', phone: '0917-555-0142', email: 'sofia.reyes@example.test', patientNumber: 'PT-10482', joined: '2023-08-18', allergy: 'Penicillin', allergyStatus: 'known', lastVisit: dateKey(new Date()),
      notes: 'Patient reports a mild headache since yesterday afternoon. Hydration and sleep have been normal. No vision changes reported.',
      records: [{ id: 'r-1', date: '2026-02-13', signs: 'Afebrile; vitals within expected range.', symptoms: 'Seasonal nasal congestion and sneezing.', diagnosis: 'Allergic rhinitis' }],
      prescriptions: [{ id: 'rx-1', date: '2026-02-13', medication: 'Cetirizine', strength: '10 mg', instructions: 'Take one tablet by mouth once daily.', duration: '14 days', notes: 'Demo record' }],
    },
    {
      id: 'p-1002', name: 'Mateo Cruz', initials: 'MC', birthDate: '2017-11-03', sex: 'Male', phone: '0917-555-0186', email: 'ana.cruz@example.test', patientNumber: 'PT-10476', joined: '2023-08-15', allergy: 'No known allergies', allergyStatus: 'none', lastVisit: '2026-10-22',
      notes: '', records: [{ id: 'r-2', date: '2026-10-22', signs: 'Temperature 37.1°C.', symptoms: 'Intermittent cough for two days.', diagnosis: 'Acute upper respiratory symptoms' }], prescriptions: [],
    },
    {
      id: 'p-1003', name: 'Elena Santos', initials: 'ES', birthDate: '1982-01-29', sex: 'Female', phone: '0917-555-0108', email: 'elena.santos@example.test', patientNumber: 'PT-10394', joined: '2023-06-29', allergy: 'No known allergies', allergyStatus: 'none', lastVisit: '2026-10-30',
      notes: '', records: [{ id: 'r-3', date: '2026-10-30', signs: 'Blood pressure 122/78 mmHg.', symptoms: 'Routine follow-up; no new concerns.', diagnosis: 'Preventive visit' }], prescriptions: [],
    },
    {
      id: 'p-1004', name: 'Paolo Mendoza', initials: 'PM', birthDate: '1990-07-08', sex: 'Male', phone: '0917-555-0173', email: 'paolo.mendoza@example.test', patientNumber: 'PT-10381', joined: '2023-06-17', allergy: 'Sulfa drugs', allergyStatus: 'known', lastVisit: '2026-10-18',
      notes: '', records: [], prescriptions: [],
    },
    {
      id: 'p-1005', name: 'Liza Garcia', initials: 'LG', birthDate: '2001-03-17', sex: 'Female', phone: '0917-555-0112', email: 'liza.garcia@example.test', patientNumber: 'PT-10365', joined: '2023-05-28', allergy: 'No known allergies', allergyStatus: 'none', lastVisit: '2026-10-14',
      notes: '', records: [], prescriptions: [],
    },
  ]
}

function readStoredPatients(): Patient[] {
  const stored = readStored<unknown>(STORAGE_PATIENTS, createSeedPatients, () => true)
  return parseStoredPatients(stored) ?? createSeedPatients()
}

// This device's sync state. A browser without one starts it now: charts already saved here (work from before sync
// existed) all wait to upload, while the demo's fresh sample charts are a local starting set that uploads only if edited.
function readSyncState(patients: Patient[]): ChartSyncState {
  const stored = parseSyncState(readStored<unknown>(CHART_SYNC_KEY, () => null, () => true))
  if (stored) return stored
  const hadCharts = parseStoredPatients(readStored<unknown>(STORAGE_PATIENTS, () => null, () => true)) !== null
  return initialSyncState(createDeviceId(), patients, { baseline: !hadCharts })
}

function readStoredOverlay(): QueueOverlay {
  const stored = readStored<unknown>(QUEUE_OVERLAY_KEY, () => ({}), () => true)
  return parseQueueOverlay(stored) ?? {}
}

// Re-renders on an interval so that the date rolls over at midnight without a reload.
function useClock(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs)
    return () => window.clearInterval(timer)
  }, [intervalMs])
  return now
}

// The same-browser preview link, relative to the current page.
function queueLink(token: string) {
  const url = new URL(window.location.pathname, window.location.origin)
  url.searchParams.set('queue', token)
  return url.toString()
}

// The chart a ticket belongs to in this browser. Linking uses name, phone digits and date of birth; a blank phone never links.
function chartForTicket(patients: Patient[], entry: QueueEntry): Patient | undefined {
  if (entry.patientId) return patients.find((patient) => patient.id === entry.patientId)
  if (!phoneDigits(entry.phone) || !entry.birthDate) return undefined
  return findMatchingChart(patients, { name: entry.name, phone: entry.phone, birthDate: entry.birthDate })
}

function App() {
  const { patients, setPatients, chartsRef } = useChartStore(readStoredPatients)
  const [overlay, setOverlay] = useState<QueueOverlay>(readStoredOverlay)
  const [queueScanToken, setQueueScanToken] = useState<string | null>(() => new URLSearchParams(window.location.search).get('queue'))
  const [page, setPage] = useState<Page>('dashboard')
  const [chartPatientId, setChartPatientId] = useState<string | null>(null)
  const [chartTab, setChartTab] = useState<ChartTab>('overview')
  const [modal, setModal] = useState<ModalName>(null)
  const [demoOpen, setDemoOpen] = useState(false)
  const [demoVisited, setDemoVisited] = useState(false)
  const [demoRole, setDemoRole] = useState<DemoRole>('Doctor')
  const demoSessionRef = useRef<DemoRole | null>(null)
  // The ticket the signed-in patient received on this device today, so their number stays on the patient view after they
  // leave the check-in page. Held in memory only: logging in again or refreshing forgets it.
  const [patientTicket, setPatientTicket] = useState<{ date: string; receipt: CheckInReceipt } | null>(null)
  const [triageEntryId, setTriageEntryId] = useState<string | null>(null)
  const [consultEntryId, setConsultEntryId] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [toast, setToast] = useState<{ text: string; tone: 'info' | 'error' } | null>(null)
  const toastSequence = useRef(0)
  const [storageFailed, setStorageFailed] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  // Bumped after a booking so the calendar reloads at once rather than on its next poll.
  const [revision, setRevision] = useState(0)
  const searchInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!new URLSearchParams(window.location.search).get('queue')) window.history.replaceState({}, '', '/login')
  }, [])

  useEffect(() => {
    if (!saveStored(STORAGE_PATIENTS, patients)) setStorageFailed(true)
  }, [patients])
  useEffect(() => {
    if (!saveStored(QUEUE_OVERLAY_KEY, overlay)) setStorageFailed(true)
  }, [overlay])
  useEffect(() => {
    function syncCheckInRoute() {
      const token = new URLSearchParams(window.location.search).get('queue')
      setQueueScanToken(token)
      if (token) return
      const role = demoSessionRef.current
      if (role && window.location.pathname === demoPath(role)) {
        setDemoRole(role)
        setDemoOpen(true)
      } else showLogin(true)
    }
    window.addEventListener('popstate', syncCheckInRoute)
    return () => window.removeEventListener('popstate', syncCheckInRoute)
  }, [])
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (demoSessionRef.current === 'Doctor' && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setMobileSearchOpen(true)
        // Focus now when the field is already visible (wide screens); the rAF pass focuses it
        // after the open state renders on narrow screens, where the field starts hidden.
        searchInputRef.current?.focus()
        requestAnimationFrame(() => searchInputRef.current?.focus())
      }
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [])

  const chartSync = useChartSync({
    // Only the staff workspaces sync charts. The patient view never downloads them.
    enabled: demoOpen && !queueScanToken && (demoRole === 'Doctor' || demoRole === 'Attendant'),
    patients, chartsRef, setPatients,
    initialState: () => readSyncState(chartsRef.current),
    onStorageFailure: () => setStorageFailed(true),
  })

  const now = useClock(30_000)
  const todayKey = dateKey(now)
  // Server views are read only while a demo view is open and the public check-in page is not showing.
  const live = demoOpen && !queueScanToken
  const staffLive = live && (demoRole === 'Doctor' || demoRole === 'Attendant')
  const doctorOpen = demoOpen && demoRole === 'Doctor'
  const intakeView = usePolledResource(live ? getIntakeToday : null, 'intake')
  // Staff read the full queue. The patient view reads only the names-free summary.
  const queueView = usePolledResource(staffLive ? listQueue : null, 'queue')
  const summaryView = usePolledResource(live && demoRole === 'Patient' ? getQueueSummary : null, 'queue-summary')
  const todayView = usePolledResource(staffLive ? () => listAppointments(todayKey, todayKey) : null, `today:${todayKey}`)
  const bookingDaysView = usePolledResource(live ? getBookingDays : null, 'booking-days')

  const intakeData: IntakeToday | undefined = intakeView.data
  const session = intakeData?.session ?? null
  // The QR encodes the server's checkInUrl (the phone-reachable address). Without one, the page's own origin is used.
  const checkInUrl = intakeData?.checkInUrl ?? (session ? `${window.location.origin}/?queue=${encodeURIComponent(session.token)}` : '')
  const intake: IntakeStatus | null = session ? session.status : null
  const entries: QueueEntry[] = queueView.data ? mergeQueueEntries(queueView.data.entries, overlay) : []
  const queueSession: QueueSession | null = session
    ? { date: session.date, token: session.token, isOpen: session.isOpen, ended: session.ended, closesAt: session.closesAt, entries }
    : null
  const todayAppointments: ServerAppointment[] = todayView.data ?? []
  const chartPatient = patients.find((patient) => patient.id === chartPatientId) ?? null
  const searchResults = searchPatients(patients, search)
  const triageEntry = entries.find((entry) => entry.id === triageEntryId) ?? null
  const consultEntry = entries.find((entry) => entry.id === consultEntryId) ?? null
  const queueSummary = summaryView.data ? { serving: summaryView.data.serving, waiting: summaryView.data.waiting } : null
  const samplePatient = patients.find((patient) => patient.id === PATIENT_DEMO_ID)
  const patientIdentity = samplePatient ? { name: samplePatient.name, phone: samplePatient.phone, birthDate: samplePatient.birthDate } : null

  // Each message clears only itself, so an earlier message's timer never hides a later error early.
  function showToast(text: string, tone: 'info' | 'error', durationMs: number) {
    const id = ++toastSequence.current
    setToast({ text, tone })
    window.setTimeout(() => { if (toastSequence.current === id) setToast(null) }, durationMs)
  }

  function notify(text: string) {
    showToast(text, 'info', 2800)
  }

  function notifyError(text: string) {
    showToast(text, 'error', 5200)
  }

  function resetScroll() {
    if (typeof window.scrollTo === 'function' && !/jsdom/i.test(navigator.userAgent)) {
      window.scrollTo(0, 0)
    }
  }

  function showLogin(replace = false) {
    demoSessionRef.current = null
    setPatientTicket(null)
    setDemoOpen(false)
    setModal(null); setTriageEntryId(null); setConsultEntryId(null)
    setMobileNavOpen(false); setMobileSearchOpen(false); setSearch('')
    resetScroll()
    if (window.location.pathname !== '/login' || window.location.search) {
      window.history[replace ? 'replaceState' : 'pushState']({}, '', '/login')
    }
  }

  function openDemo(role: DemoRole) {
    demoSessionRef.current = role
    setDemoRole(role)
    if (role === 'Doctor') setDemoVisited(true)
    setDemoOpen(true)
    resetScroll()
    if (window.location.pathname !== demoPath(role)) window.history.pushState({}, '', demoPath(role))
  }

  function openPatient(patientId: string, tab: ChartTab = 'overview') {
    setChartPatientId(patientId)
    setChartTab(tab)
    setSearch('')
    setPage('patients')
    setMobileNavOpen(false)
    setMobileSearchOpen(false)
    resetScroll()
  }

  // Calendar entries carry the patient's name from the booking. Open the chart only when exactly one chart has that name.
  function openPatientByName(name: string) {
    const matches = patients.filter((patient) => patient.name.trim().toLowerCase() === name.trim().toLowerCase())
    if (matches.length === 1) openPatient(matches[0].id)
    else notify(`No chart for ${name} is saved in this browser.`)
  }

  function updatePatient(patientId: string, update: Partial<Patient>) {
    setPatients((current) => current.map((patient) => patient.id === patientId ? { ...patient, ...update } : patient))
  }

  function addPatient(values: { name: string; birthDate: string; sex: string; phone: string; email: string; allergy: string; allergyStatus: AllergyStatus }) {
    const patient: Patient = {
      ...values,
      id: `p-${createRandomToken()}`,
      initials: initialsFromName(values.name),
      patientNumber: patientNumberFor(patients.length),
      joined: dateKey(new Date()),
      lastVisit: 'New patient',
      notes: '',
      records: [],
      prescriptions: [],
    }
    setPatients((current) => [patient, ...current])
    setModal(null)
    if (demoSessionRef.current === 'Attendant') notify('Patient registered and added to reception.')
    else { openPatient(patient.id, 'overview'); notify('Patient registered. Their chart is ready.') }
  }

  // Staff booking. The server matches or creates the patient from name, phone and date of birth, never from phone alone.
  async function addAppointment(values: { patientId: string; date: string; time: string; duration: number; reason: string }): Promise<string> {
    const patient = patients.find((item) => item.id === values.patientId)
    if (!patient) return 'Select a patient before booking.'
    const problem = bookingError({ patientId: patient.id, date: values.date, time: values.time, duration: values.duration }, [])
    if (problem) return problem
    if (!phoneDigits(patient.phone)) return 'Add a contact number to this chart before booking. The clinic needs one to book.'
    try {
      await createAppointment({
        name: patient.name, phone: patient.phone, birthDate: patient.birthDate,
        date: values.date, time: values.time, duration: values.duration, reason: values.reason, source: 'staff',
      })
      setModal(null)
      setChartPatientId(null)
      setPage('appointments')
      setRevision((value) => value + 1)
      todayView.reload()
      notify('Appointment booked and added to the calendar.')
      return ''
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'invalid_input' && failure.field === 'phone') return 'Add a contact number to this chart before booking.'
      return userMessage(failure)
    }
  }

  // Runs one intake action. The response is shown at once and the poll then confirms it; a failure shows the reason.
  async function runIntakeAction(action: () => Promise<IntakeToday>, message: (result: IntakeToday) => string) {
    try {
      const result = await action()
      intakeView.applyData(result)
      notify(message(result))
    } catch (failure) {
      notifyError(userMessage(failure))
      intakeView.reload()
    }
  }

  // A session is always for today's clinic date. The server creates it, and the same token is reused until the doctor rotates it.
  function generateDailyQueue(closesAt: string) {
    void runIntakeAction(() => intakeAction('open', closesAt || undefined), () => 'Today’s QR code is ready. Check-in is open.')
  }

  function setClosingTime(closesAt: string) {
    void runIntakeAction(() => intakeAction('set-closing-time', closesAt), () => (
      closesAt ? `Check-in closes at ${closesAt}.` : 'Closing time cleared.'
    ))
  }

  function endIntake() {
    void runIntakeAction(() => intakeAction('end'), () => 'Today’s intake has ended. New check-ins are turned away until you reopen it.')
  }

  function reopenIntake() {
    void runIntakeAction(() => intakeAction('open'), (result) => (
      result.session?.status === 'expired'
        ? 'Intake reopened, but the closing time has passed. Choose a later closing time to accept check-ins.'
        : 'Intake reopened. Patients can check in again.'
    ))
  }

  // Replacing the code invalidates the old link at once on the server. Tickets and the pause/open state are kept.
  function rotateDailyQueue() {
    void runIntakeAction(() => intakeAction('rotate'), () => 'QR code replaced. The previous code no longer works. Today’s tickets and check-in status are unchanged.')
  }

  // Staff pause and resume only while intake is open or paused. Ended or expired intake is changed by the doctor.
  function toggleQueue() {
    if (intake === 'open') void runIntakeAction(() => intakeAction('pause'), () => 'Check-in paused. Patients who scan the code are told to ask reception.')
    else if (intake === 'paused') void runIntakeAction(() => intakeAction('open'), () => 'Check-in resumed.')
  }

  // Returns true when the server accepted the change. The queue is re-read at once so this device shows it straight away.
  async function changeTicket(entryId: string, patch: TicketPatch): Promise<boolean> {
    try {
      await updateQueueEntry(entryId, patch)
      queueView.reload()
      return true
    } catch (failure) {
      notifyError(userMessage(failure))
      queueView.reload()
      return false
    }
  }

  // Adds or completes a chart link for a ticket: the overlay records which local chart it is, creating one if needed.
  function linkChart(entry: QueueEntry): Patient {
    const existing = chartForTicket(patients, entry)
    if (existing) {
      if (entry.patientId !== existing.id) setOverlay((current) => updateOverlay(current, entry.id, { patientId: existing.id }))
      return existing
    }
    // The ticket carries no sex, so the new chart records it as unknown. Allergies stay unrecorded until confirmed.
    const patient: Patient = {
      id: `p-${createRandomToken()}`, name: entry.name, initials: initialsFromName(entry.name), birthDate: entry.birthDate ?? '',
      sex: 'Unknown', phone: entry.phone, email: '', patientNumber: patientNumberFor(patients.length),
      joined: dateKey(new Date()), allergy: 'Not recorded',
      allergyStatus: 'unknown', lastVisit: 'New patient', notes: '', records: [], prescriptions: [],
    }
    setPatients((current) => [patient, ...current])
    setOverlay((current) => updateOverlay(current, entry.id, { patientId: patient.id }))
    return patient
  }

  // Manual entry: the server numbers the ticket and refuses a second open ticket for the same patient.
  async function addQueueEntryManually(values: ManualQueueForm): Promise<string> {
    const problem = manualQueueError(values, new Date())
    if (problem) return problem
    try {
      const ticket = await addQueueEntry({
        name: values.name.trim(),
        birthDate: values.birthDate,
        sex: values.sex,
        phone: values.phone.trim(),
        reason: values.reason.trim(),
        urgent: values.urgent,
        addedBy: demoRole === 'Attendant' ? 'Attendant' : 'Doctor',
      })
      setModal(null)
      queueView.reload()
      notify(`${ticket.number} added to today’s queue${ticket.lane === 'urgent' ? ' as urgent. The doctor sees it first.' : '.'}`)
      return ''
    } catch (failure) {
      return userMessage(failure)
    }
  }

  async function startConsultation(entry: QueueEntry) {
    if (!(await changeTicket(entry.id, { stage: 'consulting' }))) return
    linkChart(entry)
    setConsultEntryId(entry.id)
  }

  // Triage may add or confirm allergies. A documented allergy that triage cannot confirm stays on the chart and goes to the doctor.
  function saveTriage(entry: QueueEntry, triage: QueueTriage, allergy: { status: AllergyStatus; details: string }) {
    const chart = linkChart(entry)
    const reconciliation = reconcileAllergy({ allergyStatus: chart.allergyStatus, allergy: chart.allergy }, allergy)
    if (reconciliation.chart) updatePatient(chart.id, reconciliation.chart)
    const discrepancy = reconciliation.discrepancy ?? undefined
    setOverlay((current) => updateOverlay(current, entry.id, discrepancy ? { triage, allergyDiscrepancy: discrepancy } : { triage }))
    setTriageEntryId(null)
    notify(discrepancy
      ? 'Triage saved. The documented allergy stays on the chart until the doctor reviews the difference.'
      : 'Triage and allergy confirmation saved. Patient is ready for doctor handoff.')
  }

  // Continue later: the patient is no longer being seen, so the ticket returns to the ready list as waiting.
  function releaseConsultation(entryId: string) {
    const entry = entries.find((item) => item.id === entryId)
    if (entry && entry.status !== 'completed') void changeTicket(entryId, { stage: 'ready', status: 'waiting' })
    setConsultEntryId(null)
  }

  // The server confirms the ticket first. A refused completion leaves this browser's charts untouched.
  async function completeQueueVisit(entry: QueueEntry, values: ConsultationValues) {
    const encounterId = entry.encounterId ?? entry.id
    if (!(await changeTicket(entry.id, { status: 'completed', encounterId }))) return
    const patient = linkChart(entry)
    const date = dateKey(new Date())
    const outcome = visitAllergyOutcome({ allergyStatus: patient.allergyStatus, allergy: patient.allergy }, entry.allergyDiscrepancy, values.allergyConfirmation)
    const review: AllergyReview | undefined = outcome.discrepancy && values.allergyReview
      ? { decision: values.allergyReview.decision, reportedStatus: outcome.discrepancy.reportedStatus, documentedAllergy: outcome.discrepancy.documentedAllergy, reason: values.allergyReview.reason }
      : undefined
    const record: MedicalRecord = {
      id: `r-${createRandomToken()}`,
      ...encounterRecord(values, { date, encounterId, liveNotes: patient.notes, liveNotesInk: patient.notesInk, triage: entry.triage }),
      ...(review ? { allergyReview: review } : {}),
    }
    const draftPrescription = encounterPrescription(values, { date, encounterId })
    const prescription: Prescription | null = draftPrescription ? { id: `rx-${createRandomToken()}`, ...draftPrescription } : null
    const chartAllergy = { ...(outcome.chart ?? {}), ...(review ? allergyAfterReview(review.decision) ?? {} : {}) }
    setPatients((current) => current.map((item) => item.id === patient.id ? {
      ...item, ...chartAllergy, records: [record, ...item.records], lastVisit: record.date, notes: '', notesInk: undefined,
      prescriptions: prescription ? [prescription, ...item.prescriptions] : item.prescriptions,
    } : item))
    setConsultEntryId(null)
    notify('Visit, any triage, and prescription saved to the same patient encounter.')
  }

  // Doctor: opens or closes online booking for one clinic day. The whole list is replaced on the server.
  async function toggleOnlineDay(date: string) {
    const next = toggleOnlineDate(bookingDaysView.data ?? [], date)
    try {
      bookingDaysView.applyData(await saveBookingDays(next))
      notify(next.includes(date) ? `Online booking is open for ${date}.` : `Online booking is closed for ${date}.`)
    } catch (failure) {
      notifyError(userMessage(failure))
      bookingDaysView.reload()
    }
  }

  // Patient: books a time on a day the doctor has opened. Sends the sample patient's details so the server matches the chart.
  async function bookOnline(values: { date: string; time: string; reason: string }): Promise<{ error: string; reference?: string }> {
    const sample = patients.find((patient) => patient.id === PATIENT_DEMO_ID)
    if (!sample) return { error: 'Sign in to book an online appointment.' }
    const problem = onlineBookingError({ patientId: sample.id, ...values }, { appointments: [], acceptingDates: bookingDaysView.data ?? [], now: new Date() })
    if (problem) return { error: problem }
    try {
      const booking = await createAppointment({
        name: sample.name, phone: sample.phone, birthDate: sample.birthDate,
        date: values.date, time: values.time, duration: ONLINE_VISIT_MINUTES, reason: values.reason.trim() || undefined, source: 'online',
      })
      return { error: '', reference: booking.id.slice(-6).toUpperCase() }
    } catch (failure) {
      return { error: userMessage(failure) }
    }
  }

  // Clears this browser's synthetic charts. Shared bookings, booking days and today's queue are kept on the clinic server.
  function resetDemo() {
    const seeds = createSeedPatients()
    // Refused while changes are waiting to upload, so a reset never discards work the cloud does not have yet.
    if (!chartSync.restart(seeds, initialSyncState(createDeviceId(), seeds, { baseline: true }))) {
      notifyError('Some chart changes have not reached the cloud yet. Sync them first; the demo was not reset.')
      return
    }
    setOverlay({})
    setModal(null); setTriageEntryId(null); setConsultEntryId(null)
    setChartPatientId(null); setPage('dashboard')
    notify('Synthetic chart data was reset in this browser. Charts saved in the cloud download again; bookings and today’s queue stay on the clinic server.')
  }

  function openQueueCheckIn() {
    if (!session) return
    window.history.pushState({}, '', queueLink(session.token))
    setQueueScanToken(session.token)
  }

  function closeQueueCheckIn() {
    const role = demoSessionRef.current
    window.history.replaceState({}, '', role ? demoPath(role) : '/login')
    setQueueScanToken(null)
    if (!role) showLogin(true)
  }

  function createMedicalRecord(patient: Patient, record: Omit<MedicalRecord, 'id' | 'date'>) {
    const nextRecord = { ...record, id: `r-${createRandomToken()}`, date: dateKey(new Date()) }
    updatePatient(patient.id, { records: [nextRecord, ...patient.records], lastVisit: nextRecord.date, notes: '', notesInk: undefined })
    notify('Visit summary saved to the patient history.')
  }

  // Replaces one saved visit in place. The visit keeps its date, so the patient's last visit does not change.
  function editMedicalRecord(patient: Patient, record: MedicalRecord) {
    updatePatient(patient.id, { records: patient.records.map((item) => item.id === record.id ? record : item) })
    notify('Visit note updated in the patient history.')
  }

  function createPrescription(patient: Patient, prescription: Omit<Prescription, 'id' | 'date'>) {
    updatePatient(patient.id, { prescriptions: [{ ...prescription, id: `rx-${createRandomToken()}`, date: dateKey(new Date()) }, ...patient.prescriptions] })
    notify('Prescription added to the chart.')
  }

  function createPatientDocument(patient: Patient, document: Omit<PatientDocument, 'id' | 'extractedAt'>) {
    updatePatient(patient.id, { documents: [{ ...document, id: `doc-${createRandomToken()}`, extractedAt: new Date().toISOString() }, ...(patient.documents ?? [])] })
    notify('Reviewed document text saved to the patient chart.')
  }

  function navigate(nextPage: Page) {
    setPage(nextPage)
    setChartPatientId(null)
    setMobileNavOpen(false)
    setMobileSearchOpen(false)
    resetScroll()
  }

  if (queueScanToken) {
    return <PublicCheckIn token={queueScanToken} onBack={closeQueueCheckIn} onCheckedIn={(receipt) => {
      if (demoSessionRef.current === 'Patient') setPatientTicket({ date: todayKey, receipt })
    }} />
  }

  const title = chartPatient ? 'Patient chart' : page === 'dashboard' ? 'Overview' : page === 'patients' ? 'Patients' : page === 'appointments' ? 'Appointments' : 'Daily queue'
  const queueWaiting = queueView.data ? entries.filter((entry) => entry.status === 'waiting').length : undefined

  return (
    <>
    {!demoOpen && <LoginPage onDemoLogin={openDemo} onExploreDemo={() => openDemo('Doctor')} />}
    {demoOpen && demoRole === 'Patient' && <PatientDemoPage
      onSignOut={() => showLogin()}
      onCheckIn={openQueueCheckIn}
      queueAvailable={intake === 'open'}
      intakeState={viewState(intakeView)}
      intakeError={intakeView.error}
      onRetryIntake={() => { intakeView.reload(); summaryView.reload() }}
      queueSummary={queueSummary}
      ownTicket={patientTicket && patientTicket.date === todayKey ? patientTicket.receipt : null}
      patient={patientIdentity}
      acceptingDates={bookingDaysView.data}
      daysState={viewState(bookingDaysView)}
      daysError={bookingDaysView.error}
      onRetryDays={bookingDaysView.reload}
      onBookOnline={bookOnline}
    />}
    {demoOpen && demoRole === 'Attendant' && <><ReceptionDemoPage
      patients={patients}
      appointments={todayAppointments}
      appointmentsState={viewState(todayView)}
      appointmentsError={todayView.error}
      onRetryAppointments={todayView.reload}
      session={queueSession}
      intake={intake}
      intakeState={viewState(intakeView)}
      intakeError={intakeView.error}
      queueState={viewState(queueView)}
      queueError={queueView.error}
      onRetryQueue={() => { intakeView.reload(); queueView.reload() }}
      onSignOut={() => showLogin()}
      onRegister={() => setModal('walk-in')}
      onSchedule={() => setModal('appointment')}
      onAddToQueue={() => setModal('queue-add')}
      onTriage={setTriageEntryId}
      onToggleQueue={toggleQueue}
      syncStatus={<SyncStatus sync={chartSync} onNotify={(text, tone) => tone === 'error' ? notifyError(text) : notify(text)} />}
    />{storageFailed && <StorageWarning />}</>}
    {demoVisited && <div className="app-shell" hidden={!doctorOpen} inert={!doctorOpen || undefined} style={doctorOpen ? undefined : { display: 'none' }}>
      {mobileNavOpen && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`}>
        <button className="brand" onClick={() => navigate('dashboard')} aria-label="Northstar Clinic home">
          <span className="brand-mark"><Activity size={19} strokeWidth={2.5} /></span>
          <span className="brand-copy"><strong>northstar</strong><small>CLINIC WORKSPACE</small></span>
        </button>
        <div className="sidebar-label">WORKSPACE</div>
        <nav className="primary-nav" aria-label="Main navigation">
          <NavButton icon={<LayoutDashboard size={18} />} label="Overview" active={page === 'dashboard' && !chartPatient} onClick={() => navigate('dashboard')} />
          <NavButton icon={<Users size={18} />} label="Patients" active={page === 'patients' && !chartPatient} onClick={() => navigate('patients')} badge={String(patients.length)} />
          <NavButton icon={<CalendarDays size={18} />} label="Appointments" active={page === 'appointments'} onClick={() => navigate('appointments')} />
          <NavButton icon={<QrCode size={18} />} label="Daily queue" active={page === 'queue'} onClick={() => navigate('queue')} badge={queueWaiting === undefined ? undefined : String(queueWaiting)} />
        </nav>
        <div className="sidebar-label sidebar-label-spaced">CLINICAL</div>
        <nav className="primary-nav" aria-label="Clinical tools">
          <NavButton icon={<FileText size={18} />} label="Clinical notes" active={Boolean(chartPatient && chartTab === 'visit')} onClick={() => chartPatient ? setChartTab('visit') : (navigate('patients'), notify('Choose a patient to open their clinical notes.'))} />
          <NavButton icon={<Pill size={18} />} label="Prescriptions" active={Boolean(chartPatient && chartTab === 'prescriptions')} onClick={() => chartPatient ? setChartTab('prescriptions') : (navigate('patients'), notify('Choose a patient to review prescriptions.'))} />
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-tip"><span className="tip-icon"><ShieldCheck size={17} /></span><div><strong>Demo workspace</strong><span>Synthetic data only</span></div></div>
          <div className="user-profile">
            <span className="avatar avatar-teal">MR</span>
            <span className="user-copy"><strong>Dr. Maya Reyes</strong><small>Primary care</small></span>
            <MoreHorizontal size={19} className="user-more" />
          </div>
        </div>
      </aside>

      <div className="main-shell">
        <header className="topbar">
          <div className="topbar-left">
            <button className="mobile-menu icon-button" aria-label="Open navigation" onClick={() => setMobileNavOpen(true)}><Menu size={19} /></button>
            <div className="breadcrumb"><span>Northstar Clinic</span><ChevronRight size={14} /><strong>{title}</strong></div>
          </div>
          <div className="topbar-actions">
            <SyncStatus sync={chartSync} onNotify={(text, tone) => tone === 'error' ? notifyError(text) : notify(text)} />
            <button className="button button-soft demo-reset-button" onClick={resetDemo}>Reset demo</button>
            <button className="button button-secondary role-login-button" onClick={() => showLogin()}>Log in as</button>
            <div className={`global-search ${mobileSearchOpen ? 'is-open' : ''}`} onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null) && !search) setMobileSearchOpen(false)
            }}>
              <button type="button" className="icon-button global-search-toggle" aria-label="Open patient search" aria-expanded={mobileSearchOpen} onClick={() => { setMobileSearchOpen(true); requestAnimationFrame(() => searchInputRef.current?.focus()) }}><Search size={16} /></button>
              <Search size={16} />
              <input ref={searchInputRef} aria-label="Search patients" placeholder="Search patients..." value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') { setSearch(''); setMobileSearchOpen(false) } }} />
              <kbd>⌘ K</kbd>
              {searchResults.length > 0 && <div className="search-popover">{searchResults.map((patient) => <button key={patient.id} onClick={() => openPatient(patient.id)}><Avatar patient={patient} /><span><strong>{patient.name}</strong><small>{patient.patientNumber} · {ageFromBirthDate(patient.birthDate) ?? '—'} yrs</small></span><ChevronRight size={16} /></button>)}</div>}
            </div>
            <span className="topbar-divider" />
            <NotificationMenu appointments={todayAppointments} onOpenPatientByName={openPatientByName} onViewAppointments={() => navigate('appointments')} />
            <div className="topbar-user"><span className="avatar avatar-teal avatar-small">MR</span><ChevronDown size={14} /></div>
          </div>
        </header>

        <main className="main-content">
          {chartPatient ? (
            <PatientChart
              key={chartPatient.id}
              patient={chartPatient}
              tab={chartTab}
              onTabChange={setChartTab}
              onBack={() => setChartPatientId(null)}
              onUpdate={(update) => updatePatient(chartPatient.id, update)}
              onAddRecord={(record) => createMedicalRecord(chartPatient, record)}
              onEditRecord={(record) => editMedicalRecord(chartPatient, record)}
              onAddPrescription={(prescription) => createPrescription(chartPatient, prescription)}
              onAddDocument={(document) => createPatientDocument(chartPatient, document)}
              onSchedule={() => setModal('appointment')}
              onToast={notify}
            />
          ) : page === 'dashboard' ? (
            <Dashboard
              patients={patients}
              onOpenPatient={openPatient}
              appointments={todayAppointments}
              appointmentsState={viewState(todayView)}
              appointmentsError={todayView.error}
              onRetryAppointments={todayView.reload}
              onOpenPatientByName={openPatientByName}
              onNewPatient={() => setModal('walk-in')}
              onNewAppointment={() => setModal('appointment')}
              onViewAppointments={() => navigate('appointments')}
              onViewPatients={() => navigate('patients')}
            />
          ) : page === 'patients' ? (
            <PatientsPage patients={patients} onOpenPatient={openPatient} onNewPatient={() => setModal('walk-in')} />
          ) : page === 'appointments' ? (
            <AppointmentsPage
              active={doctorOpen && page === 'appointments' && !chartPatient}
              revision={revision}
              acceptingDates={bookingDaysView.data}
              daysState={viewState(bookingDaysView)}
              daysError={bookingDaysView.error}
              onRetryDays={bookingDaysView.reload}
              onOpenPatientByName={openPatientByName}
              onNewAppointment={() => setModal('appointment')}
              onToggleOnline={toggleOnlineDay}
            />
          ) : (
            <DailyQueuePage
              session={session}
              checkInUrl={checkInUrl}
              entries={entries}
              intake={intake}
              intakeState={viewState(intakeView)}
              intakeError={intakeView.error}
              queueState={viewState(queueView)}
              queueError={queueView.error}
              onRetry={() => { intakeView.reload(); queueView.reload() }}
              onGenerate={generateDailyQueue}
              onRotate={rotateDailyQueue}
              onSetClosingTime={setClosingTime}
              onEndIntake={endIntake}
              onReopenIntake={reopenIntake}
              onToggleQueue={toggleQueue}
              onUpdateEntry={(entryId, status) => void changeTicket(entryId, { status })}
              onConsult={(entryId) => { const entry = entries.find((item) => item.id === entryId); if (entry) void startConsultation(entry) }}
              onOpenHistory={(patientId) => openPatient(patientId, 'history')}
              onPreviewCheckIn={openQueueCheckIn}
              onAddManual={() => setModal('queue-add')}
            />
          )}
        </main>
        {storageFailed && <StorageWarning />}
        <footer className="page-footer"><span>Northstar Clinic workspace · Demo</span><span><span className="online-dot" />Bookings and today’s queue are on the clinic server · charts are saved on this device and synced to the cloud</span></footer>
      </div>

    </div>}

    {demoOpen && demoRole !== 'Patient' && <>
      {modal === 'walk-in' && <WalkInModal submitLabel={demoRole === 'Attendant' ? 'Register patient' : undefined} onClose={() => setModal(null)} onCreate={addPatient} />}
      {modal === 'queue-add' && <ManualQueueModal onClose={() => setModal(null)} onCreate={addQueueEntryManually} />}
      {modal === 'appointment' && <AppointmentModal patients={patients} initialPatientId={chartPatientId ?? undefined} onClose={() => setModal(null)} onCreate={addAppointment} />}
      {triageEntry && <TriageModal entry={triageEntry} patient={chartForTicket(patients, triageEntry)} onClose={() => setTriageEntryId(null)} onSave={(triage, allergy) => saveTriage(triageEntry, triage, allergy)} />}
      {consultEntry && <ConsultationModal entry={consultEntry} patient={chartForTicket(patients, consultEntry)} onClose={() => releaseConsultation(consultEntry.id)} onComplete={(values) => void completeQueueVisit(consultEntry, values)} />}
      {toast && <div className={`toast ${toast.tone === 'error' ? 'toast-error' : ''}`} role={toast.tone === 'error' ? 'alert' : 'status'}><CheckCircle2 size={17} />{toast.text}</div>}
    </>}
    </>
  )
}

function intakeLabel(intake: IntakeStatus | null, session: { closesAt?: string } | null): string {
  if (!session || !intake) return 'Not started'
  if (intake === 'open') return 'Accepting check-ins'
  if (intake === 'paused') return 'Check-in paused'
  if (intake === 'closed') return 'Intake ended for today'
  return `Closed at ${session.closesAt ?? ''}`
}

function ClosingTimeSelect({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return <label className="queue-closing-field"><span>{label}</span><select value={value} onChange={(event) => onChange(event.target.value)}><option value="">No closing time (until midnight)</option>{closingTimeOptions().map((time) => <option key={time} value={time}>{time}</option>)}</select></label>
}

function DailyQueuePage({ session, checkInUrl, entries, intake, intakeState, intakeError, queueState, queueError, onRetry, onAddManual, onGenerate, onRotate, onSetClosingTime, onEndIntake, onReopenIntake, onToggleQueue, onUpdateEntry, onConsult, onOpenHistory, onPreviewCheckIn }: {
  session: { token: string; date: string; isOpen: boolean; closesAt?: string; ended: boolean } | null
  checkInUrl: string
  entries: QueueEntry[]
  intake: IntakeStatus | null
  intakeState: ViewState
  intakeError: ApiError | null
  queueState: ViewState
  queueError: ApiError | null
  onRetry: () => void
  onAddManual: () => void
  onGenerate: (closesAt: string) => void
  onRotate: () => void
  onSetClosingTime: (closesAt: string) => void
  onEndIntake: () => void
  onReopenIntake: () => void
  onToggleQueue: () => void
  onUpdateEntry: (entryId: string, status: QueueEntry['status']) => void
  onConsult: (entryId: string) => void
  onOpenHistory: (patientId: string) => void
  onPreviewCheckIn: () => void
}) {
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [qrError, setQrError] = useState('')
  const [copied, setCopied] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [ending, setEnding] = useState(false)
  const [closingChoice, setClosingChoice] = useState('')
  const intakeReady = intakeState === 'ready'
  const { waiting, called, consulting, completedCount, nextWaiting } = queueSnapshot(entries)

  useEffect(() => {
    let cancelled = false
    setQrDataUrl('')
    setQrError('')
    if (!checkInUrl) return
    // The code encodes the check-in address the server reports, so a phone on the same Wi-Fi can reach it.
    QRCode.toDataURL(checkInUrl, {
      width: 240,
      margin: 1,
      errorCorrectionLevel: 'H',
      color: { dark: '#163f43', light: '#ffffff' },
    }).then((dataUrl) => {
      if (!cancelled) setQrDataUrl(dataUrl)
    }).catch(() => {
      if (!cancelled) setQrError('The QR code could not be created. Try refreshing this page.')
    })
    return () => { cancelled = true }
  }, [checkInUrl])

  async function copyCheckInLink() {
    try {
      await navigator.clipboard.writeText(checkInUrl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setQrError('Copy is unavailable in this browser. Print the QR code to share it.')
    }
  }

  function callNext() {
    if (!called && nextWaiting) onUpdateEntry(nextWaiting.id, 'called')
  }

  function rowAction(entry: QueueEntry) {
    const { action, disabled } = queueRowAction(entry, { consultationInProgress: Boolean(consulting), ticketCalled: Boolean(called) })
    switch (action) {
      case 'start-consultation': return <button disabled={disabled} onClick={() => onConsult(entry.id)}>Start consultation</button>
      case 'in-consultation': return <span>In consultation</span>
      case 'view-history': return <button onClick={() => onOpenHistory(entry.patientId!)}>View history</button>
      case 'mark-seen': return <button onClick={() => onUpdateEntry(entry.id, 'completed')}>Mark ticket seen</button>
      case 'call-ticket': return <button disabled={disabled} onClick={() => onUpdateEntry(entry.id, 'called')}>Call ticket</button>
      case 'seen': return <CheckCircle2 size={17} aria-label="Ticket marked seen" />
    }
  }

  const intakeBadge = intakeState === 'error' ? 'Clinic server unreachable' : intakeState === 'loading' ? 'Loading…' : intakeLabel(intake, session)
  const queueReady = queueState === 'ready'

  return <div className="page-wrap queue-page">
    <div className="page-heading-row queue-heading-row">
          <div><div className="eyebrow"><span className="eyebrow-dot" />{fullDate(dateKey(new Date()))}</div><h1>Daily patient queue</h1><p>Patients appear here with what they reported at check-in. Choose who to see next, then complete the consultation and chart history.</p></div>
      <span className={`queue-open-badge ${intake === 'open' ? 'queue-is-open' : ''}`}><i />{intakeBadge}</span>
    </div>

    <div className="queue-overview-grid">
      <section className="surface queue-qr-card">
        <div className="queue-qr-content">
          <div className="section-kicker">PATIENT SELF CHECK-IN</div>
          <h2>Today’s queue QR</h2>
          <p>Patients scan this code with their phone on the clinic Wi-Fi. Their queue number appears in the list below as soon as they check in.</p>
          {intakeError && <ServerErrorBanner error={intakeError} what="Today’s QR and intake" onRetry={onRetry} />}
          {!intakeReady && !intakeError && <ServerLoading what="today’s QR" />}
          {intakeReady && !session ? <div className="queue-generate">
            <ClosingTimeSelect label="Check-in closes at" value={closingChoice} onChange={setClosingChoice} />
            <button className="button button-primary" onClick={() => onGenerate(closingChoice)}><QrCode size={16} />Generate today’s QR</button>
          </div> : intakeReady && session ? <div className="queue-qr-actions">
            <button className="button button-primary" onClick={onPreviewCheckIn}><QrCode size={15} />Preview patient check-in</button>
            <button className="button button-secondary" onClick={() => window.print()}><Printer size={15} />Print QR</button>
          </div> : null}
          {intakeReady && session && <div className="queue-link-row"><span className="queue-link-lock"><ShieldCheck size={14} /></span><span><strong>Unique link for today</strong><small>{session.date} · The link stops working when the queue closes.</small></span><button className="icon-button subtle-icon" aria-label="Copy patient check-in link" onClick={copyCheckInLink}><Copy size={16} /></button></div>}
          {intakeReady && session && <div className="queue-session-controls">
            <ClosingTimeSelect label="Closing time" value={session.closesAt ?? ''} onChange={onSetClosingTime} />
            {intake === 'expired' && <p className="queue-demo-note">Check-in closed at {session.closesAt}. Choose a later time, or no closing time, to open it again.</p>}
            {intake === 'closed' && <p className="queue-demo-note">Intake ended for today. Patients who scan the code are told to ask reception.</p>}
          </div>}
          {intakeReady && session && (rotating
            ? <div className="queue-rotate-confirm" role="group" aria-label="Replace QR code">
              <p>Replacing the code stops the printed QR and the shared link at once. Today’s tickets and the pause or open status stay as they are.</p>
              <div className="queue-qr-actions">
                <button className="button button-primary" onClick={() => { onRotate(); setRotating(false) }}>Replace QR code</button>
                <button className="button button-secondary" onClick={() => setRotating(false)}>Keep current QR</button>
              </div>
            </div>
            : <button className="text-button" onClick={() => setRotating(true)}>Rotate QR</button>)}
          {copied && <small className="queue-copy-confirmation" role="status">Check-in link copied.</small>}
          {qrError && <small className="form-error" role="alert">{qrError}</small>}
          {intakeReady && session && <div className="queue-demo-note"><ShieldCheck size={15} /><span>Phones reach this queue through the clinic server. Demo only: there is no sign-in yet.</span></div>}
        </div>
        <div className="queue-code-wrap">
          {intakeReady && qrDataUrl ? <img className="queue-code-image" src={qrDataUrl} alt="QR code for today’s patient check-in" /> : <div className="queue-code-placeholder"><QrCode size={54} /><span>{intakeReady && session ? 'Preparing QR code…' : intakeError ? 'QR code unavailable' : 'QR code appears here'}</span></div>}
          {intakeReady && session && <span className="queue-code-caption">SCAN TO JOIN · {session.date}</span>}
        </div>
        <div id="print-daily-qr" className="print-daily-qr">
          <div className="print-clinic"><span className="print-logo"><Activity size={18} /></span><span><strong>northstar</strong><small>Northstar Clinic · Patient check-in</small></span></div>
          <div className="print-queue-date">{fullDate(session?.date ?? dateKey(new Date()))}</div>
          {qrDataUrl && <img src={qrDataUrl} alt="Patient check-in QR code" />}
          <h2>Scan to join today’s queue</h2>
          <p>Enter your name and phone number to receive your queue number.</p>
          <small>{checkInUrl}</small>
        </div>
      </section>

      <section className="queue-summary-column" aria-label="Queue summary">
        <div className="surface queue-summary-card"><span className="queue-summary-icon queue-summary-waiting"><Clock3 size={17} /></span><strong>{queueReady ? waiting.length : '–'}</strong><span>Waiting</span><small>Patients not yet called</small></div>
        <div className="surface queue-summary-card"><span className="queue-summary-icon queue-summary-called"><UserRound size={17} /></span><strong>{queueReady ? (called ? 1 : 0) : '–'}</strong><span>Being seen</span><small>Currently called to the doctor</small></div>
        <div className="surface queue-summary-card"><span className="queue-summary-icon queue-summary-complete"><Check size={17} /></span><strong>{queueReady ? completedCount : '–'}</strong><span>Completed tickets</span><small>Includes visits and ticket-only actions</small></div>
      </section>
    </div>

    <section className="surface queue-list-card">
      <div className="queue-list-heading"><div><div className="section-kicker">TODAY’S LINE</div><h2>Patient queue <span>{queueReady ? entries.length : '–'}</span></h2></div><div className="queue-list-actions">
        <button className="button button-secondary" onClick={onAddManual}><UserRoundPlus size={15} />Add patient manually</button>
        {intakeReady && session && (intake === 'open' || intake === 'paused') && <button className="button button-secondary" onClick={onToggleQueue}>{session.isOpen ? 'Pause check-in' : 'Reopen check-in'}</button>}
        {intakeReady && intake === 'closed' && <button className="button button-secondary" onClick={onReopenIntake}>Reopen intake</button>}
        {intakeReady && session && !session.ended && (ending
          ? <span className="queue-end-confirm" role="group" aria-label="End today’s intake"><span>New check-ins stop at once. Waiting patients keep their numbers.</span><button className="button button-primary" onClick={() => { onEndIntake(); setEnding(false) }}>End intake for today</button><button className="button button-secondary" onClick={() => setEnding(false)}>Keep intake open</button></span>
          : <button className="text-button" onClick={() => setEnding(true)}>End today’s intake</button>)}
        <button className="button button-primary" onClick={callNext} disabled={!queueReady || !nextWaiting || Boolean(called)}><ArrowRight size={15} />Call next</button>
      </div></div>
      {queueError && <ServerErrorBanner error={queueError} what="Today’s queue" onRetry={onRetry} />}
      {!queueReady && !queueError && <ServerLoading what="today’s queue" />}
      {queueReady && entries.length ? <div className="queue-table">
        <div className="queue-table-header"><span>NUMBER</span><span>PATIENT</span><span>JOINED</span><span>STATUS</span><span>ACTION</span></div>
        {queueDisplayOrder(entries).map((entry) => <div className="queue-table-row" key={entry.id}>
          <strong className="queue-number">{entry.number}</strong>
          <span className="queue-patient-cell"><strong>{entry.name}{entryLane(entry) === 'urgent' && <em className="queue-lane-badge queue-lane-urgent">Urgent</em>}{entryLane(entry) === 'priority' && <em className="queue-lane-badge">{priorityReason(entry.birthDate ? ageFromBirthDate(entry.birthDate, new Date()) : null) ?? 'Priority'}</em>}</strong><small>{entry.phone}</small>{(entry.reportedReason || entry.reportedSymptoms) && <small className="queue-reported">{entry.addedBy ? `Added by ${entry.addedBy.toLowerCase()} · ` : ''}Reported: {[entry.reportedReason, entry.reportedSymptoms].filter(Boolean).join(' — ')}</small>}</span>
          <span className="queue-joined-time">{new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' }).format(new Date(entry.joinedAt))}</span>
          <span className={`queue-entry-status queue-status-${entry.status}`}><i />{queueStatusLabel(entry)}</span>
          <span className="queue-entry-action">{rowAction(entry)}</span>
        </div>)}
      </div> : queueReady ? <div className="queue-empty-state"><span><Users size={21} /></span><strong>No patients in line yet</strong><p>When a patient checks in with today’s QR, their number will appear here.</p>{intakeReady && session && <button className="text-button" onClick={onPreviewCheckIn}>Preview the patient check-in form <ArrowRight size={14} /></button>}</div> : null}
    </section>
  </div>
}

function StorageWarning() {
  return <p className="form-error" role="alert">Browser storage is unavailable. Changes to charts may be lost when you reload.</p>
}

function NotificationMenu({ appointments, onOpenPatientByName, onViewAppointments }: { appointments: ServerAppointment[]; onOpenPatientByName: (name: string) => void; onViewAppointments: () => void }) {
  const [open, setOpen] = useState(false)
  const [readIds, setReadIds] = useState<string[]>([])
  const panelRef = useRef<HTMLDivElement>(null)
  const checkedIn = appointments.filter((appointment) => appointment.status === 'checked_in')
  const unreadCount = checkedIn.filter((appointment) => !readIds.includes(appointment.id)).length
  useEffect(() => {
    if (!open) return
    function dismiss(event: MouseEvent) {
      if (!panelRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', dismiss)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', dismiss)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])
  return <div className="notification-wrap" ref={panelRef}>
    <button type="button" className="icon-button notification-button" aria-label="Notifications" aria-haspopup="dialog" aria-expanded={open} onClick={() => {
      if (!open) setReadIds((current) => [...new Set([...current, ...checkedIn.map((appointment) => appointment.id)])])
      setOpen((current) => !current)
    }}><Bell size={18} />{unreadCount > 0 && <i />}</button>
    {open && <div className="notifications-popover" role="dialog" aria-label="Clinic notifications"><div className="notifications-heading"><div><strong>Clinic updates</strong><small>{todayLabel()}</small></div><span>{checkedIn.length} checked in</span></div>{checkedIn.length ? <div className="notification-items">{checkedIn.map((appointment) => (
      <button className="notification-item" key={appointment.id} onClick={() => { setOpen(false); onOpenPatientByName(appointment.patientName) }}><span className="notification-item-icon"><UserRound size={15} /></span><span><strong>{appointment.patientName} checked in</strong><small>{formatTime(appointment.time)} · {appointment.reason}</small></span><ChevronRight size={15} /></button>
    ))}</div> : <div className="notification-empty"><span><CheckCircle2 size={18} /></span><strong>No new updates</strong><small>Patient check-ins will appear here.</small></div>}<button className="notifications-footer" onClick={() => { setOpen(false); onViewAppointments() }}>Open today’s schedule <ArrowRight size={14} /></button></div>}
  </div>
}

function Dashboard({ patients, appointments, appointmentsState, appointmentsError, onRetryAppointments, onOpenPatient, onOpenPatientByName, onNewPatient, onNewAppointment, onViewAppointments, onViewPatients }: {
  patients: Patient[]; appointments: ServerAppointment[]; appointmentsState: ViewState; appointmentsError: ApiError | null; onRetryAppointments: () => void
  onOpenPatient: (patientId: string) => void; onOpenPatientByName: (name: string) => void; onNewPatient: () => void; onNewAppointment: () => void; onViewAppointments: () => void; onViewPatients: () => void
}) {
  const ready = appointmentsState === 'ready'
  const checkedIn = appointments.filter((appointment) => appointment.status === 'checked_in').length
  const todayCompleted = appointments.filter((appointment) => appointment.status === 'completed').length
  const recentPatients = [...patients].sort((a, b) => b.joined.localeCompare(a.joined)).slice(0, 3)
  return (
    <div className="page-wrap dashboard-page">
      <div className="welcome-row">
        <div><div className="eyebrow"><span className="eyebrow-dot" />{todayLabel()}</div><h1>Good morning, Maya <span className="wave">✳</span></h1><p>Here’s what’s happening at your clinic today.</p></div>
        <div className="welcome-actions"><button className="button button-secondary" onClick={onNewAppointment}><CalendarPlus size={16} />Schedule appointment</button><button className="button button-primary" onClick={onNewPatient}><UserRoundPlus size={16} />New walk-in</button></div>
      </div>

      <section className="stat-grid" aria-label="Clinic summary">
        <StatCard icon={<Users size={17} />} label="Demo patient charts" value={String(patients.length)} note="Synthetic browser data" tone="mint" />
        <StatCard icon={<CalendarDays size={17} />} label="Appointments today" value={ready ? String(appointments.length) : '–'} note={ready ? `${todayCompleted} appointments completed` : 'Waiting for the clinic server'} tone="blue" />
        <StatCard icon={<Clock3 size={17} />} label="Waiting now" value={ready ? String(checkedIn) : '–'} note={ready ? (checkedIn ? `${checkedIn} patient${checkedIn === 1 ? '' : 's'} checked in` : 'No patients waiting') : 'Waiting for the clinic server'} tone="amber" />
        <StatCard icon={<FileText size={17} />} label="Visits in history" value={String(patients.reduce((count, patient) => count + patient.records.filter((record) => record.date === dateKey(new Date())).length, 0))} note="Saved demo encounter notes" tone="violet" />
      </section>

      <div className="dashboard-grid">
        <section className="surface agenda-card">
          <div className="section-heading"><div><div className="section-kicker">YOUR DAY</div><h2>Today’s schedule</h2></div><button className="text-button" onClick={onViewAppointments}>Full calendar <ArrowRight size={15} /></button></div>
          {appointmentsError && <ServerErrorBanner error={appointmentsError} what="Today’s schedule" onRetry={onRetryAppointments} />}
          {!ready && !appointmentsError && <ServerLoading what="today’s schedule" />}
          {ready && <>
            <div className="agenda-summary"><div className="agenda-count"><strong>{String(appointments.length).padStart(2, '0')}</strong><span>appointments</span></div><div className="agenda-progress"><div><span style={{ width: `${appointments.length ? Math.max(14, (todayCompleted / appointments.length) * 100) : 0}%` }} /></div><small>{todayCompleted} of {appointments.length} completed</small></div><div className="agenda-day"><CalendarDays size={16} /><span>{new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date())}</span></div></div>
            <div className="appointment-list">
              {appointments.length ? appointments.map((appointment) => <AppointmentRow key={appointment.id} appointment={appointment} onClick={() => onOpenPatientByName(appointment.patientName)} />) : <EmptyState icon={<CalendarDays size={21} />} title="Your schedule is clear" text="Add an appointment to start filling today’s calendar." action="Schedule appointment" onClick={onNewAppointment} />}
            </div>
          </>}
          <button className="agenda-bottom-link" onClick={onViewAppointments}>View complete schedule <ArrowRight size={15} /></button>
        </section>

        <div className="dashboard-side">
          <section className="surface flow-card">
            <div className="section-heading compact-heading"><div><div className="section-kicker">AT A GLANCE</div><h2>Clinic flow</h2></div><MoreMenu label="More clinic flow options" items={[{ label: 'Open full calendar', icon: <CalendarDays size={15} />, onSelect: onViewAppointments }, { label: 'Book an appointment', icon: <CalendarPlus size={15} />, onSelect: onNewAppointment }]} /></div>
            <div className="flow-steps">
              <div className="flow-step"><span className="flow-step-icon flow-booked"><CalendarDays size={16} /></span><span className="flow-step-label"><strong>Booked</strong><small>Appointments confirmed</small></span><span className="flow-step-count">{ready ? appointments.length : '–'}</span></div>
              <div className="flow-connector" />
              <div className="flow-step"><span className="flow-step-icon flow-arrived"><UserRound size={16} /></span><span className="flow-step-label"><strong>Checked in</strong><small>Patient arrived</small></span><span className="flow-step-count">{ready ? checkedIn : '–'}</span></div>
              <div className="flow-connector" />
              <div className="flow-step"><span className="flow-step-icon flow-complete"><Check size={16} /></span><span className="flow-step-label"><strong>Appointments completed</strong><small>Appointment status</small></span><span className="flow-step-count">{ready ? todayCompleted : '–'}</span></div>
            </div>
            <div className="flow-footnote"><span className="live-indicator" />Refreshes every few seconds <span>Clinic server</span></div>
          </section>

          <section className="quick-card">
            <div className="quick-card-orb orb-one" /><div className="quick-card-orb orb-two" />
            <div className="quick-card-content"><span className="quick-eyebrow"><Sparkle />QUICK ACTION</span><h3>Someone new at the door?</h3><p>Register a walk-in and open their chart in one step.</p><button onClick={onNewPatient}>Start registration <ArrowRight size={15} /></button></div>
            <div className="quick-illustration"><div className="illustration-circle"><UserRoundPlus size={25} /></div><span /><i /></div>
          </section>

          <section className="surface recent-card">
            <div className="section-heading compact-heading"><div><div className="section-kicker">PATIENTS</div><h2>Recently added</h2></div><button className="icon-button subtle-icon" aria-label="Open patient directory" onClick={onViewPatients}><ArrowUpRight size={17} /></button></div>
            {recentPatients.map((patient) => <button className="recent-patient" key={patient.id} onClick={() => onOpenPatient(patient.id)}><Avatar patient={patient} /><span><strong>{patient.name}</strong><small>{patient.patientNumber}</small></span><ChevronRight size={15} /></button>)}
            {recentPatients.length === 0 && <button className="recent-empty" onClick={onNewPatient}>No patients yet — register a walk-in <ArrowRight size={13} /></button>}
          </section>
        </div>
      </div>
    </div>
  )
}

function AppointmentRow({ appointment, onClick }: { appointment: ServerAppointment; onClick: () => void }) {
  return <button className="appointment-row" onClick={onClick}><span className="appointment-time"><strong>{formatTime(appointment.time)}</strong><i /></span><span className="avatar avatar-patient">{initialsFromName(appointment.patientName)}</span><span className="appointment-info"><strong>{appointment.patientName}</strong><small>{appointment.reason}</small></span><StatusBadge status={appointment.status} /><ChevronRight size={16} className="row-chevron" /></button>
}

function AppointmentsPage({ active, revision, acceptingDates, daysState, daysError, onRetryDays, onOpenPatientByName, onNewAppointment, onToggleOnline }: {
  active: boolean; revision: number; acceptingDates: string[] | undefined; daysState: ViewState; daysError: ApiError | null; onRetryDays: () => void
  onOpenPatientByName: (name: string) => void; onNewAppointment: () => void; onToggleOnline: (date: string) => void
}) {
  const [anchorDate, setAnchorDate] = useState(dateKey(new Date()))
  const [onlineDay, setOnlineDay] = useState(dateKey(new Date()))
  const today = dateKey(new Date())
  const onlineDayAccepting = acceptingDates?.includes(onlineDay) ?? false
  const [view, setView] = useState<'week' | 'day'>('week')
  const days = useMemo(() => visibleDays(anchorDate, view), [anchorDate, view])
  const from = dateKey(days[0])
  const to = dateKey(days[days.length - 1])
  const calendar = usePolledResource(active ? () => listAppointments(from, to) : null, `${from}:${to}`)
  const revisionRef = useRef(revision)
  useEffect(() => {
    if (revisionRef.current === revision) return
    revisionRef.current = revision
    calendar.reload()
  }, [revision, calendar.reload])
  const calendarState = viewState(calendar)
  const rangeLabel = view === 'day'
    ? fullDate(dateKey(days[0]))
    : `${new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(days[0])} – ${new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(days[4])}`
  const timeRows = Array.from({ length: 10 }, (_, index) => 8 + index)
  const visibleAppointments = (calendar.data ?? []).filter((appointment) => appointment.status !== 'cancelled')
  function moveCalendar(direction: number) {
    const next = new Date(`${anchorDate}T12:00:00`)
    next.setDate(next.getDate() + direction * (view === 'day' ? 1 : 7))
    setAnchorDate(dateKey(next))
  }
  const daysReady = daysState === 'ready'
  return <div className="page-wrap calendar-page">
    <div className="page-heading-row"><div><div className="eyebrow">SCHEDULING</div><h1>Appointments</h1><p>Coordinate the clinic day and keep every visit on track.</p></div><button className="button button-primary" onClick={onNewAppointment}><CalendarPlus size={16} />Book appointment</button></div>
    <section className="surface online-booking-card" aria-label="Online booking">
      <div className="online-booking-copy"><div className="section-kicker">ONLINE BOOKING</div><h2>Accept online appointments</h2><p>{onlineDayAccepting ? `Patients can book open times on ${fullDate(onlineDay)}.` : `Patients can see the booked times on ${fullDate(onlineDay)}, but cannot book online until you accept.`}</p></div>
      <div className="online-booking-controls">
        <label className="online-booking-date"><span>Online booking date</span><input type="date" min={today} max={dateKey(addDays(new Date(), ONLINE_BOOKING_DAYS))} value={onlineDay} onChange={(event) => { if (isDateKey(event.target.value)) setOnlineDay(event.target.value) }} /></label>
        {onlineDay >= today && <button className={`button ${onlineDayAccepting ? 'button-secondary' : 'button-primary'}`} disabled={!daysReady} onClick={() => onToggleOnline(onlineDay)}>{onlineDayAccepting ? 'Stop online bookings for this day' : 'Accept online bookings for this day'}</button>}
      </div>
      {daysError && <ServerErrorBanner error={daysError} what="Online booking days" onRetry={onRetryDays} />}
      {!daysReady && !daysError && <ServerLoading what="online booking days" />}
    </section>
    <section className="surface calendar-surface"><div className="calendar-toolbar"><div className="calendar-title"><h2>{view === 'week' ? 'Work week' : 'Day schedule'}</h2><span>{rangeLabel}</span></div><div className="calendar-actions"><button className="button button-soft today-button" onClick={() => setAnchorDate(dateKey(new Date()))}>Today</button><div className="calendar-arrows"><button className="icon-button" aria-label={view === 'week' ? 'Previous week' : 'Previous day'} onClick={() => moveCalendar(-1)}><ChevronLeft size={17} /></button><button className="icon-button" aria-label={view === 'week' ? 'Next week' : 'Next day'} onClick={() => moveCalendar(1)}><ChevronRight size={17} /></button></div><select className="view-select" aria-label="Calendar view" value={view} onChange={(event) => setView(event.target.value as typeof view)}><option value="week">Work week</option><option value="day">Day</option></select></div></div>
      <div className="calendar-legend"><span><i className="legend-confirmed" />Confirmed</span><span><i className="legend-arrived" />Checked in</span><span><i className="legend-scheduled" />Scheduled</span></div>
      {calendar.error && <ServerErrorBanner error={calendar.error} what="The calendar" onRetry={calendar.reload} />}
      {calendarState === 'loading' && <ServerLoading what="the calendar" />}
      <div className="calendar-grid" style={{ '--day-count': days.length } as CSSProperties}>
        <div className="calendar-time-head" />{days.map((day) => <div className={`calendar-day-head ${dateKey(day) === dateKey(new Date()) ? 'calendar-today' : ''}`} key={dateKey(day)}><span>{new Intl.DateTimeFormat('en', { weekday: 'short' }).format(day)}</span><strong>{day.getDate()}</strong></div>)}
        <div className="calendar-times">{timeRows.map((hour) => <div className="calendar-time" key={hour}>{formatTime(`${String(hour).padStart(2, '0')}:00`)}</div>)}</div>
        {days.map((day) => {
          const key = dateKey(day)
          const dayAppointments = visibleAppointments.filter((appointment) => appointment.date === key)
          return <div className={`calendar-day-column ${key === dateKey(new Date()) ? 'calendar-column-today' : ''}`} key={key}>
            {timeRows.map((hour) => <div className="calendar-slot" key={hour} />)}
            {calendarState === 'ready' && dayAppointments.map((appointment) => {
              const top = ((toMinutes(appointment.time) - 8 * 60) / 60) * 58
              const height = Math.max(46, appointment.duration / 60 * 58 - 4)
              return <button key={appointment.id} className={`calendar-event event-${appointment.status}`} style={{ top: `${top}px`, height: `${height}px` }} onClick={() => onOpenPatientByName(appointment.patientName)} title={`${formatTime(appointment.time)} · ${appointment.patientName}`}><strong>{formatTime(appointment.time)} · {appointment.patientName}</strong><span>{appointment.reason}</span></button>
            })}
          </div>
        })}
      </div>
      <div className="calendar-bottom"><span><span className="online-dot" />{calendarState === 'ready' ? `${visibleAppointments.length} appointment${visibleAppointments.length === 1 ? '' : 's'} ${view === 'week' ? 'this work week' : 'on this day'}` : 'Appointments unavailable'}</span><span>Times shown in clinic local time</span></div>
    </section>
    <section className="surface calendar-list-card"><div className="section-heading"><div><div className="section-kicker">UP NEXT</div><h2>{view === 'week' ? 'Upcoming visits this week' : 'Visits this day'}</h2></div><span className="record-count">{calendarState === 'ready' ? visibleAppointments.length : '–'}</span></div>{calendarState === 'ready' && (visibleAppointments.length ? <div className="upcoming-list">{[...visibleAppointments].sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`)).map((appointment) => <button className="upcoming-row" key={appointment.id} onClick={() => onOpenPatientByName(appointment.patientName)}><div className="upcoming-date"><strong>{new Intl.DateTimeFormat('en', { weekday: 'short' }).format(new Date(`${appointment.date}T12:00:00`))}</strong><span>{shortDate(appointment.date)}</span></div><span className="upcoming-time">{formatTime(appointment.time)}</span><span className="avatar avatar-patient">{initialsFromName(appointment.patientName)}</span><span className="upcoming-name"><strong>{appointment.patientName}</strong><small>{appointment.reason}</small></span><StatusBadge status={appointment.status} /><ChevronRight size={15} /></button>)}</div> : <div className="calendar-empty"><CalendarDays size={19} />No appointments {view === 'week' ? 'in this work week.' : 'on this day.'}</div>)}</section>
  </div>
}

function AppointmentModal({ patients, initialPatientId, onClose, onCreate }: { patients: Patient[]; initialPatientId?: string; onClose: () => void; onCreate: (values: { patientId: string; date: string; time: string; duration: number; reason: string }) => Promise<string> }) {
  const [form, setForm] = useState({ patientId: initialPatientId ?? '', date: dateKey(new Date()), time: '11:00', duration: 30, reason: '' })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  function updateForm(update: Partial<typeof form>) {
    setForm((current) => ({ ...current, ...update }))
    if (error) setError('')
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    const message = await onCreate({ patientId: form.patientId, date: form.date, time: form.time, duration: form.duration, reason: form.reason.trim() || 'Office visit' })
    setSaving(false)
    if (message) setError(message)
  }
  return <Modal onClose={onClose} eyebrow="SCHEDULING" title="Book an appointment" subtitle="Search for a patient, then choose a time that works for the clinic." icon={<CalendarPlus size={18} />}>
    <form onSubmit={submit} className="modal-form"><PatientPicker id="appointment-patient" label="Patient" patients={patients} value={form.patientId} onChange={(patientId) => updateForm({ patientId })} /><div className="form-row"><Field label="Date" required><input id="appointment-date" type="date" required min={dateKey(new Date())} value={form.date} onChange={(event) => updateForm({ date: event.target.value })} /></Field><Field label="Start time" required><select id="appointment-time" value={form.time} onChange={(event) => updateForm({ time: event.target.value })}>{appointmentStartTimes().map((time) => <option key={time} value={time}>{formatTime(time)}</option>)}</select></Field></div><div className="form-row"><Field label="Visit length"><select id="appointment-duration" value={form.duration} onChange={(event) => updateForm({ duration: Number(event.target.value) })}><option value={30}>30 minutes</option><option value={45}>45 minutes</option><option value={60}>60 minutes</option></select></Field><Field label="Visit type"><input value={form.reason} onChange={(event) => updateForm({ reason: event.target.value })} placeholder="e.g. Follow-up" /></Field></div><div className="modal-clinician"><span className="avatar avatar-teal avatar-small">MR</span><span><small>Assigned clinician</small><strong>{clinicianName}</strong></span><CheckCircle2 size={16} /></div>{error && <p className="form-error" role="alert">{error}</p>}<div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button button-primary" disabled={saving}><CalendarPlus size={15} />{saving ? 'Booking…' : 'Confirm appointment'}</button></div></form>
  </Modal>
}

// Doctor or attendant adds a patient to today's queue without the QR. Emergencies are flagged urgent and are called first.
function ManualQueueModal({ onClose, onCreate }: { onClose: () => void; onCreate: (values: ManualQueueForm) => Promise<string> }) {
  const [form, setForm] = useState<ManualQueueForm>({ name: '', birthDate: '', sex: '', phone: '', reason: '', urgent: false })
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  function updateForm(update: Partial<ManualQueueForm>) {
    setForm((current) => ({ ...current, ...update }))
    if (error) setError('')
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    const message = await onCreate(form)
    setSaving(false)
    if (message) setError(message)
  }
  return <Modal onClose={onClose} eyebrow="QUEUE" title="Add patient to today’s queue" subtitle="Use this when the QR cannot be used, for example in an emergency. The ticket is numbered at once." icon={<UserRoundPlus size={18} />}>
    <form onSubmit={submit} className="modal-form">
      <label className="role-confirm manual-urgent"><input type="checkbox" checked={form.urgent} onChange={(event) => updateForm({ urgent: event.target.checked })} />Urgent or emergency. The doctor sees this patient before everyone else.</label>
      <Field label="Patient name" required><input autoFocus required maxLength={160} value={form.name} onChange={(event) => updateForm({ name: event.target.value })} placeholder="First and last name" /></Field>
      <div className="form-row">
        <Field label="Date of birth" required hint="Best estimate if unknown"><input aria-label="Date of birth" type="date" required max={dateKey(new Date())} value={form.birthDate} onChange={(event) => updateForm({ birthDate: event.target.value })} /></Field>
        <Field label="Sex" required><select required value={form.sex} onChange={(event) => updateForm({ sex: event.target.value })}><option value="">Select...</option><option>Female</option><option>Male</option><option>Intersex</option><option>Other</option><option>Unknown</option><option>Prefer not to say</option></select></Field>
      </div>
      <Field label="Phone" hint="Optional"><input type="tel" maxLength={40} value={form.phone} onChange={(event) => updateForm({ phone: event.target.value })} /></Field>
      <Field label={form.urgent ? 'Why is this urgent?' : 'Reason for visit'} required={form.urgent} hint={form.urgent ? undefined : 'Optional'}><input maxLength={REASON_MAX_LENGTH} value={form.reason} onChange={(event) => updateForm({ reason: event.target.value })} placeholder={form.urgent ? 'For example: chest pain, difficulty breathing' : 'For example: headache since yesterday'} /></Field>
      <p className="modal-note">Allergies are confirmed with the patient at triage or in the consultation. A chart is created when this patient is seen, if they have none.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button button-primary" disabled={saving}><UserRoundPlus size={15} />{saving ? 'Adding…' : form.urgent ? 'Add as urgent' : 'Add to queue'}</button></div>
    </form>
  </Modal>
}

export default App
