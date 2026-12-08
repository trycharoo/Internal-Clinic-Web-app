import { Activity, ArrowRight, CalendarDays, Check, CheckCircle2, ClipboardList, Clock3, LogOut, Plus, QrCode, UserRound, UserRoundPlus, Users } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { ApiError, findOwnAppointments, getAvailability, type CheckInReceipt, type PatientIdentity, type ServerAppointment } from './api'
import { usePolledResource } from './serverState'
import { ServerErrorBanner, ServerLoading } from './ServerStatus'
import { dateKey, isDateKey, type Appointment, type Patient, type QueueSession } from './clinic'
import { addDays, canRecordTriage, dayAvailability, formatTime, isAwaitingDoctor, laneLabel, ONLINE_BOOKING_DAYS, ONLINE_VISIT_MINUTES, REASON_MAX_LENGTH, type IntakeStatus, type SlotStatus } from './workflow'
import './patient-booking.css'
import './demo-role-views.css'

// Sections that depend on the clinic server show a loading note, a banner with a retry, or their data. Never stale data.
type ViewState = 'loading' | 'error' | 'ready'

function DemoHeader({ role, onSignOut }: { role: string; onSignOut: () => void }) {
  return <header className="role-demo-header">
    <div className="role-demo-brand"><span><Activity size={22} strokeWidth={1.8} /></span><div><strong>northstar</strong><small>CLINIC WORKSPACE</small></div></div>
    <div className="role-demo-header-actions"><span className="role-demo-role-badge">{role} · Demo</span><button type="button" className="role-demo-button role-demo-button-secondary" onClick={onSignOut}><LogOut size={16} />Log in as</button></div>
  </header>
}

function DemoFooter() {
  return <footer className="role-demo-footer"><span>Northstar Clinic · Synthetic demo data</span><span>Bookings and today’s queue are shared through the clinic server</span></footer>
}

export function PatientDemoPage({ onSignOut, onCheckIn, queueAvailable, intakeState, intakeError, onRetryIntake, queueSummary, ownTicket = null, patient, acceptingDates, daysState, daysError, onRetryDays, onBookOnline }: {
  onSignOut: () => void
  onCheckIn: () => void
  queueAvailable: boolean
  intakeState: ViewState
  intakeError: ApiError | null
  onRetryIntake: () => void
  // Today's line as any patient may see it: the current number and how many are waiting. No names.
  queueSummary: { serving: string | null; waiting: number } | null
  // The ticket this patient received on this device today, if any. Only their own number, never anyone else's.
  ownTicket?: CheckInReceipt | null
  // The signed-in sample patient's identity, used only to look up their own bookings.
  patient: PatientIdentity | null
  acceptingDates: string[] | undefined
  daysState: ViewState
  daysError: ApiError | null
  onRetryDays: () => void
  onBookOnline: (values: { date: string; time: string; reason: string }) => Promise<{ error: string; reference?: string }>
}) {
  const yourTurn = ownTicket !== null && queueSummary?.serving === ownTicket.number
  return <div className="role-demo-shell">
    <DemoHeader role="Patient" onSignOut={onSignOut} />
    <main className="role-demo-content role-demo-patient-content">
      <section className="role-demo-patient-welcome">
        <div className="role-demo-patient-greeting">
          <div className="role-demo-kicker">YOUR NORTHSTAR VISIT</div>
          <h1>Welcome, Sofia.</h1>
          <p>A little less waiting. A little more peace of mind.</p>
        </div>
        <div className="role-demo-patient-identity"><span>SR</span><div><strong>Sofia Reyes</strong><small>Sample patient account</small></div></div>
      </section>

      <section className={`role-demo-queue-board${yourTurn ? ' is-your-turn' : ''}`} aria-labelledby="patient-demo-queue-heading">
        <div className="role-demo-queue-board-heading">
          <div><div className="role-demo-kicker">TODAY’S QUEUE</div><h2 id="patient-demo-queue-heading">{yourTurn ? 'It’s your turn' : ownTicket ? 'You’re in the queue' : 'Where the line is now'}</h2></div>
          {queueSummary && <span className="role-demo-live"><span />Live</span>}
        </div>
        {ownTicket && <div className="role-demo-own-ticket" data-testid="patient-own-ticket">
          <span>Your queue number</span>
          <strong>{ownTicket.number}</strong>
          <small>{laneLabel(ownTicket.lane)}</small>
        </div>}
        {yourTurn && <p className="role-demo-your-turn" role="status"><CheckCircle2 size={18} />It’s your turn. Please proceed to the doctor.</p>}
        <dl className="role-demo-queue-figures" aria-label="Today’s queue">
          <div><dt>Current queue number</dt><dd data-testid="patient-serving-number">{queueSummary ? queueSummary.serving ?? 'No one yet' : '–'}</dd></div>
          <div><dt>Patients waiting</dt><dd data-testid="patient-waiting-count">{queueSummary ? queueSummary.waiting : '–'}</dd></div>
        </dl>
        <p className="role-demo-queue-note">{queueSummary
          ? 'Urgent cases, seniors (60 and over) and children (under 18) are seen first. Names are never shown.'
          : 'The queue appears here once the clinic server responds.'}</p>
      </section>

      <section className="role-demo-checkin-card" aria-labelledby="patient-demo-checkin-heading">
        <div className="role-demo-checkin-card-top">
          <div className="role-demo-card-icon"><QrCode size={22} strokeWidth={1.7} /></div>
          {!intakeError && intakeState === 'ready' && <div className={`role-demo-intake-status ${queueAvailable ? 'is-open' : ''}`}><span />{queueAvailable ? 'Today’s check-in is open' : 'Patient check-in is not open'}</div>}
        </div>
        <div className="role-demo-kicker">BEFORE YOUR CONSULTATION</div>
        <h2 id="patient-demo-checkin-heading">{ownTicket ? 'You’re checked in for today' : 'Check in for today’s visit'}</h2>
        <p>{ownTicket
          ? 'Keep an eye on the current number. If you need to correct your details, ask reception.'
          : 'Fill in a short form on this phone to get your queue number. The clinic team will guide you from there.'}</p>
        {intakeError && <ServerErrorBanner error={intakeError} what="Today’s check-in" onRetry={onRetryIntake} />}
        {!intakeError && intakeState === 'loading' && <ServerLoading what="today’s check-in" />}
        {intakeState === 'ready' && !queueAvailable && <p className="role-demo-checkin-guidance">The doctor opens each day’s intake. Please ask reception when check-in becomes available.</p>}
        <button type="button" className={`role-demo-button ${ownTicket ? 'role-demo-button-secondary' : 'role-demo-button-primary'} role-demo-checkin-button`} disabled={!queueAvailable} onClick={onCheckIn}>Open patient check-in<ArrowRight size={17} /></button>
        <p className="role-demo-small-note">Use synthetic details in this demo. Your check-in is sent to the clinic server.</p>
      </section>

      <PatientBookingCard patient={patient} acceptingDates={acceptingDates} daysState={daysState} daysError={daysError} onRetryDays={onRetryDays} onBookOnline={onBookOnline} />

      <section className="role-demo-visit-guide" aria-labelledby="patient-demo-guide-heading">
        <h2 id="patient-demo-guide-heading">A simple path to your visit</h2>
        <ol><li><span>01</span><div><strong>Share your details</strong><p>Complete the registration form for today’s visit.</p></div></li><li><span>02</span><div><strong>Meet reception</strong><p>The clinic team confirms your details and arrival.</p></div></li><li><span>03</span><div><strong>Get ready for care</strong><p>The team will guide you through preparation and your consultation.</p></div></li></ol>
      </section>
    </main>
    <DemoFooter />
  </div>
}

function longDate(value: string) {
  return new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${value}T12:00:00`))
}

// Month and day for the date tile on an upcoming appointment.
function dateTile(value: string) {
  const parsed = new Date(`${value}T12:00:00`)
  return { month: new Intl.DateTimeFormat('en', { month: 'short' }).format(parsed), day: parsed.getDate() }
}

const slotLabels: Record<SlotStatus, string> = { open: 'Open', booked: 'Booked', passed: 'Passed', 'not-accepting': 'Not open online' }

// Patients see whether each time is free on a chosen day. The server's booked times show as booked, never with a name.
// The page asks the server for booked times only, and for this patient's own bookings by identity. It never receives
// another patient's name, reason or booking id.
function PatientBookingCard({ patient, acceptingDates, daysState, daysError, onRetryDays, onBookOnline }: {
  patient: PatientIdentity | null
  acceptingDates: string[] | undefined
  daysState: ViewState
  daysError: ApiError | null
  onRetryDays: () => void
  onBookOnline: (values: { date: string; time: string; reason: string }) => Promise<{ error: string; reference?: string }>
}) {
  const now = new Date()
  const today = dateKey(now)
  const horizon = dateKey(addDays(now, ONLINE_BOOKING_DAYS))
  const bookedTimes = usePolledResource(() => getAvailability(today, horizon), `patient-availability:${today}`)
  const identityKey = patient ? `${patient.name}|${patient.phone}|${patient.birthDate}` : ''
  const own = usePolledResource(patient ? () => findOwnAppointments(patient) : null, `patient-own:${identityKey}`)
  const [date, setDate] = useState(today)
  const [selectedTime, setSelectedTime] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [sending, setSending] = useState(false)
  const accepting = acceptingDates?.includes(date) ?? false
  const bookingsReady = bookedTimes.data !== undefined && bookedTimes.error === null
  const ownReady = own.data !== undefined && own.error === null
  const daysReady = daysState === 'ready'
  const ready = bookingsReady && daysReady
  const slots = ready ? dayAvailability(date, bookedTimes.data ?? [], { accepting, now }) : []
  const upcoming: ServerAppointment[] = (own.data ?? [])
    .filter((item) => item.status !== 'cancelled' && item.date >= today)
    .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`))
  const reloadBookings = () => { bookedTimes.reload(); own.reload() }

  function chooseDate(next: string) {
    if (!isDateKey(next)) return
    setDate(next)
    setSelectedTime('')
    setError('')
    setConfirmation('')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (sending) return
    setSending(true)
    const result = await onBookOnline({ date, time: selectedTime, reason })
    setSending(false)
    if (result.error) {
      setError(result.error)
      reloadBookings()
      return
    }
    setConfirmation(`Booked for ${longDate(date)} at ${formatTime(selectedTime)}. Reference ${result.reference}. Please confirm your arrival at reception.`)
    setSelectedTime('')
    setReason('')
    setError('')
    reloadBookings()
  }

  return <section className="role-demo-surface patient-booking-card" aria-label="Book online">
    <div className="role-demo-section-heading"><div><div className="role-demo-kicker">BOOK ONLINE</div><h2>Choose a time that suits you</h2><p>Booked times show as booked. Other patients’ details are never shown.</p></div></div>
    <div className="patient-booking-body">
      <div className="patient-booking-toolbar">
        <label className="patient-booking-date"><span>Date</span><input type="date" min={today} max={horizon} value={date} onChange={(event) => chooseDate(event.target.value)} /></label>
        <span className={`role-demo-intake-status ${accepting ? 'is-open' : ''}`}><span />{accepting ? 'Accepting bookings' : 'Not accepting bookings'}</span>
      </div>
      {daysError && <ServerErrorBanner error={daysError} what="Online booking" onRetry={onRetryDays} />}
      {bookedTimes.error && <ServerErrorBanner error={bookedTimes.error} what="Booked times" onRetry={bookedTimes.reload} />}
      {!ready && !daysError && !bookedTimes.error && <ServerLoading what="available times" />}
      {ready && <>
        <p className="patient-booking-status">{accepting ? 'Dr. Reyes is accepting online bookings on this day.' : 'Dr. Reyes is not accepting online bookings on this day. Booked times are shown so you can plan around them.'}</p>
        <ul className="patient-slot-legend" aria-label="What each time means">
          <li><i className="patient-legend-swatch is-open" aria-hidden="true" />Open</li>
          <li><i className="patient-legend-swatch is-selected" aria-hidden="true" />Selected</li>
          <li><i className="patient-legend-swatch is-booked" aria-hidden="true" />Booked</li>
          <li><i className="patient-legend-swatch is-unavailable" aria-hidden="true" />Passed or not open</li>
        </ul>
        <div key={date} className="patient-slot-grid" role="group" aria-label="Times on this day">
          {slots.map((slot) => {
            const selected = selectedTime === slot.time
            return <button key={slot.time} type="button" className={`patient-slot patient-slot-${slot.status}`} disabled={slot.status !== 'open'} aria-pressed={selected} aria-label={`${formatTime(slot.time)} · ${slotLabels[slot.status]}`} onClick={() => { setSelectedTime(slot.time); setError(''); setConfirmation('') }}>
              <span className="patient-slot-time">{formatTime(slot.time)}</span>
              <span className="patient-slot-state">{slotLabels[slot.status]}</span>
              {selected && <span className="patient-slot-check" aria-hidden="true"><Check size={13} strokeWidth={2.8} /></span>}
            </button>
          })}
        </div>
      </>}
      {selectedTime && <form className="patient-booking-form" onSubmit={submit} aria-busy={sending || undefined}>
        <div className="patient-booking-summary"><div><span>Your selection</span><strong>{longDate(date)}</strong></div><span className="patient-booking-summary-time">{formatTime(selectedTime)} · {ONLINE_VISIT_MINUTES} min</span></div>
        <label><span>Reason for visit (optional)</span><input maxLength={REASON_MAX_LENGTH} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="For example: follow-up on my blood pressure" /></label>
        <button className="role-demo-button role-demo-button-primary" type="submit" disabled={sending}>{sending ? 'Booking…' : 'Confirm booking'}</button>
      </form>}
      {error && <p className="role-demo-form-error" role="alert">{error}</p>}
      {confirmation && <p className="role-demo-confirmation" role="status"><CheckCircle2 size={17} aria-hidden="true" />{confirmation}</p>}
      <h3>Your upcoming appointments</h3>
      {own.error && <ServerErrorBanner error={own.error} what="Your appointments" onRetry={own.reload} />}
      {!patient ? <p className="role-demo-small-note">Sign in to see your appointments.</p> : !ownReady && !own.error ? <ServerLoading what="your appointments" /> : own.error ? null : upcoming.length ? <ul className="patient-upcoming">{upcoming.map((item) => {
        const tile = dateTile(item.date)
        return <li key={item.id}><time className="patient-upcoming-date" dateTime={item.date} aria-hidden="true"><span>{tile.month}</span><strong>{tile.day}</strong></time><div className="patient-upcoming-copy"><strong>{longDate(item.date)}</strong><span>{formatTime(item.time)} · {item.reason}</span></div><span className="patient-upcoming-badge">{appointmentLabels[item.status]}</span></li>
      })}</ul> : <p className="role-demo-small-note">You have no upcoming appointments.</p>}
    </div>
  </section>
}

const appointmentLabels: Record<Appointment['status'], string> = { scheduled: 'Scheduled', confirmed: 'Confirmed', checked_in: 'Checked in', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No show' }

function receptionIntakeLabel(intake: IntakeStatus | null, session: QueueSession | null): string {
  if (intake === 'open') return 'Check-in open'
  if (intake === 'paused') return 'Check-in paused'
  if (intake === 'closed') return 'Intake ended'
  return `Closed at ${session?.closesAt ?? ''}`
}

export function ReceptionDemoPage({ patients, appointments, appointmentsState, appointmentsError, onRetryAppointments, session, intake, intakeState, intakeError, queueState, queueError, onRetryQueue, onSignOut, onRegister, onSchedule, onAddToQueue, onTriage, onToggleQueue, syncStatus }: {
  patients: Patient[]
  appointments: ServerAppointment[]
  appointmentsState: ViewState
  appointmentsError: ApiError | null
  onRetryAppointments: () => void
  session: QueueSession | null
  intake: IntakeStatus | null
  intakeState: ViewState
  intakeError: ApiError | null
  queueState: ViewState
  queueError: ApiError | null
  onRetryQueue: () => void
  onSignOut: () => void
  onRegister: () => void
  onSchedule: () => void
  // Fallback to the QR for emergencies and patients who cannot use it. Always available while signed in.
  onAddToQueue: () => void
  onTriage: (entryId: string) => void
  onToggleQueue: () => void
  // The chart cloud-sync button. Registrations made here are charts too, so reception sees whether they have uploaded.
  syncStatus?: ReactNode
}) {
  const today = dateKey(new Date())
  const entries = queueState === 'ready' && session ? session.entries : []
  const todayAppointments = appointmentsState === 'ready' ? appointments.filter((appointment) => appointment.status !== 'cancelled').sort((a, b) => a.time.localeCompare(b.time)) : []
  const linkedPatientIds = new Set(entries.flatMap((entry) => entry.patientId ? [entry.patientId] : []))
  const todayPatients = patients.filter((patient) => patient.joined === today || linkedPatientIds.has(patient.id))
  const patientById = new Map(patients.map((patient) => [patient.id, patient]))
  const awaitingDoctor = entries.filter((entry) => isAwaitingDoctor(entry))
  const intakeReady = intakeState === 'ready'
  const currentSession = intakeReady && session ? session : null

  return <div className="role-demo-shell">
    <DemoHeader role="Attendant / Secretary" onSignOut={onSignOut} />
    <main className="role-demo-content">
      <div className="role-demo-reception-heading"><div><div className="role-demo-kicker">A THOUGHTFUL START TO EVERY VISIT</div><h1>Reception workspace</h1><p>Welcome patients, prepare their visit, and keep the clinic day moving.</p></div><div className="role-demo-heading-actions">{syncStatus}<button type="button" className="role-demo-button role-demo-button-secondary" onClick={onSchedule}><CalendarDays size={17} />Book appointment</button><button type="button" className="role-demo-button role-demo-button-secondary" onClick={onAddToQueue}><ClipboardList size={17} />Add to queue</button><button type="button" className="role-demo-button role-demo-button-primary" onClick={onRegister}><UserRoundPlus size={17} />New walk-in</button></div></div>

      <p className="role-demo-preview-note"><CheckCircle2 size={16} />This is a role-specific demo with synthetic records. Account authentication and server permissions are not connected.</p>

      <div className="role-demo-stats"><div><span><CalendarDays size={20} /></span><div><strong>{appointmentsState === 'ready' ? todayAppointments.length : '–'}</strong><small>Bookings today</small></div></div><div><span><ClipboardList size={20} /></span><div><strong>{queueState === 'ready' ? awaitingDoctor.length : '–'}</strong><small>Waiting for the doctor</small></div></div><div><span><Users size={20} /></span><div><strong>{todayPatients.length}</strong><small>Patients on today’s list</small></div></div></div>

      <div className="role-demo-reception-grid">
        <section className="role-demo-surface role-demo-queue" aria-labelledby="reception-demo-queue-heading">
          <div className="role-demo-section-heading"><div><div className="role-demo-kicker">ARRIVAL & HANDOFF</div><h2 id="reception-demo-queue-heading">Today’s reception queue</h2></div>{currentSession && <span className={`role-demo-intake-status ${intake === 'open' ? 'is-open' : ''}`}><span />{receptionIntakeLabel(intake, currentSession)}</span>}</div>
          {intakeError && <ServerErrorBanner error={intakeError} what="Today’s intake" onRetry={onRetryQueue} />}
          {intakeState === 'loading' && <ServerLoading what="today’s intake" />}
          {queueError && <ServerErrorBanner error={queueError} what="Today’s reception queue" onRetry={onRetryQueue} />}
          {queueState === 'loading' && !queueError && <ServerLoading what="today’s reception queue" />}
          {currentSession && queueState === 'ready' && <div className="role-demo-queue-toolbar"><p>Confirm the patient’s identity. Recording vitals is optional; the doctor chooses who is seen next.</p>{intake === 'open' || intake === 'paused'
            ? <button type="button" className="role-demo-button role-demo-button-secondary" onClick={onToggleQueue}>{currentSession.isOpen ? 'Pause check-in' : 'Resume check-in'}</button>
            : <p className="role-demo-small-note">{intake === 'expired' ? `Check-in closed at ${currentSession.closesAt ?? ''}. Only the doctor can change the closing time.` : 'Intake is closed for today. Only the doctor can reopen it.'}</p>}</div>}
          {queueState === 'ready' && entries.length > 0 ? <ul className="role-demo-queue-list">{entries.map((entry) => {
            const patient = entry.patientId ? patientById.get(entry.patientId) : undefined
            const stageLabel = entry.stage === 'complete' ? 'Visit complete' : entry.stage === 'consulting' ? 'With doctor' : entry.stage === 'ready' || entry.stage === 'triage' ? 'Waiting for doctor' : entry.status === 'completed' ? 'Ticket closed' : entry.status === 'called' ? 'Called' : 'Waiting at reception'
            const canTriage = canRecordTriage(entry)
            return <li key={entry.id}><span className="role-demo-queue-number">{entry.number}</span><div className="role-demo-queue-person"><strong>{entry.name}</strong><span>{patient?.patientNumber ?? 'No chart yet'}{entry.phone ? ` · ${entry.phone}` : ''}</span><small>{stageLabel}</small></div>{canTriage ? <button type="button" className="role-demo-button role-demo-button-soft" onClick={() => onTriage(entry.id)}><ClipboardList size={15} />Record triage</button> : <span className="role-demo-queue-stage"><CheckCircle2 size={15} />{stageLabel}</span>}</li>
          })}</ul> : queueState === 'ready' ? <div className="role-demo-empty"><QrCode size={29} strokeWidth={1.5} /><h3>{currentSession ? 'Ready for the first arrival' : intakeReady ? 'Today’s intake has not opened' : 'No patients in line'}</h3><p>{currentSession ? 'Patient check-ins appear here and go straight to the doctor. Recording triage is optional.' : 'The doctor opens intake and prepares today’s QR. You can still add a patient by hand.'}</p></div> : null}
        </section>

        <section className="role-demo-surface role-demo-appointments" aria-labelledby="reception-demo-appointments-heading">
          <div className="role-demo-section-heading"><div><div className="role-demo-kicker">THE CLINIC DAY</div><h2 id="reception-demo-appointments-heading">Today’s appointments</h2></div><Clock3 size={19} /></div>
          {appointmentsError && <ServerErrorBanner error={appointmentsError} what="Today’s appointments" onRetry={onRetryAppointments} />}
          {appointmentsState === 'loading' && <ServerLoading what="today’s appointments" />}
          {appointmentsState === 'ready' && (todayAppointments.length > 0 ? <ul className="role-demo-appointment-list">{todayAppointments.map((appointment) => (
            <li key={appointment.id}><time>{appointment.time}</time><div><strong>{appointment.patientName}</strong><span>{appointment.reason || 'Clinic appointment'}</span><small>{appointmentLabels[appointment.status]} · {appointment.patientNumber}</small></div></li>
          ))}</ul> : <div className="role-demo-empty"><CalendarDays size={27} strokeWidth={1.5} /><h3>No bookings today</h3><p>Book an appointment to help plan the clinic day.</p><button type="button" className="role-demo-inline-action" onClick={onSchedule}><Plus size={14} />Book an appointment</button></div>)}
        </section>
      </div>

      <section className="role-demo-surface role-demo-demographics" aria-labelledby="reception-demo-patients-heading">
        <div className="role-demo-section-heading"><div><div className="role-demo-kicker">REGISTRATION DETAILS</div><h2 id="reception-demo-patients-heading">Today’s patient details</h2><p>Demographics for today’s arrivals and new registrations. Charts are kept in this browser.</p></div><UserRound size={20} /></div>
        {todayPatients.length > 0 ? <ul className="role-demo-demographic-list">{todayPatients.map((patient) => <li key={patient.id}><span className="role-demo-person-avatar">{patient.initials}</span><div><strong>{patient.name}</strong><span>{patient.patientNumber}</span></div><div><small>Date of birth</small><span>{patient.birthDate || 'Not recorded'}</span></div><div><small>Sex</small><span>{patient.sex || 'Not recorded'}</span></div><div><small>Contact number</small><span>{patient.phone || 'Not recorded'}</span></div></li>)}</ul> : <div className="role-demo-empty role-demo-empty-compact"><Users size={27} strokeWidth={1.5} /><h3>No patients on today’s list yet</h3><p>New registrations and linked arrivals will appear here.</p></div>}
      </section>
    </main>
    <DemoFooter />
  </div>
}

