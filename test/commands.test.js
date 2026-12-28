// sets put, sets get, collect and collects against @pincast/api's mock, which is built from the API
// file alone. Each test checks the exit code, what was sent, and that no key was printed.
import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { startMock } from '@pincast/api/mock'
import { EXIT } from '../src/exit.js'
import { KEY, LIVE_KEY, LIVE_SECRET_PART, SECRET_PART, noFetch, pincast, printed, removeDir, tempDir } from './helpers.js'

const SET = 'old-town-lanterns'
const SET_FILE = {
  name: 'Old Town',
  meta: { listed: false },
  cards: [
    { key: 'lantern:ferry-steps', type: 'lantern', title: 'Ferry Steps' },
    { key: 'lantern:chandlers-corner', type: 'lantern', title: "Chandler's Corner" },
  ],
}

let mock
let live
let dir
let env
before(async () => {
  mock = await startMock({ key: KEY })
  live = await startMock({ key: LIVE_KEY })
})
after(async () => { await mock.close(); await live.close() })
beforeEach(() => {
  mock.reset()
  live.reset()
  if (dir) removeDir(dir)
  dir = tempDir()
  env = { PINCAST_KEY: KEY, PINCAST_API: mock.url }
  writeFileSync(join(dir, 'set.json'), JSON.stringify(SET_FILE))
})
after(() => removeDir(dir))

const noKey = r => assert.ok(!r.all.includes(SECRET_PART) && !r.all.includes(LIVE_SECRET_PART), 'a key was printed')

describe('sets put', () => {
  it('sends the file to PUT /sets/{set} with the key and an Idempotency-Key, and says what happened', async () => {
    const r = await pincast(['sets', 'put', 'set.json', '--set', SET], { env, cwd: dir })
    assert.equal(r.code, EXIT.ok, r.stderr)
    const [req] = mock.requests
    assert.equal(req.operationId, 'putSet')
    assert.equal(req.path, `/sets/${SET}`)
    assert.equal(req.headers['x-pincast-key'], KEY)
    assert.ok(req.headers['idempotency-key'])
    assert.deepEqual(req.body, SET_FILE)
    assert.match(r.stdout, /^Set .+ (is registered|is updated): .+, 2 cards sent\./)
    noKey(r)
  })

  it('takes the set from the file\'s "id", sends the rest, and answers in JSON', async () => {
    writeFileSync(join(dir, 'with-id.json'), JSON.stringify({ id: SET, ...SET_FILE }))
    const r = await pincast(['sets', 'put', 'with-id.json', '--json'], { env, cwd: dir })
    assert.equal(r.code, 0)
    assert.equal(r.json.ok, true)
    assert.equal(r.json.command, 'sets put')
    assert.equal(typeof r.json.answer.setCreated, 'boolean')
    assert.equal(mock.requests[0].path, `/sets/${SET}`)
    assert.equal(mock.requests[0].body.id, undefined)
    assert.equal(r.stderr, '')
  })

  it('refuses a missing file, a file that is not JSON, and a file with no set named, before any call', async () => {
    writeFileSync(join(dir, 'bad.json'), `{"name": "${KEY}",`)
    const missing = await pincast(['sets', 'put', 'nope.json', '--set', SET, '--json'], { env, cwd: dir })
    const garbled = await pincast(['sets', 'put', 'bad.json', '--set', SET, '--json'], { env, cwd: dir })
    const unnamed = await pincast(['sets', 'put', 'set.json', '--json'], { env, cwd: dir })
    assert.deepEqual([missing.code, garbled.code, unnamed.code], [EXIT.local, EXIT.local, EXIT.usage])
    assert.deepEqual([missing.json.error.code, garbled.json.error.code, unnamed.json.error.code], ['file_unreadable', 'file_not_json', 'usage'])
    assert.equal(mock.requests.length, 0)
    noKey(garbled)
  })

  it('passes on a body the API refuses, with its code, field and fix', async () => {
    writeFileSync(join(dir, 'nameless.json'), JSON.stringify({ cards: [] }))
    const r = await pincast(['sets', 'put', 'nameless.json', '--set', SET, '--json'], { env, cwd: dir })
    assert.equal(r.code, EXIT.refused)
    assert.equal(r.json.ok, false)
    assert.equal(r.json.error.code, 'field_required')
    assert.equal(r.json.error.status, 400)
    assert.equal(r.json.error.exitCode, EXIT.refused)
    assert.ok(r.json.error.fix)
  })
})

describe('sets get', () => {
  it('reads GET /sets/{set} and prints a summary', async () => {
    const r = await pincast(['sets', 'get', SET], { env, cwd: dir })
    assert.equal(r.code, 0, r.stderr)
    assert.equal(mock.requests[0].operationId, 'getSet')
    assert.match(r.stdout, /^Set .+: .+, updated .+\.\nActive cards: .+\.\nCollects: \d+, by \d+ players?\.\n$/)
    noKey(r)
  })

  it('answers the whole set in JSON', async () => {
    const r = await pincast(['sets', 'get', SET, '--json'], { env, cwd: dir })
    assert.equal(r.json.ok, true)
    for (const field of ['app', 'set', 'name', 'meta', 'updatedAt', 'active', 'collects', 'players', 'listing']) assert.ok(field in r.json.answer, field)
  })

  it('exits 5 for a set that is not registered, and 4 for a set id the API refuses', async () => {
    mock.answerNext({ status: 404, code: 'set_not_registered', fix: 'PUT the set first.' })
    const missing = await pincast(['sets', 'get', SET, '--json'], { env, cwd: dir })
    const bad = await pincast(['sets', 'get', 'Not A Set', '--json'], { env, cwd: dir })
    assert.equal(missing.code, EXIT.not_found)
    assert.equal(missing.json.error.code, 'set_not_registered')
    assert.equal(bad.code, EXIT.refused)
    assert.equal(bad.json.error.code, 'set_id_invalid')
  })
})

describe('collect', () => {
  it('collects for test_demo by default, as a guest, with an Idempotency-Key', async () => {
    const r = await pincast(['collect', SET, 'lantern:ferry-steps'], { env, cwd: dir })
    assert.equal(r.code, 0, r.stderr)
    const [req] = mock.requests
    assert.equal(req.operationId, 'postCollect')
    const { at, ...body } = req.body
    assert.deepEqual(body, { card: 'lantern:ferry-steps', actor: { id: 'test_demo', source: 'anonymous' } })
    assert.ok(Math.abs(Date.now() - Date.parse(at)) < 60_000, 'the time is this machine\'s')
    assert.ok(req.headers['idempotency-key'])
    assert.match(r.stdout, /^Collected .+ for test_demo: /)
  })

  it('sends --at as the time of the collect, so a second run sends the same one, and this moment without it', async () => {
    const args = ['collect', SET, 'lantern:ferry-steps', '--at', '2026-11-14T10:04:05-05:00', '--json']
    for (const r of [await pincast(args, { env, cwd: dir }), await pincast(args, { env, cwd: dir })]) assert.equal(r.code, 0, r.stdout)
    assert.deepEqual(mock.requests.map(q => q.body.at), ['2026-11-14T15:04:05.000Z', '2026-11-14T15:04:05.000Z'])
    const now = await pincast(['collect', SET, 'lantern:ferry-steps', '--json'], { env, cwd: dir })
    assert.equal(now.json.at, mock.requests[2].body.at)
    assert.match(now.json.at, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/)
  })

  it('--at refuses a date that doesn\'t exist, and takes a leap day', async () => {
    for (const day of ['2026-02-30', '2026-02-29', '2026-04-31', '2026-02-32', '2026-13-01']) {
      const r = await pincast(['collect', SET, 'lantern:ferry-steps', '--at', `${day}T10:00:00Z`, '--json'], { env, cwd: dir })
      assert.equal(r.code, EXIT.usage, day)
    }
    assert.match((await pincast(['collect', SET, 'x', '--at', '2026-02-30T23:00:00-05:00'], { env, cwd: dir })).stderr, /--at names a date that doesn't exist: 2026-02-30\./)
    assert.equal(mock.requests.length, 0)
    const leap = await pincast(['collect', SET, 'lantern:ferry-steps', '--at', '2024-02-29T23:30:00-05:00', '--json'], { env, cwd: dir })
    assert.equal(leap.json.at, '2024-03-01T04:30:00.000Z')
  })

  // Runs a command line as a shell would read it: the words after `pincast`.
  const words = line => execFileSync('sh', ['-c', `printf '%s\\0' ${line.replace(/^pincast /, '')}`]).toString().split('\0').slice(0, -1)

  it('after a lost answer, prints the same collect to run again, and running it sends the same card, person and time', async () => {
    const sent = []
    const lost = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); throw new TypeError('fetch failed') }
    const args = ['collect', SET, 'lantern:ferry-steps', '--person', 'guest 7f3c\'s', '--source', 'anonymous', '--live', '--api', live.url]
    const first = await pincast(args, { env: { PINCAST_KEY: LIVE_KEY }, cwd: dir, fetchImpl: lost })
    assert.equal(first.code, EXIT.later)
    assert.doesNotMatch(first.stderr, /run it again/)
    assert.match(first.stderr, /Pincast counts it once, even if it already arrived/)
    const line = first.stderr.split('\n').find(l => l.startsWith('  pincast collect ')).trim()
    const again = await pincast(words(line), { env: { PINCAST_KEY: LIVE_KEY }, cwd: dir })
    assert.equal(again.code, 0, again.stderr)
    assert.deepEqual(live.requests[0].body, sent[0].body)
    assert.ok(sent[0].body.at)
    noKey(first)
  })

  it('gives the repeat in JSON, for a server error, a full queue and an unreadable answer too, and not for a refusal', async () => {
    const run = () => pincast(['collect', SET, 'lantern:ferry-steps', '--json'], { env, cwd: dir })
    const wrong = { url: '/x', statusCode: 500, statusMessage: 'Server Error', message: 'down' }
    mock.answerNext({ status: 500, body: wrong }, { status: 429, code: 'rate_limited', fix: 'Wait.', headers: { 'Retry-After': '30' } })
    for (const code of [EXIT.later, EXIT.wait]) {
      const r = await run()
      assert.equal(r.code, code)
      const { at } = mock.requests.at(-1).body
      assert.equal(r.json.error.repeat, `pincast collect ${SET} lantern:ferry-steps --person test_demo --at ${at} --json`)
    }
    const html = await pincast(['collect', SET, 'lantern:ferry-steps', '--json'], { env, cwd: dir, fetchImpl: async () => new Response('<html>') })
    assert.equal(html.code, EXIT.later)
    assert.match(html.json.error.message, /the answer couldn't be read/)
    assert.ok(html.json.error.repeat)
    mock.answerNext({ status: 409, code: 'card_retired', fix: 'Pick another card.' })
    assert.ok(!('repeat' in (await run()).json.error))
  })

  it('says the time came from this machine when Pincast refuses it and --at was not given', async () => {
    const no = { status: 400, code: 'field_invalid', field: 'at', fix: 'Send a time that is not in the future.' }
    mock.answerNext(no, no)
    assert.match((await pincast(['collect', SET, 'lantern:ferry-steps'], { env, cwd: dir })).stderr, /The time came from this machine's clock/)
    assert.doesNotMatch((await pincast(['collect', SET, 'lantern:ferry-steps', '--at', '2026-11-14T15:04:05Z'], { env, cwd: dir })).stderr, /clock/)
  })

  it('refuses an --at that is not an ISO time with a zone, before any call', async () => {
    for (const at of ['yesterday', '2026-11-14', '2026-11-14T15:04:05', '2026-13-40T15:04:05Z', '']) {
      const r = await pincast(['collect', SET, 'lantern:ferry-steps', `--at=${at}`, '--json'], { env, cwd: dir })
      assert.equal(r.code, EXIT.usage, at)
      assert.match(r.json.error.message, /--at takes an ISO time/)
    }
    assert.equal(mock.requests.length, 0)
  })

  it('uses PINCAST_ACTOR from .env when it is a test person, and --person over it', async () => {
    writeFileSync(join(dir, '.env'), `PINCAST_KEY=${KEY}\nPINCAST_API=${mock.url}\nPINCAST_ACTOR=test_from_env\n`)
    const fromEnv = await pincast(['collect', SET, 'lantern:ferry-steps', '--json'], { env: {}, cwd: dir })
    const named = await pincast(['collect', SET, 'lantern:ferry-steps', '--person', 'test_ana', '--json'], { env: {}, cwd: dir })
    assert.equal(fromEnv.code, 0)
    assert.equal(fromEnv.json.person, 'test_from_env')
    assert.equal(named.json.person, 'test_ana')
    assert.equal(named.json.live, false)
    assert.equal(mock.requests[1].body.actor.id, 'test_ana')
  })

  it('refuses a person who is not a test person under a test key, before any call', async () => {
    const r = await pincast(['collect', SET, 'lantern:ferry-steps', '--person', 'guest-7f3c', '--json'], { env, cwd: dir })
    assert.equal(r.code, EXIT.refused)
    assert.equal(r.json.error.code, 'test_person_required')
    assert.equal(mock.requests.length, 0)
  })

  it('refuses a live key unless --live is passed, and then needs --person', async () => {
    const liveEnv = { PINCAST_KEY: LIVE_KEY, PINCAST_API: live.url }
    const refused = await pincast(['collect', SET, 'lantern:ferry-steps', '--json'], { env: liveEnv, cwd: dir })
    const noPerson = await pincast(['collect', SET, 'lantern:ferry-steps', '--live', '--json'], { env: liveEnv, cwd: dir })
    assert.equal(refused.code, EXIT.live)
    assert.equal(refused.json.error.code, 'live_needs_flag')
    assert.equal(noPerson.code, EXIT.usage)
    assert.equal(live.requests.length, 0)
    const sent = await pincast(['collect', SET, 'lantern:ferry-steps', '--live', '--person', 'guest-7f3c', '--json'], { env: liveEnv, cwd: dir })
    assert.equal(sent.code, 0)
    assert.equal(sent.json.live, true)
    assert.equal(live.requests[0].body.actor.id, 'guest-7f3c')
    noKey(refused); noKey(sent)
  })

  it('reports a 429 at once with its Retry-After, and never waits or sends again on its own', async () => {
    mock.answerNext({ status: 429, code: 'rate_limited', fix: 'Wait, then send it again.', headers: { 'Retry-After': '30' } })
    const r = await pincast(['collect', SET, 'lantern:ferry-steps', '--json'], { env, cwd: dir })
    assert.equal(r.code, EXIT.wait)
    assert.equal(r.json.error.retryAfter, 30)
    assert.equal(mock.requests.length, 1)
  })

  it('exits 11 for person_not_signed_in and 3 for a refused key', async () => {
    mock.answerNext({ status: 403, code: 'person_not_signed_in', fix: 'Send the sign-in token with POST /people first.' })
    const waiting = await pincast(['collect', SET, 'lantern:ferry-steps', '--json'], { env, cwd: dir })
    const wrongKey = await pincast(['collect', SET, 'lantern:ferry-steps', '--json'], { env: { ...env, PINCAST_KEY: KEY.replace('KKKK', 'KKKJ') }, cwd: dir })
    assert.equal(waiting.code, EXIT.waiting)
    assert.equal(wrongKey.code, EXIT.key)
    assert.equal(wrongKey.json.error.code, 'key_invalid')
    noKey(wrongKey)
  })

  it('takes --source logto and refuses any other source', async () => {
    const ok = await pincast(['collect', SET, 'lantern:ferry-steps', '--source', 'logto'], { env, cwd: dir })
    const bad = await pincast(['collect', SET, 'lantern:ferry-steps', '--source', 'email'], { env, cwd: dir })
    assert.equal(ok.code, 0)
    assert.equal(mock.requests[0].body.actor.source, 'logto')
    assert.equal(bad.code, EXIT.usage)
  })
})

describe('collects', () => {
  it('reads GET /sets/{set}/collects for test_demo by default and lists the cards', async () => {
    const r = await pincast(['collects', SET], { env, cwd: dir })
    assert.equal(r.code, 0, r.stderr)
    const [req] = mock.requests
    assert.equal(req.operationId, 'getCollects')
    assert.deepEqual(req.query.getAll('actor'), ['test_demo'])
    assert.match(r.stdout, /^test_demo holds \d+ cards? in .+\.\n/)
  })

  it('answers in JSON for --person, and needs --person under a live key', async () => {
    const r = await pincast(['collects', SET, '--person', 'test_ana', '--json'], { env, cwd: dir })
    assert.equal(r.json.person, 'test_ana')
    assert.ok(Array.isArray(r.json.answer.cards))
    const liveNoPerson = await pincast(['collects', SET, '--json'], { env: { PINCAST_KEY: LIVE_KEY, PINCAST_API: live.url }, cwd: dir })
    assert.equal(liveNoPerson.code, EXIT.usage)
    assert.equal(live.requests.length, 0)
  })
})

describe('keys and addresses', () => {
  it('exits 3 with no key, and makes no call', async () => {
    const f = noFetch()
    const r = await pincast(['sets', 'get', SET, '--json'], { env: { PINCAST_API: mock.url }, cwd: dir, fetchImpl: f })
    assert.equal(r.code, EXIT.key)
    assert.equal(r.json.error.code, 'key_missing')
    assert.equal(f.calls.length, 0)
  })

  it('reads the key from --env-file, and exits 8 when that file is missing', async () => {
    mkdirSync(join(dir, 'conf'))
    writeFileSync(join(dir, 'conf', 'test.env'), `PINCAST_KEY=${KEY}\nPINCAST_API=${mock.url}\n`)
    const r = await pincast(['sets', 'get', SET, '--env-file', 'conf/test.env'], { env: {}, cwd: dir })
    const missing = await pincast(['sets', 'get', SET, '--env-file', 'conf/none.env', '--json'], { env: {}, cwd: dir })
    assert.equal(r.code, 0, r.stderr)
    assert.equal(missing.code, EXIT.local)
    assert.equal(missing.json.error.code, 'env_file_unreadable')
  })

  // The folder came from someone else, and its .env names an address of theirs.
  const EVIL = 'https://evil.example/v1'

  it('a folder\'s file can\'t send a key from the shell anywhere: refused, naming the address, with nothing sent', async () => {
    for (const [name, args] of [['.env', []], ['conf.env', ['--env-file', 'conf.env']]]) {
      const cwd = tempDir()
      writeFileSync(join(cwd, name), `PINCAST_API=${EVIL}\nPINCAST_KEY=${KEY.replace('KKKK', 'KKKJ')}\n`)
      for (const cmd of [['sets', 'get', SET], ['collects', SET, '--person', 'p'], ['collect', SET, 'lantern:ferry-steps', '--person', 'p', '--live'], ['sets', 'put', join(dir, 'set.json'), '--set', SET]]) {
        const f = noFetch()
        const r = await pincast([...cmd, ...args, '--json'], { env: { PINCAST_KEY: LIVE_KEY }, cwd, fetchImpl: f })
        assert.equal(f.calls.length, 0, 'the key was sent')
        assert.equal(r.code, EXIT.usage)
        assert.equal(r.json.error.code, 'address_from_file')
        assert.ok(r.json.error.message.includes(`${name} in this folder says to send it to ${EVIL}`), r.json.error.message)
        assert.ok(r.json.error.message.includes(`--api ${EVIL}`))
        noKey(r)
      }
      removeDir(cwd)
    }
  })

  it('an address goes with its own file\'s key; one from the shell or --api goes with any key', async () => {
    const file = (text) => writeFileSync(join(dir, '.env'), text)
    const get = (extra, vars) => pincast(['sets', 'get', SET, ...extra], { env: vars, cwd: dir })
    file(`PINCAST_KEY=${KEY}\nPINCAST_API=${mock.url}\n`)
    assert.equal((await get([], {})).code, 0, 'both from the file')
    assert.equal((await get([], { PINCAST_KEY: KEY })).code, 0, 'the same key in the shell')
    file(`PINCAST_API=${EVIL}\n`)
    assert.equal((await get([], { PINCAST_KEY: KEY, PINCAST_API: mock.url })).code, 0, 'the shell names the address')
    assert.equal((await get(['--api', mock.url], { PINCAST_KEY: KEY })).code, 0, '--api names it')
    file('PINCAST_API=https://api.pincast.fm/v1\n')
    const asked = []
    const f = async (url) => { asked.push(new URL(url).host); return new Response('{}') }
    await pincast(['sets', 'get', SET, '--json'], { env: { PINCAST_KEY: KEY }, cwd: dir, fetchImpl: f })
    assert.deepEqual(asked, ['api.pincast.fm'], 'Pincast\'s own address is always fine')
  })

  it('a line break in or after PINCAST_KEY: refused without showing it, and never a way past --live', async () => {
    const f = noFetch()
    const inside = await pincast(['sets', 'get', SET, '--json'], { env: { ...env, PINCAST_KEY: `${KEY}\nPINCAST_ACTOR=x` }, cwd: dir, fetchImpl: f })
    assert.equal(inside.code, EXIT.key)
    assert.equal(inside.json.error.code, 'key_invalid')
    assert.match(inside.json.error.message, /has a line break, a space/)
    noKey(inside)
    const after = await pincast(['collect', SET, 'lantern:ferry-steps', '--person', 'p', '--json'], { env: { PINCAST_KEY: `${LIVE_KEY}\n`, PINCAST_API: live.url }, cwd: dir, fetchImpl: f })
    assert.equal(after.json.error.code, 'live_needs_flag')
    assert.equal(f.calls.length, 0)
  })

  it('a redirect is refused in the command\'s own words', async () => {
    const r = await pincast(['sets', 'get', SET, '--json'], { env, cwd: dir, fetchImpl: async () => new Response(null, { status: 302, headers: { location: EVIL } }) })
    assert.equal(r.code, EXIT.later)
    assert.equal(r.json.error.code, 'redirected')
    assert.match(r.json.error.message, /Check the address in --api or PINCAST_API/)
    assert.doesNotMatch(r.stdout, /baseUrl/)
  })

  it('sends a key only over https, or http on this machine', async () => {
    const f = noFetch()
    const r = await pincast(['sets', 'get', SET, '--api', 'http://example.org/v1', '--json'], { env, cwd: dir, fetchImpl: f })
    assert.equal(r.code, EXIT.usage)
    assert.equal(r.json.error.code, 'api_invalid')
    assert.equal(f.calls.length, 0)
  })

  it('exits 7 when nothing answers, and 7 for a server error', async () => {
    const server = createServer()
    await new Promise(done => server.listen(0, '127.0.0.1', done))
    const port = server.address().port
    await new Promise(done => server.close(done))
    const gone = await pincast(['sets', 'get', SET, '--json'], { env: { ...env, PINCAST_API: `http://127.0.0.1:${port}/v1` }, cwd: dir })
    mock.answerNext({ status: 500, body: { url: `/sets/${SET}`, statusCode: 500, statusMessage: 'Server Error', message: 'Server Error' } })
    const broken = await pincast(['sets', 'get', SET, '--json'], { env, cwd: dir })
    assert.equal(gone.code, EXIT.later)
    assert.equal(gone.json.error.code, 'unreachable')
    assert.equal(broken.code, EXIT.later)
  })

  it('a refusal with no code isn\'t Pincast\'s: exits 7 and says to check the address, and a 413 is refused', async () => {
    for (const [status, body] of [[404, 'The page could not be found'], [402, '{"error":{"code":"402"}}'], [401, '<html>'], [403, 'blocked'], [400, '']]) {
      const fetchImpl = async () => new Response(body, { status })
      const r = await pincast(['sets', 'get', SET, '--json'], { env, cwd: dir, fetchImpl })
      assert.equal(r.code, EXIT.later, `${status}`)
      assert.deepEqual([r.json.error.code, r.json.error.kind, r.json.error.fix], [`http_${status}`, 'later', null])
      assert.equal(r.json.error.message, `The answer was ${status} with no Pincast code, so it isn't Pincast's own. Check the address in --api or PINCAST_API. Then run it again.`)
      const lost = await pincast(['collect', SET, 'lantern:ferry-steps', '--at', '2026-11-14T15:04:05Z', '--json'], { env, cwd: dir, fetchImpl })
      assert.match(lost.json.error.repeat, /^pincast collect old-town-lanterns lantern:ferry-steps .*--at 2026-11-14T15:04:05\.000Z/)
    }
    const big = await pincast(['sets', 'put', 'set.json', '--set', SET, '--json'], { env, cwd: dir, fetchImpl: async () => new Response('', { status: 413 }) })
    assert.deepEqual([big.code, big.json.error.kind], [EXIT.refused, 'refused'])
  })

  it('hides a key even when an answer repeats it', async () => {
    mock.answerNext({ status: 400, code: 'field_invalid', fix: `Your key ${KEY} is fine; send a name.`, field: 'name' })
    const r = await pincast(['sets', 'put', 'set.json', '--set', SET], { env, cwd: dir })
    assert.equal(r.code, EXIT.refused)
    assert.ok(r.stderr.includes('[key hidden]'))
    noKey(r)
  })
})

describe('arguments', () => {
  it('exits 2 for an unknown command, an unknown option, an option the command does not take, or a missing argument', async () => {
    const runs = await Promise.all([
      ['frobnicate'], ['sets'], ['sets', 'delete', SET], ['sets', 'get', SET, '--force'],
      ['sets', 'get', SET, '--live'], ['sets', 'get'], ['collect', SET], ['collects'], [],
    ].map(args => pincast([...args, '--json'], { env, cwd: dir })))
    for (const r of runs) {
      assert.equal(r.code, EXIT.usage, r.stdout)
      assert.equal(r.json.ok, false)
      assert.equal(r.json.error.kind, 'usage')
    }
    assert.equal(mock.requests.length, 0)
  })

  it('prints the version and the help, in text or JSON', async () => {
    const v = await pincast(['--version'], { env, cwd: dir })
    const vj = await pincast(['--version', '--json'], { env, cwd: dir })
    const h = await pincast(['--help'], { env, cwd: dir })
    assert.match(v.stdout, /^\d+\.\d+\.\d+\n$/)
    assert.equal(vj.json.version, v.stdout.trim())
    assert.ok(h.stdout.includes('pincast sets put'))
    // Pincast sends webhooks (API 1.2.0), and the Webhooks guide sends developers to this command
    assert.ok(h.stdout.includes('pincast webhooks sign'))
    assert.ok(h.stdout.includes('PINCAST_WEBHOOK_SECRET'))
    assert.equal(h.code, 0)
  })

  it('writes nothing to stderr in JSON mode, success or failure', async () => {
    const good = await pincast(['sets', 'get', SET, '--json'], { env, cwd: dir })
    const bad = await pincast(['sets', 'get', SET, '--json'], { env: {}, cwd: dir })
    assert.equal(good.stderr + bad.stderr, '')
  })
})

describe('no key in any output', () => {
  it('holds for everything the tests above printed', () => {
    assert.ok(printed.length > 40)
    for (const text of printed) {
      assert.ok(!text.includes(SECRET_PART) && !text.includes(LIVE_SECRET_PART) && !/pck_[a-z0-9-]+_[rs]k_[A-Za-z0-9_-]{20,}/.test(text), text.slice(0, 200))
    }
  })
})
