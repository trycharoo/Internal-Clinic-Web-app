// Handwriting kept as written ("ink"), for notes the doctor writes with a pen or finger without converting them to text.
//
// A page is a list of strokes in page units: the page is INK_PAGE_WIDTH units wide whatever the screen size, so the
// same handwriting draws the same on a tablet, a phone or a desktop. Each stroke stores its pen width and its points as
// a flat list of whole numbers [x1, y1, x2, y2, ...], which keeps a page small enough for browser storage.

export type InkStroke = { w: number; p: number[] }
export type Ink = InkStroke[]
// The note fields that accept handwriting.
export type InkField = 'notes' | 'signs' | 'symptoms'
export type NoteInk = Partial<Record<InkField, Ink>>

export const INK_FIELDS: InkField[] = ['notes', 'signs', 'symptoms']
export const INK_PAGE_WIDTH = 1000
// Ruled-line spacing in page units, shared by the writing page and the saved preview.
export const INK_LINE_SPACING = 44
// A generous page limit (several full pages of writing) that keeps one note well inside browser storage.
export const MAX_INK_POINTS = 40_000
// Points closer than this to the previous point add nothing visible and are dropped.
const MIN_POINT_DISTANCE = 1.5
const MIN_WIDTH = 1.5
const MAX_WIDTH = 9
// Space kept between two handwritten pages joined into one note.
const APPEND_GAP = INK_LINE_SPACING * 2

function isWholeNumberList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => Number.isInteger(item) && item >= 0)
}

export function isInkStroke(value: unknown): value is InkStroke {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const stroke = value as Record<string, unknown>
  return typeof stroke.w === 'number' && Number.isFinite(stroke.w) && stroke.w >= MIN_WIDTH && stroke.w <= MAX_WIDTH
    && isWholeNumberList(stroke.p) && stroke.p.length >= 2 && stroke.p.length % 2 === 0
}

export function isInk(value: unknown): value is Ink {
  return Array.isArray(value) && value.every(isInkStroke)
}

export function isNoteInk(value: unknown): value is NoteInk {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.entries(value).every(([key, ink]) => (INK_FIELDS as string[]).includes(key) && isInk(ink))
}

export function hasInk(ink: Ink | undefined): ink is Ink {
  return Boolean(ink && ink.length > 0)
}

export function inkPointCount(ink: Ink | undefined): number {
  return (ink ?? []).reduce((total, stroke) => total + stroke.p.length / 2, 0)
}

// The lowest point written on the page, in page units. An empty page is 0.
export function inkBottom(ink: Ink | undefined): number {
  let bottom = 0
  for (const stroke of ink ?? []) {
    for (let index = 1; index < stroke.p.length; index += 2) bottom = Math.max(bottom, stroke.p[index] + stroke.w)
  }
  return Math.ceil(bottom)
}

// Pen width from the average pressure of a stroke. Devices that report no pressure (0) draw a medium line.
export function strokeWidth(pressures: number[]): number {
  const known = pressures.filter((value) => value > 0)
  const average = known.length ? known.reduce((total, value) => total + value, 0) / known.length : 0.5
  const width = MIN_WIDTH + (MAX_WIDTH - MIN_WIDTH) * Math.min(1, Math.max(0, average)) * 0.6
  return Math.round(width * 10) / 10
}

// Adds a point to a stroke being drawn, in page units, rounded to whole numbers and clamped to the page.
// Returns false when the point is too close to the previous one to matter.
export function addInkPoint(points: number[], x: number, y: number): boolean {
  const px = Math.round(Math.min(INK_PAGE_WIDTH, Math.max(0, x)))
  const py = Math.round(Math.max(0, y))
  const count = points.length
  if (count >= 2 && Math.hypot(px - points[count - 2], py - points[count - 1]) < MIN_POINT_DISTANCE) return false
  points.push(px, py)
  return true
}

// SVG path for a stroke, smoothed through the midpoints between points. A single point draws as a dot.
export function strokePath(stroke: InkStroke): string {
  const p = stroke.p
  if (p.length === 2) return `M${p[0]} ${p[1]}l0.01 0`
  if (p.length === 4) return `M${p[0]} ${p[1]}L${p[2]} ${p[3]}`
  let path = `M${p[0]} ${p[1]}`
  for (let index = 2; index < p.length - 2; index += 2) {
    const midX = (p[index] + p[index + 2]) / 2
    const midY = (p[index + 1] + p[index + 3]) / 2
    path += `Q${p[index]} ${p[index + 1]} ${midX} ${midY}`
  }
  return `${path}L${p[p.length - 2]} ${p[p.length - 1]}`
}

// Whether a point (page units) touches a stroke, for the eraser.
export function strokeHit(stroke: InkStroke, x: number, y: number, radius: number): boolean {
  const reach = radius + stroke.w / 2
  const p = stroke.p
  if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= reach
  for (let index = 0; index < p.length - 2; index += 2) {
    if (distanceToSegment(x, y, p[index], p[index + 1], p[index + 2], p[index + 3]) <= reach) return true
  }
  return false
}

function distanceToSegment(x: number, y: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1
  const dy = y2 - y1
  const lengthSquared = dx * dx + dy * dy
  const t = lengthSquared === 0 ? 0 : Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / lengthSquared))
  return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy))
}

// Joins two handwritten pages into one note: the second is moved below the first so they never overlap.
export function appendInk(first: Ink | undefined, second: Ink | undefined): Ink | undefined {
  if (!hasInk(first)) return hasInk(second) ? second : undefined
  if (!hasInk(second)) return first
  const top = Math.min(...second.flatMap((stroke) => stroke.p.filter((_, index) => index % 2 === 1)))
  const shift = inkBottom(first) + APPEND_GAP - top
  return [...first, ...second.map((stroke) => ({ w: stroke.w, p: stroke.p.map((value, index) => index % 2 === 1 ? value + shift : value) }))]
}

// The handwriting worth saving: empty pages are dropped, and a note with no handwriting at all is undefined.
export function noteInk(ink: NoteInk | undefined): NoteInk | undefined {
  const kept = Object.fromEntries(INK_FIELDS.filter((field) => hasInk(ink?.[field])).map((field) => [field, ink![field]])) as NoteInk
  return Object.keys(kept).length ? kept : undefined
}

export function hasNoteInk(ink: NoteInk | undefined): boolean {
  return noteInk(ink) !== undefined
}

export function sameNoteInk(a: NoteInk | undefined, b: NoteInk | undefined): boolean {
  return JSON.stringify(noteInk(a) ?? {}) === JSON.stringify(noteInk(b) ?? {})
}
