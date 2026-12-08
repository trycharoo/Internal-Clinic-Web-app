import { describe, expect, it } from 'vitest'
import {
  INK_PAGE_WIDTH, addInkPoint, appendInk, hasInk, hasNoteInk, inkBottom, inkPointCount, isInk, isNoteInk, noteInk, sameNoteInk,
  strokeHit, strokePath, strokeWidth, type Ink,
} from './ink'

const line: Ink = [{ w: 3, p: [10, 10, 110, 10] }]
const lower: Ink = [{ w: 2, p: [20, 300, 40, 320] }]

describe('stored handwriting validation', () => {
  it('accepts well-formed pages and rejects malformed strokes', () => {
    expect(isInk([])).toBe(true)
    expect(isInk(line)).toBe(true)
    expect(isInk([{ w: 3, p: [5, 5] }])).toBe(true)
    expect(isInk('ink')).toBe(false)
    expect(isInk([{ w: 3, p: [] }])).toBe(false)
    expect(isInk([{ w: 3, p: [1, 2, 3] }])).toBe(false)
    expect(isInk([{ w: 3, p: [1.5, 2] }])).toBe(false)
    expect(isInk([{ w: 3, p: [-1, 2] }])).toBe(false)
    expect(isInk([{ w: 0, p: [1, 2] }])).toBe(false)
    expect(isInk([{ w: 40, p: [1, 2] }])).toBe(false)
    expect(isInk([{ p: [1, 2] }])).toBe(false)
    expect(isInk([null])).toBe(false)
  })

  it('accepts handwriting only for the note fields that support it', () => {
    expect(isNoteInk({})).toBe(true)
    expect(isNoteInk({ notes: line, signs: [], symptoms: lower })).toBe(true)
    expect(isNoteInk({ diagnosis: line })).toBe(false)
    expect(isNoteInk({ notes: 'text' })).toBe(false)
    expect(isNoteInk([])).toBe(false)
    expect(isNoteInk(null)).toBe(false)
  })
})

describe('drawing strokes', () => {
  it('rounds and clamps points to the page and drops points too close to the last one', () => {
    const points: number[] = []
    expect(addInkPoint(points, 10.4, 20.6)).toBe(true)
    expect(addInkPoint(points, 10.9, 21)).toBe(false)
    expect(addInkPoint(points, -5, -9)).toBe(true)
    expect(addInkPoint(points, INK_PAGE_WIDTH + 50, 40)).toBe(true)
    expect(points).toEqual([10, 21, 0, 0, INK_PAGE_WIDTH, 40])
  })

  it('draws thicker lines for firmer pressure and a medium line when the device reports none', () => {
    const light = strokeWidth([0.1, 0.2])
    const firm = strokeWidth([0.9, 1])
    expect(firm).toBeGreaterThan(light)
    expect(strokeWidth([0, 0])).toBe(strokeWidth([0.5]))
    expect(strokeWidth([5])).toBe(strokeWidth([1]))
    expect(isInk([{ w: strokeWidth([1]), p: [1, 1] }, { w: strokeWidth([0.01]), p: [1, 1] }])).toBe(true)
  })

  it('builds a dot, a line, and a smoothed curve', () => {
    expect(strokePath({ w: 3, p: [5, 6] })).toBe('M5 6l0.01 0')
    expect(strokePath({ w: 3, p: [5, 6, 7, 8] })).toBe('M5 6L7 8')
    expect(strokePath({ w: 3, p: [0, 0, 10, 10, 20, 0] })).toBe('M0 0Q10 10 15 5L20 0')
  })

  it('finds the strokes under the eraser, including dots, and misses distant ones', () => {
    expect(strokeHit(line[0], 60, 14, 5)).toBe(true)
    expect(strokeHit(line[0], 60, 40, 5)).toBe(false)
    expect(strokeHit(line[0], 130, 10, 5)).toBe(false)
    expect(strokeHit({ w: 2, p: [50, 50] }, 54, 50, 4)).toBe(true)
    expect(strokeHit({ w: 2, p: [50, 50, 50, 50] }, 50, 52, 4)).toBe(true)
  })

  it('measures pages', () => {
    expect(inkBottom(undefined)).toBe(0)
    expect(inkBottom(lower)).toBe(322)
    expect(inkPointCount([...line, ...lower])).toBe(4)
    expect(hasInk([])).toBe(false)
    expect(hasInk(line)).toBe(true)
  })
})

describe('joining and saving handwriting', () => {
  it('places a second page below the first so the writing never overlaps', () => {
    const joined = appendInk(lower, line)!
    expect(joined.slice(0, 1)).toEqual(lower)
    const moved = joined[1].p
    expect(moved[0]).toBe(10)
    expect(moved[1]).toBeGreaterThan(inkBottom(lower))
    expect(moved[3]).toBe(moved[1])
    expect(appendInk(undefined, line)).toBe(line)
    expect(appendInk(line, [])).toBe(line)
    expect(appendInk([], undefined)).toBeUndefined()
  })

  it('keeps only the fields with handwriting and compares notes by content', () => {
    expect(noteInk({ notes: line, signs: [], symptoms: undefined })).toEqual({ notes: line })
    expect(noteInk({ signs: [] })).toBeUndefined()
    expect(noteInk(undefined)).toBeUndefined()
    expect(hasNoteInk({ symptoms: [] })).toBe(false)
    expect(hasNoteInk({ symptoms: lower })).toBe(true)
    expect(sameNoteInk({ notes: line, signs: [] }, { notes: [{ w: 3, p: [10, 10, 110, 10] }] })).toBe(true)
    expect(sameNoteInk(undefined, { signs: [] })).toBe(true)
    expect(sameNoteInk({ notes: line }, { notes: lower })).toBe(false)
    expect(sameNoteInk({ notes: line }, { signs: line })).toBe(false)
  })
})
