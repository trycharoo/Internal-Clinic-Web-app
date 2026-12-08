import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  CalendarPlus,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  FileUp,
  HeartPulse,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Pill,
  Plus,
  Printer,
  Search,
  Settings2,
  ShieldCheck,
  Stethoscope,
  UserRoundPlus,
  X,
} from 'lucide-react'
import {
  ageFromBirthDate,
  dateKey,
  type AllergyStatus,
  type Appointment,
  type MedicalRecord,
  type Patient,
  type PatientDocument,
  type Prescription,
  type QueueEntry,
} from './clinic'
import {
  allergyDescription,
  confirmedAllergyError,
  documentSizeError,
  filterPatients,
  hasEncounterContent,
  parsedDocument,
  parserErrorMessage,
  registrationError,
  reviewedTextError,
  type RecordEditValues,
  type VisitValues,
  editedRecord,
  recordEditError,
  recordEditValues,
  allergyConfirmationError,
  allergyReviewError,
  visitAllergyOutcome,
} from './workflow'
import { Field } from './ServerStatus'
import { NotebookField, NotebookTextarea } from './NotebookTextarea'
import { InkPreview } from './InkPad'
import { hasInk, noteInk, type Ink, type InkField, type NoteInk } from './ink'

// Chart, triage, consultation and directory views. They work on the browser-local charts and need no server data.
// The entries they receive are merged queue entries (server ticket plus this browser's overlay).

// What the doctor records when completing a visit. The allergy decision is required only when a documented allergy conflicts.
export type ConsultationValues = VisitValues & {
  // Present when no attendant confirmed allergies at triage: the doctor confirms them with the patient at the consultation.
  allergyConfirmation?: { status: AllergyStatus; details: string }
  allergyReview?: { decision: 'kept' | 'removed'; reason: string }
}

export type ChartTab = 'overview' | 'visit' | 'history' | 'prescriptions' | 'documents'

export const clinicianName = 'Dr. Maya Reyes (sample clinician)'

export function shortDate(value: string) {
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(`${value}T12:00:00`))
}

// A date with its year, for dates that may be in an earlier year, such as a patient's last visit.
export function dateWithYear(value: string) {
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(`${value}T12:00:00`))
}

export function fullDate(value: string) {
  return new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${value}T12:00:00`))
}

export function todayLabel() {
  return new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date())
}

export function initialsFromName(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('')
}

export function createRandomToken() {
  const bytes = new Uint8Array(16)
  if (window.crypto?.getRandomValues) window.crypto.getRandomValues(bytes)
  else bytes.forEach((_, index) => { bytes[index] = Math.floor(Math.random() * 256) })
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function TriageModal({ entry, patient, onClose, onSave }: { entry: QueueEntry; patient?: Patient; onClose: () => void; onSave: (triage: NonNullable<QueueEntry['triage']>, allergy: { status: AllergyStatus; details: string }) => void }) {
  const [triage, setTriage] = useState({ complaint: entry.reportedReason ?? '', notes: '', bloodPressure: '', weight: '', temperature: '' })
  const [confirmed, setConfirmed] = useState(false)
  const [allergyStatus, setAllergyStatus] = useState<'' | AllergyStatus>('')
  const [allergyDetails, setAllergyDetails] = useState('')
  const [allergyError, setAllergyError] = useState('')
  return <div className="modal-backdrop"><form className="modal-card" role="dialog" aria-modal="true" aria-labelledby="triage-title" onSubmit={(event) => { event.preventDefault(); const error = confirmedAllergyError(allergyStatus, allergyDetails); if (error) { setAllergyError(error); return } if (allergyStatus) onSave(triage, { status: allergyStatus, details: allergyDetails.trim() }) }}>
    <div className="modal-header"><div><div className="section-kicker">QUEUE {entry.number} · ATTENDANT HANDOFF</div><h2 id="triage-title">Record triage</h2></div><button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={18} /></button></div>
    <div className="linked-patient-banner"><strong>{patient?.name ?? entry.name}</strong><span>{patient?.patientNumber ?? 'Chart not linked'} · DOB {patient?.birthDate ?? 'not recorded'}</span><small>Allergies: {patient?.allergy ?? 'not recorded'}</small></div>
    <p className="modal-copy">Triage is optional and does not hold the patient back from the doctor. Review both chart identifiers with the patient or representative. Queue number alone does not confirm identity.</p>
    <div className="linked-triage"><strong>Patient-reported allergy status</strong><span>{entry.reportedAllergyStatus ?? 'Not provided'}</span><small>{entry.reportedAllergy || 'No allergy details provided.'}</small></div>
    {(entry.reportedReason || entry.reportedSymptoms) && <div className="linked-triage"><strong>Patient’s own words at check-in</strong><span>{entry.reportedReason || 'No reason given.'}</span><small>{entry.reportedSymptoms || 'No description given.'} Unverified until you confirm it with the patient.</small></div>}
    <Field label="Confirmed allergy status" required><select required value={allergyStatus} onChange={(event) => { setAllergyStatus(event.target.value as '' | AllergyStatus); setAllergyError(''); if (event.target.value !== 'known') setAllergyDetails('') }}><option value="">Review and select a status...</option><option value="unknown">Unknown / not confirmed</option><option value="none">No known allergies</option><option value="known">Known allergies</option></select></Field>
    {allergyStatus === 'known' && <Field label="Confirmed allergies" required><input required value={allergyDetails} onChange={(event) => { setAllergyDetails(event.target.value); setAllergyError('') }} /></Field>}
    {patient?.allergyStatus === 'known' && allergyStatus === 'known' && <p className="modal-note">The chart already lists {patient.allergy}. Confirmed allergies are added to that list, not substituted for it.</p>}
    {patient?.allergyStatus === 'known' && (allergyStatus === 'none' || allergyStatus === 'unknown') && <p className="modal-note">The chart lists {patient.allergy}. Triage cannot remove a documented allergy. The difference goes to the doctor, and {patient.allergy} stays on the chart until they decide.</p>}
    {allergyError && <p className="form-error" role="alert">{allergyError}</p>}
    <Field label="Chief complaint"><input value={triage.complaint} onChange={(event) => setTriage({ ...triage, complaint: event.target.value })} /></Field>
    <Field label="Initial notes"><textarea value={triage.notes} onChange={(event) => setTriage({ ...triage, notes: event.target.value })} /></Field>
    <div className="form-row"><Field label="Blood pressure"><input value={triage.bloodPressure} onChange={(event) => setTriage({ ...triage, bloodPressure: event.target.value })} placeholder="e.g. 120/80" /></Field><Field label="Weight (kg)"><input type="number" min="0" step="0.1" value={triage.weight} onChange={(event) => setTriage({ ...triage, weight: event.target.value })} /></Field><Field label="Temperature (°C)"><input type="number" min="25" max="45" step="0.1" value={triage.temperature} onChange={(event) => setTriage({ ...triage, temperature: event.target.value })} /></Field></div>
    <label className="role-confirm"><input type="checkbox" required checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I reviewed this patient's chart, confirmed their identity, and verified the allergy status above with them or their representative.</label>
    <div className="modal-footer"><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button><button className="button button-primary" type="submit">Save triage & hand off</button></div>
  </form></div>
}

export function ConsultationModal({ entry, patient, onClose, onComplete }: { entry: QueueEntry; patient?: Patient; onClose: () => void; onComplete: (values: ConsultationValues) => void }) {
  const [values, setValues] = useState({ signs: '', symptoms: entry.reportedSymptoms ?? '', diagnosis: '', notes: '', medication: '', strength: '', instructions: '', duration: '' })
  const [confirmed, setConfirmed] = useState(false)
  const update = (key: keyof typeof values, value: string) => setValues((current) => ({ ...current, [key]: value }))
  const [ink, setInk] = useState<NoteInk>({})
  const updateInk = (field: InkField) => (next: Ink) => setInk((current) => ({ ...current, [field]: next }))
  const [review, setReview] = useState<{ decision: '' | 'kept' | 'removed'; reason: string }>({ decision: '', reason: '' })
  // Without triage nobody has confirmed allergies yet, so the doctor does it here with the patient.
  const confirmsAllergies = !entry.triage
  const [allergyStatus, setAllergyStatus] = useState<'' | AllergyStatus>('')
  const [allergyDetails, setAllergyDetails] = useState('')
  const confirmation = confirmsAllergies && allergyStatus ? { status: allergyStatus, details: allergyDetails.trim() } : undefined
  const allergyError = confirmsAllergies ? allergyConfirmationError(allergyStatus, allergyDetails) : null
  const discrepancy = patient
    ? visitAllergyOutcome({ allergyStatus: patient.allergyStatus, allergy: patient.allergy }, entry.allergyDiscrepancy, confirmation).discrepancy
    : null
  const reviewError = discrepancy ? allergyReviewError(review.decision, review.reason) : null
  const blocked = Boolean(allergyError || reviewError)
  return <div className="modal-backdrop"><form className="modal-card modal-wide" role="dialog" aria-modal="true" aria-labelledby="consult-title" onSubmit={(event) => { event.preventDefault(); if (blocked) return; onComplete({ ...values, ...(noteInk(ink) ? { handwriting: noteInk(ink) } : {}), ...(confirmation ? { allergyConfirmation: confirmation } : {}), ...(discrepancy ? { allergyReview: { decision: review.decision === 'removed' ? 'removed' : 'kept', reason: review.reason.trim() } } : {}) }) }}>
    <div className="modal-header"><div><div className="section-kicker">QUEUE {entry.number} · DOCTOR</div><h2 id="consult-title">Complete visit</h2></div><button type="button" className="icon-button" aria-label="Close" onClick={onClose}><X size={18} /></button></div>
    <div className="linked-patient-banner"><strong>{patient?.name ?? entry.name}</strong><span>{patient?.patientNumber ?? 'Chart not linked'} · DOB {patient?.birthDate ?? 'not recorded'}</span><small>Allergies: {patient?.allergy ?? 'not recorded'}</small></div>
    {entry.triage && <div className="linked-triage"><strong>Attendant triage</strong><span>{entry.triage.complaint}</span><small>{entry.triage.notes} {entry.triage.bloodPressure && `· BP ${entry.triage.bloodPressure}`} {entry.triage.temperature && `· ${entry.triage.temperature}°C`} {entry.triage.weight && `· ${entry.triage.weight} kg`}</small></div>}
    {!entry.triage && (entry.reportedReason || entry.reportedSymptoms) && <div className="linked-triage"><strong>Patient’s own words at check-in</strong><span>{entry.reportedReason || 'No reason given.'}</span><small>{entry.reportedSymptoms || 'No description given.'}</small></div>}
    <label className="role-confirm"><input type="checkbox" required checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I confirmed the patient identity and reviewed the allergy information.</label>
    {confirmsAllergies && <fieldset className="allergy-review">
      <legend>Allergy confirmation</legend>
      <p>The patient reported <strong>{entry.reportedAllergyStatus === 'known' ? `known allergies: ${entry.reportedAllergy || 'no details given'}` : entry.reportedAllergyStatus === 'none' ? 'no known allergies' : 'allergies not yet known'}</strong> at check-in. Confirm with the patient.</p>
      <Field label="Confirmed allergy status" required><select required value={allergyStatus} onChange={(event) => { setAllergyStatus(event.target.value as '' | AllergyStatus); if (event.target.value !== 'known') setAllergyDetails('') }}><option value="">Review and select a status...</option><option value="unknown">Unknown / not confirmed</option><option value="none">No known allergies</option><option value="known">Known allergies</option></select></Field>
      {allergyStatus === 'known' && <Field label="Confirmed allergies" required><input required value={allergyDetails} onChange={(event) => setAllergyDetails(event.target.value)} /></Field>}
    </fieldset>}
    {discrepancy && <fieldset className="allergy-review">
      <legend>Allergy difference to review</legend>
      <p>The chart lists <strong>{discrepancy.documentedAllergy}</strong>. The patient reported <strong>{discrepancy.reportedStatus === 'none' ? 'no known allergies' : 'unknown allergies'}</strong>. The documented allergy stays until you decide.</p>
      <label className="role-confirm"><input type="radio" name="allergy-review" checked={review.decision === 'kept'} onChange={() => setReview({ decision: 'kept', reason: '' })} />Keep documented allergy ({discrepancy.documentedAllergy})</label>
      <label className="role-confirm"><input type="radio" name="allergy-review" checked={review.decision === 'removed'} onChange={() => setReview({ decision: 'removed', reason: review.reason })} />Remove documented allergy after clinical review</label>
      {review.decision === 'removed' && <Field label="Reason for removing the documented allergy" required><textarea required value={review.reason} onChange={(event) => setReview({ decision: 'removed', reason: event.target.value })} /></Field>}
    </fieldset>}
    {entry.reportedSymptoms && <small className="modal-note">Pre-filled from what the patient wrote at check-in. Edit or replace it after you have asked them.</small>}
    <div className="form-row"><NotebookField label="Symptoms" value={values.symptoms} onChange={(value) => update('symptoms', value)} ink={ink.symptoms} onInkChange={updateInk('symptoms')} /><NotebookField label="Signs" value={values.signs} onChange={(value) => update('signs', value)} ink={ink.signs} onInkChange={updateInk('signs')} /></div>
    <Field label="Assessment / diagnosis" required><input required value={values.diagnosis} onChange={(event) => update('diagnosis', event.target.value)} /></Field>
    <NotebookField label="Consultation notes" required value={values.notes} onChange={(value) => update('notes', value)} ink={ink.notes} onInkChange={updateInk('notes')} />
    <details className="demo-prescription-fields"><summary>Add prescription to this encounter (optional draft)</summary><div className="form-row"><Field label="Medication"><input value={values.medication} onChange={(event) => update('medication', event.target.value)} /></Field><Field label="Strength"><input value={values.strength} onChange={(event) => update('strength', event.target.value)} /></Field></div><Field label="Directions"><textarea value={values.instructions} onChange={(event) => update('instructions', event.target.value)} /></Field><Field label="Duration"><input value={values.duration} onChange={(event) => update('duration', event.target.value)} /></Field><small>Saved as a demo draft linked to this encounter; not a finalized prescription.</small></details>
    <div className="modal-footer"><button type="button" className="button button-secondary" onClick={onClose}>Continue later</button><button className="button button-primary" type="submit" disabled={blocked}><Check size={16} />Save visit to patient history</button></div>
  </form></div>
}

export function NavButton({ icon, label, active, onClick, badge }: { icon: ReactNode; label: string; active?: boolean; onClick: () => void; badge?: string }) {
  return <button className={`nav-button ${active ? 'nav-active' : ''}`} aria-label={label} title={label} onClick={onClick}>{icon}<span>{label}</span>{badge && <small>{badge}</small>}</button>
}

export type MoreMenuItem = { label: string; icon: ReactNode; onSelect: () => void }

export function MoreMenu({ label, items }: { label: string; items: MoreMenuItem[] }) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    function dismiss(event: MouseEvent) {
      if (!menuRef.current?.contains(event.target as Node)) setOpen(false)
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
  return <div className="more-menu" ref={menuRef}>
    <button type="button" className="icon-button subtle-icon" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((current) => !current)}><MoreHorizontal size={19} /></button>
    {open && <div className="more-menu-popover" role="menu">{items.map((item) => <button type="button" role="menuitem" key={item.label} onClick={() => { setOpen(false); item.onSelect() }}>{item.icon}<span>{item.label}</span></button>)}</div>}
  </div>
}

export function Avatar({ patient, large = false }: { patient: Pick<Patient, 'initials'>; large?: boolean }) {
  return <span className={`avatar avatar-patient ${large ? 'avatar-large' : ''}`}>{patient.initials}</span>
}

export function Sparkle() {
  return <span className="sparkle-mark">✦</span>
}

export function StatCard({ icon, label, value, note, tone, trend }: { icon: ReactNode; label: string; value: string; note: string; tone: string; trend?: string }) {
  return <div className="surface stat-card"><div className="stat-top"><span className={`stat-icon stat-${tone}`}>{icon}</span>{trend && <span className="stat-trend"><ArrowUpRight size={13} />{trend}</span>}</div><div className="stat-value">{value}</div><div className="stat-label">{label}</div><div className="stat-note">{note}</div></div>
}

export function toMinutes(value: string) {
  const [hours, minutes] = value.split(':').map(Number)
  return hours * 60 + minutes
}

export function StatusBadge({ status }: { status: Appointment['status'] }) {
  const labels: Record<Appointment['status'], string> = { scheduled: 'Scheduled', confirmed: 'Confirmed', checked_in: 'Checked in', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No show' }
  return <span className={`status-badge status-${status}`}>{status === 'checked_in' && <i />}{labels[status]}</span>
}

export function EmptyState({ icon, title, text, action, onClick }: { icon: ReactNode; title: string; text: string; action: string; onClick: () => void }) {
  return <div className="empty-state"><span>{icon}</span><strong>{title}</strong><p>{text}</p><button className="text-button" onClick={onClick}>{action}<ArrowRight size={14} /></button></div>
}

export function PatientsPage({ patients, onOpenPatient, onNewPatient }: { patients: Patient[]; onOpenPatient: (id: string) => void; onNewPatient: () => void }) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<'all' | 'recent'>('all')
  const [allergyFilter, setAllergyFilter] = useState<'all' | 'known' | 'none' | 'unrecorded'>('all')
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [page, setPage] = useState(0)
  const filterControlRef = useRef<HTMLDivElement>(null)
  const pageSize = 4
  useEffect(() => {
    if (!filtersOpen) return
    function dismiss(event: MouseEvent) {
      if (!filterControlRef.current?.contains(event.target as Node)) setFiltersOpen(false)
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setFiltersOpen(false)
    }
    document.addEventListener('mousedown', dismiss)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('mousedown', dismiss)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [filtersOpen])
  const filteredPatients = filterPatients(patients, query, allergyFilter)
  const orderedPatients = filter === 'recent'
    ? [...filteredPatients].sort((a, b) => b.joined.localeCompare(a.joined))
    : [...filteredPatients].sort((a, b) => a.name.localeCompare(b.name))
  const pageCount = Math.max(1, Math.ceil(orderedPatients.length / pageSize))
  const currentPage = Math.min(page, pageCount - 1)
  const pagePatients = orderedPatients.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
  const firstShown = orderedPatients.length ? currentPage * pageSize + 1 : 0
  const lastShown = Math.min((currentPage + 1) * pageSize, orderedPatients.length)
  function resetFilters() {
    setQuery('')
    setFilter('all')
    setAllergyFilter('all')
    setPage(0)
    setFiltersOpen(false)
  }
  return <div className="page-wrap directory-page">
    <div className="page-heading-row"><div><div className="eyebrow">CARE DIRECTORY</div><h1>Patients</h1><p>Find a patient, review their chart, or register someone new.</p></div><button className="button button-primary" onClick={onNewPatient}><UserRoundPlus size={16} />Register patient</button></div>
    <div className="directory-toolbar surface"><div className="directory-search"><Search size={17} /><input placeholder="Search by name, patient ID, or phone" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0) }} /></div><div className="segmented-control"><button className={filter === 'all' ? 'segment-active' : ''} onClick={() => { setFilter('all'); setPage(0) }}>All patients <span>{filteredPatients.length}</span></button><button className={filter === 'recent' ? 'segment-active' : ''} onClick={() => { setFilter('recent'); setPage(0) }}>Recently added</button></div><div className="filter-control" ref={filterControlRef}><button className={`filter-button ${allergyFilter !== 'all' ? 'filter-active' : ''}`} aria-expanded={filtersOpen} aria-haspopup="dialog" onClick={() => setFiltersOpen((current) => !current)}><Settings2 size={16} />Filters{allergyFilter !== 'all' && <span className="filter-count">1</span>}</button>{filtersOpen && <div className="filter-popover" role="dialog" aria-label="Patient filters"><div className="filter-popover-title"><strong>Filter patients</strong><button type="button" onClick={() => { setAllergyFilter('all'); setPage(0) }}>Clear</button></div><label><span>Allergy status</span><select value={allergyFilter} onChange={(event) => { setAllergyFilter(event.target.value as typeof allergyFilter); setPage(0) }}><option value="all">Any status</option><option value="known">Has known allergies</option><option value="none">No known allergies</option><option value="unrecorded">Not recorded</option></select></label><small>{filteredPatients.length} matching patients</small></div>}</div></div>
    <section className="surface patient-table-card"><div className="table-heading"><div><h2>Patient directory</h2><span>{orderedPatients.length} records</span></div><MoreMenu label="More patient list options" items={[{ label: 'Reset search and filters', icon: <Settings2 size={15} />, onSelect: resetFilters }, { label: 'Register a patient', icon: <UserRoundPlus size={15} />, onSelect: onNewPatient }]} /></div>
      <div className="patient-table-scroll"><table className="patient-table"><thead><tr><th>Patient</th><th>Patient ID</th><th>Age · Sex</th><th>Last visit</th><th>Allergies</th><th /></tr></thead><tbody>{pagePatients.map((patient) => <tr key={patient.id} tabIndex={0} onClick={() => onOpenPatient(patient.id)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpenPatient(patient.id) } }}><td><div className="patient-cell"><Avatar patient={patient} /><span><strong>{patient.name}</strong><small>{patient.email || patient.phone}</small></span></div></td><td><span className="patient-id">{patient.patientNumber}</span></td><td>{ageFromBirthDate(patient.birthDate) ?? '—'} yrs <span className="muted-dot">·</span> {patient.sex || '—'}</td><td>{patient.lastVisit === 'New patient' ? <span className="muted-copy">New patient</span> : dateWithYear(patient.lastVisit)}</td><td><span className={`allergy-pill ${patient.allergyStatus === 'none' ? 'allergy-none' : ''}`}>{patient.allergy}</span></td><td><ChevronRight size={16} className="row-chevron" /></td></tr>)}</tbody></table></div>
      {orderedPatients.length === 0 && <div className="table-empty">No patients match your search and filters.</div>}
      <div className="table-footer"><span>Showing <strong>{firstShown}–{lastShown}</strong> of <strong>{orderedPatients.length}</strong> patients</span><div><button className="pagination-button" aria-label="Previous patient page" disabled={currentPage === 0} onClick={() => setPage((current) => Math.max(0, current - 1))}><ChevronLeft size={16} /></button><button className="pagination-button" aria-label="Next patient page" disabled={currentPage >= pageCount - 1} onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}><ChevronRight size={16} /></button></div></div>
    </section>
  </div>
}

export function PatientChart({ patient, tab, onTabChange, onBack, onUpdate, onAddRecord, onEditRecord, onAddPrescription, onAddDocument, onSchedule, onToast }: {
  patient: Patient; tab: ChartTab; onTabChange: (tab: ChartTab) => void; onBack: () => void; onUpdate: (update: Partial<Patient>) => void;
  onAddRecord: (record: Omit<MedicalRecord, 'id' | 'date'>) => void; onEditRecord: (record: MedicalRecord) => void; onAddPrescription: (prescription: Omit<Prescription, 'id' | 'date'>) => void;
  onAddDocument: (document: Omit<PatientDocument, 'id' | 'extractedAt'>) => void; onSchedule: () => void; onToast: (message: string) => void
}) {
  const [saving, setSaving] = useState(false)
  const [signs, setSigns] = useState('')
  const [symptoms, setSymptoms] = useState('')
  const [diagnosis, setDiagnosis] = useState('')
  const [signsInk, setSignsInk] = useState<Ink>([])
  const [symptomsInk, setSymptomsInk] = useState<Ink>([])
  const [rxForm, setRxForm] = useState({ medication: '', strength: '', instructions: '', duration: '', notes: '' })
  const [savedRx, setSavedRx] = useState<Prescription | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [reviewDocument, setReviewDocument] = useState<Omit<PatientDocument, 'id' | 'extractedAt'> | null>(null)
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    setSaving(true)
    const timer = window.setTimeout(() => setSaving(false), 550)
    return () => window.clearTimeout(timer)
  }, [patient.notes, patient.notesInk])

  function saveRecord(event: FormEvent) {
    event.preventDefault()
    const handwriting = noteInk({ notes: patient.notesInk, signs: signsInk, symptoms: symptomsInk })
    if (!hasEncounterContent({ signs, symptoms, diagnosis, liveNotes: patient.notes, handwriting })) {
      onToast('Add a note, signs, symptoms, or diagnosis before saving.')
      return
    }
    onAddRecord({ signs: signs.trim(), symptoms: symptoms.trim(), diagnosis: diagnosis.trim(), notes: patient.notes.trim(), ...(handwriting ? { handwriting } : {}) })
    setSigns(''); setSymptoms(''); setDiagnosis(''); setSignsInk([]); setSymptomsInk([])
    onTabChange('history')
  }

  // Returns an error to show in the editor, or null once the edit is saved (or there was nothing to save).
  function saveRecordEdit(record: MedicalRecord, values: RecordEditValues): string | null {
    const error = recordEditError(values)
    if (error) return error
    const next = editedRecord(record, values, new Date())
    if (next) onEditRecord(next)
    else onToast('No changes to save.')
    setEditingRecordId(null)
    return null
  }

  function savePrescription(event: FormEvent) {
    event.preventDefault()
    if (!rxForm.medication.trim()) return
    const prescription = { ...rxForm, medication: rxForm.medication.trim() }
    onAddPrescription(prescription)
    setSavedRx({ ...prescription, id: `preview-${createRandomToken()}`, date: dateKey(new Date()) })
    setRxForm({ medication: '', strength: '', instructions: '', duration: '', notes: '' })
  }

  async function parseUploadedFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setUploadError('')
    setReviewDocument(null)
    const sizeError = documentSizeError(file.size)
    if (sizeError) {
      setUploadError(sizeError)
      return
    }
    setUploading(true)
    try {
      const form = new FormData()
      form.append('file', file)
      const response = await fetch('/api/documents/parse', { method: 'POST', body: form })
      const result: unknown = await response.json().catch(() => null)
      if (!response.ok) throw new Error(parserErrorMessage(result))
      const parsed = parsedDocument(result)
      if (!parsed) throw new Error('The parser returned an invalid response.')
      setReviewDocument(parsed)
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : 'Unable to parse document.')
    } finally {
      setUploading(false)
    }
  }

  function saveReviewedDocument() {
    const textError = reviewedTextError(reviewDocument?.text ?? '')
    if (!reviewDocument || textError) {
      setUploadError(textError ?? 'No extracted document is open for review.')
      return
    }
    onAddDocument(reviewDocument)
    setReviewDocument(null)
    setUploadError('')
    onTabChange('documents')
  }

  async function copyPatientId() {
    try {
      await navigator.clipboard.writeText(patient.patientNumber)
      onToast(`Copied ${patient.patientNumber}.`)
    } catch {
      onToast('Clipboard access is unavailable in this browser.')
    }
  }

  const tabs: { id: ChartTab; label: string; icon: ReactNode }[] = [
    { id: 'overview', label: 'Overview', icon: <Activity size={15} /> },
    { id: 'visit', label: 'Visit notes', icon: <MessageSquareText size={15} /> },
    { id: 'history', label: 'Medical history', icon: <FileText size={15} /> },
    { id: 'prescriptions', label: 'Prescriptions', icon: <Pill size={15} /> },
    { id: 'documents', label: 'Documents', icon: <FileText size={15} /> },
  ]
  return <div className="page-wrap chart-page">
    <button className="back-link" onClick={onBack}><ArrowLeft size={15} />Back to patients</button>
    <section className="surface profile-hero">
      <div className="profile-main"><Avatar patient={patient} large /><div className="profile-identity"><div className="profile-name-line"><h1>{patient.name}</h1><span className="profile-active"><i />Active patient</span></div><div className="profile-meta"><span>{patient.patientNumber}</span><i />{ageFromBirthDate(patient.birthDate) ?? 'Age not recorded'}{ageFromBirthDate(patient.birthDate) === null ? '' : ' years old'}<i />{patient.sex || 'Sex not recorded'}<i />Patient since {shortDate(patient.joined)}</div><div className="profile-contact"><span><span className="contact-symbol">⌕</span>{patient.phone || 'No phone on file'}</span><span><span className="contact-symbol">✉</span>{patient.email || 'No email on file'}</span></div></div></div>
      <div className="profile-actions"><button className="button button-secondary" onClick={() => { setUploadError(''); uploadInputRef.current?.click() }} disabled={uploading}><FileUp size={15} />{uploading ? 'Parsing…' : 'Upload document'}</button><input ref={uploadInputRef} className="visually-hidden" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.tiff,application/pdf,image/png,image/jpeg,image/webp,image/tiff" aria-label="Choose a patient document" onChange={(event) => { void parseUploadedFile(event) }} /><button className="button button-secondary" onClick={onSchedule}><CalendarPlus size={15} />Schedule</button><button className="button button-primary" onClick={() => onTabChange('visit')}><Plus size={16} />Start visit</button><MoreMenu label="More patient actions" items={[{ label: 'Copy patient ID', icon: <Copy size={15} />, onSelect: () => { void copyPatientId() } }, { label: 'Schedule appointment', icon: <CalendarPlus size={15} />, onSelect: onSchedule }]} /></div>
    </section>
    {uploading && <div className="upload-progress" role="status"><span className="upload-spinner" aria-hidden="true" /><span><strong>Reading document…</strong><small>Extracting the text for you to review. This can take a few seconds.</small></span></div>}
    {uploadError && <div className="upload-error" role="alert">{uploadError}</div>}
    <div className="chart-alert"><span className="alert-icon"><HeartPulse size={15} /></span><span><strong>Allergies:</strong> {patient.allergy}</span><span className="alert-divider" /><span><strong>Last visit:</strong> {patient.lastVisit === 'New patient' ? 'No visits yet' : dateWithYear(patient.lastVisit)}</span><button onClick={() => onTabChange('history')}>View history <ArrowRight size={13} /></button></div>
    <div className="chart-tabs">{tabs.map((item) => <button key={item.id} className={tab === item.id ? 'chart-tab chart-tab-active' : 'chart-tab'} onClick={() => onTabChange(item.id)}>{item.icon}{item.label}{item.id === 'history' && <span>{patient.records.length}</span>}{item.id === 'prescriptions' && <span>{patient.prescriptions.length}</span>}{item.id === 'documents' && <span>{patient.documents?.length ?? 0}</span>}</button>)}</div>

    {tab === 'overview' && <div className="chart-content chart-overview-grid">
      <div className="chart-main-column"><section className="surface detail-card"><div className="section-heading"><div><div className="section-kicker">PATIENT SNAPSHOT</div><h2>Overview</h2></div><span className="updated-chip"><Check size={13} />Chart up to date</span></div><div className="snapshot-grid"><InfoBlock label="Date of birth" value={patient.birthDate ? `${shortDate(patient.birthDate)}, ${new Date(`${patient.birthDate}T12:00:00`).getFullYear()}` : 'Not provided'} /><InfoBlock label="Sex" value={patient.sex || 'Not provided'} /><InfoBlock label="Phone number" value={patient.phone || 'Not provided'} /><InfoBlock label="Email address" value={patient.email || 'Not provided'} /><InfoBlock label="Patient ID" value={patient.patientNumber} /><InfoBlock label="Known allergies" value={patient.allergy} alert={patient.allergyStatus !== 'none'} /></div></section>
        <section className="surface detail-card recent-note-card"><div className="section-heading"><div><div className="section-kicker">LATEST DOCUMENTATION</div><h2>Recent clinical note</h2></div><button className="text-button" onClick={() => onTabChange('history')}>Full history <ArrowRight size={14} /></button></div>{patient.records[0] ? <RecordSummary record={patient.records[0]} /> : <div className="empty-inline"><span><FileText size={19} /></span><div><strong>No visit notes yet</strong><p>Start a visit to add the first note to this chart.</p></div><button className="button button-soft" onClick={() => onTabChange('visit')}>Start visit</button></div>}</section>
      </div>
      <aside className="chart-side-column"><section className="surface side-detail-card"><div className="section-heading compact-heading"><div><div className="section-kicker">QUICK ACTIONS</div><h2>Patient care</h2></div></div><button className="care-action" onClick={() => onTabChange('visit')}><span className="care-icon care-note"><MessageSquareText size={17} /></span><span><strong>Write a visit note</strong><small>Document today’s encounter</small></span><ChevronRight size={16} /></button><button className="care-action" onClick={() => onTabChange('prescriptions')}><span className="care-icon care-rx"><Pill size={17} /></span><span><strong>Create prescription</strong><small>Add medication instructions</small></span><ChevronRight size={16} /></button><button className="care-action" onClick={onSchedule}><span className="care-icon care-appt"><CalendarPlus size={17} /></span><span><strong>Book appointment</strong><small>Choose a date and time</small></span><ChevronRight size={16} /></button></section>
        <section className="surface side-detail-card allergies-card"><div className="allergy-heading"><span><HeartPulse size={16} /></span><div><strong>Allergy information</strong><small>Review before prescribing</small></div></div><div className={patient.allergy === 'No known allergies' ? 'allergy-state allergy-state-clear' : 'allergy-state'}>{patient.allergy}</div><p>Confirm allergy status with the patient during each visit.</p></section>
      </aside>
    </div>}

    {tab === 'visit' && <div className="chart-content visit-grid">
      <section className="surface note-workspace"><div className="note-toolbar"><div><div className="section-kicker">CURRENT ENCOUNTER</div><h2>Visit documentation</h2></div><span className="autosave-state"><span className={saving ? 'save-dot saving-dot' : 'save-dot'} />{saving ? 'Saving note…' : 'Saved just now'}</span></div>
        <div className="encounter-banner"><span className="encounter-icon"><Stethoscope size={18} /></span><div><strong>Office visit</strong><small>{fullDate(dateKey(new Date()))} · {clinicianName}</small></div><span className="encounter-status">In progress</span></div>
        <label className="field-label" htmlFor="live-note">Interview notes <span className="field-hint">Live-saved</span></label><NotebookTextarea title="Interview notes" id="live-note" className="note-textarea" placeholder="Document the conversation as you go. Notes save automatically while you type…" value={patient.notes} onChange={(value) => onUpdate({ notes: value })} ink={patient.notesInk} onInkChange={(next) => onUpdate({ notesInk: next.length ? next : undefined })} />
        <div className="note-fields"><NotebookField label="Signs" hint="Observed findings" value={signs} onChange={setSigns} ink={signsInk} onInkChange={setSignsInk} placeholder="e.g. Blood pressure, temperature, exam findings" /><NotebookField label="Symptoms" hint="Patient reported" value={symptoms} onChange={setSymptoms} ink={symptomsInk} onInkChange={setSymptomsInk} placeholder="e.g. Onset, duration, and associated symptoms" /><Field label="Assessment / diagnosis"><input value={diagnosis} onChange={(event) => setDiagnosis(event.target.value)} placeholder="Add a working diagnosis" /></Field></div>
        <div className="note-footer"><span><ShieldCheck size={14} />This note is stored in this browser demo.</span><button className="button button-primary" onClick={saveRecord}><Check size={16} />Save visit to chart</button></div>
      </section>
      <aside className="surface visit-context"><div className="section-kicker">CHART CONTEXT</div><h3>At a glance</h3><div className="context-patient"><Avatar patient={patient} /><span><strong>{patient.name}</strong><small>{ageFromBirthDate(patient.birthDate) ?? '—'} yrs · {patient.sex || '—'}</small></span></div><div className="context-divider" /><div className="context-row"><span>Allergies</span><strong className={patient.allergyStatus === 'none' ? 'context-good' : 'context-alert'}>{patient.allergy}</strong></div><div className="context-row"><span>Previous visits</span><strong>{patient.records.length}</strong></div><div className="context-row"><span>Active prescriptions</span><strong>{patient.prescriptions.length}</strong></div><button className="context-history-link" onClick={() => onTabChange('history')}>Review medical history <ArrowRight size={14} /></button><div className="context-tip"><span><ShieldCheck size={15} /></span><p>Keep notes clear and factual. Review the chart before saving the encounter.</p></div></aside>
    </div>}

    {tab === 'history' && <div className="chart-content"><section className="surface history-card"><div className="section-heading"><div><div className="section-kicker">LONGITUDINAL RECORD</div><h2>Medical history</h2></div><button className="button button-soft" onClick={() => onTabChange('visit')}><Plus size={15} />Add visit note</button></div>{patient.records.length ? <div className="timeline">{patient.records.map((record) => <div className="timeline-item" key={record.id}><div className="timeline-marker"><span /></div><div className="timeline-date-row"><div className="timeline-date">{fullDate(record.date)}</div>{editingRecordId !== record.id && <button type="button" className="text-button record-edit-button" aria-label={`Edit visit of ${fullDate(record.date)}: ${record.diagnosis || 'Visit note'}`} onClick={() => setEditingRecordId(record.id)}><Pencil size={13} />Edit</button>}</div>{editingRecordId === record.id ? <RecordEditor record={record} onCancel={() => setEditingRecordId(null)} onSave={(values) => saveRecordEdit(record, values)} /> : <RecordSummary record={record} />}</div>)}</div> : <EmptyState icon={<FileText size={21} />} title="No medical history yet" text="A saved visit summary will appear here." action="Start a visit" onClick={() => onTabChange('visit')} />}</section></div>}

    {tab === 'prescriptions' && <div className="chart-content rx-grid">
      <section className="surface rx-form-card"><div className="section-heading"><div><div className="section-kicker">MEDICATION ORDER</div><h2>New prescription</h2></div><span className="rx-draft-pill">Draft</span></div><form onSubmit={savePrescription} className="rx-form"><Field label="Medication name" required><input id="rx-medication" required value={rxForm.medication} onChange={(event) => setRxForm({ ...rxForm, medication: event.target.value })} placeholder="Search or enter medication" /></Field><div className="form-row"><Field label="Strength"><input value={rxForm.strength} onChange={(event) => setRxForm({ ...rxForm, strength: event.target.value })} placeholder="e.g. 10 mg" /></Field><Field label="Duration"><input value={rxForm.duration} onChange={(event) => setRxForm({ ...rxForm, duration: event.target.value })} placeholder="e.g. 7 days" /></Field></div><Field label="Directions for use"><textarea value={rxForm.instructions} onChange={(event) => setRxForm({ ...rxForm, instructions: event.target.value })} placeholder="Dose, route, and frequency" /></Field><Field label="Additional notes"><textarea value={rxForm.notes} onChange={(event) => setRxForm({ ...rxForm, notes: event.target.value })} placeholder="Optional patient instructions" /></Field><div className="rx-form-footer"><span><ShieldCheck size={14} />Review before printing</span><button className="button button-primary" type="submit"><Plus size={15} />Add to chart</button></div></form></section>
      <section className="surface rx-list-card"><div className="section-heading"><div><div className="section-kicker">PATIENT MEDICATIONS</div><h2>Prescription history</h2></div><span className="record-count">{patient.prescriptions.length}</span></div>{savedRx && <PrescriptionPrint prescription={savedRx} patient={patient} />}{patient.prescriptions.length ? <div className="prescription-list">{patient.prescriptions.map((prescription) => <div className="prescription-item" key={prescription.id}><div className="prescription-symbol"><Pill size={17} /></div><div className="prescription-info"><strong>{prescription.medication}{prescription.strength ? ` · ${prescription.strength}` : ''}</strong><span>{prescription.instructions || 'Directions not entered'}</span><small>Added {shortDate(prescription.date)}{prescription.duration ? ` · ${prescription.duration}` : ''}</small></div><button className="icon-button subtle-icon print-action" aria-label={`Print ${prescription.medication}`} onClick={() => { setSavedRx(prescription); window.setTimeout(() => window.print(), 0) }}><Printer size={16} /></button></div>)}</div> : <EmptyState icon={<Pill size={21} />} title="No prescriptions yet" text="Prescriptions created for this patient will appear here." action="Create prescription" onClick={() => document.getElementById('rx-medication')?.focus()} />}</section>
    </div>}
    {tab === 'documents' && <div className="chart-content"><section className="surface history-card"><div className="section-heading"><div><div className="section-kicker">PATIENT FILES</div><h2>Parsed documents</h2></div><button className="button button-primary" onClick={() => { setUploadError(''); uploadInputRef.current?.click() }} disabled={uploading}><FileUp size={15} />{uploading ? 'Parsing…' : 'Upload document'}</button></div>{patient.documents?.length ? <div className="document-list">{patient.documents.map((document) => <article className="patient-document" key={document.id}><div className="document-heading"><FileText size={17} /><div><strong>{document.filename}</strong><small>{document.fileType.toUpperCase()} · {document.pageCount} {document.pageCount === 1 ? 'page' : 'pages'} · Saved {new Date(document.extractedAt).toLocaleString()}</small></div></div><p>{document.text}</p>{document.ocrPagesUsed.length > 0 && <small className="document-ocr-note">OCR used on page{document.ocrPagesUsed.length === 1 ? '' : 's'} {document.ocrPagesUsed.join(', ')}.</small>}</article>)}</div> : <EmptyState icon={<FileText size={21} />} title="No documents yet" text="Upload a PDF or image to extract and review its text before saving it here." action="Upload document" onClick={() => uploadInputRef.current?.click()} />}</section></div>}
    {reviewDocument && <div className="modal-backdrop" role="presentation"><section className="modal-panel document-review-modal" role="dialog" aria-modal="true" aria-labelledby="document-review-title"><div className="modal-heading"><div><div className="section-kicker">REVIEW BEFORE SAVING</div><h2 id="document-review-title">Review extracted text</h2><p>{reviewDocument.filename} · {reviewDocument.fileType.toUpperCase()} · {reviewDocument.pageCount} {reviewDocument.pageCount === 1 ? 'page' : 'pages'}{reviewDocument.ocrPagesUsed.length ? ` · OCR pages ${reviewDocument.ocrPagesUsed.join(', ')}` : ''}</p></div><button className="icon-button" aria-label="Close document review" onClick={() => setReviewDocument(null)}><X size={17} /></button></div><label className="field-label" htmlFor="document-review-text">Extracted text <span className="field-hint">Editable</span></label><textarea id="document-review-text" className="document-review-textarea" value={reviewDocument.text} onChange={(event) => setReviewDocument({ ...reviewDocument, text: event.target.value })} />{uploadError && <small className="form-error" role="alert">{uploadError}</small>}<div className="modal-actions"><button className="button button-secondary" onClick={() => setReviewDocument(null)}>Discard</button><button className="button button-primary" onClick={saveReviewedDocument}><Check size={15} />Save to patient chart</button></div></section></div>}
  </div>
}

export function InfoBlock({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return <div className="info-block"><span>{label}</span><strong className={alert ? 'info-alert' : ''}>{value}</strong></div>
}

export function editedTime(value: string) {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
}

export function RecordSummary({ record }: { record: MedicalRecord }) {
  return <div className="record-summary"><div className="record-summary-title"><span className="record-icon"><Stethoscope size={16} /></span><strong>{record.diagnosis || 'Visit note'}</strong>{record.updatedAt ? <span className="record-visit-label record-edited-label">Last edited <time dateTime={record.updatedAt}>{editedTime(record.updatedAt)}</time></span> : <span className="record-visit-label">Visit</span>}</div><div className="record-details">{record.triage && <div><span>Attendant triage · Chief complaint</span><p>{record.triage.complaint}{record.triage.notes ? ` · ${record.triage.notes}` : ''}</p></div>}<RecordNote label="Signs" text={record.signs} ink={record.handwriting?.signs} /><RecordNote label="Symptoms" text={record.symptoms} ink={record.handwriting?.symptoms} /><RecordNote label="Interview notes" text={record.notes} ink={record.handwriting?.notes} />{!record.triage && !record.signs && !record.symptoms && !record.notes && !noteInk(record.handwriting) && <p className="muted-copy">No signs or symptoms recorded.</p>}</div></div>
}

// One part of a saved visit: its text, its handwriting kept as written, or both.
function RecordNote({ label, text, ink }: { label: string; text?: string; ink?: Ink }) {
  if (!text && !hasInk(ink)) return null
  return <div><span>{label}</span>{text && <p>{text}</p>}{hasInk(ink) && <InkPreview ink={ink} label={`Handwritten ${label.toLowerCase()}`} />}</div>
}

// Edits the clinical text of a saved visit in place. Triage and any allergy decision are shown as recorded, not edited.
function RecordEditor({ record, onCancel, onSave }: { record: MedicalRecord; onCancel: () => void; onSave: (values: RecordEditValues) => string | null }) {
  const [values, setValues] = useState(() => recordEditValues(record))
  const [error, setError] = useState('')
  function update(change: Partial<RecordEditValues>) {
    setValues((current) => ({ ...current, ...change }))
    if (error) setError('')
  }
  const updateInk = (field: InkField) => (next: Ink) => {
    setValues((current) => ({ ...current, handwriting: { ...current.handwriting, [field]: next } }))
    if (error) setError('')
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    setError(onSave(values) ?? '')
  }
  return <form className="record-summary record-editor" aria-label="Edit visit note" onSubmit={submit} onKeyDown={(event) => { if (event.key === 'Escape') onCancel() }}>
    {record.triage && <div className="record-editor-fixed"><span>Attendant triage · Chief complaint (not editable)</span><p>{record.triage.complaint}{record.triage.notes ? ` · ${record.triage.notes}` : ''}</p></div>}
    <Field label="Assessment / diagnosis"><input autoFocus maxLength={500} value={values.diagnosis} onChange={(event) => update({ diagnosis: event.target.value })} placeholder="Add a working diagnosis" /></Field>
    <div className="record-editor-row"><NotebookField label="Signs" hint="Observed findings" value={values.signs} onChange={(value) => update({ signs: value })} ink={values.handwriting?.signs} onInkChange={updateInk('signs')} /><NotebookField label="Symptoms" hint="Patient reported" value={values.symptoms} onChange={(value) => update({ symptoms: value })} ink={values.handwriting?.symptoms} onInkChange={updateInk('symptoms')} /></div>
    <NotebookField label="Interview notes" value={values.notes} onChange={(value) => update({ notes: value })} ink={values.handwriting?.notes} onInkChange={updateInk('notes')} />
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="record-editor-footer">{record.updatedAt ? <small>Last edited <time dateTime={record.updatedAt}>{editedTime(record.updatedAt)}</time></small> : <small>Not edited since it was saved</small>}<div><button type="button" className="button button-secondary" onClick={onCancel}>Cancel</button><button type="submit" className="button button-primary"><Check size={15} />Save changes</button></div></div>
  </form>
}

export function PrescriptionPrint({ prescription, patient }: { prescription: Prescription; patient: Patient }) {
  return <div className="prescription-print" id="print-prescription"><div className="print-clinic"><span className="print-logo"><Activity size={17} /></span><span><strong>Northstar Clinic</strong><small>Care with clarity · DEMO</small></span><div><strong>Rx · DRAFT</strong><small>{shortDate(prescription.date)}</small></div></div><div className="print-rule" /><p className="draft-print-notice">DEMO DRAFT — not a finalized prescription</p><div className="print-patient"><strong>Patient</strong><span>{patient.name} · {ageFromBirthDate(patient.birthDate)} years · {patient.patientNumber}</span></div><div className="print-medication"><span className="rx-symbol">℞</span><div><strong>{prescription.medication} {prescription.strength}</strong><p>{prescription.instructions}</p>{prescription.duration && <small>Duration: {prescription.duration}</small>}{prescription.notes && <small>Note: {prescription.notes}</small>}</div></div><div className="print-signature"><span>{clinicianName}</span><small>Sample identity · not authenticated</small></div></div>
}

export function WalkInModal({ onClose, onCreate, submitLabel = 'Register & open chart' }: { onClose: () => void; onCreate: (values: { name: string; birthDate: string; sex: string; phone: string; email: string; allergy: string; allergyStatus: AllergyStatus }) => void; submitLabel?: string }) {
  const [form, setForm] = useState({ name: '', birthDate: '', sex: '', phone: '', email: '', allergyStatus: '' as '' | AllergyStatus, allergyDetails: '' })
  const [error, setError] = useState('')
  function updateForm(update: Partial<typeof form>) {
    setForm((current) => ({ ...current, ...update }))
    if (error) setError('')
  }
  function submit(event: FormEvent) {
    event.preventDefault()
    const message = registrationError(form, new Date())
    if (message || form.allergyStatus === '') { setError(message ?? 'Record an allergy status before continuing.'); return }
    onCreate({
      name: form.name.trim(),
      birthDate: form.birthDate,
      sex: form.sex,
      phone: form.phone.trim(),
      email: form.email.trim(),
      allergy: allergyDescription(form.allergyStatus, form.allergyDetails),
      allergyStatus: form.allergyStatus,
    })
  }
  return <Modal onClose={onClose} eyebrow="PATIENT REGISTRATION" title="New walk-in patient" subtitle="Capture the essentials, then continue straight to their chart." icon={<UserRoundPlus size={18} />}>
    <form onSubmit={submit} className="modal-form">
      <Field label="Patient name" required><input autoFocus required maxLength={160} value={form.name} onChange={(event) => updateForm({ name: event.target.value })} placeholder="First and last name" /></Field>
      <div className="form-row">
        <Field label="Date of birth" required hint={form.birthDate ? `${ageFromBirthDate(form.birthDate)} years old today` : 'Age is calculated from DOB'}>
          <input aria-label="Date of birth" type="date" required max={dateKey(new Date())} value={form.birthDate} onChange={(event) => updateForm({ birthDate: event.target.value })} />
        </Field>
        <Field label="Sex" required>
          <select required value={form.sex} onChange={(event) => updateForm({ sex: event.target.value })}>
            <option value="">Select...</option><option>Female</option><option>Male</option><option>Intersex</option><option>Other</option><option>Unknown</option><option>Prefer not to say</option>
          </select>
        </Field>
      </div>
      <div className="form-row">
        <Field label="Contact number"><input type="tel" maxLength={32} value={form.phone} onChange={(event) => updateForm({ phone: event.target.value })} placeholder="(713) 555-0123" /></Field>
        <Field label="Email address"><input type="email" maxLength={254} value={form.email} onChange={(event) => updateForm({ email: event.target.value })} placeholder="name@example.com" /></Field>
      </div>
      <Field label="Allergy status" required>
        <select required value={form.allergyStatus} onChange={(event) => updateForm({ allergyStatus: event.target.value as '' | AllergyStatus, allergyDetails: event.target.value === 'known' ? form.allergyDetails : '' })}>
          <option value="">Select a status...</option><option value="none">No known allergies</option><option value="known">Known allergies</option><option value="unknown">Unknown / not confirmed</option>
        </select>
      </Field>
      {form.allergyStatus === 'known' && <Field label="Known allergies" required hint="Separate multiple allergies with commas"><input required maxLength={500} value={form.allergyDetails} onChange={(event) => updateForm({ allergyDetails: event.target.value })} placeholder="e.g. Penicillin, latex" /></Field>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="modal-note"><ShieldCheck size={15} /><span>Confirm allergy status with the patient. This demo stores information in this browser only.</span></div>
      <div className="modal-actions"><button type="button" className="button button-secondary" onClick={onClose}>Cancel</button><button type="submit" className="button button-primary"><UserRoundPlus size={15} />{submitLabel}</button></div>
    </form>
  </Modal>
}

export function Modal({ children, onClose, eyebrow, title, subtitle, icon }: { children: ReactNode; onClose: () => void; eyebrow: string; title: string; subtitle: string; icon: ReactNode }) {
  useEffect(() => {
    function handleKey(event: KeyboardEvent) { if (event.key === 'Escape') onClose() }
    document.addEventListener('keydown', handleKey)
    document.documentElement.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', handleKey); document.documentElement.style.overflow = '' }
  }, [onClose])
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className="modal-panel" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><span className="modal-heading-icon">{icon}</span><button className="icon-button modal-close" aria-label="Close dialog" onClick={onClose}><X size={18} /></button><div className="section-kicker">{eyebrow}</div><h2 id="modal-title">{title}</h2><p>{subtitle}</p></div>{children}</section></div>
}

