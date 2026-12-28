import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import {
  COOKIE_NAME,
  MAX_TOKEN_LENGTH,
  TOKEN_RECORD_KEY,
  bearerToken,
  clearedSessionCookie,
  createAuthenticator,
  decodeCookie,
  deriveCookieSecret,
  getHeader,
  goSessionCookie,
  issueSessionCookie,
  normalizeToken,
  readCookie,
  requestAudience,
  secretsEqual,
  sessionCookie,
  signCookie,
  stateFromRecord,
  tokenRecord,
  verifySessionCookie,
} from '../lib/core.js'

const TOKEN = 'test-token-0123456789abcdef'
const NOW = 1_700_000_000_000
const HOST = '192.168.1.20:3080'

function state(token = TOKEN) {
  return stateFromRecord(tokenRecord(token))
}

test('token record is a durable grant and round-trips through stateFromRecord', () => {
  const record = tokenRecord(TOKEN)
  assert.deepEqual(record, { kind: 'grant', payload: { version: 1, token: TOKEN } })
  assert.equal(TOKEN_RECORD_KEY, 'auth-key/token')

  const active = stateFromRecord(record)
  assert.equal(active.token, TOKEN)
  assert.equal(active.secret.byteLength, 32)
  assert.deepEqual(stateFromRecord(undefined), undefined)

  assert.throws(() => stateFromRecord({ kind: 'api-key', key: TOKEN }), /record is invalid/u)
  assert.throws(() => stateFromRecord({ kind: 'grant', payload: { version: 2, token: TOKEN } }), /record is invalid/u)
  assert.throws(() => stateFromRecord({ kind: 'grant', payload: { version: 1 } }), /record is invalid/u)
  assert.throws(() => stateFromRecord({ kind: 'grant', payload: { version: 1, token: 'has space' } }), /blank or contains/u)
  assert.throws(() => stateFromRecord({ kind: 'grant', payload: { version: 1, token: '' } }), /blank or contains/u)
})

test('normalizeToken trims and rejects whitespace, control characters, empties and overlong values', () => {
  assert.equal(normalizeToken('  abc-DEF_123  '), 'abc-DEF_123')
  assert.equal(normalizeToken('x'.repeat(MAX_TOKEN_LENGTH)), 'x'.repeat(MAX_TOKEN_LENGTH))
  assert.equal(normalizeToken('x'.repeat(MAX_TOKEN_LENGTH + 1)), undefined)
  for (const invalid of ['', '   ', 'a b', 'a\tb', 'a\nb', 'a\u0000b', 'a\u007fb', undefined, null, 42, {}]) {
    assert.equal(normalizeToken(invalid), undefined, String(invalid))
  }
})

test('header, bearer, audience and constant-time comparison helpers', () => {
  assert.equal(getHeader(new Headers({ Authorization: 'Bearer abc' }), 'authorization'), 'Bearer abc')
  assert.equal(getHeader({ Authorization: 'Bearer def' }, 'authorization'), 'Bearer def')
  assert.equal(getHeader({ authorization: ['Bearer one', 'Bearer two'] }, 'authorization'), 'Bearer one')
  assert.equal(getHeader(undefined, 'host'), undefined)

  assert.equal(bearerToken({ headers: { authorization: 'Bearer secret' } }), 'secret')
  assert.equal(bearerToken({ headers: { authorization: 'bearer   secret  ' } }), 'secret')
  assert.equal(bearerToken({ headers: { authorization: 'Basic secret' } }), undefined)
  assert.equal(bearerToken({ headers: {} }), undefined)
  assert.equal(bearerToken({}), undefined)

  assert.equal(requestAudience({ host: '192.168.1.20:3080' }), '192.168.1.20:3080')
  assert.equal(requestAudience({ host: '192.168.1.20:3080' }, true), 'https://192.168.1.20:3080')
  assert.equal(requestAudience({ host: '[::1]:3080' }), '[::1]:3080')
  assert.equal(requestAudience({ host: '[::1]:3080' }, true), 'https://[::1]:3080')
  assert.equal(requestAudience({}), undefined)
  assert.equal(requestAudience({ host: 'bad host' }), undefined)
  assert.equal(requestAudience({ host: 'user@host' }), undefined)

  assert.equal(secretsEqual('same', 'same'), true)
  assert.equal(secretsEqual('same', 'different'), false)
  assert.equal(secretsEqual('', ''), true)
  assert.equal(secretsEqual(undefined, 'x'), false)
  assert.equal(secretsEqual('x', undefined), false)
})

test('session Cookie round-trips and rejects tampering, wrong audience and wrong token', () => {
  const active = state()
  const value = issueSessionCookie(active, HOST, NOW)
  assert.match(value, /^v2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u)

  assert.deepEqual(verifySessionCookie(value, {
    secret: active.secret,
    authority: HOST,
    now: NOW,
  }), { version: 2, authority: HOST, issuedAt: NOW })

  const verify = (overrides = {}) => verifySessionCookie(value, {
    secret: active.secret,
    authority: HOST,
    now: NOW,
    ...overrides,
  })
  assert.equal(verify({ authority: '192.168.1.20:9999' }), undefined)
  assert.equal(verify({ secret: deriveCookieSecret(`${TOKEN}-other`) }), undefined)
  assert.equal(verify({ now: NOW - 1 }), undefined)
  assert.deepEqual(verify({ now: NOW + 100 * 365 * 24 * 60 * 60 * 1000 }), {
    version: 2, authority: HOST, issuedAt: NOW,
  })

  const [version, body, signature] = value.split('.')
  const replacement = signature.endsWith('A') ? 'B' : 'A'
  assert.equal(decodeCookie(`${version}.${body}.${signature.slice(0, -1)}${replacement}`, active.secret), undefined)
  assert.equal(decodeCookie(`${version}.${body}.`, active.secret), undefined)
  assert.equal(decodeCookie(`v1.${body}.${signature}`, active.secret), undefined)
  assert.equal(decodeCookie(`${version}.${body}.${signature}.extra`, active.secret), undefined)
  assert.equal(decodeCookie('nonsense', active.secret), undefined)
  assert.equal(decodeCookie(signCookie({ version: 2, authority: HOST }, active.secret), active.secret), undefined)

  // A Cookie signed by an older design (v1 with an expiry) is not accepted.
  const bodyV1 = Buffer.from(JSON.stringify({
    version: 1, authority: HOST, issuedAt: NOW, expiresAt: NOW + 24 * 60 * 60 * 1000,
  })).toString('base64url')
  const signatureV1 = createHmac('sha256', active.secret).update(bodyV1).digest('base64url')
  assert.equal(decodeCookie(`v1.${bodyV1}.${signatureV1}`, active.secret), undefined)
})

test('Go Cookie is audience-bound, survives reactivation and expires after exactly 30 days', () => {
  const host = '127.0.0.1:3080'
  const cookie = goSessionCookie(state(), host, false, NOW).split(';')[0]
  const req = { headers: { host, cookie }, socket: { remoteAddress: '127.0.0.1', localPort: 3080 } }
  const authenticate = time => createAuthenticator({
    getState: () => state(), peer: 'owner', secure: () => false, now: () => time,
  }).authenticate(req)
  const expires = NOW + 30 * 24 * 3600 * 1000
  assert.equal(authenticate(NOW - 1), undefined)
  assert.equal(authenticate(NOW), 'owner')
  assert.equal(authenticate(expires - 1), 'owner')
  assert.equal(authenticate(expires), undefined)
  req.socket.localPort = 3081
  req.headers.host = '127.0.0.1:3081'
  assert.equal(authenticate(NOW), undefined)
})

test('session Cookie attributes and deletion header', () => {
  const plain = sessionCookie('v2.a.b', false)
  assert.equal(plain, 'dsh-key=v2.a.b; Path=/; HttpOnly; SameSite=Strict')
  const tls = sessionCookie('v2.a.b', true)
  assert.equal(tls, 'dsh-key=v2.a.b; Path=/; HttpOnly; SameSite=Strict; Secure')
  assert.equal(sessionCookie('v2.a.b', false).includes('Max-Age'), false)
  assert.equal(sessionCookie('v2.a.b', false).includes('Expires'), false)

  const cleared = clearedSessionCookie(false)
  assert.match(cleared, /^dsh-key=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=\/; HttpOnly; SameSite=Strict$/u)
  assert.match(clearedSessionCookie(true), /; Secure$/u)
  assert.equal(COOKIE_NAME.startsWith('dsh-auth-'), false)
})

test('readCookie takes the first matching pair', () => {
  assert.equal(readCookie('a=1; dsh-key=first; dsh-key=second'), 'first')
  assert.equal(readCookie('other=value'), undefined)
  assert.equal(readCookie(undefined), undefined)
})

function request({ host = HOST, cookie, authorization } = {}) {
  const headers = { host }
  if (cookie !== undefined) headers.cookie = cookie
  if (authorization !== undefined) headers.authorization = authorization
  return { headers }
}

test('provider admits every request while no token is set', () => {
  const peer = { id: 'owner-peer' }
  const authenticator = createAuthenticator({ getState: () => undefined, peer, secure: () => false, now: () => NOW })
  assert.equal(authenticator.authenticate(request()), peer)
  assert.equal(authenticator.authenticate({ headers: {} }), peer)
})

test('provider requires a valid session Cookie or Bearer token once a token is set', () => {
  const peer = { id: 'owner-peer' }
  const active = state()
  const authenticator = createAuthenticator({ getState: () => active, peer, secure: () => false, now: () => NOW })
  const cookie = issueSessionCookie(active, HOST, NOW)

  assert.equal(authenticator.authenticate(request()), undefined)
  assert.equal(authenticator.authenticate(request({ cookie: `${COOKIE_NAME}=${cookie}` })), peer)
  assert.equal(authenticator.authenticate(request({ cookie: `${COOKIE_NAME}=bogus` })), undefined)
  assert.equal(authenticator.authenticate(request({ authorization: `Bearer ${TOKEN}` })), peer)
  assert.equal(authenticator.authenticate(request({ authorization: `Bearer wrong` })), undefined)
  assert.equal(authenticator.authenticate(request({ host: '192.168.1.20:9999', cookie: `${COOKIE_NAME}=${cookie}` })), undefined)

  // Rotating the token changes the signing secret, so old Cookies and Bearer values stop working.
  const rotated = state(`${TOKEN}-new`)
  const rotatedAuthenticator = createAuthenticator({ getState: () => rotated, peer, secure: () => false, now: () => NOW })
  assert.equal(rotatedAuthenticator.authenticate(request({ cookie: `${COOKIE_NAME}=${cookie}` })), undefined)
  assert.equal(rotatedAuthenticator.authenticate(request({ authorization: `Bearer ${TOKEN}` })), undefined)
  assert.equal(rotatedAuthenticator.authenticate(request({ authorization: `Bearer ${TOKEN}-new` })), peer)
})

test('provider binds Cookie audience to the listener protocol', () => {
  const peer = { id: 'owner-peer' }
  const active = state()
  const secure = createAuthenticator({ getState: () => active, peer, secure: () => true, now: () => NOW })
  const tlsCookie = issueSessionCookie(active, `https://${HOST}`, NOW)
  const plainCookie = issueSessionCookie(active, HOST, NOW)
  assert.equal(secure.authenticate(request({ cookie: `${COOKIE_NAME}=${tlsCookie}` })), peer)
  assert.equal(secure.authenticate(request({ cookie: `${COOKIE_NAME}=${plainCookie}` })), undefined)
})
