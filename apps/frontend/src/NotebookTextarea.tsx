import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type TextareaHTMLAttributes } from 'react'
import { createPortal } from 'react-dom'
import { Check, Keyboard, NotebookPen, PenLine } from 'lucide-react'
import { hasInk, type Ink } from './ink'
import { InkPad, InkPreview } from './InkPad'

export type NotebookMode = 'type' | 'write'

const MODE_STORAGE_KEY = 'northstar-notebook-mode-v1'

// A tap with a finger or pen means a tablet or phone; a mouse (including an iPad trackpad) keeps the inline field.
export function opensNotebook(pointerType: string): boolean {
  return pointerType === 'touch' || pointerType === 'pen'
}

// The page the notebook opens on: the one that already holds this note, or else the doctor's last choice.
export function initialNotebookMode(hasText: boolean, hasHandwriting: boolean, preferred: NotebookMode): NotebookMode {
  if (hasHandwriting && !hasText) return 'write'
  if (hasText && !hasHandwriting) return 'type'
  return preferred
}

function preferredMode(): NotebookMode {
  try {
    return localStorage.getItem(MODE_STORAGE_KEY) === 'write' ? 'write' : 'type'
  } catch {
    return 'type'
  }
}

function rememberMode(mode: NotebookMode) {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode)
  } catch {
    // The choice is only a convenience; the notebook still works when storage is unavailable.
  }
}

type NotebookTextareaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  // Heading shown on the notebook page, usually the field's label.
  title: string
  value: string
  onChange: (value: string) => void
  // Handwriting kept as written for this note. When onInkChange is given, the notebook offers a Write page.
  ink?: Ink
  onInkChange?: (ink: Ink) => void
}

// A note field that opens as a full-screen notebook page when tapped on a touch screen. On the Type page the doctor
// types or uses the tablet's handwriting-to-text (Scribble, S Pen, Gboard, Windows Ink); on the Write page what they
// write with a pen or finger is kept as handwriting. Both edit this note directly, so autosave and saving behave as
// with the inline field.
export function NotebookTextarea({ title, value, onChange, ink, onInkChange, onPointerDown, onFocus, ...textareaProps }: NotebookTextareaProps) {
  const [mode, setMode] = useState<NotebookMode | null>(null)
  const pageRef = useRef<HTMLTextAreaElement>(null)
  const sheetRef = useRef<HTMLElement>(null)
  const canWrite = Boolean(onInkChange)
  const open = mode !== null

  useEffect(() => {
    if (!open) return
    const previousOverflow = document.documentElement.style.overflow
    document.documentElement.style.overflow = 'hidden'
    return () => { document.documentElement.style.overflow = previousOverflow }
  }, [open])

  useEffect(() => {
    if (mode === 'type') {
      const page = pageRef.current
      if (page) {
        page.focus()
        page.setSelectionRange(page.value.length, page.value.length)
      }
    } else if (mode === 'write') {
      // No text box on the Write page, so no on-screen keyboard; focus stays in the notebook for Escape.
      sheetRef.current?.focus()
    }
  }, [mode])

  function openNotebook(requested?: NotebookMode) {
    setMode(canWrite ? requested ?? initialNotebookMode(value.trim() !== '', hasInk(ink), preferredMode()) : 'type')
  }

  function switchMode(next: NotebookMode) {
    rememberMode(next)
    setMode(next)
  }

  function handlePointerDown(event: PointerEvent<HTMLTextAreaElement>) {
    onPointerDown?.(event)
    if (!opensNotebook(event.pointerType)) return
    // Keep the small field from taking focus (and raising the keyboard) under the notebook.
    event.preventDefault()
    openNotebook()
  }

  function handleSheetKeyDown(event: KeyboardEvent) {
    // Escape closes only the notebook, never the dialog or editor the field sits in.
    event.stopPropagation()
    if (event.key === 'Escape') setMode(null)
  }

  return <>
    <textarea
      {...textareaProps}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      onPointerDown={handlePointerDown}
      onFocus={(event) => { onFocus?.(event); if (open) (pageRef.current ?? sheetRef.current)?.focus() }}
    />
    {hasInk(ink) && <button type="button" className="ink-inline-preview" onClick={() => openNotebook('write')} aria-label={`Open ${title} handwriting`}>
      <span className="ink-inline-label"><PenLine size={13} />Handwritten</span>
      <InkPreview ink={ink} label={`Handwritten ${title.toLowerCase()}`} />
    </button>}
    {open && createPortal(
      <div className="notebook-backdrop" onKeyDown={handleSheetKeyDown}>
        <section ref={sheetRef} tabIndex={-1} className="notebook-sheet" role="dialog" aria-modal="true" aria-label={`${title} notebook`}>
          <header className="notebook-header">
            <span className="notebook-icon" aria-hidden="true"><NotebookPen size={18} /></span>
            <div><div className="section-kicker">NOTEBOOK</div><h2>{title}</h2></div>
            {canWrite && <div className="notebook-mode" role="group" aria-label="Notebook page">
              <button type="button" aria-pressed={mode === 'type'} onClick={() => switchMode('type')}><Keyboard size={15} />Type</button>
              <button type="button" aria-pressed={mode === 'write'} onClick={() => switchMode('write')}><PenLine size={15} />Write</button>
            </div>}
            <button type="button" className="button button-primary notebook-done" onClick={() => setMode(null)}><Check size={16} />Done</button>
          </header>
          {mode === 'write' && onInkChange
            ? <InkPad ink={ink ?? []} onChange={onInkChange} label={title} />
            : <>
              <p className="notebook-hint">Type, or write with your pen to turn handwriting into text. Everything goes into this field.{canWrite ? ' Choose Write to keep your handwriting as written.' : ''}</p>
              <textarea
                ref={pageRef}
                className="notebook-page"
                aria-label={`${title}, notebook page`}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                maxLength={textareaProps.maxLength}
              />
            </>}
        </section>
      </div>,
      document.body,
    )}
  </>
}

// A labelled note field with the notebook. The label is kept apart from the field's handwriting preview, so the
// field's accessible name stays its label. A required note is satisfied by text or by handwriting.
export function NotebookField({ label, hint, required, ...props }: Omit<NotebookTextareaProps, 'title' | 'id'> & { label: string; hint?: string }) {
  const id = useId()
  return <div className="form-field">
    <label className="field-label" htmlFor={id}>{label}{required && <i> *</i>}{hint && <small>{hint}</small>}</label>
    <NotebookTextarea {...props} id={id} title={label} required={required && !hasInk(props.ink)} />
  </div>
}
