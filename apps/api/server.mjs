import { createServer } from 'node:http'
import { handleClinicRequest } from './lib/router.mjs'
import { createClinicService } from './lib/service.mjs'
import { assertTimeZone } from './lib/rules.mjs'

const port = Number(process.env.PORT || 3000)
const maxProxyBodyBytes = 26 * 1024 * 1024
// The parser can run on a host that pauses when idle (an instabox sandbox). While it resumes, the host answers 502/503/504;
// the doc-parser itself never does. Keep retrying for this long so the doctor sees a slow parse rather than an error.
const parserWakeWaitMs = 60_000
const wakingStatuses = new Set([502, 503, 504])
const defaultWakeRetryMs = 2_000
const maxWakeRetryMs = 5_000

function wakeRetryDelayMs(retryAfter) {
  const seconds = Number(retryAfter)
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, maxWakeRetryMs) : defaultWakeRetryMs
}

// A free instabox sandbox refuses every wake during a cooldown after its run-time limit: 409 machine_cooldown.
// Returns the minutes to wait (null when unknown), or undefined when the response is not a cooldown.
function cooldownMinutes(upstream, payload) {
  if (upstream.status !== 409 || !payload.includes('machine_cooldown')) return undefined
  let seconds = Number(upstream.headers.get('retry-after'))
  if (!(seconds > 0)) {
    try {
      const body = JSON.parse(payload)
      seconds = Number(body?.retryAfterSeconds ?? body?.error?.retryAfterSeconds)
    } catch { /* not JSON: the wait is unknown */ }
  }
  return seconds > 0 ? Math.ceil(seconds / 60) : null
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

// Builds the PostgreSQL pool from DATABASE_URL, or from the DATABASE_* variables Compose provides.
// Returns null when no database is configured, so the parser proxy and /health still work.
export async function createPoolFromEnv(env = process.env) {
  if (!env.DATABASE_URL && !env.DATABASE_HOST) return null
  const { default: pg } = await import('pg')
  const pool = new pg.Pool(env.DATABASE_URL
    ? { connectionString: env.DATABASE_URL, max: 10 }
    : {
      host: env.DATABASE_HOST, port: Number(env.DATABASE_PORT || 5432), database: env.DATABASE_NAME,
      user: env.DATABASE_USER, password: env.DATABASE_PASSWORD, max: 10,
    })
  pool.on('error', (error) => console.error('Idle PostgreSQL client error', { errorName: error.name }))
  return pool
}

export function createApiServer({
  parserUrl = process.env.DOC_PARSER_URL, parserApiKey = process.env.DOC_PARSER_API_KEY, fetchImpl = fetch, logger = console,
  pool = null, timeZone = process.env.CLINIC_TIMEZONE || 'Asia/Manila', publicAppUrl = process.env.PUBLIC_APP_URL || null, now,
  wakeWaitMs = parserWakeWaitMs, sleep = wait, clock = Date.now,
} = {}) {
  const clinic = pool ? createClinicService({ pool, timeZone: assertTimeZone(timeZone), publicAppUrl, now }) : null
  return createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/health') {
      return sendJson(response, 200, { status: 'ok', service: 'clinic-api' })
    }
    if (await handleClinicRequest({ request, response, clinic, logger })) return
    if (request.method !== 'POST' || request.url !== '/api/documents/parse') {
      return sendJson(response, 404, { detail: 'Not found' })
    }
    if (!parserUrl || !parserApiKey) {
      return sendJson(response, 503, { detail: 'Document parsing is not configured' })
    }

    const chunks = []
    let size = 0
    let tooLarge = false
    try {
      for await (const chunk of request) {
        size += chunk.length
        if (size > maxProxyBodyBytes) {
          tooLarge = true
          chunks.length = 0
          continue
        }
        if (!tooLarge) chunks.push(chunk)
      }
    } catch {
      if (!request.aborted && !response.destroyed) {
        sendJson(response, 400, { detail: 'Unable to read upload' })
      }
      return
    }
    if (tooLarge) return sendJson(response, 413, { detail: 'Upload exceeds proxy limit' })

    try {
      const body = Buffer.concat(chunks)
      const forward = () => fetchImpl(`${parserUrl.replace(/\/$/, '')}/parse`, {
        method: 'POST',
        headers: {
          'content-type': request.headers['content-type'] || 'application/octet-stream',
          'x-api-key': parserApiKey,
        },
        body,
        signal: AbortSignal.timeout(120_000),
      })
      const deadline = clock() + wakeWaitMs
      let upstream = await forward()
      let payload = await upstream.text()
      while (wakingStatuses.has(upstream.status)) {
        const delay = wakeRetryDelayMs(upstream.headers.get('retry-after'))
        if (clock() + delay > deadline || response.destroyed) break
        await sleep(delay)
        if (response.destroyed) return
        upstream = await forward()
        payload = await upstream.text()
      }
      if (wakingStatuses.has(upstream.status)) {
        logger.error('Document parser did not become available', { status: upstream.status })
        return sendJson(response, 503, { detail: 'The document reader is not available right now. Please try again in a moment.' })
      }
      const minutes = cooldownMinutes(upstream, payload)
      if (minutes !== undefined) {
        logger.error('Document parser host is in a cooldown', { minutes })
        const when = minutes ? `in about ${minutes} minute${minutes === 1 ? '' : 's'}` : 'in a few minutes'
        return sendJson(response, 503, { detail: `The document reader is resting. Please try again ${when}.` })
      }
      response.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      })
      response.end(payload)
    } catch (error) {
      const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : null
      const errorCode = error && typeof error === 'object' && 'code' in error
        ? error.code
        : cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined
      logger.error('Document parser upstream request failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
        ...(typeof errorCode === 'string' ? { errorCode } : {}),
      })
      sendJson(response, 502, { detail: 'Document parser is unavailable' })
    }
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const pool = await createPoolFromEnv()
  if (process.env.PUBLIC_APP_URL && !/^https?:\/\//.test(process.env.PUBLIC_APP_URL)) console.warn('PUBLIC_APP_URL must start with http:// or https://; checkInUrl will be null.')
  createApiServer({ pool }).listen(port, '0.0.0.0', () => console.log(`Clinic API listening on ${port}`))
}
