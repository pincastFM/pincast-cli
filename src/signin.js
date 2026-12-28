// Sign-in through id.pincast.fm for pincast login, logout and apps (S4-M4). The command is a public
// client (Logto's device flow app), so it holds no secret: it asks for a code, the person confirms it in
// a browser, and the command gets a refresh token and an access token for Pincast's developer API
// (https://api.pincast.fm/v1/developer, permission apps:read). The session is kept in one file, mode 600,
// and no token is ever printed.
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { EXIT } from './exit.js'
import { Stop } from './init/index.js'

export const ISSUER = 'https://id.pincast.fm/oidc'
export const DEVELOPER_RESOURCE = 'https://api.pincast.fm/v1/developer'
export const SCOPE = 'openid offline_access apps:read'
// The command's application id at id.pincast.fm (a Native app with the device flow; not a secret).
// PINCAST_CLIENT_ID overrides it, for a test tenant.
export const CLIENT_ID = 'my7ve3h2whvufnmo94fmq'
const LOCAL = ['127.0.0.1', 'localhost', '[::1]']
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

const stop = (message, code, kind = 'signin') => new Stop(message, EXIT[kind], code)

export function sessionFile(env) {
  if (env.PINCAST_SESSION_FILE) return env.PINCAST_SESSION_FILE
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config')
  return join(base, 'pincast', 'session.json')
}

export function readSession(path) {
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'))
    return s && typeof s.refreshToken === 'string' ? s : null
  } catch {
    return null
  }
}

export function writeSession(path, session) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

export const removeSession = path => rmSync(path, { force: true })

export function settings(conf) {
  const issuer = String(conf.PINCAST_ISSUER || ISSUER).replace(/\/+$/, '')
  let u
  try { u = new URL(issuer) } catch { throw stop('PINCAST_ISSUER is not an address.', 'issuer_invalid', 'usage') }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOCAL.includes(u.hostname))) throw stop('PINCAST_ISSUER has to use https, or http on this machine.', 'issuer_invalid', 'usage')
  const clientId = conf.PINCAST_CLIENT_ID || CLIENT_ID
  if (!clientId) throw stop("Sign-in isn't switched on in this version of the command yet. Use the dashboard at pincast.fm for now.", 'signin_not_configured')
  return { issuer, clientId }
}

// The claims of a JWT, read without a check: the command only reads when its own token ends
export function claimsOf(token) {
  try { return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')) } catch { return null }
}

async function post(fetchImpl, url, form) {
  let res
  try {
    res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams(form).toString(), redirect: 'error', signal: AbortSignal.timeout(15_000) })
  } catch {
    throw stop("id.pincast.fm didn't answer. Check your connection, then run it again.", 'unreachable', 'later')
  }
  let data = null
  try { data = await res.json() } catch { data = null }
  return { status: res.status, data: data || {} }
}

export async function discover(fetchImpl, issuer) {
  let doc = null
  try {
    const res = await fetchImpl(`${issuer}/.well-known/openid-configuration`, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15_000) })
    doc = res.ok ? await res.json() : null
  } catch { doc = null }
  if (!doc || doc.issuer !== issuer || !doc.token_endpoint || !doc.device_authorization_endpoint) {
    throw stop(`Couldn't read id.pincast.fm's sign-in settings at ${issuer}. Try again later.`, 'unreachable', 'later')
  }
  return doc
}

// A session for the developer API from a token answer: a refresh with the resource when the answer's
// access token isn't one for that API (Logto names the resource on the refresh, its device flow guide says)
async function toSession(fetchImpl, conf, doc, data) {
  let { access_token: access, refresh_token: refresh, expires_in: expiresIn } = data
  if (typeof refresh !== 'string') throw stop('id.pincast.fm gave no refresh token, so the sign-in can\'t be kept.', 'signin_failed')
  const aud = claimsOf(access)?.aud
  if (!(Array.isArray(aud) ? aud : [aud]).includes(DEVELOPER_RESOURCE)) {
    const r = await post(fetchImpl, doc.token_endpoint, { grant_type: 'refresh_token', refresh_token: refresh, client_id: conf.clientId, resource: DEVELOPER_RESOURCE })
    if (r.status !== 200 || typeof r.data.access_token !== 'string') throw stop("id.pincast.fm didn't give a token for Pincast's developer API. Check that your account may use it, then run pincast login again.", 'signin_failed')
    ;({ access_token: access, expires_in: expiresIn } = r.data)
    if (typeof r.data.refresh_token === 'string') refresh = r.data.refresh_token
  }
  const claims = claimsOf(access) || {}
  return {
    issuer: conf.issuer, clientId: conf.clientId, tokenEndpoint: doc.token_endpoint, revocationEndpoint: doc.revocation_endpoint || null,
    person: claims.sub ?? null, accessToken: access, accessUntil: Date.now() + Math.max(0, (Number(expiresIn) || 60) - 30) * 1000, refreshToken: refresh,
  }
}

// The device flow: tell(how) once the code is known, then wait for the person to confirm it
export async function login({ fetchImpl, conf, tell, sleep }) {
  const doc = await discover(fetchImpl, conf.issuer)
  const start = await post(fetchImpl, doc.device_authorization_endpoint, { client_id: conf.clientId, scope: SCOPE, resource: DEVELOPER_RESOURCE })
  const d = start.data
  if (start.status !== 200 || !d.device_code || !d.user_code || !d.verification_uri) throw stop("id.pincast.fm didn't start the sign-in. Try again later.", 'signin_failed', 'later')
  tell({ verificationUri: d.verification_uri, verificationUriComplete: d.verification_uri_complete ?? null, userCode: d.user_code, expiresIn: d.expires_in ?? null })
  let interval = Number.isFinite(d.interval) ? d.interval : 5
  const until = Date.now() + (Number(d.expires_in) || 600) * 1000
  while (Date.now() < until) {
    await sleep(interval * 1000)
    const r = await post(fetchImpl, doc.token_endpoint, { grant_type: DEVICE_GRANT, device_code: d.device_code, client_id: conf.clientId, resource: DEVELOPER_RESOURCE })
    if (r.status === 200) return toSession(fetchImpl, conf, doc, r.data)
    const e = r.data.error
    if (e === 'authorization_pending') continue
    if (e === 'slow_down') { interval += 5; continue }
    if (e === 'access_denied') throw stop('The sign-in was turned down in the browser.', 'signin_denied', 'refused')
    if (e === 'expired_token') break
    throw stop(`id.pincast.fm refused the sign-in (${typeof e === 'string' ? e : r.status}). Run pincast login again.`, 'signin_failed')
  }
  throw stop('The code expired before it was confirmed. Run pincast login again.', 'signin_code_expired')
}

// One refresh at a time. A refresh token works once, so two runs sending the same one would end the
// sign-in for both. The second waits for the first and then reads what it saved. A lock older than a
// refresh can take was left by a run that was killed, and so was one from well ahead of the clock, which
// was set back since. Where no lock can be written, go on without.
const LOCK_STALE_MS = 20_000
const LOCK_QUIET_MS = 1_000
const isStale = (file) => {
  try { return Math.abs(Date.now() - statSync(file).mtimeMs) > LOCK_STALE_MS } catch { return false }
}

// Only one run at a time may take a stale lock away, and it looks again once it is the one. Without that,
// a run that saw the old lock a moment ago would take away the lock another run has just made in its place.
function clearStale(lock) {
  const gate = `${lock}.clear`
  try {
    writeFileSync(gate, '', { flag: 'wx', mode: 0o600 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
    if (isStale(gate)) rmSync(gate, { force: true })
    return
  }
  try {
    if (isStale(lock)) rmSync(lock, { force: true })
  } finally {
    rmSync(gate, { force: true })
  }
}

async function withLock(path, onWait, work) {
  const lock = `${path}.lock`
  const mine = randomUUID()
  const started = performance.now()
  let held = false
  let told = false
  for (;;) {
    try {
      writeFileSync(lock, mine, { flag: 'wx', mode: 0o600 })
      held = true
      break
    } catch (e) {
      if (e.code !== 'EEXIST') break
    }
    if (isStale(lock)) clearStale(lock)
    if (!told && performance.now() - started > LOCK_QUIET_MS) { told = true; onWait() }
    await new Promise(done => setTimeout(done, 50))
  }
  try {
    return await work()
  } finally {
    // A run that took longer than that may have lost its lock to another, whose lock this then is.
    if (held) try { if (readFileSync(lock, 'utf8') === mine) rmSync(lock, { force: true }) } catch { /* gone already */ }
  }
}

// Takes up what another run saved since this one read the file. Answers whether there was anything new.
function takeSaved(path, session) {
  const saved = readSession(path)
  if (!saved || saved.refreshToken === session.refreshToken) return false
  // A different sign-in, made meanwhile: this run already chose its address for the one it read.
  if (saved.api !== session.api || saved.issuer !== session.issuer || saved.person !== session.person) {
    throw stop('Someone signed in again on this machine while this ran. Run it again.', 'session_changed', 'later')
  }
  Object.assign(session, saved)
  return true
}

const fresh = session => Boolean(session.accessToken) && Date.now() < session.accessUntil
const ENDED = () => stop('The sign-in ended. Run pincast login again.', 'session_expired')

const SIGNED_OUT = () => stop('You signed out on this machine while this ran. Run pincast login first.', 'signin_required')

// An access token for the developer API from the session, refreshed when it is about to end. onWait() is
// called once when another run holds the lock for more than a moment.
export async function accessToken({ fetchImpl, path, session, force = false, onWait = () => {} }) {
  if (!force && fresh(session)) return session.accessToken
  return withLock(path, onWait, async () => {
    if (!readSession(path)) throw SIGNED_OUT()
    if (takeSaved(path, session) && fresh(session)) return session.accessToken
    for (;;) {
      const r = await post(fetchImpl, session.tokenEndpoint, { grant_type: 'refresh_token', refresh_token: session.refreshToken, client_id: session.clientId, resource: DEVELOPER_RESOURCE })
      if (r.status === 200 && typeof r.data.access_token === 'string') {
        Object.assign(session, { accessToken: r.data.access_token, accessUntil: Date.now() + Math.max(0, (Number(r.data.expires_in) || 60) - 30) * 1000 })
        const renewed = typeof r.data.refresh_token === 'string' ? r.data.refresh_token : session.refreshToken
        // A logout or a new sign-in may have come while that call was out, and it stands: what this one
        // brought back is never written over it.
        if (!readSession(path)) {
          await revoke(fetchImpl, { ...session, refreshToken: renewed })
          throw SIGNED_OUT()
        }
        if (takeSaved(path, session)) {
          if (fresh(session)) return session.accessToken
          continue
        }
        session.refreshToken = renewed
        writeSession(path, session)
        return session.accessToken
      }
      const error = /^[a-z_]{1,40}$/.test(r.data.error) ? r.data.error : null
      // Only this answer means the sign-in is over. Even then, another run may have renewed it first.
      if (error === 'invalid_grant') {
        if (takeSaved(path, session)) {
          if (fresh(session)) return session.accessToken
          continue
        }
        removeSession(path)
        throw ENDED()
      }
      if (error && [400, 401].includes(r.status)) {
        throw stop(`id.pincast.fm refused to renew the sign-in (${error}). It is still kept here, so run this again. If it goes on, run pincast login.`, 'session_invalid')
      }
      throw stop(`id.pincast.fm couldn't renew the sign-in just now (it answered ${r.status}). You're still signed in. Try again later.`, 'unreachable', 'later')
    }
  })
}

// Best effort: tell id.pincast.fm to end the refresh token. Answers whether it said yes.
export async function revoke(fetchImpl, session) {
  if (!session.revocationEndpoint) return false
  try {
    const r = await post(fetchImpl, session.revocationEndpoint, { token: session.refreshToken, token_type_hint: 'refresh_token', client_id: session.clientId })
    return r.status === 200
  } catch {
    return false
  }
}
