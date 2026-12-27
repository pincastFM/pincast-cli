// Calls to the Pincast API for this app's set. Only this file reads the key, and it never goes to the page.
import { createHash } from 'node:crypto'
import { APP, SET_ID } from '../shared/app.js'

const DEFAULT_API = 'https://api.pincast.fm/v1'
const TIMEOUT_MS = 8000

const REFUSED = {
  key_missing: 'The Pincast API got no key.',
  key_invalid: 'The Pincast API refused this key. Check PINCAST_KEY.',
  set_not_registered: `Set ${SET_ID} isn't registered for this app yet. Send it with PUT /v1/sets/${SET_ID} first.`,
  rate_limited: 'Too many calls to the Pincast API. Wait a moment and try again.',
}

// A key reads pck_<app id>_<secret>. The app id is the only part this file ever repeats.
const keyApp = key => /^pck_([a-z0-9-]{1,32})_/.exec(key)?.[1] ?? null

/** The key from the settings: { key }, with key null when there is none, or { refusal } for another app's key. */
export function readKey(env) {
  const key = (env.PINCAST_KEY || '').trim()
  if (!key) return { key: null }
  const owner = keyApp(key)
  if (owner === APP.id) return { key }
  const found = owner ? `This key is for the app ${owner}. ` : "This key doesn't have the shape pck_<app id>_<secret>. "
  return { refusal: { status: 500, body: { error: `${found}Set APP.id in shared/app.js to your app's id.` } } }
}

/**
 * One call about the set's collects: { answer }, or { refusal } as a route answers it, { status, body, retryAfter? }.
 * `collect` is the body of POST /v1/sets/:set/collects. Without it, this reads what `actor` holds.
 */
export async function callCollects(env, key, { actor, collect }, fetchImpl = fetch) {
  const api = (env.PINCAST_API || DEFAULT_API).replace(/\/+$/, '')
  const url = `${api}/sets/${encodeURIComponent(SET_ID)}/collects`
  const headers = { 'X-Pincast-Key': key }
  const options = { headers, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }
  if (collect) {
    options.method = 'POST'
    options.body = JSON.stringify(collect)
    headers['Content-Type'] = 'application/json'
    // Made from the body, so the same collect sent again carries the same key.
    headers['Idempotency-Key'] = createHash('sha256').update(options.body).digest('hex')
  }
  let res
  try {
    res = await fetchImpl(collect ? url : `${url}?actor=${encodeURIComponent(actor)}`, options)
  } catch {
    return { refusal: { status: 502, body: { error: "Couldn't reach the Pincast API. Try again." } } }
  }
  const answer = await res.json().catch(() => null)
  if (res.ok && answer) return { answer }
  if (res.ok) return { refusal: { status: 502, body: { error: 'The Pincast API sent an answer this app could not read.' } } }

  const { code, fix } = answer?.data ?? {}
  const error = REFUSED[code] ?? [`The Pincast API answered ${res.status}${code ? ` ${code}` : ''}.`, fix].filter(Boolean).join(' ')
  if (res.status === 429) return { refusal: { status: 429, retryAfter: res.headers.get('retry-after'), body: { error } } }
  return { refusal: { status: 502, body: { error } } }
}
