/** Pure helpers for dsh-auth-key: token storage format, session Cookies and request credentials. */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

/** Browser session cookie carrying a signed fixed-token login. Must not start with `dsh-auth-`. */
export const COOKIE_NAME = 'dsh-key'

// DSH Go selects the first dsh-auth-* cookie. Never accept arbitrary names
// with this prefix, including credentials minted by the stock provider.
export const GO_COOKIE_NAME = 'dsh-auth-key-go'
const GO_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

/** Credential record address owned by this plugin: `<scope>/<id>`. */
export const TOKEN_RECORD_KEY = 'auth-key/token'

/** Maximum accepted token length in Unicode code points. */
export const MAX_TOKEN_LENGTH = 1024

const COOKIE_VERSION = 2
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/u
const CONTROL_OR_SPACE = /[\s\u0000-\u001f\u007f]/u

function encodeBase64Url(value) {
  return Buffer.from(value).toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

function decodeBase64Url(value) {
  if (!BASE64URL_PATTERN.test(value) || value.length % 4 === 1) return undefined
  const padding = '='.repeat((4 - value.length % 4) % 4)
  const decoded = Buffer.from(value.replaceAll('-', '+').replaceAll('_', '/') + padding, 'base64')
  return encodeBase64Url(decoded) === value ? decoded : undefined
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Normalize one operator-supplied access token. Tokens are trimmed once and may not
 * contain whitespace or control characters, so a token stays usable in a form field,
 * an HTTP header and a settings input.
 * @param raw - candidate token text.
 * @returns the canonical token, or undefined when the value is unusable.
 */
export function normalizeToken(raw) {
  if (typeof raw !== 'string') return undefined
  const token = raw.trim()
  if (token.length === 0 || Array.from(token).length > MAX_TOKEN_LENGTH) return undefined
  if (CONTROL_OR_SPACE.test(token)) return undefined
  return token
}

/**
 * Build the durable credential record for one token.
 * @param token - normalized token.
 * @returns a grant record holding the token.
 */
export function tokenRecord(token) {
  return { kind: 'grant', payload: { version: 1, token } }
}

/**
 * Derive the Cookie signing secret from the active token. Changing the token
 * changes the secret, so every existing Cookie stops verifying immediately.
 * @param token - normalized access token.
 * @returns 32-byte HMAC secret.
 */
export function deriveCookieSecret(token) {
  return createHash('sha256')
    .update('dsh-auth-key/session-cookie-signing/v2\0', 'utf8')
    .update(token, 'utf8')
    .digest()
}

/**
 * Decode the stored credential record into the active token state.
 * @param record - record returned by the credentials service, or undefined.
 * @returns active state, or undefined for an unset token.
 * @throws when a present record has an unsupported or invalid shape.
 */
export function stateFromRecord(record) {
  if (record === undefined) return undefined
  if (record.kind !== 'grant' || !isRecord(record.payload)
    || record.payload.version !== 1 || typeof record.payload.token !== 'string') {
    throw new Error('dsh-auth-key: the stored access token record is invalid; repair or remove the auth-key/token credential record')
  }
  const token = normalizeToken(record.payload.token)
  if (token === undefined) {
    throw new Error('dsh-auth-key: the stored access token is blank or contains whitespace or control characters')
  }
  return { token, secret: deriveCookieSecret(token) }
}

/**
 * Read one header from Fetch `Headers` or a node:http header object.
 * @param headers - request headers in either representation.
 * @param name - case-insensitive header name.
 * @returns the first string value, or undefined.
 */
export function getHeader(headers, name) {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  if (headers === null || typeof headers !== 'object') return undefined
  const lower = name.toLowerCase()
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== lower) continue
    const value = headers[key]
    if (typeof value === 'string') return value
    if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
  }
  return undefined
}

/**
 * Resolve the Cookie audience of one request: HTTP uses the Host authority,
 * HTTPS uses the full origin.
 * @param headers - request headers.
 * @param secure - whether the receiving listener speaks TLS.
 * @returns audience text, or undefined when Host is missing or malformed.
 */
export function requestAudience(headers, secure = false) {
  const host = getHeader(headers, 'host')
  if (!host || /[\s/\\?#@]/u.test(host)) return undefined
  try {
    const url = new URL(`${secure ? 'https:' : 'http:'}//${host}`)
    return secure ? url.origin : url.host
  } catch {
    return undefined
  }
}

/**
 * Compare two secrets without leaking their length through timing.
 * @param actual - caller-supplied secret.
 * @param expected - configured token or signing secret.
 * @returns whether they are equal.
 */
export function secretsEqual(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false
  const left = createHash('sha256').update(actual, 'utf8').digest()
  const right = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(left, right)
}

/**
 * Extract the token from `Authorization: Bearer <token>`.
 * @param request - request facts carrying headers.
 * @returns the presented token, or undefined.
 */
export function bearerToken(request) {
  const authorization = getHeader(request?.headers, 'authorization')
  if (typeof authorization !== 'string') return undefined
  const match = /^Bearer[ \t]+(.+)$/iu.exec(authorization)
  return match?.[1]?.trim()
}

/**
 * Read one Cookie value from a Cookie header; the first pair of that name wins.
 * @param headerValue - raw Cookie header.
 * @param name - exact cookie name.
 * @returns the value, or undefined when absent.
 */
export function readCookie(headerValue, name = COOKIE_NAME) {
  if (typeof headerValue !== 'string') return undefined
  for (const segment of headerValue.split(';')) {
    const at = segment.indexOf('=')
    if (at === -1) continue
    if (segment.slice(0, at).trim() === name) return segment.slice(at + 1).trim()
  }
  return undefined
}

/**
 * Sign one Cookie payload as `v2.<payload>.<hmac>`.
 * @param payload - Cookie claims.
 * @param secret - derived Cookie secret.
 * @returns Cookie value text.
 */
export function signCookie(payload, secret) {
  const body = encodeBase64Url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const signature = encodeBase64Url(createHmac('sha256', secret).update(body).digest())
  return `v${COOKIE_VERSION}.${body}.${signature}`
}

/**
 * Decode and verify one Cookie value's structure and signature.
 * @param value - Cookie value text.
 * @param secret - derived Cookie secret.
 * @returns verified claims, or undefined.
 */
export function decodeCookie(value, secret) {
  if (typeof value !== 'string') return undefined
  const parts = value.split('.')
  if (parts.length !== 3) return undefined
  const [version, body, encodedSignature] = parts
  if (version !== `v${COOKIE_VERSION}` || body === undefined || encodedSignature === undefined) return undefined
  const actualSignature = decodeBase64Url(encodedSignature)
  if (actualSignature === undefined) return undefined
  const expectedSignature = createHmac('sha256', secret).update(body).digest()
  if (actualSignature.byteLength !== expectedSignature.byteLength
    || !timingSafeEqual(actualSignature, expectedSignature)) return undefined
  let decoded
  try {
    const bodyBytes = decodeBase64Url(body)
    if (bodyBytes === undefined) return undefined
    decoded = JSON.parse(bodyBytes.toString('utf8'))
  } catch {
    return undefined
  }
  if (!isRecord(decoded)
    || decoded.version !== COOKIE_VERSION
    || typeof decoded.authority !== 'string' || decoded.authority.length === 0
    || typeof decoded.issuedAt !== 'number' || !Number.isSafeInteger(decoded.issuedAt)) return undefined
  return {
    version: COOKIE_VERSION,
    authority: decoded.authority,
    issuedAt: decoded.issuedAt,
  }
}

/**
 * Issue a login Cookie value for one audience. The Cookie carries no expiry:
 * the browser's session cookie lifetime decides when the token is asked again.
 * @param state - active token state with derived secret.
 * @param authority - request audience the Cookie is bound to.
 * @param now - issuance time in Unix milliseconds.
 * @returns signed Cookie value.
 */
export function issueSessionCookie(state, authority, now = Date.now()) {
  return signCookie({
    version: COOKIE_VERSION,
    authority,
    issuedAt: now,
  }, state.secret)
}

/**
 * Serialize the session Cookie attributes. No Max-Age or Expires is written, so
 * the browser discards it when its session ends.
 * @param value - signed Cookie value.
 * @param secure - append `Secure` when the listener speaks TLS.
 * @returns Set-Cookie header text.
 */
export function sessionCookie(value, secure) {
  const attributes = `${COOKIE_NAME}=${value}; Path=/; HttpOnly; SameSite=Strict`
  return secure ? `${attributes}; Secure` : attributes
}

/** DSH Go's SSH forward preserves the remote loopback Host. A local TCP
 * relay (e.g. systemd-socket-proxyd) may dial the machine's own LAN IP.
 * Check the actual socket on login AND use; never trust a forwarded IP. */
export function isGoTransport(request) {
  const socket = request?.socket
  if (!socket?.remoteAddress || !socket.localPort || socket.destroyed) return false
  if (getHeader(request.headers, 'host') !== `127.0.0.1:${socket.localPort}`) return false
  if (['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-real-ip']
    .some(name => getHeader(request.headers, name) !== undefined)) return false
  const remote = socket.remoteAddress
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
    || remote === socket.localAddress
}

/** Separate the signed audiences so renaming a Go cookie cannot bypass its
 * transport restrictions or expiry by presenting it as a browser cookie. */
export function goSessionCookie(state, authority, secure, now = Date.now()) {
  const value = issueSessionCookie(state, `go:${authority}`, now)
  const attributes = `${GO_COOKIE_NAME}=${value}; Max-Age=${GO_MAX_AGE_SECONDS}; Path=/; HttpOnly; SameSite=Strict`
  return secure ? `${attributes}; Secure` : attributes
}

/**
 * Serialize a Cookie deletion header for logout and token clearing.
 * @param secure - append `Secure` when the listener speaks TLS.
 * @returns Set-Cookie header text.
 */
export function clearedSessionCookie(secure) {
  const attributes = `${COOKIE_NAME}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; HttpOnly; SameSite=Strict`
  return secure ? `${attributes}; Secure` : attributes
}

/**
 * Verify a Cookie value for the current request audience. Session Cookies have
 * no server-side expiry; a token change invalidates them through the signing secret.
 * @param value - Cookie value text.
 * @param options - expected audience, secret and clock.
 * @returns verified claims, or undefined.
 */
export function verifySessionCookie(value, { secret, authority, now }) {
  const payload = decodeCookie(value, secret)
  if (payload === undefined) return undefined
  if (payload.authority !== authority) return undefined
  if (payload.issuedAt > now) return undefined
  return payload
}

/**
 * Create the authentication provider logic. An unset token admits every
 * request; a set token admits a valid session Cookie or the Bearer token.
 * @param options - token-state lookup, owner Peer, listener protocol lookup, clock.
 * @returns object with `authenticate(request)`.
 */
export function createAuthenticator({ getState, peer, secure, now = Date.now }) {
  return {
    authenticate(request) {
      const state = getState()
      if (state === undefined) return peer
      const authority = requestAudience(request?.headers, secure() === true)
      if (authority !== undefined) {
        const header = getHeader(request.headers, 'cookie')
        const cookie = readCookie(header)
        if (cookie !== undefined
          && verifySessionCookie(cookie, { secret: state.secret, authority, now: now() }) !== undefined) {
          return peer
        }
        const goCookie = readCookie(header, GO_COOKIE_NAME)
        if (goCookie !== undefined && isGoTransport(request)) {
          const time = now()
          const claims = verifySessionCookie(goCookie, { secret: state.secret, authority: `go:${authority}`, now: time })
          if (claims && time - claims.issuedAt < GO_MAX_AGE_SECONDS * 1000) return peer
        }
      }
      const token = bearerToken(request)
      if (token !== undefined && secretsEqual(token, state.token)) return peer
      return undefined
    },
  }
}
