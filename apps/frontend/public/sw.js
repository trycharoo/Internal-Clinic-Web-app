// Northstar Clinic service worker: keeps the app itself (HTML, scripts, styles, icons) on the device so the workspace
// opens without internet. Clinic data is never cached here: /api requests always go to the network, and charts are kept
// and synced by the app (src/chartSync.ts). Plain script, no build step; registered only by production builds.
'use strict'

const SHELL_CACHE = 'northstar-shell-v1'
const SHELL_URL = '/index.html'
const STATIC_FILES = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/images/clinic-hero.jpg']

// The hashed build files an index.html refers to (/assets/index-abc123.js, .css, preloads).
function assetUrls(html) {
  const urls = new Set()
  for (const match of html.matchAll(/(?:src|href)="(\/assets\/[^"?#]+)"/g)) urls.add(match[1])
  return [...urls]
}

// Stores the given index.html and every build file it needs, then removes build files from older versions.
async function cacheShell(html) {
  const cache = await caches.open(SHELL_CACHE)
  const assets = assetUrls(html)
  await Promise.all(assets.map(async (url) => {
    if (await cache.match(url, { ignoreVary: true })) return
    const response = await fetch(url, { cache: 'no-cache' })
    if (response.ok) await cache.put(url, response)
  }))
  await cache.put(SHELL_URL, new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }))
  const keep = new Set(assets)
  for (const request of await cache.keys()) {
    const path = new URL(request.url).pathname
    if (path.startsWith('/assets/') && !keep.has(path)) await cache.delete(request)
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const response = await fetch(SHELL_URL, { cache: 'no-cache' })
    if (!response.ok) throw new Error('index.html could not be loaded')
    await cacheShell(await response.text())
    const cache = await caches.open(SHELL_CACHE)
    await Promise.all(STATIC_FILES.map((url) => cache.add(url).catch(() => undefined)))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('northstar-shell-') && key !== SHELL_CACHE) await caches.delete(key)
    await self.clients.claim()
  })())
})

// Page loads: the network first, so a new release is picked up at once; the saved copy when there is no connection.
async function navigate(request) {
  try {
    const response = await fetch(request)
    if (response.ok && (response.headers.get('content-type') || '').includes('text/html')) {
      const html = await response.clone().text()
      cacheShell(html).catch(() => undefined)
    }
    return response
  } catch (error) {
    const cached = await caches.match(SHELL_URL)
    if (cached) return cached
    throw error
  }
}

// Build files never change under the same name, so the saved copy is used whenever there is one.
// ignoreVary: a module script is requested with an Origin header the install-time copy was fetched without, and some
// servers answer with `Vary: Origin`; the file is the same either way.
async function cacheFirst(request) {
  const cached = await caches.match(request, { ignoreVary: true })
  if (cached) return cached
  const response = await fetch(request)
  if (response.ok) {
    const cache = await caches.open(SHELL_CACHE)
    await cache.put(request, response.clone())
  }
  return response
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  // Other sites and every clinic API call go straight to the network, never through a cache.
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/health') return
  if (request.mode === 'navigate') {
    event.respondWith(navigate(request))
    return
  }
  if (url.pathname.startsWith('/assets/') || STATIC_FILES.includes(url.pathname)) event.respondWith(cacheFirst(request))
})
