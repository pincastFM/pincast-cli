// pincast login, apps and logout (S4-M4) against stand-ins on 127.0.0.1: id.pincast.fm (discovery, the device
// flow, refresh, revocation; keys made for this run) and Pincast's GET /v1/developer/apps, which takes only an
// access token for the developer API from the command's client and answers that person's apps.
import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { main } from '../src/cli.js'
import { EXIT } from '../src/exit.js'
import { CLIENT_ID } from '../src/signin.js'
import { removeDir, tempDir } from './helpers.js'

const ISS_CLAIM = 'https://id.pincast.fm/oidc'
const DEV = 'https://api.pincast.fm/v1/developer'
const CLIENT = 'pincastcommand1'
const ANA = 'person-ana'
const APPS = { [ANA]: [{ id: 'test-anaapps001', name: 'Ana Trees', state: 'claimed', live: null }], 'person-ben': [{ id: 'test-benapps001', name: 'Ben Lanterns', state: 'claimed', live: null }] }
const pair = generateKeyPairSync('ec', { namedCurve: 'P-384' })
const b64 = v => Buffer.from(JSON.stringify(v)).toString('base64url')
const jwt = (claims) => {
  const h = b64({ alg: 'ES384', typ: 'at+jwt', kid: 'k1' })
  const p = b64(claims)
  return `${h}.${p}.${sign('sha384', Buffer.from(`${h}.${p}`), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}
const accessFor = (sub, aud = DEV, exp = 3600) => jwt({ iss: ISS_CLAIM, sub, aud, client_id: CLIENT, scope: 'openid offline_access apps:read', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + exp, jti: randomUUID() })

const st = { person: ANA, pending: 2, deviceAnswer: null, calls: [], refreshOk: true, revoked: [], opaqueFirst: false }
let issuer
let api
let base
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
const form = async req => { const c = []; for await (const x of req) c.push(x); return Object.fromEntries(new URLSearchParams(Buffer.concat(c).toString())) }

before(async () => {
  issuer = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://l').pathname
    if (path === '/oidc/.well-known/openid-configuration') {
      return json(res, 200, { issuer: base, token_endpoint: `${base}/token`, device_authorization_endpoint: `${base}/device/auth`, revocation_endpoint: `${base}/token/revocation` })
    }
    const f = await form(req)
    st.calls.push({ path, ...f })
    if (path === '/oidc/device/auth') return json(res, 200, { device_code: 'dev-code-1', user_code: 'WXYZ-ABCD', verification_uri: 'https://id.pincast.fm/device', verification_uri_complete: 'https://id.pincast.fm/device?user_code=WXYZ-ABCD', expires_in: 600, interval: 0 })
    if (path === '/oidc/token/revocation') { st.revoked.push(f.token); return json(res, 200, {}) }
    if (path === '/oidc/token' && f.grant_type === 'urn:ietf:params:oauth:grant-type:device_code') {
      if (st.deviceAnswer) return json(res, 400, { error: st.deviceAnswer })
      if (st.pending-- > 0) return json(res, 400, { error: 'authorization_pending' })
      return json(res, 200, { access_token: st.opaqueFirst ? 'opaque-userinfo-token' : accessFor(st.person), refresh_token: 'refresh-1', expires_in: 3600, token_type: 'Bearer' })
    }
    if (path === '/oidc/token' && f.grant_type === 'refresh_token') {
      if (!st.refreshOk) return json(res, 400, { error: 'invalid_grant' })
      return json(res, 200, { access_token: accessFor(st.person), refresh_token: 'refresh-2', expires_in: 3600 })
    }
    return json(res, 404, {})
  })
  await new Promise(d => issuer.listen(0, '127.0.0.1', d))
  base = `http://127.0.0.1:${issuer.address().port}/oidc`
  api = createServer((req, res) => {
    const m = /^Bearer (\S+)$/.exec(req.headers.authorization || '')
    const c = m ? JSON.parse(Buffer.from(m[1].split('.')[1] || '', 'base64url').toString() || '{}') : null
    if (!c || c.aud !== DEV || c.client_id !== CLIENT) return json(res, 401, { statusCode: 401, message: 'Session invalid', data: { code: 'session_invalid', fix: 'Sign in again.' } })
    if (req.headers['pincast-on-behalf-of']) return json(res, 400, { data: { code: 'on_behalf_not_allowed', fix: 'x' } })
    return json(res, 200, { apps: APPS[c.sub] || [] })
  })
  await new Promise(d => api.listen(0, '127.0.0.1', d))
})
after(() => { issuer.close(); api.close() })

let dir
let env
beforeEach(() => {
  if (dir) removeDir(dir)
  dir = tempDir()
  Object.assign(st, { person: ANA, pending: 2, deviceAnswer: null, calls: [], refreshOk: true, revoked: [], opaqueFirst: false })
  env = { PINCAST_ISSUER: base, PINCAST_CLIENT_ID: CLIENT, PINCAST_API: `http://127.0.0.1:${api.address().port}/v1`, PINCAST_SESSION_FILE: join(dir, 'cfg', 'session.json') }
})
after(() => removeDir(dir))

async function run(args, extra = {}) {
  let stdout = ''
  let stderr = ''
  const code = await main(args, { env: { ...env, ...extra }, cwd: dir, out: t => { stdout += t }, err: t => { stderr += t }, sleep: async () => {} })
  return { code, stdout, stderr, json: args.includes('--json') ? JSON.parse(stdout) : null, all: stdout + stderr }
}
const noToken = r => assert.ok(!/eyJ|refresh-[12]|dev-code-1/.test(r.all), 'a token was printed')

describe('pincast login', () => {
  it('runs the device flow, keeps the session in a mode 600 file, and prints no token', async () => {
    const r = await run(['login'])
    assert.equal(r.code, EXIT.ok, r.stderr)
    assert.match(r.stdout, /open https:\/\/id\.pincast\.fm\/device\?user_code=WXYZ-ABCD and confirm the code WXYZ-ABCD/)
    assert.match(r.stdout, /Signed in as person-ana\./)
    noToken(r)
    const start = st.calls.find(c => c.path === '/oidc/device/auth')
    assert.deepEqual(start, { path: '/oidc/device/auth', client_id: CLIENT, scope: 'openid offline_access apps:read', resource: DEV })
    assert.equal(st.calls.filter(c => c.grant_type?.endsWith('device_code')).length, 3)
    const file = env.PINCAST_SESSION_FILE
    assert.equal(statSync(file).mode & 0o777, 0o600)
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(saved.person, ANA)
    assert.equal(saved.refreshToken, 'refresh-1')
  })

  it('--json answers one object on stdout; the address and code go to stderr', async () => {
    const r = await run(['login', '--json'])
    assert.equal(r.code, EXIT.ok)
    assert.deepEqual(r.json, { ok: true, command: 'login', person: ANA, session: env.PINCAST_SESSION_FILE })
    assert.match(r.stderr, /WXYZ-ABCD/)
  })

  it('when the device answer is not a developer API token, it refreshes with the resource', async () => {
    st.opaqueFirst = true
    const r = await run(['login'])
    assert.equal(r.code, EXIT.ok, r.stderr)
    assert.ok(st.calls.some(c => c.grant_type === 'refresh_token' && c.resource === DEV))
    assert.equal(JSON.parse(readFileSync(env.PINCAST_SESSION_FILE, 'utf8')).refreshToken, 'refresh-2')
  })

  it('a turned-down sign-in and an expired code each exit with their code', async () => {
    st.deviceAnswer = 'access_denied'
    assert.equal((await run(['login'])).code, EXIT.refused)
    st.deviceAnswer = 'expired_token'
    const expired = await run(['login', '--json'])
    assert.equal(expired.json.error.code, 'signin_code_expired')
    assert.equal(expired.code, EXIT.signin)
    assert.equal(existsSync(env.PINCAST_SESSION_FILE), false)
  })

  it('with no PINCAST_CLIENT_ID, it signs in as the pincast command app at id.pincast.fm', async () => {
    assert.equal(CLIENT_ID, 'my7ve3h2whvufnmo94fmq')
    st.deviceAnswer = 'access_denied'
    await run(['login', '--json'], { PINCAST_CLIENT_ID: '' })
    const start = st.calls.find(c => c.path === '/oidc/device/auth')
    assert.equal(start.client_id, CLIENT_ID)
    assert.equal(existsSync(env.PINCAST_SESSION_FILE), false)
  })
})

describe('pincast apps', () => {
  it('signed out, it is refused with exit 12 and nothing is sent', async () => {
    const r = await run(['apps', '--json'])
    assert.equal(r.code, EXIT.signin)
    assert.equal(r.json.error.code, 'signin_required')
    assert.equal(st.calls.length, 0)
  })

  it('signed in, it lists only that person\'s apps, with a token for the developer API', async () => {
    await run(['login'])
    const r = await run(['apps', '--json'])
    assert.equal(r.code, EXIT.ok, r.stdout)
    assert.deepEqual(r.json.apps.map(a => a.id), ['test-anaapps001'])
    assert.ok(!r.stdout.includes('test-benapps001'))
    const text = await run(['apps'])
    assert.match(text.stdout, /person-ana owns 1 app\.\n {2}test-anaapps001 {2}Ana Trees \(claimed\)/)
    noToken(text)
  })

  it('a token the API refuses is refreshed once; a sign-in that has ended asks for login again', async () => {
    await run(['login'])
    const file = env.PINCAST_SESSION_FILE
    const s = JSON.parse(readFileSync(file, 'utf8'))
    s.accessToken = accessFor(ANA, 'https://mcp.pincast.fm/mcp') // a token for another resource
    writeFileSync(file, JSON.stringify(s))
    const r = await run(['apps', '--json'])
    assert.equal(r.code, EXIT.ok, r.stdout)
    st.refreshOk = false
    s.accessUntil = 0
    writeFileSync(file, JSON.stringify(s))
    const ended = await run(['apps', '--json'])
    assert.equal(ended.code, EXIT.signin)
    assert.equal(ended.json.error.code, 'session_expired')
    assert.equal(existsSync(file), false)
  })
})

describe('pincast logout', () => {
  it('revokes the refresh token and removes the session file', async () => {
    await run(['login'])
    const r = await run(['logout', '--json'])
    assert.deepEqual(r.json, { ok: true, command: 'logout', signedIn: false, revoked: true })
    assert.deepEqual(st.revoked, ['refresh-1'])
    assert.equal(existsSync(env.PINCAST_SESSION_FILE), false)
    assert.equal((await run(['apps'])).code, EXIT.signin)
    assert.match((await run(['logout'])).stdout, /Not signed in/)
  })
})
