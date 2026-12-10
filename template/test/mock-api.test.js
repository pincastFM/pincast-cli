import { afterEach, describe, expect, it } from 'vitest'
import { MOCK_KEY, WRONG_KEY, startMockApi } from './mock-api.js'

// The stand-in answers each refusal with the code the API reference gives it, so a test written
// against it branches on code the way the app should against the real API.
let mock
afterEach(async () => { if (mock) await mock.close(); mock = null })

const read = async (path, key = MOCK_KEY) => {
  const res = await fetch(`${mock.url}${path}`, { headers: key ? { 'X-Pincast-Key': key } : {} })
  return { status: res.status, data: (await res.json()).data, retryAfter: res.headers.get('retry-after') }
}

describe('the mock API\'s refusals', () => {
  it('carry the code, field and fix the API reference gives each one', async () => {
    mock = await startMockApi({ sets: [] })
    const long = 'x'.repeat(256)
    const cases = [
      ['/sets/old-town-lanterns/collects?actor=a', null, 401, 'key_missing', 'X-Pincast-Key'],
      ['/sets/old-town-lanterns/collects?actor=a', WRONG_KEY, 403, 'key_invalid', 'X-Pincast-Key'],
      ['/sets/Old%20Town/collects?actor=a', MOCK_KEY, 400, 'set_id_invalid', 'set'],
      ['/sets/old-town-lanterns/collects', MOCK_KEY, 400, 'field_required', 'actor'],
      ['/sets/old-town-lanterns/collects?actor=a&actor=b&actor=c&actor=d', MOCK_KEY, 400, 'too_many_actors', 'actor'],
      [`/sets/old-town-lanterns/collects?actor=${long}`, MOCK_KEY, 400, 'field_invalid', 'actor'],
      ['/sets/old-town-lanterns/collects?actor=a', MOCK_KEY, 404, 'set_not_registered', 'set'],
    ]
    for (const [path, key, status, code, field] of cases) {
      const got = await read(path, key)
      expect({ path, status: got.status, code: got.data?.code, field: got.data?.field }).toEqual({ path, status, code, field })
      expect(got.data.fix).toBeTruthy()
    }
  })

  it('429 carries rate_limited and Retry-After', async () => {
    mock = await startMockApi({ limited: true })
    const got = await read('/sets/old-town-lanterns/collects?actor=a')
    expect([got.status, got.data.code, got.retryAfter]).toEqual([429, 'rate_limited', '7'])
  })

  it('counts the same actor sent twice once, as the API does', async () => {
    mock = await startMockApi()
    const got = await read('/sets/old-town-lanterns/collects?actor=a&actor=a&actor=a&actor=a')
    expect(got.status).toBe(200)
  })
})
