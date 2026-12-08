import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Search, X } from 'lucide-react'
import { Avatar } from './chartViews'
import type { Patient } from './clinic'
import { useDebouncedValue } from './useDebouncedValue'
import { searchPatients } from './workflow'

export const PATIENT_SEARCH_DEBOUNCE_MS = 250
export const PATIENT_SEARCH_LIMIT = 8

// Type-to-search patient picker for staff booking. Matching runs on the debounced query (name, patient ID, or
// phone, at least two characters), so a large directory is not filtered on every keystroke.
export function PatientPicker({ id, label, patients, value, onChange }: { id: string; label: string; patients: Patient[]; value: string; onChange: (patientId: string) => void }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const focusAfterClear = useRef(false)
  const debouncedQuery = useDebouncedValue(query, PATIENT_SEARCH_DEBOUNCE_MS)
  const selected = patients.find((patient) => patient.id === value)
  const settled = query === debouncedQuery
  const results = settled ? searchPatients(patients, debouncedQuery, PATIENT_SEARCH_LIMIT) : []
  const listId = `${id}-results`
  const showList = open && results.length > 0

  useEffect(() => {
    if (!selected && focusAfterClear.current) { focusAfterClear.current = false; inputRef.current?.focus() }
  }, [selected])

  function choose(patient: Patient) {
    onChange(patient.id)
    setQuery('')
    setOpen(false)
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' && results.length) { event.preventDefault(); setOpen(true); setActiveIndex((index) => (index + 1) % results.length) }
    else if (event.key === 'ArrowUp' && results.length) { event.preventDefault(); setOpen(true); setActiveIndex((index) => (index - 1 + results.length) % results.length) }
    else if (event.key === 'Enter') {
      // Never submit the booking form from the search box; Enter picks the highlighted match instead.
      event.preventDefault()
      if (showList) choose(results[Math.min(activeIndex, results.length - 1)])
    } else if (event.key === 'Escape' && (showList || query)) {
      // Close the list (then clear the text) before Escape is allowed to close the whole dialog.
      event.nativeEvent.stopImmediatePropagation()
      if (showList) setOpen(false)
      else setQuery('')
    }
  }

  let status = ''
  if (query.trim().length > 0 && query.trim().length < 2) status = 'Keep typing: at least 2 characters.'
  else if (query.trim() && !settled) status = 'Searching…'
  else if (debouncedQuery.trim().length >= 2 && results.length === 0) status = `No patients match “${debouncedQuery.trim()}”.`

  return <div className="form-field patient-picker">
    <label className="field-label" htmlFor={selected ? `${id}-change` : id}>{label}<i> *</i></label>
    {selected
      ? <div className="patient-picker-selected" id={`${id}-selected`}>
        <Avatar patient={selected} />
        <span><strong>{selected.name}</strong><small>{selected.patientNumber}{selected.phone ? ` · ${selected.phone}` : ''}</small></span>
        <button type="button" id={`${id}-change`} className="button button-soft" aria-label={`Change patient (${selected.name})`} onClick={() => { focusAfterClear.current = true; onChange('') }}>Change</button>
      </div>
      : <>
        <div className="patient-picker-input">
          <Search size={15} aria-hidden="true" />
          <input
            ref={inputRef}
            id={id}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={showList}
            aria-controls={listId}
            aria-activedescendant={showList ? `${listId}-${Math.min(activeIndex, results.length - 1)}` : undefined}
            autoComplete="off"
            placeholder="Search by name, patient ID, or phone"
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); setOpen(true) }}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={handleKeyDown}
          />
          {query && <button type="button" className="patient-picker-clear" aria-label="Clear patient search" onMouseDown={(event) => event.preventDefault()} onClick={() => { setQuery(''); inputRef.current?.focus() }}><X size={14} /></button>}
        </div>
        {showList && <ul className="patient-picker-results" id={listId} role="listbox" aria-label="Matching patients">
          {results.map((patient, index) => <li
            key={patient.id}
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === activeIndex}
            className={index === activeIndex ? 'patient-picker-active' : ''}
            // mousedown would blur the input and close the list before the click lands.
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => choose(patient)}
          ><Avatar patient={patient} /><span><strong>{patient.name}</strong><small>{patient.patientNumber}{patient.phone ? ` · ${patient.phone}` : ''}</small></span></li>)}
        </ul>}
        <p className="patient-picker-status" role="status" aria-live="polite">{status}</p>
      </>}
  </div>
}
