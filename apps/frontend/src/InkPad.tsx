import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Eraser, PenLine, Trash2, Undo2 } from 'lucide-react'
import {
  INK_LINE_SPACING, INK_PAGE_WIDTH, MAX_INK_POINTS, addInkPoint, inkBottom, inkPointCount, strokeHit, strokePath, strokeWidth,
  type Ink, type InkStroke,
} from './ink'

// The writing page is at least this tall (page units) and always keeps this much empty space below the writing.
const MIN_PAGE_HEIGHT = 1400
const FREE_SPACE_BELOW = INK_LINE_SPACING * 8
const ERASER_RADIUS = 12
const MARGIN_X = 70

type Tool = 'pen' | 'eraser'
type ActiveStroke = { pointerId: number; points: number[]; pressures: number[]; erased: boolean }

function RuledLines({ height }: { height: number }) {
  const patternId = `ink-lines-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  return <>
    <defs>
      <pattern id={patternId} width={INK_PAGE_WIDTH} height={INK_LINE_SPACING} patternUnits="userSpaceOnUse">
        <line x1="0" x2={INK_PAGE_WIDTH} y1={INK_LINE_SPACING - 0.5} y2={INK_LINE_SPACING - 0.5} className="ink-rule" />
      </pattern>
    </defs>
    <rect width={INK_PAGE_WIDTH} height={height} fill={`url(#${patternId})`} />
    <line x1={MARGIN_X} x2={MARGIN_X} y1="0" y2={height} className="ink-margin" />
  </>
}

function Strokes({ ink }: { ink: Ink }) {
  return <>{ink.map((stroke, index) => <path key={index} className="ink-stroke" d={strokePath(stroke)} strokeWidth={stroke.w} />)}</>
}

// A saved handwritten page, drawn at the width of its container.
export function InkPreview({ ink, label }: { ink: Ink; label: string }) {
  const height = Math.max(INK_LINE_SPACING, inkBottom(ink) + 12)
  return <svg className="ink-preview" role="img" aria-label={label} viewBox={`0 0 ${INK_PAGE_WIDTH} ${height}`} preserveAspectRatio="xMinYMin meet">
    <Strokes ink={ink} />
  </svg>
}

// A lined page that keeps what is written with a pen, finger or mouse as handwriting. Once a pen is used, finger
// touches no longer draw (so a resting palm leaves no marks) and scroll the page instead.
export function InkPad({ ink, onChange, label }: { ink: Ink; onChange: (ink: Ink) => void; label: string }) {
  const [tool, setTool] = useState<Tool>('pen')
  const [penSeen, setPenSeen] = useState(false)
  const [draft, setDraft] = useState<InkStroke | null>(null)
  const [full, setFull] = useState(false)
  const [undoStack, setUndoStack] = useState<Ink[]>([])
  const svgRef = useRef<SVGSVGElement>(null)
  const active = useRef<ActiveStroke | null>(null)
  // The latest page, also while the eraser removes several strokes in one movement.
  const current = useRef(ink)
  current.current = ink
  const height = Math.max(MIN_PAGE_HEIGHT, inkBottom(ink) + FREE_SPACE_BELOW)

  // iPad Safari applies touch-action pan-y to the Apple Pencil too, so the page would scroll while writing. Cancelling
  // the Pencil's own touches (non-passive, which React's touch handlers are not) keeps finger scrolling and pins the pen.
  useEffect(() => {
    const page = svgRef.current
    if (!page) return
    const pinPen = (event: TouchEvent) => {
      if (Array.from(event.touches).some((touch) => (touch as Touch & { touchType?: string }).touchType === 'stylus')) event.preventDefault()
    }
    page.addEventListener('touchstart', pinPen, { passive: false })
    page.addEventListener('touchmove', pinPen, { passive: false })
    return () => {
      page.removeEventListener('touchstart', pinPen)
      page.removeEventListener('touchmove', pinPen)
    }
  }, [])

  function change(next: Ink, previous: Ink) {
    setUndoStack((stack) => [...stack, previous])
    current.current = next
    onChange(next)
  }

  function pagePoint(event: { clientX: number; clientY: number }): [number, number] {
    const rect = svgRef.current!.getBoundingClientRect()
    const scale = rect.width ? INK_PAGE_WIDTH / rect.width : 1
    return [(event.clientX - rect.left) * scale, (event.clientY - rect.top) * scale]
  }

  function erase(stroke: ActiveStroke, x: number, y: number) {
    const before = current.current
    const remaining = before.filter((item) => !strokeHit(item, x, y, ERASER_RADIUS))
    if (remaining.length === before.length) return
    if (stroke.erased) {
      current.current = remaining
      onChange(remaining)
    } else {
      stroke.erased = true
      change(remaining, before)
    }
  }

  function handlePointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (event.pointerType === 'pen') setPenSeen(true)
    else if (event.pointerType === 'touch' && penSeen) return
    if (event.button > 0) return
    event.preventDefault()
    svgRef.current?.setPointerCapture?.(event.pointerId)
    const [x, y] = pagePoint(event)
    if (tool === 'eraser') {
      active.current = { pointerId: event.pointerId, points: [], pressures: [], erased: false }
      erase(active.current, x, y)
      return
    }
    if (inkPointCount(current.current) >= MAX_INK_POINTS) {
      setFull(true)
      return
    }
    const stroke: ActiveStroke = { pointerId: event.pointerId, points: [], pressures: [event.pressure], erased: false }
    addInkPoint(stroke.points, x, y)
    active.current = stroke
    setDraft({ w: strokeWidth(stroke.pressures), p: [...stroke.points] })
  }

  function handlePointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const stroke = active.current
    if (!stroke || stroke.pointerId !== event.pointerId) return
    const native = event.nativeEvent
    const samples = typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : []
    for (const sample of samples.length ? samples : [native]) {
      const [x, y] = pagePoint(sample)
      if (tool === 'eraser') erase(stroke, x, y)
      else if (addInkPoint(stroke.points, x, y)) stroke.pressures.push(sample.pressure)
    }
    if (tool === 'pen') setDraft({ w: strokeWidth(stroke.pressures), p: [...stroke.points] })
  }

  function finishStroke(event: ReactPointerEvent<SVGSVGElement>, keep: boolean) {
    const stroke = active.current
    if (!stroke || stroke.pointerId !== event.pointerId) return
    active.current = null
    setDraft(null)
    if (tool === 'pen' && keep && stroke.points.length >= 2) {
      change([...current.current, { w: strokeWidth(stroke.pressures), p: stroke.points }], current.current)
    }
  }

  function undo() {
    const previous = undoStack[undoStack.length - 1]
    if (!previous) return
    setUndoStack((stack) => stack.slice(0, -1))
    current.current = previous
    setFull(false)
    onChange(previous)
  }

  function clear() {
    if (!current.current.length) return
    change([], current.current)
    setFull(false)
  }

  return <div className="ink-pad">
    <div className="ink-toolbar" role="toolbar" aria-label="Handwriting tools">
      <button type="button" className="ink-tool" aria-pressed={tool === 'pen'} onClick={() => setTool('pen')}><PenLine size={16} />Pen</button>
      <button type="button" className="ink-tool" aria-pressed={tool === 'eraser'} onClick={() => setTool('eraser')}><Eraser size={16} />Eraser</button>
      <button type="button" className="ink-tool" onClick={undo} disabled={!undoStack.length}><Undo2 size={16} />Undo</button>
      <button type="button" className="ink-tool" onClick={clear} disabled={!ink.length}><Trash2 size={16} />Clear page</button>
      <span className="ink-hint">Kept as handwriting, not converted to text.</span>
    </div>
    {full && <p className="ink-full" role="status">This page is full. Erase some writing, or type the rest.</p>}
    <div className="ink-scroll">
      <svg
        ref={svgRef}
        className={tool === 'eraser' ? 'ink-page ink-erasing' : 'ink-page'}
        role="application"
        aria-label={`${label}, handwriting page`}
        viewBox={`0 0 ${INK_PAGE_WIDTH} ${height}`}
        style={{ touchAction: penSeen ? 'pan-y' : 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={(event) => finishStroke(event, true)}
        onPointerCancel={(event) => finishStroke(event, false)}
      >
        <RuledLines height={height} />
        <Strokes ink={ink} />
        {draft && <path className="ink-stroke" d={strokePath(draft)} strokeWidth={draft.w} />}
      </svg>
    </div>
  </div>
}
