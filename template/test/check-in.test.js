// @vitest-environment jsdom
import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { CODES, checkInRoute, recordCheckIn } from '../server/check-in.js'
import { set } from '../server/collection.js'
import { actorId } from '../server/guest.js'
import { collectionRoute } from '../server/route.js'
import App from '../src/App.vue'
import { checkIn } from '../src/check-in.js'
import { MOCK_KEY, startMockApi } from './mock-api.js'

const TEST_KEY = 'pck_test-abcdefghij_mock0secret0mock0secret'
const GUEST = 'a'.repeat(32)
const now = () => new Date().toISOString()
const realFetch = fetch

let open = []
afterEach(async () => {
  vi.unstubAllGlobals()
  localStorage.clear()
  await Promise.all(open.map(s => s.close()))
  open = []
})
const mockApi = async (options) => { const mock = await startMockApi(options); open.push(mock); return mock }
const envFor = mock => ({ PINCAST_KEY: MOCK_KEY, PINCAST_API: mock.url })

// The app's two routes over HTTP, and a browser that keeps the cookie they set.
async function startApp(env) {
  const collection = collectionRoute(env)
  const checkInTo = checkInRoute(env)
  const server = createServer((req, res) => (req.url.startsWith('/api/check-in') ? checkInTo : collection)(req, res))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const app = { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) }
  open.push(app)
  return app
}
function browser(app) {
  let cookie = ''
  const call = async (path, options = {}) => {
    const res = await realFetch(app.url + path, { ...options, headers: { ...options.headers, ...(cookie && { cookie }) } })
    const set = res.headers.get('set-cookie')
    if (set) cookie = set.split(';')[0]
    return Object.assign(res, { setCookie: set })
  }
  return {
    call,
    guest: () => cookie.split('=')[1],
    held: async () => (await (await call('/api/collection')).json()).collection.cards.filter(c => c.held).map(c => c.title),
  }
}

describe('the codes', () => {
  it('name each active card in data/set.json once', () => {
    const active = set.cards.filter(c => c.status !== 'retired' && c.type !== 'experience').map(c => c.key)
    expect([...CODES.values()].sort(), 'CODES in server/check-in.js and the cards in data/set.json').toEqual(active.sort())
  })

  it('are checked before any call, in either case', async () => {
    const noCall = () => { throw new Error('no call') }
    expect((await recordCheckIn({ PINCAST_KEY: MOCK_KEY }, GUEST, { code: 'nope', at: now() }, noCall)).status).toBe(422)
    expect((await recordCheckIn({}, GUEST, null, noCall)).status).toBe(422)
    expect((await recordCheckIn({}, GUEST, { code: ' bell ', at: now() }, noCall)).body).toEqual({ recorded: false, title: 'Bell Yard' })
  })
})

describe('a check-in', () => {
  it('records the card for this browser\'s guest, and the table shows it', async () => {
    const mock = await mockApi()
    const a = browser(await startApp(envFor(mock)))
    const first = await a.call('/api/collection')
    expect(first.setCookie).toMatch(/^pincast_guest=[0-9a-f]{32}; Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax$/)

    const at = now()
    const res = await a.call('/api/check-in', { method: 'POST', body: JSON.stringify({ code: 'BELL', at, actor: 'someone-else' }) })
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ recorded: true, title: 'Bell Yard', first: true })
    expect(text).not.toContain(MOCK_KEY)
    const { key, body, retryKey } = mock.calls.at(-1)
    expect(key).toBe(MOCK_KEY)
    expect(body).toEqual({ card: 'lantern:bell-yard', actor: { id: actorId(a.guest(), MOCK_KEY), source: 'anonymous' }, at })
    expect(retryKey).toMatch(/^[0-9a-f]{64}$/)
    expect(await a.held()).toEqual(['Bell Yard'])
  })

  it('gives each browser its own person', async () => {
    const mock = await mockApi()
    const app = await startApp(envFor(mock))
    const [a, b] = [browser(app), browser(app)]
    await a.call('/api/collection')
    await b.call('/api/collection')
    await a.call('/api/check-in', { method: 'POST', body: JSON.stringify({ code: 'BELL', at: now() }) })
    await b.call('/api/check-in', { method: 'POST', body: JSON.stringify({ code: 'WICK', at: now() }) })
    expect(a.guest()).not.toBe(b.guest())
    expect(await a.held()).toEqual(['Bell Yard'])
    expect(await b.held()).toEqual(['The Last Wick'])
  })

  it('names a test person under a test key, and the guest itself under a live one', () => {
    expect(actorId(GUEST, TEST_KEY)).toBe(`test_${GUEST}`)
    expect(actorId(GUEST, 'pck_lantern-walk_mock0secret0mock0secret')).toBe(GUEST)
  })

  it('never makes a guest itself, and refuses a cookie this server did not make', async () => {
    const mock = await mockApi()
    const app = await startApp(envFor(mock))
    for (const cookie of ['', 'pincast_guest=someone-else']) {
      const res = await fetch(`${app.url}/api/check-in`, { method: 'POST', headers: { cookie }, body: JSON.stringify({ code: 'BELL', at: now() }) })
      expect(res.status).toBe(409)
      expect(res.headers.get('set-cookie')).toBeNull()
    }
    expect(mock.calls).toHaveLength(0)
  })

  it('refuses a missing, old or future time instead of filling one in', async () => {
    const mock = await mockApi()
    const day = 24 * 60 * 60 * 1000
    for (const at of [undefined, '', 'soon', new Date(Date.now() - day - 60_000), new Date(Date.now() + 10 * 60_000)]) {
      expect((await recordCheckIn(envFor(mock), GUEST, { code: 'BELL', at })).status, String(at)).toBe(400)
    }
    expect(mock.calls).toHaveLength(0)
  })

  it('refuses a body that is not JSON or is too long, and any method but POST', async () => {
    const app = await startApp({})
    const post = body => fetch(`${app.url}/api/check-in`, { method: 'POST', body })
    expect((await post('code=BELL')).status).toBe(422)
    expect((await post(JSON.stringify({ code: 'BELL', at: now(), more: 'x'.repeat(2000) }))).status).toBe(422)
    const get = await fetch(`${app.url}/api/check-in`)
    expect([get.status, get.headers.get('allow')]).toEqual([405, 'POST'])
  })
})

describe('the page\'s check-in, when an answer gets lost', () => {
  it.each([
    ['never arrives', () => { throw new TypeError('Failed to fetch') }],
    ['is cut off', async res => new Response((await res.text()).slice(0, 20))],
    ['is empty', () => new Response('')],
    ['is a proxy\'s page', () => new Response('<!doctype html><title>Sign in</title>')],
    ['is a 429', () => Response.json({ error: 'Send the code again.' }, { status: 429 })],
    ['is a 502', () => Response.json({ error: 'Send the code again.' }, { status: 502 })],
  ])('%s: sends the same time again, so the card counts once', async (_, lose) => {
    const mock = await mockApi()
    const a = browser(await startApp(envFor(mock)))
    await a.call('/api/collection')

    // The server records the first check-in, and its whole answer never reaches the page.
    let lost = true
    vi.stubGlobal('fetch', async (path, options) => {
      const res = await a.call(path, options)
      return lost ? lose(res) : res
    })
    await expect(checkIn('bell')).rejects.toThrow('Send the code again')
    lost = false
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(await checkIn('BELL ')).toEqual({ recorded: true, title: 'Bell Yard', first: true })

    const sent = mock.calls.filter(c => c.method === 'POST')
    expect(sent).toHaveLength(2)
    expect(sent[1].body).toEqual(sent[0].body)
    expect(sent[1].retryKey).toBe(sent[0].retryKey)
    const { cards } = await (await realFetch(`${mock.url}/sets/old-town-lanterns/collects?actor=${sent[0].body.actor.id}`, { headers: { 'X-Pincast-Key': MOCK_KEY } })).json()
    expect(cards.map(c => [c.key, c.count])).toEqual([['lantern:bell-yard', 1]])
  })

  it('takes a new time once the server has answered', async () => {
    const times = []
    vi.stubGlobal('fetch', async (path, { body }) => { times.push(JSON.parse(body).at); return Response.json({ recorded: true, title: 'Bell Yard', first: true }) })
    await checkIn('BELL')
    await new Promise(resolve => setTimeout(resolve, 5))
    await checkIn('BELL')
    expect(times[1]).not.toBe(times[0])
  })
})

describe('the page, when a code is sent before it has the cards', () => {
  it.each([
    ['is still on its way', () => new Promise(resolve => setTimeout(resolve, 50))],
    ['failed', () => { throw new TypeError('Failed to fetch') }],
  ])('the first load %s: waits for a load, which makes the guest, then collects', async (_, first) => {
    const mock = await mockApi()
    const a = browser(await startApp(envFor(mock)))
    let loads = 0
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    vi.stubGlobal('fetch', async (path, options) => {
      if (path === '/api/collection' && ++loads === 1) await first()
      return a.call(path, options)
    })

    const page = document.createElement('div')
    const app = createApp(App)
    app.mount(page)
    open.push({ close: () => app.unmount() })
    const code = page.querySelector('#code')
    code.value = 'bell'
    code.dispatchEvent(new Event('input'))
    page.querySelector('form').dispatchEvent(new Event('submit'))

    const said = page.querySelector('.lantern-check-in [role="status"]')
    await vi.waitFor(() => expect(said.textContent).not.toBe(''))
    expect(said.textContent).toBe('You collected Bell Yard.')
    expect(mock.calls.map(c => c.method), 'the collect, then a load that shows it').toEqual(['POST', 'GET'])
    expect(await a.held()).toEqual(['Bell Yard'])
  })
})
