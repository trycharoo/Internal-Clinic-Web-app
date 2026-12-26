import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_INK_POINTS, type Ink } from './ink'
import { NotebookField, NotebookTextarea, initialNotebookMode, opensNotebook } from './NotebookTextarea'
import { createUser } from './test/helpers'

function Harness({ initial = '', onParentKeyDown, maxLength }: { initial?: string; onParentKeyDown?: () => void; maxLength?: number }) {
  const [value, setValue] = useState(initial)
  return <form aria-label="Host form" onKeyDown={onParentKeyDown}>
    <label>Signs<NotebookTextarea title="Signs" value={value} onChange={setValue} maxLength={maxLength} /></label>
    <output aria-label="Saved value">{value}</output>
  </form>
}

const inlineField = () => screen.getByRole('textbox', { name: 'Signs' })
const notebook = () => screen.queryByRole('dialog', { name: 'Signs notebook' })
const notebookPage = () => screen.getByRole('textbox', { name: 'Signs, notebook page' })

afterEach(() => {
  document.documentElement.style.overflow = ''
})

describe('opensNotebook', () => {
  it.each([['touch', true], ['pen', true], ['mouse', false], ['', false], ['unknown', false]])('%s input opens the notebook: %s', (pointerType, expected) => {
    expect(opensNotebook(pointerType)).toBe(expected)
  })
})

describe('initialNotebookMode', () => {
  it('opens on the page that already holds the note, otherwise on the last choice', () => {
    expect(initialNotebookMode(false, true, 'type')).toBe('write')
    expect(initialNotebookMode(true, false, 'write')).toBe('type')
    expect(initialNotebookMode(false, false, 'write')).toBe('write')
    expect(initialNotebookMode(true, true, 'type')).toBe('type')
  })
})

describe('NotebookTextarea', () => {
  it('keeps the inline field for mouse and keyboard input', async () => {
    const user = createUser()
    render(<Harness />)
    fireEvent.pointerDown(inlineField(), { pointerType: 'mouse' })
    await user.click(inlineField())
    await user.keyboard('BP 120/80')
    expect(notebook()).not.toBeInTheDocument()
    expect(inlineField()).toHaveValue('BP 120/80')
  })

  it.each(['touch', 'pen'])('opens a full-screen notebook on a %s tap, showing and editing the same note', async (pointerType) => {
    const user = createUser()
    render(<Harness initial="Temp 37.1" />)
    fireEvent.pointerDown(inlineField(), { pointerType })

    expect(notebook()).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Signs' })).toBeInTheDocument()
    expect(notebookPage()).toHaveValue('Temp 37.1')
    expect(notebookPage()).toHaveFocus()
    expect(document.documentElement.style.overflow).toBe('hidden')

    await user.type(notebookPage(), ', BP 120/80')
    expect(screen.getByRole('status', { name: 'Saved value' })).toHaveTextContent('Temp 37.1, BP 120/80')

    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(notebook()).not.toBeInTheDocument()
    expect(inlineField()).toHaveValue('Temp 37.1, BP 120/80')
    expect(document.documentElement.style.overflow).toBe('')
  })

  it('keeps the note when cleared to empty in the notebook', async () => {
    const user = createUser()
    render(<Harness initial="Draft" />)
    fireEvent.pointerDown(inlineField(), { pointerType: 'pen' })
    await user.clear(notebookPage())
    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(inlineField()).toHaveValue('')
  })

  it('closes only the notebook on Escape, without reaching the form or dialog it sits in', async () => {
    const user = createUser()
    const parentKeyDown = vi.fn()
    const documentKeyDown = vi.fn()
    document.addEventListener('keydown', documentKeyDown)
    try {
      render(<Harness initial="Kept" onParentKeyDown={parentKeyDown} />)
      fireEvent.pointerDown(inlineField(), { pointerType: 'touch' })
      await user.keyboard('{Escape}')
      expect(notebook()).not.toBeInTheDocument()
      expect(parentKeyDown).not.toHaveBeenCalled()
      expect(documentKeyDown).not.toHaveBeenCalled()
      expect(inlineField()).toHaveValue('Kept')
    } finally {
      document.removeEventListener('keydown', documentKeyDown)
    }
  })

  it('keeps the field length limit on the notebook page', async () => {
    render(<Harness maxLength={20} />)
    fireEvent.pointerDown(inlineField(), { pointerType: 'touch' })
    expect(notebookPage()).toHaveAttribute('maxLength', '20')
  })

  it('moves focus back to the notebook if the field underneath is focused while it is open', () => {
    render(<Harness />)
    fireEvent.pointerDown(inlineField(), { pointerType: 'touch' })
    inlineField().focus()
    expect(notebookPage()).toHaveFocus()
  })
})

function InkHarness({ initialInk = [], required = false, onInk }: { initialInk?: Ink; required?: boolean; onInk?: (ink: Ink) => void }) {
  const [value, setValue] = useState('')
  const [ink, setInk] = useState<Ink>(initialInk)
  return <form aria-label="Host form" onSubmit={(event) => event.preventDefault()}>
    <NotebookField label="Interview notes" required={required} value={value} onChange={setValue} ink={ink} onInkChange={(next) => { setInk(next); onInk?.(next) }} />
    <output aria-label="Stroke count">{ink.length}</output>
  </form>
}

const notesField = () => screen.getByRole('textbox', { name: /^Interview notes/ })
const writingPage = () => screen.getByRole('application', { name: 'Interview notes, handwriting page' })
const strokeCount = () => screen.getByRole('status', { name: 'Stroke count' })

// Draws one stroke through the given points (page units; the test page is not laid out, so 1px = 1 unit).
function draw(points: Array<[number, number]>, pointerType = 'pen', pointerId = 1) {
  const page = writingPage()
  const [first, ...rest] = points
  fireEvent.pointerDown(page, { pointerId, pointerType, clientX: first[0], clientY: first[1], pressure: 0.6, button: 0 })
  for (const [x, y] of rest) fireEvent.pointerMove(page, { pointerId, pointerType, clientX: x, clientY: y, pressure: 0.6 })
  fireEvent.pointerUp(page, { pointerId, pointerType, clientX: points[points.length - 1][0], clientY: points[points.length - 1][1] })
}

describe('NotebookTextarea Write page (handwriting kept as written)', () => {
  it('switches to Write, keeps pen strokes as handwriting, and shows them under the field after Done', async () => {
    const user = createUser()
    const onInk = vi.fn()
    render(<InkHarness onInk={onInk} />)
    fireEvent.pointerDown(notesField(), { pointerType: 'pen' })
    expect(screen.getByRole('button', { name: 'Type' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: 'Write' }))
    expect(screen.getByRole('button', { name: 'Write' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('textbox', { name: 'Interview notes, notebook page' })).not.toBeInTheDocument()
    expect(screen.getByText('Kept as handwriting, not converted to text.')).toBeInTheDocument()

    draw([[100, 100], [140, 110], [180, 130]])
    expect(strokeCount()).toHaveTextContent('1')
    expect(onInk).toHaveBeenLastCalledWith([{ w: expect.any(Number), p: [100, 100, 140, 110, 180, 130] }])
    expect(notesField()).toHaveValue('')

    await user.click(screen.getByRole('button', { name: 'Done' }))
    expect(screen.getByRole('img', { name: 'Handwritten interview notes' })).toBeInTheDocument()
    // The handwriting preview opens the Write page again, also with a mouse.
    await user.click(screen.getByRole('button', { name: 'Open Interview notes handwriting' }))
    expect(writingPage()).toBeInTheDocument()
  })

  it('remembers the chosen page for the next note and opens a handwritten note on its Write page', async () => {
    const user = createUser()
    const { unmount } = render(<InkHarness />)
    fireEvent.pointerDown(notesField(), { pointerType: 'touch' })
    await user.click(screen.getByRole('button', { name: 'Write' }))
    await user.click(screen.getByRole('button', { name: 'Done' }))
    unmount()

    render(<InkHarness />)
    fireEvent.pointerDown(notesField(), { pointerType: 'touch' })
    expect(writingPage()).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Type' }))
    expect(screen.getByRole('textbox', { name: 'Interview notes, notebook page' })).toHaveFocus()
  })

  it('undoes, erases, and clears strokes, and undo restores a cleared page', async () => {
    const user = createUser()
    render(<InkHarness initialInk={[{ w: 3, p: [10, 10, 200, 10] }]} />)
    fireEvent.pointerDown(notesField(), { pointerType: 'pen' })
    expect(writingPage()).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()

    draw([[10, 300], [200, 300]])
    expect(strokeCount()).toHaveTextContent('2')
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(strokeCount()).toHaveTextContent('1')

    await user.click(screen.getByRole('button', { name: 'Eraser' }))
    draw([[100, 200], [100, 250]])
    expect(strokeCount()).toHaveTextContent('1')
    draw([[100, 40], [100, 12]])
    expect(strokeCount()).toHaveTextContent('0')
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(strokeCount()).toHaveTextContent('1')

    await user.click(screen.getByRole('button', { name: 'Clear page' }))
    expect(strokeCount()).toHaveTextContent('0')
    expect(screen.getByRole('button', { name: 'Clear page' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(strokeCount()).toHaveTextContent('1')
  })

  it('ignores finger touches once a pen is used, so a resting palm leaves no marks', async () => {
    const user = createUser()
    render(<InkHarness />)
    fireEvent.pointerDown(notesField(), { pointerType: 'touch' })
    await user.click(screen.getByRole('button', { name: 'Write' }))
    draw([[10, 10], [60, 60]], 'touch', 1)
    expect(strokeCount()).toHaveTextContent('1')
    draw([[10, 100], [60, 160]], 'pen', 2)
    expect(strokeCount()).toHaveTextContent('2')
    draw([[300, 300], [360, 360]], 'touch', 3)
    expect(strokeCount()).toHaveTextContent('2')
    expect(writingPage()).toHaveStyle({ touchAction: 'pan-y' })
  })

  it.each([['stylus', true], ['direct', false]])('a %s touch on the page is kept from scrolling it: %s', async (touchType, pinned) => {
    const user = createUser()
    render(<InkHarness />)
    fireEvent.pointerDown(notesField(), { pointerType: 'pen' })
    await user.click(screen.getByRole('button', { name: 'Write' }))
    draw([[10, 10], [60, 60]])
    expect(writingPage()).toHaveStyle({ touchAction: 'pan-y' })
    for (const type of ['touchstart', 'touchmove']) {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'touches', { value: [{ touchType }] })
      writingPage().dispatchEvent(event)
      expect(event.defaultPrevented).toBe(pinned)
    }
  })

  it('drops a stroke the device cancels and keeps a single tap as a dot', async () => {
    const user = createUser()
    render(<InkHarness />)
    fireEvent.pointerDown(notesField(), { pointerType: 'pen' })
    await user.click(screen.getByRole('button', { name: 'Write' }))
    const page = writingPage()
    fireEvent.pointerDown(page, { pointerId: 4, pointerType: 'pen', clientX: 50, clientY: 50, button: 0 })
    fireEvent.pointerMove(page, { pointerId: 4, pointerType: 'pen', clientX: 90, clientY: 90 })
    fireEvent.pointerCancel(page, { pointerId: 4, pointerType: 'pen' })
    expect(strokeCount()).toHaveTextContent('0')
    draw([[70, 70]])
    expect(strokeCount()).toHaveTextContent('1')
  })

  it('stops adding writing when the page is full and says so', async () => {
    const user = createUser()
    const fullPage: Ink = [{ w: 3, p: Array.from({ length: MAX_INK_POINTS * 2 }, (_, index) => index % 2 === 0 ? index % 1000 : 10) }]
    render(<InkHarness initialInk={fullPage} />)
    fireEvent.pointerDown(notesField(), { pointerType: 'pen' })
    draw([[10, 400], [90, 400]])
    expect(strokeCount()).toHaveTextContent('1')
    expect(screen.getByRole('status', { name: '' })).toHaveTextContent('This page is full.')
    await user.click(screen.getByRole('button', { name: 'Clear page' }))
    expect(screen.queryByText(/This page is full/)).not.toBeInTheDocument()
  })

  it('accepts handwriting alone for a required note and closes the Write page on Escape', async () => {
    const user = createUser()
    render(<InkHarness required />)
    expect(notesField()).toBeRequired()
    fireEvent.pointerDown(notesField(), { pointerType: 'pen' })
    await user.click(screen.getByRole('button', { name: 'Write' }))
    draw([[10, 10], [80, 30]])
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Interview notes notebook' })).not.toBeInTheDocument()
    expect(notesField()).not.toBeRequired()
  })

  it('offers no Write page for a field without handwriting support', () => {
    render(<Harness />)
    fireEvent.pointerDown(inlineField(), { pointerType: 'pen' })
    expect(screen.queryByRole('button', { name: 'Write' })).not.toBeInTheDocument()
    expect(notebookPage()).toBeInTheDocument()
  })
})
