import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { afterEach, describe, it } from 'node:test'
import { promisify } from 'node:util'
import { createApiServer } from './server.mjs'

let server

async function start(options) {
  server = createApiServer(options)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${server.address().port}`
}

afterEach(async () => {
  if (server?.listening) await new Promise((resolve) => server.close(resolve))
})

describe('document parser proxy', () => {
  it('returns configuration error without forwarding uploads', async () => {
    let called = false
    const base = await start({ parserUrl: '', parserApiKey: '', fetchImpl: () => { called = true } })
    const response = await fetch(`${base}/api/documents/parse`, { method: 'POST', body: new FormData() })
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { detail: 'Document parsing is not configured' })
    assert.equal(called, false)
  })

  it('forwards multipart data and the secret header, preserving the parser response', async () => {
    let forwarded
    const fetchImpl = async (url, init) => {
      forwarded = { url, init }
      return new Response(JSON.stringify({ filename: 'scan.pdf', text: 'review me' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const base = await start({ parserUrl: 'https://parser.example/', parserApiKey: 'private-key', fetchImpl })
    const form = new FormData()
    form.append('file', new Blob(['pdf bytes']), 'scan.pdf')
    const response = await fetch(`${base}/api/documents/parse`, { method: 'POST', body: form })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { filename: 'scan.pdf', text: 'review me' })
    assert.equal(forwarded.url, 'https://parser.example/parse')
    assert.equal(forwarded.init.headers['x-api-key'], 'private-key')
    assert.match(forwarded.init.headers['content-type'], /^multipart\/form-data; boundary=/)
  })

  it('returns a bounded error when the parser cannot be reached', async () => {
    const logged = []
    const failure = new TypeError('private upstream details', { cause: Object.assign(new Error('private cause'), { code: 'ECONNRESET' }) })
    const base = await start({
      parserUrl: 'https://parser.example',
      parserApiKey: 'secret',
      fetchImpl: async () => { throw failure },
      logger: { error: (...args) => logged.push(args) },
    })
    const form = new FormData()
    form.append('file', new Blob(['data']), 'scan.png')
    const response = await fetch(`${base}/api/documents/parse`, { method: 'POST', body: form })
    assert.equal(response.status, 502)
    assert.deepEqual(await response.json(), { detail: 'Document parser is unavailable' })
    assert.deepEqual(logged, [['Document parser upstream request failed', { errorName: 'TypeError', errorCode: 'ECONNRESET' }]])
    assert.doesNotMatch(JSON.stringify(logged), /private|parser\.example|secret|scan\.png/)
  })

  it('returns 413 for an oversized request without resetting the client connection', async () => {
    const base = await start({ parserUrl: 'https://parser.example', parserApiKey: 'secret' })
    const response = await fetch(`${base}/api/documents/parse`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.alloc(27 * 1024 * 1024),
    })
    assert.equal(response.status, 413)
    assert.deepEqual(await response.json(), { detail: 'Upload exceeds proxy limit' })
  })

  it('keeps the server alive after a caller cancels an upload', async () => {
    const serverModule = new URL('./server.mjs', import.meta.url).href
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict'
      import { createConnection } from 'node:net'
      import { createApiServer } from ${JSON.stringify(serverModule)}

      const server = createApiServer({
        parserUrl: 'https://parser.example', parserApiKey: 'synthetic',
        fetchImpl: () => assert.fail('An incomplete upload must not be forwarded'),
      })
      let uploadRequest
      const received = new Promise((resolve) => server.once('request', (request) => {
        uploadRequest = request
        request.once('data', resolve)
      }))
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
      const socket = createConnection(server.address().port, '127.0.0.1')
      socket.write('POST /api/documents/parse HTTP/1.1\\r\\nHost: localhost\\r\\nContent-Length: 100000\\r\\nContent-Type: application/octet-stream\\r\\n\\r\\npartial')
      await received
      const aborted = new Promise((resolve) => uploadRequest.once('aborted', resolve))
      socket.destroy()
      await aborted
      // Cross an event-loop turn so an unhandled body-read rejection would
      // terminate this isolated process before its health check.
      await new Promise((resolve) => setImmediate(resolve))
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/health')
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), { status: 'ok', service: 'clinic-api' })
      await new Promise((resolve) => server.close(resolve))
      console.log('Health remains available after cancelled upload')
    `], { timeout: 10_000 })
    assert.match(stdout, /Health remains available after cancelled upload/)
  })

  it('returns 404 for unknown routes and unsupported methods without calling upstream', async () => {
    let called = false
    const base = await start({ parserUrl: 'https://parser.example', parserApiKey: 'secret', fetchImpl: () => { called = true } })
    for (const [method, path] of [['GET', '/api/documents/parse'], ['POST', '/api/unknown']]) {
      const response = await fetch(`${base}${path}`, { method })
      assert.equal(response.status, 404)
      assert.deepEqual(await response.json(), { detail: 'Not found' })
    }
    assert.equal(called, false)
  })

  // A fake clock: each sleep moves time forward instead of waiting.
  function fakeTime() {
    let now = 0
    const sleeps = []
    return { clock: () => now, sleep: async (ms) => { sleeps.push(ms); now += ms }, sleeps }
  }

  function scripted(...responses) {
    const bodies = []
    const fetchImpl = async (_url, init) => {
      bodies.push(Buffer.from(init.body).toString())
      const next = responses.shift()
      if (!next) assert.fail('Unexpected extra parser call')
      return next()
    }
    return { fetchImpl, bodies }
  }

  const waking = (retryAfter) => () => new Response('Sandbox is waking up', { status: 503, headers: retryAfter ? { 'retry-after': retryAfter } : {} })
  const parsed = () => new Response(JSON.stringify({ filename: 'scan.pdf', text: 'review me' }), { status: 200, headers: { 'content-type': 'application/json' } })

  async function upload(base) {
    return fetch(`${base}/api/documents/parse`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: 'synthetic pdf bytes' })
  }

  it('waits while a paused parser host wakes and returns the parse result', async () => {
    const time = fakeTime()
    const { fetchImpl, bodies } = scripted(waking('1'), () => new Response('Bad gateway', { status: 502 }), waking(), parsed)
    const base = await start({ parserUrl: 'https://parser.example', parserApiKey: 'secret', fetchImpl, ...time })
    const response = await upload(base)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { filename: 'scan.pdf', text: 'review me' })
    // Retry-After is honoured; without one the proxy waits two seconds.
    assert.deepEqual(time.sleeps, [1000, 2000, 2000])
    assert.deepEqual(bodies, Array(4).fill('synthetic pdf bytes'))
  })

  it('caps a long Retry-After so a waking host is checked again within five seconds', async () => {
    const time = fakeTime()
    const { fetchImpl } = scripted(waking('120'), parsed)
    const base = await start({ parserUrl: 'https://parser.example', parserApiKey: 'secret', fetchImpl, ...time })
    assert.equal((await upload(base)).status, 200)
    assert.deepEqual(time.sleeps, [5000])
  })

  it('gives up with a friendly message when the host stays unavailable past the wait limit', async () => {
    const time = fakeTime()
    const logged = []
    let calls = 0
    const fetchImpl = async () => { calls += 1; return new Response('<html>Sandbox offline</html>', { status: 503 }) }
    const base = await start({
      parserUrl: 'https://parser.example', parserApiKey: 'secret', fetchImpl, ...time, wakeWaitMs: 10_000,
      logger: { error: (...args) => logged.push(args) },
    })
    const response = await upload(base)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { detail: 'The document reader is not available right now. Please try again in a moment.' })
    // 2s apart within 10s: the first call plus five retries, and never a wait past the limit.
    assert.equal(calls, 6)
    assert.equal(time.clock(), 10_000)
    assert.deepEqual(logged, [['Document parser did not become available', { status: 503 }]])
  })

  it('reports a host cooldown with the wait time instead of retrying', async () => {
    for (const [headers, body, detail] of [
      [{ 'retry-after': '400' }, { error: { code: 'machine_cooldown' } }, 'The document reader is resting. Please try again in about 7 minutes.'],
      [{}, { error: { code: 'machine_cooldown', retryAfterSeconds: 60 } }, 'The document reader is resting. Please try again in about 1 minute.'],
      [{}, { error: { code: 'machine_cooldown' } }, 'The document reader is resting. Please try again in a few minutes.'],
    ]) {
      const time = fakeTime()
      const { fetchImpl } = scripted(() => new Response(JSON.stringify(body), { status: 409, headers }))
      const base = await start({ parserUrl: 'https://parser.example', parserApiKey: 'secret', fetchImpl, ...time, logger: { error() {} } })
      const response = await upload(base)
      assert.equal(response.status, 503)
      assert.deepEqual(await response.json(), { detail })
      assert.deepEqual(time.sleeps, [])
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('does not retry parser answers such as an invalid API key or an unrelated conflict', async () => {
    for (const [status, detail] of [[401, 'Invalid or missing API key'], [409, 'Something else']]) {
      const time = fakeTime()
      const { fetchImpl } = scripted(() => new Response(JSON.stringify({ detail }), { status, headers: { 'content-type': 'application/json' } }))
      const base = await start({ parserUrl: 'https://parser.example', parserApiKey: 'secret', fetchImpl, ...time })
      const response = await upload(base)
      assert.equal(response.status, status)
      assert.deepEqual(await response.json(), { detail })
      assert.deepEqual(time.sleeps, [])
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('forwards upstream non-200 status codes and payloads verbatim', async () => {
    for (const [status, detail] of [[415, 'Unsupported file type'], [422, 'Unable to parse document']]) {
      const fetchImpl = async () => new Response(JSON.stringify({ detail }), {
        status,
        headers: { 'content-type': 'application/json' },
      })
      const base = await start({ parserUrl: 'https://parser.example', parserApiKey: 'secret', fetchImpl })
      const form = new FormData()
      form.append('file', new Blob(['data']), 'scan.bin')
      const response = await fetch(`${base}/api/documents/parse`, { method: 'POST', body: form })
      assert.equal(response.status, status)
      assert.deepEqual(await response.json(), { detail })
      await new Promise((resolve) => server.close(resolve))
    }
  })
})
