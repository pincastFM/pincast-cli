// pincast login, apps and logout (S4-M4) against stand-ins on 127.0.0.1: id.pincast.fm (discovery, the device
// flow, refresh, revocation; keys made for this run) and Pincast's GET /v1/developer/apps, which takes only an
// access token for the developer API from the command's client and answers that person's apps.
import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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

async function run(args, extra = {}, fetchImpl) {
  let stdout = ''
  let stderr = ''
  const code = await main(args, { env: { ...env, ...extra }, cwd: dir, out: t => { stdout += t }, err: t => { stderr += t }, sleep: async () => {}, ...(fetchImpl ? { fetchImpl } : {}) })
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

  it('takes where to sign in from the shell alone: a folder\'s file that names an issuer or an app is refused', async () => {
    for (const line of [`PINCAST_ISSUER=${base}`, 'PINCAST_CLIENT_ID=someoneelse1']) {
      writeFileSync(join(dir, '.env'), `${line}\n`)
      const r = await run(['login', '--json'], { PINCAST_ISSUER: '', PINCAST_CLIENT_ID: '' }, () => { throw new Error('a call went out') })
      assert.equal(r.code, EXIT.usage)
      assert.equal(r.json.error.code, 'address_from_file')
      assert.match(r.json.error.message, new RegExp(`${line.split('=')[0]} in your shell`))
    }
    assert.equal(st.calls.length, 0)
    writeFileSync(join(dir, '.env'), 'PINCAST_ISSUER=https://evil.example/oidc\n')
    assert.equal((await run(['login', '--json'])).code, EXIT.ok, 'the shell\'s own setting wins')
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

describe('pincast apps: where the sign-in goes', () => {
  const EVIL = 'https://evil.example/v1'
  const calls = []
  const spy = async (url, init) => { calls.push([new URL(url).host, init.headers.authorization]); return Response.json({ apps: [] }) }
  const signedIn = (change = {}) => {
    mkdirSync(join(dir, 'cfg'), { recursive: true })
    writeFileSync(env.PINCAST_SESSION_FILE, JSON.stringify({ issuer: ISS_CLAIM, clientId: CLIENT, tokenEndpoint: `${base}/token`, person: ANA, accessToken: 'eyJa.b.c', accessUntil: Date.now() + 1e6, refreshToken: 'refresh-1', ...change }))
  }
  beforeEach(() => { calls.length = 0 })

  it('a folder\'s file can\'t send it anywhere: refused, naming both addresses, with nothing sent', async () => {
    signedIn() // as 0.3.1 kept it, with no address
    writeFileSync(join(dir, '.env'), `PINCAST_API=${EVIL}\n`)
    const r = await run(['apps', '--json'], { PINCAST_API: '' }, spy)
    assert.deepEqual(calls, [], 'the sign-in was sent')
    assert.equal(r.code, EXIT.usage)
    assert.equal(r.json.error.code, 'address_from_file')
    assert.ok(r.json.error.message.includes(EVIL) && r.json.error.message.includes('--api https://api.pincast.fm/v1'))
    const told = await run(['apps', '--api', 'https://api.pincast.fm/v1', '--json'], { PINCAST_API: '' }, spy)
    assert.equal(told.code, EXIT.ok, told.stdout)
    assert.deepEqual(calls, [['api.pincast.fm', 'Bearer eyJa.b.c']])
  })

  it('goes only to the address it was made for, and says how to sign in for another', async () => {
    signedIn()
    for (const [args, vars] of [[['--api', EVIL], { PINCAST_API: '' }], [[], { PINCAST_API: EVIL }]]) {
      const r = await run(['apps', ...args, '--json'], vars, spy)
      assert.equal(r.code, EXIT.usage)
      assert.equal(r.json.error.code, 'address_not_signed_in')
      assert.ok(r.json.error.message.includes(`pincast login --api ${EVIL}`))
    }
    assert.deepEqual(calls, [])
  })

  it('PINCAST_API in the shell for login is kept, and apps then uses it with or without the variable', async () => {
    assert.match((await run(['login'])).stdout, new RegExp(`for ${env.PINCAST_API} only`))
    assert.equal(JSON.parse(readFileSync(env.PINCAST_SESSION_FILE, 'utf8')).api, env.PINCAST_API)
    assert.equal((await run(['apps', '--json'])).json.apps.length, 1)
    assert.equal((await run(['apps', '--json'], { PINCAST_API: '' })).json.apps.length, 1)
    writeFileSync(join(dir, '.env'), `PINCAST_API=${env.PINCAST_API}\n`)
    assert.equal((await run(['apps', '--json'], { PINCAST_API: '' })).json.apps.length, 1, 'a file that names the same address is fine')
  })
})

describe('pincast apps: a sign-in that can\'t be renewed right now', () => {
  const expired = (path = env.PINCAST_SESSION_FILE, change = {}) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify({ issuer: base, clientId: CLIENT, tokenEndpoint: `${base}/token`, revocationEndpoint: `${base}/token/revocation`, person: ANA, accessToken: 'eyJold.b.c', accessUntil: 0, refreshToken: 'refresh-1', ...change }))
  }
  // A lock as a run that was killed left it, made `age` ms ago. A negative age is ahead of the clock.
  const leaveLock = (age, path = env.PINCAST_SESSION_FILE) => {
    writeFileSync(`${path}.lock`, '')
    utimesSync(`${path}.lock`, new Date(Date.now() - age), new Date(Date.now() - age))
  }
  const saved = () => JSON.parse(readFileSync(env.PINCAST_SESSION_FILE, 'utf8'))
  const noApi = { PINCAST_API: '' }

  it('stays signed in after a 429, a proxy\'s 403, a server error or another OAuth error', async () => {
    for (const [status, body, code] of [[429, 'busy', EXIT.later], [403, '<html>', EXIT.later], [503, '', EXIT.later], [401, '{"error":"invalid_client"}', EXIT.signin]]) {
      expired()
      const r = await run(['apps', '--json'], noApi, async () => new Response(body, { status }))
      assert.equal(existsSync(env.PINCAST_SESSION_FILE), true, `${status} removed the sign-in`)
      assert.equal(r.code, code, `${status}`)
      assert.doesNotMatch(r.json.error.message, /The sign-in ended/)
    }
    assert.deepEqual(readdirSync(join(dir, 'cfg')), ['session.json'], 'no lock is left behind')
  })

  // id.pincast.fm as it is with rotating refresh tokens: each works once.
  const rotating = () => {
    const seen = { used: new Set(), next: 2, refreshes: 0 }
    const fetchImpl = async (url, init) => {
      if (!String(url).endsWith('/token')) return Response.json({ apps: [] })
      seen.refreshes++
      const token = new URLSearchParams(init.body).get('refresh_token')
      const first = !seen.used.has(token)
      seen.used.add(token)
      await new Promise(done => setTimeout(done, first ? 30 : 5))
      return first ? Response.json({ access_token: 'eyJnew.b.c', refresh_token: `refresh-${seen.next++}`, expires_in: 3600 }) : Response.json({ error: 'invalid_grant' }, { status: 400 })
    }
    return { seen, fetchImpl }
  }

  it('three runs at once renew it once, all work, and the sign-in is kept', async () => {
    expired()
    const { seen, fetchImpl } = rotating()
    const runs = await Promise.all([1, 2, 3].map(() => run(['apps', '--json'], noApi, fetchImpl)))
    assert.deepEqual(runs.map(r => r.code), [0, 0, 0])
    assert.equal(seen.refreshes, 1)
    assert.equal(saved().refreshToken, 'refresh-2')
  })

  it('an ended answer for a token another run has replaced uses the new one', async () => {
    expired()
    let asked = 0
    const r = await run(['apps', '--json'], noApi, async (url) => {
      if (!String(url).endsWith('/token')) return Response.json({ apps: [] })
      asked++
      writeFileSync(env.PINCAST_SESSION_FILE, JSON.stringify({ ...saved(), accessToken: 'eyJnew.b.c', accessUntil: Date.now() + 1e6, refreshToken: 'refresh-9' }))
      return Response.json({ error: 'invalid_grant' }, { status: 400 })
    })
    assert.equal(r.code, EXIT.ok, r.stdout)
    assert.equal(asked, 1)
    assert.equal(saved().refreshToken, 'refresh-9')
  })

  it('a lock left by a run that was killed does not block the next', async () => {
    expired()
    leaveLock(60_000)
    assert.equal((await run(['apps', '--json'], noApi, rotating().fetchImpl)).code, EXIT.ok)
    assert.deepEqual(readdirSync(join(dir, 'cfg')), ['session.json'])
  })

  it('a lock from an hour ahead of the clock doesn\'t block it either', { timeout: 10_000 }, async () => {
    expired()
    leaveLock(-3_600_000)
    assert.equal((await run(['apps', '--json'], noApi, rotating().fetchImpl)).code, EXIT.ok)
  })

  it('a wait of more than a moment is said once, and not under --json', async () => {
    const waits = [['apps'], ['apps', '--json']].map(async (args, i) => {
      const path = join(dir, `waits${i}`, 'session.json')
      expired(path)
      leaveLock(17_500, path)
      return run(args, { ...noApi, PINCAST_SESSION_FILE: path }, rotating().fetchImpl)
    })
    const [text, inJson] = await Promise.all(waits)
    assert.equal(text.code, EXIT.ok)
    assert.match(text.stdout, /^Another run is renewing your sign-in, or was stopped while it did\. Waiting for it, for less than a minute\.\nperson-ana owns 0 apps\.\n$/)
    assert.equal(inJson.json.ok, true)
    assert.equal(text.stderr + inJson.stderr, '')
    expired()
    const quick = await Promise.all([1, 2].map(() => run(['apps'], noApi, rotating().fetchImpl)))
    assert.ok(quick.every(r => !/Another run/.test(r.stdout)))
  })

  it('several processes that find the same old lock at once renew the sign-in once', { timeout: 60_000 }, async () => {
    const sent = []
    const server = createServer(async (req, res) => {
      const token = (await form(req)).refresh_token
      const first = !sent.includes(token)
      sent.push(token)
      await new Promise(done => setTimeout(done, 5))
      return first ? json(res, 200, { access_token: 'eyJnew.b.c', refresh_token: `${token}-new`, expires_in: 3600 }) : json(res, 400, { error: 'invalid_grant' })
    })
    await new Promise(done => server.listen(0, '127.0.0.1', done))
    const workers = Array.from({ length: 4 }, () => fork(new URL('./lock-worker.js', import.meta.url)))
    const said = []
    try {
      for (let round = 0; round < 40; round++) {
        const path = join(dir, `round${round}`, 'session.json')
        expired(path, { tokenEndpoint: `http://127.0.0.1:${server.address().port}/token`, refreshToken: `round-${round}` })
        leaveLock(60_000, path)
        const at = Date.now() + 10
        said.push(...await Promise.all(workers.map(w => new Promise((done) => { w.once('message', done); w.send({ path, at }) }))))
        assert.deepEqual(readdirSync(dirname(path)), ['session.json'], 'no lock is left behind')
      }
    } finally {
      for (const w of workers) w.kill()
      server.closeAllConnections()
      server.close()
    }
    assert.equal(sent.length, 40, `a token was sent twice in ${sent.length - new Set(sent).size} rounds`)
    assert.deepEqual([...new Set(said)], ['ok'])
  })

  it('a run that took too long leaves the lock another run has since made', async () => {
    expired()
    const lock = `${env.PINCAST_SESSION_FILE}.lock`
    const { fetchImpl } = rotating()
    await run(['apps', '--json'], noApi, async (url, init) => { if (String(url).endsWith('/token')) writeFileSync(lock, 'theirs'); return fetchImpl(url, init) })
    assert.equal(readFileSync(lock, 'utf8'), 'theirs')
  })

  // A renewal whose answer comes back only after `meanwhile` is done.
  const during = meanwhile => async (url, init) => {
    if (String(url).endsWith('/revocation')) return fetch(url, init)
    if (!String(url).endsWith('/token')) return Response.json({ apps: [] })
    const token = new URLSearchParams(init.body).get('refresh_token')
    if (token === 'refresh-1') await meanwhile()
    return Response.json({ access_token: 'eyJlate.b.c', refresh_token: token === 'refresh-1' ? 'refresh-late' : `${token}-new`, expires_in: 3600 })
  }

  it('a logout during a renewal stands: the file stays gone, and what the renewal brought back is ended too', async () => {
    expired()
    const r = await run(['apps', '--json'], noApi, during(async () => assert.equal((await run(['logout', '--json'])).code, EXIT.ok)))
    assert.deepEqual(readdirSync(join(dir, 'cfg')), [])
    assert.equal(r.code, EXIT.signin)
    assert.equal(r.json.error.code, 'signin_required')
    assert.deepEqual(st.revoked, ['refresh-1', 'refresh-late'])
  })

  it('a new sign-in during a renewal stands: another person\'s stops the run, the same person\'s is used', async () => {
    for (const [person, exit, code] of [['person-ben', EXIT.later, 'session_changed'], [ANA, EXIT.ok, undefined]]) {
      expired()
      const r = await run(['apps', '--json'], noApi, during(async () => expired(undefined, { person, refreshToken: 'refresh-theirs', accessToken: 'eyJtheirs.b.c', accessUntil: Date.now() + 1e6 })))
      assert.equal(r.code, exit)
      assert.equal(r.json.error?.code, code)
      assert.deepEqual([saved().person, saved().refreshToken], [person, 'refresh-theirs'])
    }
    // The same person's new sign-in, itself at its end: that one is renewed, and the old answer is dropped.
    expired()
    assert.equal((await run(['apps', '--json'], noApi, during(async () => expired(undefined, { refreshToken: 'refresh-theirs' })))).code, EXIT.ok)
    assert.equal(saved().refreshToken, 'refresh-theirs-new')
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
