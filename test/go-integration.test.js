import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { createRequire } from 'node:module'
import { connect, createServer } from 'node:net'
import { join } from 'node:path'
import { test } from 'node:test'
import { tokenRecord } from '../lib/core.js'
import * as plugin from '../lib/index.js'

// Use an ephemeral listener, real DSH admission and mux, and no user profile.
test('DSH Go: exchange, protected HTTP, mux upgrade and rotation on DSH', {
  skip: !process.env.DSH_INSTALL_DIR && 'set DSH_INSTALL_DIR to the installed DSH package',
  timeout: 15000,
}, async t => {
  const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const load = name => import(require.resolve(`@deepseek-ai/${name}`))
  const { Context } = await load('cordis')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  const token = randomBytes(24).toString('hex')
  let record = tokenRecord(token)
  ctx.provide('credentials')
  ctx.set('credentials', {
    readRecord: async () => record,
    modifyRecord: async (_key, mutate) => (record = await mutate(record)),
  })
  await ctx.plugin((await load('dsh-host-webserver')).default, { host: '127.0.0.1', port: 0 }).await()
  await ctx.plugin(await load('dsh-client-connection')).await()
  for (const name of ['dsh-typert-registry', 'dsh-api-remote-access', 'dsh-api-gateway']) {
    await ctx.plugin((await load(name)).default, {}).await()
  }
  await ctx.plugin(plugin).await()
  const port = ctx.webServer.port
  assert.ok(port)
  // The phone dials a different, ephemeral port and sends the remote Host.
  // Only the TCP forward and the empty application event source are fixtures.
  const tunnel = createServer(client => {
    const upstream = connect(port, '127.0.0.1')
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    client.on('close', () => upstream.destroy())
    upstream.on('close', () => client.destroy())
    client.pipe(upstream).pipe(client)
  })
  tunnel.listen(0, '127.0.0.1')
  await once(tunnel, 'listening')
  t.after(() => tunnel.close())
  const local = `127.0.0.1:${tunnel.address().port}`
  const host = `127.0.0.1:${port}`
  const unregister = ctx.typertGateway.registerRemoteEvents(async function* (signal) {
    await once(signal, 'abort')
  }, { home: '/test' })
  t.after(unregister)
  const base = `http://127.0.0.1:${port}`
  const login = async (value, authority = host) => {
    const req = request(`http://${local}/?token=${encodeURIComponent(value)}`, {
      headers: { host: authority }, agent: false,
    })
    const response = once(req, 'response')
    req.end()
    const [res] = await response
    res.resume()
    return res
  }
  const status = cookie => fetch(`${base}/__auth-key/state`, { headers: { cookie } }).then(r => r.status)
  const upgrade = cookie => new Promise((resolve, reject) => {
    const req = request(`${base}/api/remote.mux`, {
      headers: { cookie, connection: 'Upgrade', upgrade: 'websocket',
        'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64') },
    })
    req.on('error', reject)
    req.on('response', res => { res.resume(); resolve(res.statusCode) })
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode) })
    req.end()
  })
  assert.equal((await login(token, local)).statusCode, 403)
  assert.equal((await login('incorrect')).statusCode, 401)
  const response = await login(token)
  assert.equal(response.statusCode, 303)
  assert.equal(response.headers.location, './')
  const cookie = response.headers['set-cookie']?.find(value => value.startsWith('dsh-auth-'))?.split(';')[0]
  assert.ok(cookie)
  assert.equal(await status(cookie), 200)
  assert.equal(await upgrade(''), 401)
  // DSH Go does not consider a 101 response alone a successful connection.
  const WebSocket = createRequire(require.resolve('@deepseek-ai/dsh-api-gateway'))('ws')
  const ws = new WebSocket(`ws://${local}/api/remote.mux`, { headers: { host, cookie } })
  t.after(() => ws.terminate())
  await once(ws, 'open')
  const streamId = randomUUID()
  const first = once(ws, 'message', { signal: AbortSignal.timeout(3000) })
  ws.send(JSON.stringify({ type: 'open', streamId, endpoint: '$events', payload: { args: {} } }))
  const [data] = await first
  const frame = JSON.parse(data.toString())
  assert.equal(frame.streamId, streamId)
  assert.equal(frame.type, 'item')
  assert.equal(frame.value.type, 'ready')
  assert.ok(frame.value.clientId)
  assert.equal(frame.value.host.home, '/test')
  ws.close()
  await once(ws, 'close')
  const change = await fetch(`${base}/__auth-key/token`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ token: randomBytes(24).toString('hex') }),
  })
  assert.equal(change.status, 200)
  assert.equal(await status(cookie), 401)
  assert.equal(await upgrade(cookie), 401)
  assert.equal((await login(token)).statusCode, 401)
  assert.equal((await login(record.payload.token)).statusCode, 303)
})
