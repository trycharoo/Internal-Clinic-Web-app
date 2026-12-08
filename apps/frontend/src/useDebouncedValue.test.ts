import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useDebouncedValue } from './useDebouncedValue'

describe('useDebouncedValue', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('returns the initial value at once and a new value only after it has been stable for the delay', () => {
    const { result, rerender } = renderHook(({ value }) => useDebouncedValue(value, 250), { initialProps: { value: '' } })
    expect(result.current).toBe('')
    rerender({ value: 'B' })
    act(() => { vi.advanceTimersByTime(249) })
    expect(result.current).toBe('')
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current).toBe('B')
  })

  it('restarts the wait on every change so a burst of keystrokes yields only the last value', () => {
    const seen: string[] = []
    const { result, rerender } = renderHook(({ value }) => { const debounced = useDebouncedValue(value, 250); seen.push(debounced); return debounced }, { initialProps: { value: '' } })
    for (const value of ['B', 'Be', 'Bea']) {
      rerender({ value })
      act(() => { vi.advanceTimersByTime(200) })
    }
    expect(result.current).toBe('')
    act(() => { vi.advanceTimersByTime(250) })
    expect(result.current).toBe('Bea')
    expect(new Set(seen)).toEqual(new Set(['', 'Bea']))
  })

  it('cancels a pending update on unmount', () => {
    const clear = vi.spyOn(window, 'clearTimeout')
    const { rerender, unmount } = renderHook(({ value }) => useDebouncedValue(value, 250), { initialProps: { value: 'a' } })
    rerender({ value: 'ab' })
    unmount()
    expect(clear).toHaveBeenCalled()
    expect(() => act(() => { vi.advanceTimersByTime(500) })).not.toThrow()
  })
})
