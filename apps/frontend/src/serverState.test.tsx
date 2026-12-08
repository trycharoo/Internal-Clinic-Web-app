import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from './api'
import { POLL_INTERVAL_MS, usePolledResource } from './serverState'

// The polling rules: refresh while visible, pause when hidden, and never keep showing an earlier response after a failure.

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

afterEach(() => {
  setHidden(false)
  vi.useRealTimers()
})

describe('usePolledResource', () => {
  it('reads the resource straight away and again every poll interval while the page is visible', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let value = 1
    const load = vi.fn(async () => value)
    const { result } = renderHook(() => usePolledResource(load, 'k'))
    await vi.waitFor(() => expect(result.current.data).toBe(1))

    value = 2
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    expect(result.current.data).toBe(2)
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('pauses while the document is hidden and reads again as soon as it is visible', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const load = vi.fn(async () => 'ok')
    const { result } = renderHook(() => usePolledResource(load, 'k'))
    await vi.waitFor(() => expect(result.current.data).toBe('ok'))
    expect(load).toHaveBeenCalledTimes(1)

    setHidden(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3) })
    expect(load).toHaveBeenCalledTimes(1)

    await act(async () => { setHidden(false) })
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  })

  it('clears the data on a failure, so an earlier response is never shown as current', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let fail = false
    const load = vi.fn(async () => {
      if (fail) throw new ApiError(0, 'network_error', 'unreachable')
      return ['Ana']
    })
    const { result } = renderHook(() => usePolledResource(load, 'k'))
    await vi.waitFor(() => expect(result.current.data).toEqual(['Ana']))

    fail = true
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    expect(result.current.data).toBeUndefined()
    expect(result.current.error).toMatchObject({ code: 'network_error' })

    fail = false
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    expect(result.current.error).toBeNull()
    expect(result.current.data).toEqual(['Ana'])
  })

  it('turns an unexpected exception into a network-style error rather than leaving the view loading forever', async () => {
    const { result } = renderHook(() => usePolledResource(async () => { throw new Error('boom') }, 'k', 60_000))
    await vi.waitFor(() => expect(result.current.error).not.toBeNull())
    expect(result.current.error).toBeInstanceOf(ApiError)
    expect(result.current.data).toBeUndefined()
  })

  it('reloads at once when asked, and applyData shows a response from the view’s own write', async () => {
    let value = 'first'
    const load = vi.fn(async () => value)
    const { result } = renderHook(() => usePolledResource(load, 'k', 60_000))
    await vi.waitFor(() => expect(result.current.data).toBe('first'))

    value = 'second'
    act(() => result.current.reload())
    await vi.waitFor(() => expect(result.current.data).toBe('second'))

    act(() => result.current.applyData('written'))
    expect(result.current.data).toBe('written')
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('does nothing when the load is null, and stops polling when unmounted', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { result, unmount } = renderHook(({ load }) => usePolledResource(load, 'k'), { initialProps: { load: null as null | (() => Promise<number>) } })
    expect(result.current.data).toBeUndefined()
    expect(result.current.error).toBeNull()

    const load = vi.fn(async () => 1)
    const view = renderHook(() => usePolledResource(load, 'k2'))
    await vi.waitFor(() => expect(view.result.current.data).toBe(1))
    view.unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2) })
    expect(load).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('ignores a slow response that arrives after a newer one', async () => {
    // The first request is held open; the reload that follows answers at once.
    let resolveSlow: (value: string) => void = () => {}
    let requests = 0
    const load = () => {
      requests += 1
      return requests === 1 ? new Promise<string>((resolve) => { resolveSlow = resolve }) : Promise.resolve('newer')
    }
    const { result } = renderHook(() => usePolledResource(load, 'k', 60_000))
    act(() => result.current.reload())
    await vi.waitFor(() => expect(result.current.data).toBe('newer'))
    await act(async () => resolveSlow('older'))
    expect(result.current.data).toBe('newer')
  })

  it('shows the answer of a server slower than the poll interval instead of superseding it on every tick', async () => {
    // Regression: each tick used to start a new request and discard the pending one, so with answers slower than the
    // interval no answer was ever shown and the view stayed on "loading".
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
    const answerAfter = POLL_INTERVAL_MS * 2 + 500
    const load = vi.fn(() => new Promise<string>((resolve) => { setTimeout(() => resolve(`answer ${load.mock.calls.length}`), answerAfter) }))
    const { result } = renderHook(() => usePolledResource(load, 'k'))

    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 2) })
    expect(load).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(answerAfter - POLL_INTERVAL_MS * 2) })
    expect(result.current.data).toBe('answer 1')

    // Polling resumes once the answer has arrived.
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS) })
    expect(load).toHaveBeenCalledTimes(2)
  })
})
