import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { TOKEN_RECORD_KEY, readCookie, tokenRecord } from '../lib/core.js'
import { apply, inject, name } from '../lib/index.js'

const HOST = '127.0.0.1:3080'
const STATE_PATH = '/__auth-key/state'
const TOKEN_PATH = '/__auth-key/token'
const LOGIN_PATH = '/__auth-key/login'

function createFakeCredentials(record) {
  const service = {
    record,
    failRead: false,
    failWrite: false,
    failDelete: false,
    async readRecord(key) {
      if (key !== TOKEN_RECORD_KEY) return undefined
      if (service.failRead) throw new Error('read failed')
      return service.record
    },
    async modifyRecord(key, mutate) {
      if (key !== TOKEN_RECORD_KEY) throw new Error(`unexpected key ${key}`)
      if (service.failWrite) throw new Error('write failed')
      const next = await mutate(service.record)
      if (next !== undefined) service.record = next
      return service.record
    },
    async deleteRecord(key) {
      if (key !== TOKEN_RECORD_KEY) throw new Error(`unexpected key ${key}`)
      if (service.failDelete) throw new Error('delete failed')
      service.record = undefined
    },
  }
  return service
}

function makeRequest({ method = 'GET', url = '/', headers = {}, host = HOST, body } = {}) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
  request.method = method
  request.url = url
  request.headers = { host, ...headers }
  request.socket = { remoteAddress: '10.0.0.5', destroyed: false }
  return request
}

function makeResponse() {
  return {
    destroyed: false,
    headersSent: false,
    status: undefined,
    headers: undefined,
    body: undefined,
    ended: false,
    writeHead(status, headers) {
      this.status = status
      this.headers = headers ?? {}
      this.headersSent = true
    },
    end(body) {
      this.body = body === undefined || body === null ? ''
        : Buffer.isBuffer(body) ? body.toString('utf8') : String(body)
      this.ended = true
    },
    destroy() {
      this.destroyed = true
    },
  }
}

async function createHarness({
  secure = false,
  record,
  credentials = createFakeCredentials(record),
  webServer = true,
} = {}) {
  const events = new Map()
  const listenersFor = event => events.get(event) ?? []
  const on = (event, listener) => {
    const list = events.get(event) ?? []
    list.push(listener)
    events.set(event, list)
    return () => {
      const at = list.indexOf(listener)
      if (at !== -1) list.splice(at, 1)
    }
  }
  const emit = async (event, ...args) => {
    for (const listener of [...(events.get(event) ?? [])]) await listener(...args)
  }
  const providers = []
  const peers = []
  const routes = []
  const disposers = []
  const logs = []
  const logger = {
    info: (...args) => logs.push(['info', ...args]),
    warn: (...args) => logs.push(['warn', ...args]),
    debug: () => {},
    error: (...args) => logs.push(['error', ...args]),
  }
  const server = webServer ? {
    protocol: secure ? 'https:' : 'http:',
    host: '127.0.0.1',
    register(route) {
      routes.push(route)
      return () => {
        const at = routes.indexOf(route)
        if (at !== -1) routes.splice(at, 1)
      }
    },
  } : undefined
  const webCtx = {
    webServer: server,
    on,
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  const connection = {
    authentication: {
      register(provider) {
        providers.push(provider)
        return () => {
          const at = providers.indexOf(provider)
          if (at !== -1) providers.splice(at, 1)
        }
      },
    },
    createPeer(options) {
      const peer = {
        id: `peer-${peers.length}`,
        principal: options.principal,
        signal: new AbortController().signal,
      }
      peers.push(peer)
      return peer
    },
  }
  const ctx = {
    connection,
    credentials,
    logger,
    get(service) {
      return service === 'webServer' ? server : undefined
    },
    on,
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(services, callback) {
      if (services.includes('webServer') && server !== undefined) callback(webCtx)
    },
  }
  await apply(ctx)
  return {
    ctx, webCtx, server, credentials, providers, peers, routes, logs,
    listenersFor, emit,
    provider: providers[0],
    dispose() {
      for (const dispose of disposers.splice(0).reverse()) dispose()
    },
  }
}

async function dispatch(harness, request) {
  const response = makeResponse()
  const pathname = new URL(request.url, 'http://dsh.invalid').pathname
  const handle = async () => {
    const route = harness.routes.find(candidate => candidate.kind === 'exact' && candidate.path === pathname)
    if (route !== undefined) {
      if (route.auth === 'required') {
        if (harness.provider === undefined || harness.provider.authenticate(request) === undefined) {
          response.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
          response.end('unauthorized')
          return
        }
      }
      await route.handler(request, response)
      return
    }
    if (harness.provider === undefined || harness.provider.authenticate(request) === undefined) {
      response.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('unauthorized')
      return
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end('APP_INDEX')
  }
  const listeners = [...(harness.listenersFor('webserver/request'))]
  let nextIndex = 0
  const next = async () => {
    const listener = listeners[nextIndex]
    nextIndex += 1
    if (listener !== undefined) await listener(request, response, next)
    else await handle()
  }
  await next()
  return response
}

function setCookieHeader(response) {
  const header = response.headers?.['set-cookie']
  assert.equal(typeof header, 'string')
  return header
}

function cookieValue(response) {
  return readCookie(setCookieHeader(response).split(';')[0])
}

function goRequest(url, headers = {}, remoteAddress = '127.0.0.1', localAddress = '127.0.0.1') {
  const req = makeRequest({ url, headers })
  Object.assign(req.socket, { localAddress, remoteAddress, localPort: 3080 })
  return req
}

test('DSH Go accepts a fixed token through loopback or a same-host TCP relay', async () => {
  const token = '手机+%&=?#12345678'
  const url = `/?token=${encodeURIComponent(token)}`
  for (const secure of [false, true]) {
    const harness = await createHarness({ secure, record: tokenRecord(token) })
    for (const address of ['127.0.0.1', '10.10.10.100']) {
      const response = await dispatch(harness, goRequest(url, {}, address, address))
      assert.equal(response.status, 303)
      assert.equal(response.headers.location, './')
      assert.equal(response.headers['referrer-policy'], 'no-referrer')
      assert.equal(response.headers['cache-control'], 'no-store')
      const header = setCookieHeader(response)
      assert.match(header, /^dsh-auth-key-go=v2\..+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Strict/u)
      assert.equal(header.endsWith('; Secure'), secure)
      const cookie = header.split(';')[0]
      const req = goRequest(STATE_PATH, { cookie: `dsh-key=stale; ${cookie}` }, address, address)
      assert.equal((await dispatch(harness, req)).status, 200)
      assert.equal((await dispatch(harness, goRequest('/', { cookie }))).body, 'APP_INDEX')
      assert.equal(harness.provider.authenticate(goRequest(STATE_PATH, { cookie }, '10.10.10.200', address)), undefined)
      assert.equal(harness.provider.authenticate(goRequest(STATE_PATH, { cookie: cookie.replace('dsh-auth-key-go=', 'dsh-key=') })), undefined)
      assert.equal(harness.provider.authenticate(goRequest(STATE_PATH, { cookie: `${cookie}x` })), undefined)
      assert.equal(harness.provider.authenticate(goRequest(STATE_PATH, { cookie, host: '127.0.0.1:8080' })), undefined)
      for (const secret of [token, encodeURIComponent(token)]) {
        assert.ok(!JSON.stringify([response.headers, response.body, harness.logs]).includes(secret))
      }
    }
  }
})

test('DSH Go refuses ambiguous, unset and incorrect credentials even with an existing login', async () => {
  const url = '/?token=fixed'
  const empty = await createHarness()
  assert.equal((await dispatch(empty, goRequest(url))).status, 401)
  const harness = await createHarness({ record: tokenRecord('fixed') })
  for (const target of ['/?token=', '/?token=wrong', '/?token=%20fixed', `${url}&token=fixed`, `${url}&x=1`]) {
    const response = await dispatch(harness, goRequest(target, { authorization: 'Bearer fixed' }))
    assert.equal(response.status, 401)
    assert.equal(response.headers['set-cookie'], undefined)
    assert.equal(response.body, '')
  }
  for (const method of ['HEAD', 'POST']) {
    const request = goRequest(url)
    request.method = method
    assert.equal((await dispatch(harness, request)).status, 401)
  }
  assert.equal((await dispatch(harness, goRequest(`${STATE_PATH}?token=fixed`))).status, 401)
  const index = await dispatch(harness, goRequest('/index.html?token=fixed'))
  assert.equal(index.status, 401)
  assert.equal(index.headers['set-cookie'], undefined)
  assert.equal(index.headers['referrer-policy'], 'no-referrer')
  assert.equal(index.body, '')
})

test('invalid request targets never put the query token in logs or a login form', async () => {
  const harness = await createHarness({ record: tokenRecord('fixed') })
  const response = makeResponse()
  await harness.emit('webserver/request', goRequest('http://[invalid/?token=private-query'), response, assert.fail)
  assert.equal(response.status, 400)
  assert.equal(response.body, '')
  assert.equal(response.headers['referrer-policy'], 'no-referrer')
  assert.equal(harness.logs.length, 1) // plugin activation only
})

test('DSH Go denies LAN callers, spoofed proxy headers, browser requests and missing socket facts', async () => {
  const harness = await createHarness({ record: tokenRecord('fixed') })
  const url = '/?token=fixed'
  const requests = [goRequest(url, {}, '10.10.10.201', '10.10.10.100'), makeRequest({ url }),
    goRequest(url, { host: '10.10.10.100:3080' }), goRequest(url, { host: '127.0.0.1:8080' }),
    goRequest(url, { origin: 'https://example.org' }), goRequest(url, { 'sec-fetch-site': 'cross-site' }),
    goRequest(url, { 'x-forwarded-for': '127.0.0.1' }), goRequest(url, { forwarded: 'for=127.0.0.1' })]
  for (const request of requests) {
    const response = await dispatch(harness, request)
    assert.equal(response.status, 403)
    assert.equal(response.headers['set-cookie'], undefined)
    assert.equal(response.headers['referrer-policy'], 'no-referrer')
  }
})

function json(response) {
  return JSON.parse(response.body)
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
}

test('plugin identity and initial state', async () => {
  assert.equal(name, 'auth-key')
  assert.deepEqual(inject, ['connection', 'connection.authentication', 'credentials'])

  const harness = await createHarness()
  assert.equal(harness.providers.length, 1)
  assert.equal(harness.peers.length, 1)
  assert.deepEqual(harness.peers[0].principal, { kind: 'owner' })
  assert.deepEqual(harness.routes.map(route => route.path).sort(), [LOGIN_PATH, STATE_PATH, TOKEN_PATH].sort())
  assert.match(harness.logs[0][1], /active \(no access token set\)/u)
})

test('no token: every request is admitted and the state reports unconfigured', async () => {
  const harness = await createHarness()
  const root = await dispatch(harness, makeRequest({ url: '/' }))
  assert.equal(root.status, 200)
  assert.equal(root.body, 'APP_INDEX')

  const index = await dispatch(harness, makeRequest({ url: '/index.html' }))
  assert.equal(index.status, 200)
  assert.equal(index.body, 'APP_INDEX')

  const state = await dispatch(harness, makeRequest({ url: STATE_PATH }))
  assert.equal(state.status, 200)
  assert.deepEqual(json(state), { configured: false })

  const api = await dispatch(harness, makeRequest({ url: '/api/example' }))
  assert.equal(api.status, 200)
})

test('the settings endpoint stores a token and signs the current browser in', async () => {
  const harness = await createHarness()
  const token = 'settings-token-1234567890'
  const setResponse = await dispatch(harness, makeRequest({
    method: 'POST',
    url: TOKEN_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: `  ${token}  ` }),
  }))
  assert.equal(setResponse.status, 200)
  assert.deepEqual(json(setResponse), { configured: true })
  assert.equal(setResponse.body.includes(token), false)
  assert.deepEqual(harness.credentials.record, tokenRecord(token))
  const cookie = cookieValue(setResponse)
  const setCookie = setCookieHeader(setResponse)
  assert.match(setCookie, /Path=\/; HttpOnly; SameSite=Strict$/u)
  assert.equal(setCookie.includes('Max-Age'), false)
  assert.equal(setCookie.includes('Expires'), false)

  // Protection now applies everywhere: no credentials, invalid credentials and protected endpoints.
  const rootWithout = await dispatch(harness, makeRequest({ url: '/' }))
  assert.equal(rootWithout.status, 200)
  assert.match(rootWithout.body, /<form method="post" action="__auth-key\/login"/u)
  assert.equal(rootWithout.body.includes('APP_INDEX'), false)
  assert.equal(harness.provider.authenticate(makeRequest({ url: '/' })), undefined)

  const rootWith = await dispatch(harness, makeRequest({ url: '/', headers: { cookie: `dsh-key=${cookie}` } }))
  assert.equal(rootWith.status, 200)
  assert.equal(rootWith.body, 'APP_INDEX')

  const stateWithout = await dispatch(harness, makeRequest({ url: STATE_PATH }))
  assert.equal(stateWithout.status, 401)
  const stateWith = await dispatch(harness, makeRequest({ url: STATE_PATH, headers: { cookie: `dsh-key=${cookie}` } }))
  assert.equal(stateWith.status, 200)
  assert.deepEqual(json(stateWith), { configured: true })

  const bearerRoot = await dispatch(harness, makeRequest({ url: '/', headers: { authorization: `Bearer ${token}` } }))
  assert.equal(bearerRoot.status, 200)
  assert.equal(bearerRoot.body, 'APP_INDEX')
  assert.equal(harness.provider.authenticate(makeRequest({
    url: '/', headers: { authorization: `Bearer ${token}` },
  })), harness.peers[0])
})

test('login page language follows Accept-Language and hides the token form until solved', async () => {
  const harness = await createHarness({ record: tokenRecord('login-token-123456') })
  const english = await dispatch(harness, makeRequest({ url: '/' }))
  assert.equal(english.status, 200)
  assert.match(english.body, /Enter access token/u)
  assert.match(english.body, /name="token"/u)
  assert.match(english.body, /action="__auth-key\/login"/u)
  assert.equal(english.headers['referrer-policy'], 'same-origin')
  assert.equal(english.body.includes('login-token-123456'), false)

  const chinese = await dispatch(harness, makeRequest({ url: '/', headers: { 'accept-language': 'zh-CN,zh;q=0.9' } }))
  assert.equal(chinese.status, 200)
  assert.match(chinese.body, /输入访问令牌/u)

  const index = await dispatch(harness, makeRequest({ url: '/index.html' }))
  assert.equal(index.status, 200)
  assert.match(index.body, /Enter access token/u)
})

test('login form requires the exact token and sets an HttpOnly session cookie', async () => {
  const token = 'form-login-token-123456'
  const harness = await createHarness({ record: tokenRecord(token) })

  const wrong = await dispatch(harness, makeRequest({
    method: 'POST',
    url: LOGIN_PATH,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'token=wrong-token',
  }))
  assert.equal(wrong.status, 401)
  assert.match(wrong.body, /Incorrect access token/u)
  assert.match(wrong.body, /action="login"/u)
  assert.equal(wrong.body.includes('/__auth-key/__auth-key'), false)
  assert.equal(wrong.body.includes('wrong-token'), false)
  assert.equal(wrong.headers['set-cookie'], undefined)

  const missing = await dispatch(harness, makeRequest({ method: 'POST', url: LOGIN_PATH, body: '' }))
  assert.equal(missing.status, 401)
  assert.equal(missing.headers['set-cookie'], undefined)

  const good = await dispatch(harness, makeRequest({
    method: 'POST',
    url: LOGIN_PATH,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `token=${encodeURIComponent(token)}`,
  }))
  assert.equal(good.status, 303)
  assert.equal(good.headers.location, '../')
  assert.equal(good.headers['cache-control'], 'no-store')
  const setCookie = setCookieHeader(good)
  assert.match(setCookie, /^dsh-key=v2\./u)
  assert.match(setCookie, /Path=\/; HttpOnly; SameSite=Strict$/u)
  assert.equal(setCookie.includes('Max-Age'), false)
  assert.equal(setCookie.includes('Expires'), false)
  const cookie = cookieValue(good)

  const root = await dispatch(harness, makeRequest({ url: '/', headers: { cookie: `dsh-key=${cookie}` } }))
  assert.equal(root.status, 200)
  assert.equal(root.body, 'APP_INDEX')

  const secureHarness = await createHarness({ secure: true, record: tokenRecord(token) })
  const secureGood = await dispatch(secureHarness, makeRequest({
    method: 'POST',
    url: LOGIN_PATH,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `token=${encodeURIComponent(token)}`,
  }))
  assert.match(setCookieHeader(secureGood), /; Secure$/u)
  assert.equal(secureGood.headers.location, '../')
})

test('superseded tokens reject old cookies while the setting endpoint signs in the new token', async () => {
  const firstToken = 'first-token-1234567890'
  const secondToken = 'second-token-1234567890'
  const harness = await createHarness({ record: tokenRecord(firstToken) })
  const login = await dispatch(harness, makeRequest({
    method: 'POST',
    url: LOGIN_PATH,
    body: `token=${encodeURIComponent(firstToken)}`,
  }))
  const oldCookie = cookieValue(login)
  assert.equal((await dispatch(harness, makeRequest({ url: '/', headers: { cookie: `dsh-key=${oldCookie}` } }))).status, 200)

  const update = await dispatch(harness, makeRequest({
    method: 'POST',
    url: TOKEN_PATH,
    headers: {
      'content-type': 'application/json',
      cookie: `dsh-key=${oldCookie}`,
    },
    body: JSON.stringify({ token: secondToken }),
  }))
  assert.equal(update.status, 200)
  assert.deepEqual(harness.credentials.record, tokenRecord(secondToken))
  const newCookie = cookieValue(update)
  assert.notEqual(newCookie, oldCookie)

  const oldRoot = await dispatch(harness, makeRequest({ url: '/', headers: { cookie: `dsh-key=${oldCookie}` } }))
  assert.equal(oldRoot.status, 200)
  assert.match(oldRoot.body, /Enter access token/u)
  const newRoot = await dispatch(harness, makeRequest({ url: '/', headers: { cookie: `dsh-key=${newCookie}` } }))
  assert.equal(newRoot.status, 200)
  assert.equal(newRoot.body, 'APP_INDEX')
  assert.equal(harness.provider.authenticate(makeRequest({
    url: '/', headers: { authorization: `Bearer ${firstToken}` },
  })), undefined)
  assert.equal(harness.provider.authenticate(makeRequest({
    url: '/', headers: { authorization: `Bearer ${secondToken}` },
  })), harness.peers[0])
})

test('clearing the token removes the record, deletes the cookie and reopens access', async () => {
  const token = 'clear-token-1234567890'
  const harness = await createHarness({ record: tokenRecord(token) })
  const login = await dispatch(harness, makeRequest({ method: 'POST', url: LOGIN_PATH, body: `token=${encodeURIComponent(token)}` }))
  const cookie = cookieValue(login)

  const withoutAuth = await dispatch(harness, makeRequest({ method: 'DELETE', url: TOKEN_PATH }))
  assert.equal(withoutAuth.status, 401)
  assert.equal(harness.credentials.record?.kind, 'grant')

  const cleared = await dispatch(harness, makeRequest({
    method: 'DELETE', url: TOKEN_PATH, headers: { cookie: `dsh-key=${cookie}` },
  }))
  assert.equal(cleared.status, 200)
  assert.deepEqual(json(cleared), { configured: false })
  assert.equal(harness.credentials.record, undefined)
  assert.match(setCookieHeader(cleared), /^dsh-key=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=\/; HttpOnly; SameSite=Strict$/u)

  const root = await dispatch(harness, makeRequest({ url: '/' }))
  assert.equal(root.status, 200)
  assert.equal(root.body, 'APP_INDEX')
  const state = await dispatch(harness, makeRequest({ url: STATE_PATH }))
  assert.deepEqual(json(state), { configured: false })
})

test('a stored token survives plugin reactivation and its session cookie still works', async () => {
  const token = 'persistent-token-1234567890'
  const credentials = createFakeCredentials(undefined)
  const first = await createHarness({ credentials })
  const setResponse = await dispatch(first, makeRequest({
    method: 'POST',
    url: TOKEN_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  }))
  const cookie = cookieValue(setResponse)
  first.dispose()

  const second = await createHarness({ credentials })
  assert.equal(credentials.record.payload.token, token)
  assert.equal(second.provider.authenticate(makeRequest({ url: '/' })), undefined)
  const root = await dispatch(second, makeRequest({ url: '/', headers: { cookie: `dsh-key=${cookie}` } }))
  assert.equal(root.status, 200)
  assert.equal(root.body, 'APP_INDEX')
})

test('invalid stored records block activation with an actionable error', async () => {
  await assert.rejects(
    createHarness({ record: { kind: 'grant', payload: { version: 1, token: 'has space' } } }),
    /stored access token/u,
  )
  await assert.rejects(
    createHarness({ record: { kind: 'api-key', key: 'x' } }),
    /stored access token record is invalid/u,
  )
})

test('credential store failures are reported without changing the active state', async () => {
  const harness = await createHarness()
  harness.credentials.failWrite = true
  const failed = await dispatch(harness, makeRequest({
    method: 'POST',
    url: TOKEN_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'cannot-save-123456' }),
  }))
  assert.equal(failed.status, 500)
  assert.deepEqual(json(failed), { error: 'storage-failed' })
  assert.equal(harness.credentials.record, undefined)
  assert.equal((await dispatch(harness, makeRequest({ url: '/' }))).body, 'APP_INDEX')

  harness.credentials.failWrite = false
  const set = await dispatch(harness, makeRequest({
    method: 'POST',
    url: TOKEN_PATH,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: 'can-save-123456' }),
  }))
  const cookie = cookieValue(set)
  harness.credentials.failDelete = true
  const failedDelete = await dispatch(harness, makeRequest({
    method: 'DELETE', url: TOKEN_PATH, headers: { cookie: `dsh-key=${cookie}` },
  }))
  assert.equal(failedDelete.status, 500)
  assert.deepEqual(json(failedDelete), { error: 'storage-failed' })
  assert.deepEqual(harness.credentials.record, tokenRecord('can-save-123456'))
})

test('invalid token payloads and unsupported methods are rejected', async () => {
  const harness = await createHarness()
  for (const token of ['', '   ', 'has space', 'has\nnewline', 'x'.repeat(1025), 42, null]) {
    const response = await dispatch(harness, makeRequest({
      method: 'POST',
      url: TOKEN_PATH,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }))
    assert.equal(response.status, 400, JSON.stringify(token))
    assert.deepEqual(json(response), { error: 'invalid-token' })
    assert.equal(harness.credentials.record, undefined)
  }
  const badJson = await dispatch(harness, makeRequest({ method: 'POST', url: TOKEN_PATH, body: '{bad' }))
  assert.equal(badJson.status, 400)
  assert.deepEqual(json(badJson), { error: 'invalid-request' })

  const wrongMethod = await dispatch(harness, makeRequest({ url: TOKEN_PATH }))
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.allow, 'POST, DELETE')
  const wrongStateMethod = await dispatch(harness, makeRequest({ method: 'POST', url: STATE_PATH }))
  assert.equal(wrongStateMethod.status, 405)
  assert.equal(wrongStateMethod.headers.allow, 'GET, HEAD')

  const getLogin = await dispatch(harness, makeRequest({ url: LOGIN_PATH }))
  assert.equal(getLogin.status, 303)
  assert.equal(getLogin.headers.location, '../')
})

test('external credential record updates are reloaded', async () => {
  const harness = await createHarness()
  harness.credentials.record = tokenRecord('external-token-123456')
  await harness.emit('credentials/record-updated', TOKEN_RECORD_KEY)
  await flush()
  assert.equal(harness.provider.authenticate(makeRequest({ url: '/' })), undefined)
  assert.equal(harness.provider.authenticate(makeRequest({
    url: '/', headers: { authorization: 'Bearer external-token-123456' },
  })), harness.peers[0])

  harness.credentials.record = undefined
  await harness.emit('credentials/record-updated', TOKEN_RECORD_KEY)
  await flush()
  assert.equal(harness.provider.authenticate(makeRequest({ url: '/' })), harness.peers[0])
})

test('the plugin contributes the plain web entry URL and avoids duplicates', async () => {
  const harness = await createHarness()
  const base = 'http://127.0.0.1:3080/'
  const entries = []
  await harness.emit('webserver/entry-url', base, entries)
  assert.deepEqual(entries, [{ label: 'dsh web', url: base, open: true }])

  const existing = [{ label: 'dsh web', url: 'http://127.0.0.1:3080/?token=abc', open: true }]
  await harness.emit('webserver/entry-url', base, existing)
  assert.equal(existing.length, 1)
})

test('the provider still works without a web server', async () => {
  const harness = await createHarness({ webServer: false })
  assert.equal(harness.routes.length, 0)
  assert.equal(harness.provider.authenticate(makeRequest({ url: '/' })), harness.peers[0])

  const locked = await createHarness({ webServer: false, record: tokenRecord('no-web-token') })
  assert.equal(locked.provider.authenticate(makeRequest({ url: '/' })), undefined)
  assert.equal(locked.provider.authenticate(makeRequest({
    url: '/', headers: { authorization: 'Bearer no-web-token' },
  })), locked.peers[0])
})
