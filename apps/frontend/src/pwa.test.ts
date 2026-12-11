import { describe, expect, it, vi } from 'vitest'
import { registerServiceWorker, requestPersistentStorage } from './pwa'

function loadTarget() {
  const listeners: Array<() => void> = []
  return { target: { addEventListener: (_type: string, listener: () => void) => listeners.push(listener) } as unknown as Window, load: () => listeners.forEach((listener) => listener()) }
}

describe('service worker registration', () => {
  it('registers /sw.js for the whole site after the page loads, in production builds', async () => {
    const register = vi.fn().mockResolvedValue({})
    const { target, load } = loadTarget()
    expect(registerServiceWorker({ serviceWorker: { register } }, true, target)).toBe(true)
    expect(register).not.toHaveBeenCalled()
    load()
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' })
  })

  it('does nothing in development or where service workers are unavailable (plain-http LAN addresses)', () => {
    const register = vi.fn()
    const { target, load } = loadTarget()
    expect(registerServiceWorker({ serviceWorker: { register } }, false, target)).toBe(false)
    expect(registerServiceWorker({}, true, target)).toBe(false)
    load()
    expect(register).not.toHaveBeenCalled()
  })

  it('ignores a failed registration; the app still runs online', async () => {
    const register = vi.fn().mockRejectedValue(new Error('blocked'))
    const { target, load } = loadTarget()
    registerServiceWorker({ serviceWorker: { register } }, true, target)
    expect(() => load()).not.toThrow()
    await Promise.resolve()
  })
})

describe('persistent storage', () => {
  it('asks the browser to keep storage, unless it already does', async () => {
    const persist = vi.fn().mockResolvedValue(true)
    await expect(requestPersistentStorage({ storage: { persisted: async () => false, persist } })).resolves.toBe(true)
    expect(persist).toHaveBeenCalledTimes(1)
    const again = vi.fn()
    await expect(requestPersistentStorage({ storage: { persisted: async () => true, persist: again } })).resolves.toBe(true)
    expect(again).not.toHaveBeenCalled()
  })

  it('reports false when the browser refuses, fails, or has no storage API', async () => {
    await expect(requestPersistentStorage({ storage: { persisted: async () => false, persist: async () => false } })).resolves.toBe(false)
    await expect(requestPersistentStorage({ storage: { persist: async () => { throw new Error('nope') } } })).resolves.toBe(false)
    await expect(requestPersistentStorage({})).resolves.toBe(false)
  })
})
