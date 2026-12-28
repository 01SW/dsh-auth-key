/** Fixed-token authentication for DeepSeek Harness Web: settings-stored token, login page and session Cookie. */

import {
  TOKEN_RECORD_KEY,
  clearedSessionCookie,
  createAuthenticator,
  getHeader,
  goSessionCookie,
  isGoTransport,
  issueSessionCookie,
  normalizeToken,
  requestAudience,
  secretsEqual,
  sessionCookie,
  stateFromRecord,
  tokenRecord,
} from './core.js'

/** Stable plugin name (Cordis row id is `auth-key`). */
export const name = 'auth-key'

/** Services this plugin needs; `webServer` is optional and wired through `ctx.inject`. */
export const inject = ['connection', 'connection.authentication', 'credentials']

const STATE_PATH = '/__auth-key/state'
const TOKEN_PATH = '/__auth-key/token'
const LOGIN_PATH = '/__auth-key/login'
const MAX_JSON_BYTES = 16 * 1024
const MAX_FORM_BYTES = 16 * 1024

const LOGIN_COPY = {
  zh: {
    htmlLang: 'zh-CN',
    title: '输入访问令牌',
    lead: '此 DeepSeek Harness 实例已启用访问令牌保护。',
    label: '访问令牌',
    placeholder: '请输入访问令牌',
    submit: '进入',
    error: '访问令牌不正确，请重试。',
    hint: '可在 dsh 的“设置 → 访问令牌”中设置或更改令牌。',
  },
  en: {
    htmlLang: 'en',
    title: 'Enter access token',
    lead: 'This DeepSeek Harness instance is protected by an access token.',
    label: 'Access token',
    placeholder: 'Enter your access token',
    submit: 'Continue',
    error: 'Incorrect access token. Try again.',
    hint: 'Set or change the token in dsh Settings → Access token.',
  },
}

const LOGIN_STYLE = `
*,*::before,*::after{box-sizing:border-box}
:root{color-scheme:light dark;--bg:#f3f5f8;--card:#ffffff;--fg:#111827;--muted:#5b6472;--line:#d6dce5;--accent:#3650de;--accent-hover:#2b41bd;--accent-fg:#ffffff;--error:#b42318;--error-bg:#fef3f2;--shadow:0 16px 48px rgba(15,23,42,.12)}
@media (prefers-color-scheme: dark){:root{--bg:#0b0f17;--card:#151a23;--fg:#e8edf6;--muted:#9aa6b8;--line:#2b3442;--accent:#7fa6ff;--accent-hover:#98b7ff;--accent-fg:#07101f;--error:#ff8f87;--error-bg:#2a1618;--shadow:0 16px 48px rgba(0,0,0,.4)}}
html,body{height:100%}
body{margin:0;display:flex;align-items:center;justify-content:center;padding:24px;background:var(--bg);color:var(--fg);font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;line-height:1.5}
.card{width:min(100%,380px);padding:32px 28px;background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow)}
h1{margin:0 0 8px;font-size:22px;line-height:1.25;font-weight:600}
.lead{margin:0 0 20px;font-size:14px;color:var(--muted)}
.error{margin:0 0 16px;padding:10px 12px;border-radius:8px;background:var(--error-bg);color:var(--error);font-size:13px}
label{display:block;margin:0 0 6px;font-size:13px;font-weight:500}
input{width:100%;height:40px;padding:0 12px;border:1px solid var(--line);border-radius:8px;background:transparent;color:var(--fg);font:inherit;font-size:14px;outline:none}
input:focus{border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 22%,transparent)}
button{width:100%;height:40px;margin-top:14px;border:0;border-radius:8px;background:var(--accent);color:var(--accent-fg);font:inherit;font-size:14px;font-weight:600;cursor:pointer}
button:hover{background:var(--accent-hover)}
.hint{margin:18px 0 0;font-size:12px;color:var(--muted)}
`

function loginLanguage(headers) {
  const accept = getHeader(headers, 'accept-language')
  return typeof accept === 'string' && /(?:^|,)\s*zh\b/iu.test(accept) ? 'zh' : 'en'
}

function renderLoginPage(language, failed, formAction) {
  const copy = LOGIN_COPY[language]
  const error = failed ? `<p class="error" role="alert">${copy.error}</p>` : ''
  return `<!doctype html>
<html lang="${copy.htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${copy.title}</title>
<style>${LOGIN_STYLE}</style>
</head>
<body>
<main class="card">
<h1>${copy.title}</h1>
<p class="lead">${copy.lead}</p>
${error}
<form method="post" action="${formAction}" autocomplete="off">
<label for="dsh-auth-key-token">${copy.label}</label>
<input id="dsh-auth-key-token" name="token" type="password" autocomplete="current-password" placeholder="${copy.placeholder}" required autofocus>
<button type="submit">${copy.submit}</button>
</form>
<p class="hint">${copy.hint}</p>
</main>
</body>
</html>
`
}

function sendLoginPage(request, response, { status = 200, failed = false, formAction = '__auth-key/login' } = {}) {
  const body = renderLoginPage(loginLanguage(request.headers), failed, formAction)
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    // Keep the Origin header on the form POST: Chromium serializes the Origin of a
    // form submission as "null" when the page policy is `no-referrer`, which the
    // Host/Origin fence rightly refuses. The login page URL carries no secret.
    'referrer-policy': 'same-origin',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  })
  response.end(request.method === 'HEAD' ? undefined : body)
}

function sendJson(request, response, status, payload, headers = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  response.writeHead(status, {
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.byteLength),
    ...headers,
  })
  response.end(request.method === 'HEAD' ? undefined : body)
}

function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    let settled = false
    const chunks = []
    const fail = (error) => {
      if (settled) return
      settled = true
      request.off?.('data', onData)
      request.off?.('end', onEnd)
      request.off?.('error', onError)
      request.resume?.()
      reject(error)
    }
    const onData = (chunk) => {
      if (settled) return
      size += chunk.length
      if (size > limit) {
        const error = new Error('request body too large')
        error.code = 'too-large'
        fail(error)
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = (error) => fail(error)
    request.on('data', onData)
    request.on('end', onEnd)
    request.on('error', onError)
  })
}

function sendBodyError(request, response, error) {
  if (error !== null && typeof error === 'object' && error.code === 'too-large') {
    sendJson(request, response, 413, { error: 'body-too-large' })
    return
  }
  sendJson(request, response, 400, { error: 'invalid-request' })
}

function sameEntryRoot(left, right) {
  try {
    const a = new URL(left)
    const b = new URL(right)
    return a.origin === b.origin && a.pathname === b.pathname
  } catch {
    return false
  }
}

// This hook runs before normal route admission. Accept only the native
// client's exact loopback exchange, not browser navigations or proxy URLs.
function handleGoLogin(request, response, url, state, tls) {
  const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }
  const authority = requestAudience(request.headers, tls)
  if (!isGoTransport(request) || !authority || getHeader(request.headers, 'origin') !== undefined
    || getHeader(request.headers, 'sec-fetch-site') !== undefined) {
    response.writeHead(403, headers)
  } else if (request.method !== 'GET' || !request.url.startsWith('/?') || url.searchParams.size !== 1
    || !state || !secretsEqual(url.searchParams.get('token'), state.token)) {
    response.writeHead(401, headers)
  } else {
    response.writeHead(303, { ...headers, location: './', 'set-cookie': goSessionCookie(state, authority, tls) })
  }
  response.end()
}

/**
 * Register the token provider, the login page and the settings-backed endpoints.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin scope owning credentials, Peer, routes and listeners.
 */
export async function apply(ctx) {
  const credentials = ctx.credentials
  let state = stateFromRecord(await credentials.readRecord(TOKEN_RECORD_KEY))
  let generation = 0
  const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
  const secure = () => ctx.get('webServer')?.protocol === 'https:'
  const authenticator = createAuthenticator({ getState: () => state, peer, secure })

  ctx.connection.authentication.register({
    authenticate(request) {
      return authenticator.authenticate(request)
    },
  })

  const reload = async () => {
    const ticket = ++generation
    try {
      const record = await credentials.readRecord(TOKEN_RECORD_KEY)
      if (ticket !== generation) return
      state = stateFromRecord(record)
    } catch (error) {
      ctx.logger.warn('dsh-auth-key: failed to reload the access token', error)
    }
  }
  ctx.on('credentials/record-updated', (key) => {
    if (key === TOKEN_RECORD_KEY) void reload()
  })
  ctx.on('webserver/entry-url', (baseUrl, entries) => {
    if (!entries.some(entry => sameEntryRoot(entry.url, baseUrl))) {
      entries.push({ label: 'dsh web', url: baseUrl, open: true })
    }
  })

  const handleState = (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(request, response, 405, { error: 'method-not-allowed' }, { allow: 'GET, HEAD' })
      return
    }
    sendJson(request, response, 200, { configured: state !== undefined })
  }

  const handleToken = async (request, response) => {
    if (request.method === 'POST') {
      let raw
      try {
        raw = await readBody(request, MAX_JSON_BYTES)
      } catch (error) {
        sendBodyError(request, response, error)
        return
      }
      let payload
      try {
        payload = JSON.parse(raw)
      } catch {
        sendJson(request, response, 400, { error: 'invalid-request' })
        return
      }
      const token = normalizeToken(payload?.token)
      if (token === undefined) {
        sendJson(request, response, 400, { error: 'invalid-token' })
        return
      }
      const tls = secure()
      const authority = requestAudience(request.headers, tls)
      if (authority === undefined) {
        sendJson(request, response, 400, { error: 'invalid-host' })
        return
      }
      try {
        const record = await credentials.modifyRecord(TOKEN_RECORD_KEY, async () => tokenRecord(token))
        generation += 1
        state = stateFromRecord(record ?? tokenRecord(token))
        ctx.logger.info('dsh-auth-key: access token updated')
      } catch (error) {
        ctx.logger.warn('dsh-auth-key: could not save the access token', error)
        sendJson(request, response, 500, { error: 'storage-failed' })
        return
      }
      const value = issueSessionCookie(state, authority, Date.now())
      sendJson(request, response, 200, { configured: true }, { 'set-cookie': sessionCookie(value, tls) })
      return
    }
    if (request.method === 'DELETE') {
      const tls = secure()
      try {
        await credentials.deleteRecord(TOKEN_RECORD_KEY)
        generation += 1
        state = undefined
        ctx.logger.info('dsh-auth-key: access token cleared')
      } catch (error) {
        ctx.logger.warn('dsh-auth-key: could not clear the access token', error)
        sendJson(request, response, 500, { error: 'storage-failed' })
        return
      }
      sendJson(request, response, 200, { configured: false }, { 'set-cookie': clearedSessionCookie(tls) })
      return
    }
    sendJson(request, response, 405, { error: 'method-not-allowed' }, { allow: 'POST, DELETE' })
  }

  const handleLogin = async (request, response) => {
    if (request.method === 'GET' || request.method === 'HEAD') {
      response.writeHead(303, { 'cache-control': 'no-store', location: '../' })
      response.end()
      return
    }
    if (request.method !== 'POST') {
      response.writeHead(405, {
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
        allow: 'POST',
      })
      response.end('method not allowed\n')
      return
    }
    let raw
    try {
      raw = await readBody(request, MAX_FORM_BYTES)
    } catch (error) {
      if (error !== null && typeof error === 'object' && error.code === 'too-large') {
        response.writeHead(413, {
          'cache-control': 'no-store',
          'content-type': 'text/plain; charset=utf-8',
        })
        response.end('request body too large\n')
        return
      }
      response.writeHead(400, {
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
      })
      response.end('invalid request\n')
      return
    }
    const presented = normalizeToken(new URLSearchParams(raw).get('token') ?? '')
    const current = state
    if (current === undefined || presented === undefined || !secretsEqual(presented, current.token)) {
      // This page is rendered at the login endpoint itself; a relative action
      // that repeats the whole path would resolve to /__auth-key/__auth-key/login.
      sendLoginPage(request, response, { status: 401, failed: true, formAction: 'login' })
      return
    }
    const tls = secure()
    const authority = requestAudience(request.headers, tls)
    if (authority === undefined) {
      response.writeHead(400, {
        'cache-control': 'no-store',
        'content-type': 'text/plain; charset=utf-8',
      })
      response.end('invalid host\n')
      return
    }
    const value = issueSessionCookie(current, authority, Date.now())
    response.writeHead(303, {
      'cache-control': 'no-store',
      location: '../',
      'referrer-policy': 'no-referrer',
      'set-cookie': sessionCookie(value, tls),
    })
    response.end()
  }

  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx.webServer
    webCtx.effect(() => server.register({
      kind: 'exact', path: STATE_PATH, auth: 'required', handler: handleState,
    }), 'dsh-auth-key: state route')
    webCtx.effect(() => server.register({
      kind: 'exact', path: TOKEN_PATH, auth: 'required', handler: handleToken,
    }), 'dsh-auth-key: token route')
    webCtx.effect(() => server.register({
      kind: 'exact', path: LOGIN_PATH, auth: 'anonymous', handler: handleLogin,
    }), 'dsh-auth-key: login route')
    webCtx.on('webserver/request', async (request, response, next) => {
      try {
        if (request.socket?.destroyed === true || response.destroyed === true) return
        // Invalid URL errors can carry the entire input, including credentials.
        const url = URL.parse(request.url ?? '/', 'http://dsh.invalid')
        if (!url) {
          response.writeHead(400, { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
          response.end()
          return
        }
        if ((url.pathname === '/' || url.pathname === '/index.html') && url.searchParams.has('token')) {
          handleGoLogin(request, response, url, state, secure())
          return
        }
        if (state === undefined) {
          await next()
          return
        }
        if (url.pathname !== '/' && url.pathname !== '/index.html') {
          await next()
          return
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          await next()
          return
        }
        if (authenticator.authenticate(request) !== undefined) {
          await next()
          return
        }
        sendLoginPage(request, response, { status: 200, failed: false })
      } catch {
        // Neither the request target nor an exception containing it is safe to log.
        ctx.logger.warn('dsh-auth-key: login page request failed')
        if (!response.destroyed) {
          if (!response.headersSent) response.writeHead(500, { 'cache-control': 'no-store' })
          response.end()
        }
      }
    })
  })

  ctx.logger.info(`dsh-auth-key: active (${state === undefined ? 'no access token set' : 'access token set'})`)
}
