import { ApiError, MAX_CHART_BYTES } from './rules.mjs'

const MAX_JSON_BYTES = 64 * 1024

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

async function readJson(request, maxBytes = MAX_JSON_BYTES) {
  const chunks = []
  let size = 0
  let tooLarge = false
  for await (const chunk of request) {
    size += chunk.length
    if (size > maxBytes) tooLarge = true
    else chunks.push(chunk)
  }
  if (tooLarge) throw new ApiError(413, 'payload_too_large', 'The request body is too large.')
  if (size === 0) return undefined
  const type = String(request.headers['content-type'] || '')
  if (!type.toLowerCase().startsWith('application/json')) throw new ApiError(415, 'unsupported_media_type', 'Send application/json.')
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ApiError(400, 'invalid_json', 'The request body is not valid JSON.')
  }
}

// Routes: [method, pattern, handler, options]. `:name` segments become params. Handlers return [status, body].
// options.maxBodyBytes raises the 64 KiB body limit for a route that carries whole charts.
function routes(clinic) {
  return [
    ['GET', '/api/booking-days', () => clinic.listBookingDays().then((body) => [200, body])],
    ['PUT', '/api/booking-days', ({ body }) => clinic.replaceBookingDays(body).then((result) => [200, result])],
    ['GET', '/api/appointments', ({ query }) => clinic.listAppointments(query).then((body) => [200, body])],
    ['GET', '/api/availability', ({ query }) => clinic.listAvailability(query).then((body) => [200, body])],
    ['POST', '/api/appointments/mine', ({ body }) => clinic.findOwnAppointments(body).then((body) => [200, body])],
    ['POST', '/api/appointments', ({ body }) => clinic.createAppointment(body).then((appointment) => [201, { appointment }])],
    ['PATCH', '/api/appointments/:id', ({ params, body }) => clinic.patchAppointment(params.id, body).then((appointment) => [200, { appointment }])],
    ['GET', '/api/intake/today', () => clinic.getTodaySession().then((body) => [200, body])],
    ['POST', '/api/intake/today', ({ body }) => clinic.applyIntakeAction(body).then((result) => [200, result])],
    ['GET', '/api/intake/:token', ({ params }) => clinic.getPublicIntake(params.token).then((body) => [200, body])],
    ['POST', '/api/intake/:token/check-in', ({ params, body }) => clinic.checkIn(params.token, body).then(({ created, body: result }) => [created ? 201 : 200, result])],
    ['GET', '/api/queue/today', () => clinic.listTodayQueue().then((body) => [200, body])],
    ['GET', '/api/queue/today/summary', () => clinic.todayQueueSummary().then((body) => [200, body])],
    ['POST', '/api/queue/today',({ body }) => clinic.addManualEntry(body).then((entry) => [201, { entry }])],
    ['PATCH', '/api/queue/:id', ({ params, body }) => clinic.patchQueueEntry(params.id, body).then((entry) => [200, { entry }])],
    ['GET', '/api/charts', ({ query }) => clinic.listCharts(query).then((body) => [200, body])],
    ['PUT', '/api/charts/:id', ({ params, body }) => clinic.pushChart(params.id, body).then((result) => [200, result]), { maxBodyBytes: MAX_CHART_BYTES }],
  ]
}

// Without a configured database every clinic route answers 503, while the parser proxy and /health keep working.
const unavailableService = new Proxy({}, {
  get: () => async () => { throw new ApiError(503, 'database_not_configured', 'The clinic database is not configured.') },
})

function match(pattern, path) {
  const wanted = pattern.split('/')
  const actual = path.split('/')
  if (wanted.length !== actual.length) return null
  const params = {}
  for (let index = 0; index < wanted.length; index++) {
    if (wanted[index].startsWith(':')) {
      if (!actual[index]) return null
      params[wanted[index].slice(1)] = decodeURIComponent(actual[index])
    } else if (wanted[index] !== actual[index]) return null
  }
  return params
}

function isDatabaseDown(error) {
  return ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND'].includes(error?.code) || /^(08|57P|53)/.test(error?.code ?? '')
}

// Returns true when the request belongs to the clinic API (and a response was sent), false to fall through.
export async function handleClinicRequest({ request, response, clinic, logger }) {
  let url
  try { url = new URL(request.url, 'http://clinic.local') } catch { return false }
  if (!url.pathname.startsWith('/api/') || url.pathname === '/api/documents/parse') return false
  // Static segments win over :params, so /api/intake/today is never read as a token.
  const candidates = []
  for (const [method, pattern, handler, options = {}] of routes(clinic ?? unavailableService)) {
    const params = (() => { try { return match(pattern, url.pathname) } catch { return null } })()
    if (params) candidates.push({ method, pattern, handler, params, options })
  }
  candidates.sort((a, b) => a.pattern.split(':').length - b.pattern.split(':').length)
  const route = candidates.find((candidate) => candidate.method === request.method)
  if (!route) {
    // Unknown paths fall through to the original 404 so existing behaviour is unchanged.
    if (!candidates.length) return false
    response.setHeader('allow', [...new Set(candidates.map((candidate) => candidate.method))].join(', '))
    sendJson(response, 405, { code: 'method_not_allowed', detail: 'Method not allowed.' })
    return true
  }
  try {
    const body = request.method === 'POST' || request.method === 'PUT' || request.method === 'PATCH' ? await readJson(request, route.options.maxBodyBytes) : undefined
    const [status, payload] = await route.handler({ params: route.params, query: url.searchParams, body })
    sendJson(response, status, payload)
  } catch (error) {
    if (error instanceof ApiError) sendJson(response, error.status, { code: error.code, detail: error.message, ...error.extra })
    else if (isDatabaseDown(error)) {
      logger.error('Clinic database unavailable', { errorName: error.name, errorCode: error.code })
      sendJson(response, 503, { code: 'database_unavailable', detail: 'The clinic database is unavailable.' })
    } else {
      logger.error('Unhandled clinic API error', { errorName: error?.name, errorCode: error?.code })
      sendJson(response, 500, { code: 'internal_error', detail: 'Something went wrong.' })
    }
  }
  return true
}
