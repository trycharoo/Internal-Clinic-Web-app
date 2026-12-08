import { useEffect, useState, type FormEvent } from 'react'
import { Activity, ArrowLeft, Clock3, QrCode, ShieldCheck } from 'lucide-react'
import { ApiError, checkIn, checkInStatusNotice, getCheckInStatus, getQueueSummary, userMessage, type CheckInReceipt, type IntakeStatusValue } from './api'
import { usePolledResource } from './serverState'
import { Field, ServerErrorBanner, ServerLoading } from './ServerStatus'
import { checkInError, laneLabel, REASON_MAX_LENGTH, reportedTextError, SYMPTOMS_MAX_LENGTH, type CheckInDetails } from './workflow'

// The patient's own phone opens this page from the QR code. It reads the status of this link, the ticket it creates and,
// once checked in, the names-free queue summary (the number being served). It never loads the queue itself, so no other
// patient's details can appear here.
type Gate =
  | { kind: 'loading' }
  | { kind: 'error'; error: ApiError }
  | { kind: 'invalid' }
  | { kind: 'open' }
  | { kind: 'closed'; status: Exclude<IntakeStatusValue, 'open'> }

const SEX_OPTIONS = ['Female', 'Male', 'Intersex', 'Other', 'Unknown', 'Prefer not to say']

function timeOf(value: string) {
  return new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' }).format(new Date(value))
}

export function PublicCheckIn({ token, onBack, onCheckedIn }: { token: string; onBack: () => void; onCheckedIn?: (receipt: CheckInReceipt) => void }) {
  const [gate, setGate] = useState<Gate>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [birthDate, setBirthDate] = useState('')
  const [sex, setSex] = useState('')
  const [allergyStatus, setAllergyStatus] = useState<'unknown' | 'none' | 'known'>('unknown')
  const [allergy, setAllergy] = useState('')
  const [reason, setReason] = useState('')
  const [symptoms, setSymptoms] = useState('')
  const [receipt, setReceipt] = useState<CheckInReceipt | null>(null)
  const [formError, setFormError] = useState('')
  const [sending, setSending] = useState(false)
  // After check-in, keep reading the number being served so the patient can follow the line on this screen.
  const summary = usePolledResource(receipt ? getQueueSummary : null, 'check-in-queue-summary')
  const serving = summary.data ? summary.data.serving : undefined
  const yourTurn = receipt !== null && serving === receipt.number

  // Reads whether check-in is allowed right now, and keeps reading while the form is open, so a form that was open when
  // intake paused or the closing time passed is replaced by the notice. Transient read failures keep the form; a submission
  // reports its own failure, and the server checks again on every submission.
  const status = usePolledResource(() => getCheckInStatus(token), `check-in:${token}:${attempt}`)
  useEffect(() => {
    if (!status.data) return
    const { checkInAllowed, status: intake } = status.data
    if (checkInAllowed && intake === 'open') setGate({ kind: 'open' })
    else if (intake === 'open') setGate({ kind: 'invalid' })
    else setGate({ kind: 'closed', status: intake })
  }, [status.data])
  useEffect(() => {
    if (status.error?.code === 'invalid_token') setGate({ kind: 'invalid' })
    else if (status.error) setGate((current) => (current.kind === 'loading' ? { kind: 'error', error: status.error! } : current))
  }, [status.error])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (sending) return
    const details: CheckInDetails = { name, phone, birthDate, sex, allergyStatus, allergy, reason, symptoms }
    const invalid = checkInError(details, new Date()) ?? reportedTextError(reason, symptoms)
    if (invalid) {
      setFormError(invalid)
      return
    }
    setSending(true)
    setFormError('')
    try {
      const result = await checkIn(token, {
        name: name.trim(),
        phone: phone.trim(),
        birthDate,
        sex,
        allergyStatus,
        allergy: allergyStatus === 'known' ? allergy.trim() : undefined,
        reason: reason.trim() || undefined,
        symptoms: symptoms.trim() || undefined,
      })
      setReceipt(result)
      onCheckedIn?.(result)
    } catch (error) {
      if (error instanceof ApiError && error.code === 'invalid_token') setGate({ kind: 'invalid' })
      else if (error instanceof ApiError && error.code === 'intake_paused') setGate({ kind: 'closed', status: 'paused' })
      else if (error instanceof ApiError && error.code === 'intake_closed') setGate({ kind: 'closed', status: 'closed' })
      else if (error instanceof ApiError && error.code === 'intake_expired') setGate({ kind: 'closed', status: 'expired' })
      else setFormError(userMessage(error))
    } finally {
      setSending(false)
    }
  }

  return <main className="queue-checkin-shell">
    <header className="queue-checkin-brand"><span className="brand-mark"><Activity size={19} strokeWidth={2.5} /></span><span className="brand-copy"><strong>northstar</strong><small>CLINIC WORKSPACE</small></span></header>
    <section className="surface queue-checkin-card">
      <div className="queue-checkin-icon"><QrCode size={20} /></div>
      <div className="section-kicker">PATIENT SELF CHECK-IN</div>
      <h1>{receipt ? (yourTurn ? 'It’s your turn' : 'You’re in the queue') : 'Join today’s queue'}</h1>
      {receipt ? <><div className={`queue-ticket${yourTurn ? ' is-your-turn' : ''}`} role="status" data-testid="check-in-receipt">
        <span className="queue-ticket-label">Your queue number</span>
        <strong className="queue-ticket-number">{receipt.number}</strong>
        <span className="queue-ticket-lane">{laneLabel(receipt.lane)}</span>
        <div className="queue-ticket-serving" data-testid="current-queue-number" aria-live="polite">
          <span>Current queue number</span>
          {serving === undefined
            ? <strong>{summary.error ? 'Unavailable' : '…'}</strong>
            : <strong>{serving ?? 'No one yet'}</strong>}
          {yourTurn ? <small className="queue-ticket-your-turn">It’s your turn. Please proceed to the doctor.</small>
            : summary.error ? <small>The clinic server can’t be reached right now. Your number is kept.</small> : null}
        </div>
        <small className="queue-ticket-note">Checked in at {timeOf(receipt.joinedAt)}. Keep this screen open and listen for your number.</small>
      </div>
      <ul className="queue-ticket-tips">
        <li>The current number updates on its own every few seconds.</li>
        <li>Urgent cases, seniors (60 and over) and children (under 18) are seen first, so numbers are not always called in order.</li>
      </ul></> : gate.kind === 'loading' ? <ServerLoading what="check-in" />
        : gate.kind === 'error' ? <ServerErrorBanner error={gate.error} what="Check-in" onRetry={() => { setGate({ kind: 'loading' }); setAttempt((value) => value + 1) }} />
          : gate.kind === 'invalid' ? <div className="queue-unavailable" role="alert">
            <span><Clock3 size={18} /></span><strong>This check-in link isn’t valid</strong><p>It may have been replaced or it is for another day. Ask the receptionist for today’s QR code.</p>
          </div>
            : gate.kind === 'closed' ? <div className="queue-unavailable" role="status">
              <span><Clock3 size={18} /></span>{(() => { const notice = checkInStatusNotice(gate.status); return notice ? <><strong>{notice.title}</strong><p>{notice.text}</p></> : null })()}
            </div>
              : <form className="queue-checkin-form" onSubmit={submit} aria-busy={sending || undefined}>
                <p>Enter your details to receive your queue number.</p>
                <Field label="Full name" required><input autoComplete="name" maxLength={120} required value={name} onChange={(event) => setName(event.target.value)} placeholder="Your first and last name" /></Field>
                <Field label="Phone number" required><input autoComplete="tel" type="tel" maxLength={40} required value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Your phone number" /></Field>
                <Field label="Date of birth" required><input type="date" required value={birthDate} onChange={(event) => setBirthDate(event.target.value)} /></Field>
                <Field label="Sex" required><select required value={sex} onChange={(event) => setSex(event.target.value)}><option value="">Select</option>{SEX_OPTIONS.map((option) => <option key={option}>{option}</option>)}</select></Field>
                <Field label="Allergy status" required><select value={allergyStatus} onChange={(event) => setAllergyStatus(event.target.value as 'unknown' | 'none' | 'known')}><option value="unknown">Not yet known</option><option value="none">No known allergies</option><option value="known">Known allergy</option></select></Field>
                {allergyStatus === 'known' && <Field label="Known allergies" required><input required maxLength={300} value={allergy} onChange={(event) => setAllergy(event.target.value)} placeholder="Enter allergy details" /></Field>}
                <Field label="What brings you in today?" hint="Optional"><input maxLength={REASON_MAX_LENGTH} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="For example: headache since yesterday" /></Field>
                <Field label="How are you feeling?" hint="Optional, in your own words"><textarea maxLength={SYMPTOMS_MAX_LENGTH} value={symptoms} onChange={(event) => setSymptoms(event.target.value)} placeholder="Where it hurts, how long it has lasted, anything that helps or makes it worse" /></Field>
                {formError && <p className="form-error" role="alert">{formError}</p>}
                <div className="queue-checkin-note"><ShieldCheck size={15} /><span>Your details go to the clinic’s shared queue. This page shows only your own number.</span></div>
                <button className="button button-primary" type="submit" disabled={sending}><QrCode size={16} />{sending ? 'Sending…' : 'Get my queue number'}</button>
              </form>}
      <button className="queue-back-link" onClick={onBack}><ArrowLeft size={14} />Back to clinic</button>
    </section>
    <p className="queue-checkin-footer">Northstar Clinic · Demo check-in</p>
  </main>
}
