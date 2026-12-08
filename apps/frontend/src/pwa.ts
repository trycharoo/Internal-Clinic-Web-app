// Installable, offline-capable app shell (public/sw.js and public/manifest.webmanifest).

type ServiceWorkerHost = { serviceWorker?: { register: (url: string, options?: RegistrationOptions) => Promise<unknown> } }
type StorageHost = { storage?: { persisted?: () => Promise<boolean>; persist?: () => Promise<boolean> } }

// Registers the service worker that keeps the app on the device. Production builds only: in development Vite serves
// changing modules that must not be cached. Browsers allow service workers only on HTTPS and on localhost.
export function registerServiceWorker(nav: ServiceWorkerHost = navigator, production = import.meta.env.PROD, target: Pick<Window, 'addEventListener'> = window): boolean {
  if (!production || !nav.serviceWorker) return false
  const worker = nav.serviceWorker
  target.addEventListener('load', () => { worker.register('/sw.js', { scope: '/' }).catch(() => undefined) })
  return true
}

// Asks the browser to keep this site's storage (the charts waiting to sync) instead of clearing it when space runs low.
// Browsers may say no; installed apps are more likely to be granted it. Resolves to whether storage is persistent.
export async function requestPersistentStorage(nav: StorageHost = navigator): Promise<boolean> {
  const storage = nav.storage
  if (!storage?.persist) return false
  try {
    if (await storage.persisted?.()) return true
    return await storage.persist()
  } catch {
    return false
  }
}
