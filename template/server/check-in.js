// POST /api/check-in: the page sends { code, at }. This server checks the code, then records that
// lantern's card for this browser's guest.
import { SET_ID } from '../shared/app.js'
import { set } from './collection.js'
import { actorId, guestOf } from './guest.js'
import { callCollects, readKey } from './pincast.js'

// The code on each lantern's plaque, and its card. Pincast never checks where a person is, so this check is
// the app's own: change it to a distance or a QR code if that suits your places. The page never gets the codes.
export const CODES = new Map([
  ['FERRY', 'lantern:ferry-steps'],
  ['ROPE', 'lantern:chandlers-corner'],
  ['MILL', 'lantern:mill-bridge'],
  ['MARKET', 'lantern:market-cross'],
  ['BELL', 'lantern:bell-yard'],
  ['TINKER', 'lantern:tinkers-arch'],
  ['HARBOR', 'lantern:harbor-light'],
  ['WICK', 'lantern:the-last-wick'],
])

const MAX_BODY = 1000
const FIVE_MINUTES = 5 * 60 * 1000
const ONE_DAY = 24 * 60 * 60 * 1000

/** What POST /api/check-in answers: { status, body, retryAfter? }. With no key it checks the code and makes no call. */
export async function recordCheckIn(env, guest, sent, fetchImpl = fetch) {
  const card = CODES.get(String(sent?.code ?? '').trim().toUpperCase())
  if (!card) return { status: 422, body: { error: "That code isn't on this walk. Check the plaque and try again." } }

  // The page makes `at` once and sends the same one each time it tries again, because Pincast counts the same
  // card, person and time once. Never fill in a missing time here: each try would get a new one and count again.
  const age = Date.now() - Date.parse(sent.at)
  if (!(age >= -FIVE_MINUTES && age <= ONE_DAY)) {
    return { status: 400, body: { error: "This check-in's time is missing, over a day old or ahead of now. Check this device's clock, then send the code again." } }
  }

  const { key, refusal } = readKey(env)
  if (refusal) return refusal
  const { title } = set.cards.find(c => c.key === card) ?? { title: card }
  if (!key) return { status: 200, body: { recorded: false, title } }

  // Only GET /api/collection makes a guest. If this route made one and its answer got lost, the next try
  // would come from a second person.
  if (!guest) return { status: 409, body: { error: 'This browser has no guest yet. Allow cookies, reload the page and send the code again.' } }

  const collect = { card, actor: { id: actorId(guest, key), source: 'anonymous' }, at: new Date(sent.at).toISOString() }
  const got = await callCollects(env, key, { collect }, fetchImpl)
  if (got.refusal) return got.refusal
  return { status: 200, body: { recorded: true, title, first: got.answer.first === true } }
}

async function readJson(req) {
  let text = ''
  for await (const chunk of req) {
    text += chunk
    if (text.length > MAX_BODY) return null
  }
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** The route as Node middleware: Vite mounts it in dev, server/index.js in production. */
export function checkInRoute(env = process.env, fetchImpl = fetch) {
  return async (req, res) => {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'POST') {
      res.statusCode = 405
      res.setHeader('Allow', 'POST')
      res.end(JSON.stringify({ error: 'Use POST.' }))
      return
    }
    const { status, body, retryAfter } = await recordCheckIn(env, guestOf(req), await readJson(req), fetchImpl)
    res.statusCode = status
    if (retryAfter) res.setHeader('Retry-After', retryAfter)
    res.end(JSON.stringify(body))
  }
}
