import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from './api'

// How often a visible view re-reads server data. Other devices' changes appear within about this long.
export const POLL_INTERVAL_MS = 3000

export type ServerView<T> = {
  // Undefined until the first successful read, and again after any failure. Views render data only when it is defined.
  data: T | undefined
  error: ApiError | null
  reload: () => void
  // Replaces the data with a server response from one of this view's own writes, then the poll confirms it.
  applyData: (data: T) => void
}

function asApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  return new ApiError(0, 'network_error', 'The clinic server cannot be reached right now.')
}

// Reads a resource when `load` is set, again every few seconds while the page is visible, and immediately when the
// page becomes visible or the caller reloads. Passing null disables it. A failure clears the data, so a view can never
// show an earlier response as if it were current. Responses that arrive out of order are ignored.
export function usePolledResource<T>(load: (() => Promise<T>) | null, key: string, intervalMs = POLL_INTERVAL_MS): ServerView<T> {
  const [state, setState] = useState<{ data: T | undefined; error: ApiError | null }>({ data: undefined, error: null })
  const reloadRef = useRef<(() => void) | null>(null)
  const loadRef = useRef(load)
  loadRef.current = load
  const enabled = load !== null

  useEffect(() => {
    setState({ data: undefined, error: null })
    if (!enabled) {
      reloadRef.current = null
      return
    }
    let active = true
    let sequence = 0
    // Requests still waiting for an answer. A scheduled read is skipped while one is pending, so a server slower than
    // the interval still gets its answer shown instead of every answer being superseded by the next tick.
    let pending = 0
    const runNow = () => {
      const request = loadRef.current
      if (!request) return
      const run = ++sequence
      pending += 1
      // Wrapped so a loader that throws synchronously still settles, and polling never stalls on a stuck count.
      ;(async () => request())().then((data) => {
        if (active && run === sequence) setState({ data, error: null })
      }, (error: unknown) => {
        if (active && run === sequence) setState({ data: undefined, error: asApiError(error) })
      }).finally(() => {
        pending -= 1
      })
    }
    const runIfVisible = () => {
      if (!document.hidden && pending === 0) runNow()
    }
    reloadRef.current = runNow
    runIfVisible()
    const timer = window.setInterval(runIfVisible, intervalMs)
    document.addEventListener('visibilitychange', runIfVisible)
    return () => {
      active = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', runIfVisible)
      reloadRef.current = null
    }
    // The key names the request; `load` is read through loadRef so a new closure does not restart polling.
  }, [enabled, key, intervalMs])

  const reload = useCallback(() => reloadRef.current?.(), [])
  const applyData = useCallback((data: T) => setState({ data, error: null }), [])
  return { data: state.data, error: state.error, reload, applyData }
}
