import { sampleCollects, toCollection } from './collection.js'
import { actorId, guestOf, setNewGuest } from './guest.js'
import { callCollects, readKey } from './pincast.js'

/**
 * What GET /api/collection answers: { status, body, retryAfter? }.
 * With no key it answers from the sample and makes no network call.
 */
export async function readCollection(env = process.env, fetchImpl = fetch, guest = null) {
  const { key, refusal } = readKey(env)
  if (refusal) return refusal
  if (!key) return { status: 200, body: { source: 'sample', collection: toCollection(sampleCollects) } }

  // The person is this browser's guest, from its cookie. Never take an id from the page: anyone could then
  // read anyone's cards through your key.
  let got = guest ? await callCollects(env, key, { actor: actorId(guest, key) }, fetchImpl) : null

  // Until the guest holds a card, the table shows the person in PINCAST_ACTOR, if there is one. That's for
  // trying the app: leave it empty where other people use it.
  const demoActor = (env.PINCAST_ACTOR || '').trim()
  const demo = Boolean(demoActor) && !got?.refusal && !got?.answer.cards?.length
  if (demo) got = await callCollects(env, key, { actor: demoActor }, fetchImpl)

  if (got?.refusal) return got.refusal
  try {
    return { status: 200, body: { source: 'live', demo, collection: toCollection(got?.answer ?? null) } }
  } catch {
    return { status: 502, body: { error: 'The Pincast API sent an answer this app could not read.' } }
  }
}

/** The route as Node middleware: Vite mounts it in dev, server/index.js in production. */
export function collectionRoute(env = process.env, fetchImpl = fetch) {
  return async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405
      res.setHeader('Allow', 'GET, HEAD')
      res.end(JSON.stringify({ error: 'Use GET.' }))
      return
    }
    const guest = guestOf(req)
    if (!guest) setNewGuest(req, res)
    const { status, body, retryAfter } = await readCollection(env, fetchImpl, guest)
    res.statusCode = status
    if (retryAfter) res.setHeader('Retry-After', retryAfter)
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify(body))
  }
}
