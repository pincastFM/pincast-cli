// The person is a guest on this browser: a random token this server makes and keeps in an HTTP-only cookie.
// The page can't read it, and no route takes a person's id from the page. An app with its own sign-in
// takes the person from its session instead.
import { randomBytes } from 'node:crypto'

const COOKIE = 'pincast_guest'
const TOKEN_RE = /^[0-9a-f]{32}$/
const ONE_YEAR = 60 * 60 * 24 * 365

/** The guest token from the request's cookie, or null when there is none or this server didn't make it. */
export function guestOf(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [name, value = ''] = part.trim().split('=')
    if (name === COOKIE) return TOKEN_RE.test(value) ? value : null
  }
  return null
}

/** Gives this browser a new guest token. Over https, here or at a proxy in front, the cookie is Secure. */
export function setNewGuest(req, res) {
  const https = req.socket.encrypted || /^https\b/i.test(req.headers['x-forwarded-proto'] || '')
  res.setHeader('Set-Cookie', `${COOKIE}=${randomBytes(16).toString('hex')}; Path=/; Max-Age=${ONE_YEAR}; HttpOnly; SameSite=Lax${https ? '; Secure' : ''}`)
}

/** The guest's id in Pincast. A test app's key writes only for ids that start test_. */
export const actorId = (guest, key) => (key.startsWith('pck_test-') ? `test_${guest}` : guest)
