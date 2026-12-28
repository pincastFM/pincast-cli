// The pincast command. main() reads the arguments, runs one command and answers its exit code. It never
// prompts, never reads standard input, and passes every line it prints through hide(), so a key or a
// webhook secret can't reach the terminal even by mistake. No error's own message is ever printed:
// a JSON parse error can quote its input.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs, parseEnv } from 'node:util'
import { Pincast, PincastError, isTestPerson, keyInfo } from '@pincast/api'
import { EXIT, exitCodeOf, isUnnamed, kindOf } from './exit.js'
import { apiBase, createApp, DEFAULT_API, DEFAULT_FOLDER, firstRunResult, hideKeys, nextSteps, SENDING, shellWord, Stop, successText, TEST_PERSON } from './init/index.js'
import * as signin from './signin.js'
import { EVENT_TYPES, ID_RE, USER_AGENT as WEBHOOK_AGENT, isLocalAddress, newEventId, sampleEvent, secretBytes, signedHeaders } from './webhooks.js'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
export const VERSION = pkg.version
const USER_AGENT = `pincast-cli/${VERSION}`

export const hide = text => hideKeys(text).replace(/whsec_[A-Za-z0-9+/=]+/g, '[secret hidden]')
  .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[token hidden]')

export const USAGE = `pincast ${VERSION}: the Pincast command.

  pincast init [folder]             Make a Placecard app with its own test key
  pincast sets put <file> [--set <set>]
                                    Register or update a set from a JSON file
  pincast sets get <set>            Read a set
  pincast collect <set> <card> [--person <id>] [--at <time>] [--source anonymous|logto] [--live]
                                    Record a collect, for a test person by default
  pincast collects <set> [--person <id>]
                                    Read the cards a person holds in a set
  pincast webhooks sign --to <local address> [--type <event>] [--event <file>] [--print]
                                    Sign a sample event and post it to your receiver
  pincast login                     Sign in with your Pincast account at id.pincast.fm
  pincast apps                      List the apps you own (needs pincast login)
  pincast logout                    Sign out on this machine

Every command takes --json, and then prints one JSON object.
The key comes from PINCAST_KEY, in the environment or in .env in this folder
(or the file named by --env-file). It is never printed.
The webhook secret comes from PINCAST_WEBHOOK_SECRET the same way.
login keeps its session in ~/.config/pincast/session.json (mode 600), never printed.
--api <address> or PINCAST_API points the command at another copy of the API.
PINCAST_API in .env is used only with a key from the same file, and never by init or login.
`

const OPTIONS = {
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'v' },
  api: { type: 'string' },
  'env-file': { type: 'string' },
  set: { type: 'string' },
  person: { type: 'string' },
  at: { type: 'string' },
  source: { type: 'string' },
  live: { type: 'boolean' },
  to: { type: 'string' },
  type: { type: 'string' },
  event: { type: 'string' },
  id: { type: 'string' },
  timestamp: { type: 'string' },
  print: { type: 'boolean' },
}
const COMMON = ['json', 'help', 'version', 'api', 'env-file']
const ALLOWED = {
  init: [],
  'sets put': ['set'],
  'sets get': [],
  collect: ['person', 'at', 'source', 'live'],
  collects: ['person'],
  'webhooks sign': ['to', 'type', 'event', 'id', 'timestamp', 'print'],
  login: [],
  logout: [],
  apps: [],
}

const usage = message => new Stop(message, EXIT.usage, 'usage')

const filled = vars => Object.fromEntries(Object.entries(vars).filter(([, v]) => v != null && v !== ''))

/**
 * The settings: the environment first, then .env (or --env-file). Values are read, never printed. It also
 * answers the two apart, because the file comes with the folder, and a folder can be anyone's: the file
 * never decides where a key or a sign-in it doesn't hold is sent.
 */
function settings(env, cwd, envFile) {
  let file = {}
  const path = resolve(cwd, envFile ?? '.env')
  let text = null
  try {
    text = readFileSync(path, 'utf8')
  } catch (e) {
    if (envFile || e.code !== 'ENOENT') throw new Stop(`Couldn't read ${envFile ?? '.env'} (${e.code ?? 'read failed'}).`, EXIT.local, 'env_file_unreadable')
  }
  if (text != null) {
    try {
      file = parseEnv(text)
    } catch {
      throw new Stop(`${envFile ?? '.env'} couldn't be read as an env file.`, EXIT.local, 'env_file_unreadable')
    }
  }
  const shell = filled(env)
  return { conf: { ...file, ...shell }, shell, file: filled(file), fileName: envFile ?? '.env' }
}

function readJsonFile(cwd, file) {
  let text
  try {
    text = readFileSync(resolve(cwd, file))
  } catch (e) {
    throw new Stop(`Couldn't read ${file} (${e.code ?? 'read failed'}).`, EXIT.local, 'file_unreadable')
  }
  try {
    return { bytes: text, value: JSON.parse(text.toString('utf8')) }
  } catch {
    throw new Stop(`${file} isn't JSON.`, EXIT.local, 'file_not_json')
  }
}

/** The address the person at the terminal chose, with --api or PINCAST_API in the shell. Null when neither is set. */
function chosenBase({ opts, shell }) {
  const { base, custom } = apiBase({ '--api': opts.api, PINCAST_API: shell.PINCAST_API }, ['--api', 'PINCAST_API'])
  return custom ? base : null
}

/** The address the env file names, checked the same way. Null when it names none. */
function fileBase({ file }) {
  const { base, custom } = apiBase({ PINCAST_API: file.PINCAST_API }, ['PINCAST_API'])
  return custom ? base : null
}

/** Where a call with this key goes. The env file's address counts only for the file's own key. */
function keyBase(ctx, key) {
  const chosen = chosenBase(ctx)
  if (chosen) return chosen
  const named = fileBase(ctx)
  if (!named || named === DEFAULT_API) return DEFAULT_API
  if (ctx.file.PINCAST_KEY?.trim() === key) return named
  throw new Stop(`PINCAST_KEY comes from your shell, and ${ctx.fileName} in this folder says to send it to ${named}. A file can't choose where your key goes, so nothing was sent. If you trust that address, add --api ${named}. To call Pincast itself, add --api ${DEFAULT_API}.`, EXIT.usage, 'address_from_file')
}

/** Where a call with the sign-in goes: only the address pincast login was run for. */
function sessionBase(ctx, session) {
  const mine = session.api ?? DEFAULT_API
  const chosen = chosenBase(ctx)
  if (chosen && chosen !== mine) {
    throw new Stop(`Your sign-in is for ${mine}, so it wasn't sent to ${chosen}. To sign in for that address, run pincast login --api ${chosen}. To use the sign-in you have, add --api ${mine}.`, EXIT.usage, 'address_not_signed_in')
  }
  const named = chosen ? null : fileBase(ctx)
  if (named && named !== mine) {
    throw new Stop(`Your sign-in is for ${mine}, and ${ctx.fileName} in this folder names ${named}. A file can't choose where your sign-in goes, so nothing was sent. To list your apps, add --api ${mine}.`, EXIT.usage, 'address_from_file')
  }
  return mine
}

function client(ctx) {
  // Trimmed, as the client does, so a line break after a live key can't hide that it is one.
  const key = ctx.conf.PINCAST_KEY?.trim() || null
  if (!key) {
    throw new Stop('No key. Set PINCAST_KEY, or run this in a folder whose .env holds it. pincast init makes an app with a test key.', EXIT.key, 'key_missing')
  }
  const base = keyBase(ctx, key)
  return { api: new Pincast({ key, baseUrl: base, fetch: ctx.fetchImpl, retries: 0, timeoutMs: 30_000 }), info: keyInfo(key), base }
}

/** The same collect as a command: the same card, person and time, which Pincast counts once. */
function repeatCommand({ opts }, { set, card, id, at }) {
  const word = w => (/^[A-Za-z0-9._/:@+-]+$/.test(w) ? w : shellWord(w))
  const options = [
    ['person', id], ['source', opts.source], ['at', at], ['live', opts.live], ['api', opts.api], ['env-file', opts['env-file']], ['json', opts.json],
  ].filter(([, v]) => v)
  return ['pincast', 'collect', word(set), word(card), ...options.flatMap(([name, v]) => (v === true ? [`--${name}`] : [`--${name}`, word(v)]))].join(' ')
}

/** The person for collect and collects: --person, else PINCAST_ACTOR when it is a test person, else test_demo. */
function person(opts, conf, info) {
  if (opts.person != null) {
    if (!opts.person.trim()) throw usage('--person needs an id.')
    return opts.person
  }
  if (info && !info.test) throw usage('This is a live key, so name the person with --person.')
  return isTestPerson(conf.PINCAST_ACTOR) ? conf.PINCAST_ACTOR : TEST_PERSON
}

// --at, as the ISO time the API takes. A time with no zone would mean another moment on another machine.
const AT_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/
function collectTime(at) {
  if (!AT_RE.test(at) || Number.isNaN(Date.parse(at))) throw usage('--at takes an ISO time with its zone, such as 2026-11-14T15:04:05Z.')
  // Date reads February 30 as March 2, and the collect would be kept on a day nobody named.
  const day = at.slice(0, 10)
  if (new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) throw usage(`--at names a date that doesn't exist: ${day}.`)
  return new Date(at).toISOString()
}

const counts = obj => Object.entries(obj || {}).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'

const COMMANDS = {
  async init(ctx) {
    if (ctx.args.length > 1) throw usage('init takes one folder.')
    const folder = ctx.args[0] ?? DEFAULT_FOLDER
    // The address goes into the new app's .env, beside its key, and the claim link comes from it. So it is
    // the shell's or --api's, never the one in this folder's file.
    const { base, custom } = apiBase(
      { '--api': ctx.opts.api, PINCAST_API: ctx.shell.PINCAST_API, PINCAST_CREATE_API: ctx.shell.PINCAST_CREATE_API },
      ['--api', 'PINCAST_API', 'PINCAST_CREATE_API'],
    )
    const made = await createApp({
      folder, command: 'pincast init', base, custom, cwd: ctx.cwd, fetchImpl: ctx.fetchImpl, beforeCopy: ctx.beforeCopy,
      userAgent: USER_AGENT, firstRunTimeoutMs: ctx.firstRunTimeoutMs, onFirstRun: () => ctx.progress(SENDING),
    })
    return {
      text: successText(made),
      json: {
        app: { id: made.id, mode: 'test', expiresAt: made.expiresAt, endsOn: made.endsOn },
        folder: made.target,
        env: made.env,
        keyIn: { file: made.env, name: 'PINCAST_KEY' },
        actor: TEST_PERSON,
        claimUrl: made.claimUrl,
        api: made.base,
        firstRun: firstRunResult(made.first),
        next: nextSteps(made),
      },
      // Ctrl-C during the first run keeps the app: the steps still print, and the exit code is 130.
      ...(made.stopped ? { stopped: new Stop('Stopped during the first run. The app is made and its key is in .env, and the steps below send what is left.', EXIT.stopped, 'stopped') } : {}),
    }
  },

  async 'sets put'(ctx) {
    if (ctx.args.length !== 1) throw usage('sets put takes one file: pincast sets put <file> [--set <set>].')
    const [file] = ctx.args
    const { value } = readJsonFile(ctx.cwd, file)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Stop(`${file} has to hold one JSON object.`, EXIT.local, 'file_not_json')
    const { id: fileId, ...body } = value
    const set = ctx.opts.set ?? fileId
    if (typeof set !== 'string' || !set) throw usage(`Name the set with --set, or give ${file} an "id".`)
    const { api } = client(ctx)
    const answer = await api.putSet(set, body)
    const n = Array.isArray(body.cards) ? body.cards.length : 0
    return {
      text: `Set ${answer.set} ${answer.setCreated ? 'is registered' : 'is updated'}: ${answer.name}, ${n} card${n === 1 ? '' : 's'} sent.\nActive cards: ${counts(answer.active)}.\n`,
      json: { set: answer.set, answer },
    }
  },

  async 'sets get'(ctx) {
    if (ctx.args.length !== 1) throw usage('sets get takes one set: pincast sets get <set>.')
    const [set] = ctx.args
    const { api } = client(ctx)
    const answer = await api.getSet(set)
    return {
      text: `Set ${answer.set}: ${answer.name}, updated ${answer.updatedAt}.\nActive cards: ${counts(answer.active)}.\nCollects: ${answer.collects}, by ${answer.players} player${answer.players === 1 ? '' : 's'}.\n`,
      json: { set: answer.set, answer },
    }
  },

  async collect(ctx) {
    if (ctx.args.length !== 2) throw usage('collect takes a set and a card: pincast collect <set> <card>.')
    const [set, card] = ctx.args
    const { api, info } = client(ctx)
    const live = info ? !info.test : false
    if (live && !ctx.opts.live) {
      throw new Stop('This is a live key, so this collect would write real data. Add --live to send it.', EXIT.live, 'live_needs_flag')
    }
    const id = person(ctx.opts, ctx.conf, info)
    if (info?.test && !isTestPerson(id)) {
      throw new Stop(`A test key collects only for test people, whose ids start with test_. ${id} doesn't.`, EXIT.refused, 'test_person_required')
    }
    const source = ctx.opts.source ?? 'anonymous'
    if (!['anonymous', 'logto'].includes(source)) throw usage('--source is anonymous or logto.')
    // The time always goes with it, this machine's when --at isn't given. If the answer is lost, the same
    // collect can then be sent again with the same time, and Pincast counts the two as one.
    const at = ctx.opts.at != null ? collectTime(ctx.opts.at) : new Date().toISOString()
    let answer
    try {
      answer = await api.postCollect(set, { card, actor: { id, source }, at })
    } catch (e) {
      if (e instanceof PincastError && ['later', 'wait'].includes(describeError(e).kind)) e.repeat = repeatCommand(ctx, { set, card, id, at })
      if (e instanceof PincastError && e.field === 'at' && ctx.opts.at == null) e.note = "The time came from this machine's clock. Set the clock, or give the time with --at."
      throw e
    }
    return {
      text: `Collected ${answer.card?.key ?? card} for ${id}: ${answer.first ? 'the first time' : `${answer.count} times now`}.\n`,
      json: { set, card, person: id, live, at, answer },
    }
  },

  async collects(ctx) {
    if (ctx.args.length !== 1) throw usage('collects takes one set: pincast collects <set>.')
    const [set] = ctx.args
    const { api, info } = client(ctx)
    const id = person(ctx.opts, ctx.conf, info)
    const answer = await api.getCollects(set, { actor: [id] })
    const cards = answer.cards || []
    const lines = cards.map(c => `  ${c.key} (${c.type}), collected ${c.count} time${c.count === 1 ? '' : 's'}`)
    return {
      text: `${id} holds ${cards.length} card${cards.length === 1 ? '' : 's'} in ${answer.set}.\n${lines.length ? `${lines.join('\n')}\n` : ''}`,
      json: { set, person: id, answer },
    }
  },

  async login(ctx) {
    if (ctx.args.length) throw usage('login takes no arguments.')
    // Where the person signs in, and as which app, comes from the shell alone, never from a folder's file.
    const conf = signin.settings(ctx.shell)
    for (const [name, used] of [['PINCAST_ISSUER', conf.issuer], ['PINCAST_CLIENT_ID', conf.clientId]]) {
      if (!ctx.shell[name] && ctx.file[name] && ctx.file[name] !== used) {
        throw new Stop(`${ctx.fileName} in this folder sets ${name}, which changes where you sign in. pincast login takes that from your shell only, so nothing was sent. Take ${name} out of the file, or run this in another folder. If you mean to use it, set ${name} in your shell.`, EXIT.usage, 'address_from_file')
      }
    }
    // The sign-in is kept with the address it is for, and pincast apps sends it nowhere else.
    const api = chosenBase(ctx) ?? DEFAULT_API
    const path = signin.sessionFile(ctx.env)
    // The person has to see the address and code before the command can answer, so under --json they go
    // to stderr as one line; the answer on stdout is still one JSON object.
    const tell = how => {
      const line = `To sign in, open ${how.verificationUriComplete || how.verificationUri} and confirm the code ${how.userCode}. Waiting...\n`
      if (ctx.opts.json) ctx.err(line)
      else ctx.progress(line)
    }
    const session = await signin.login({ fetchImpl: ctx.fetchImpl, conf, tell, sleep: ctx.sleep })
    signin.writeSession(path, { ...session, api })
    return { text: `Signed in as ${session.person}. The sign-in is kept in ${path}${api === DEFAULT_API ? '' : `, for ${api} only`}.\n`, json: { person: session.person, session: path } }
  },

  async logout(ctx) {
    if (ctx.args.length) throw usage('logout takes no arguments.')
    const path = signin.sessionFile(ctx.env)
    const session = signin.readSession(path)
    if (!session) return { text: 'Not signed in on this machine.\n', json: { signedIn: false, revoked: false } }
    const revoked = await signin.revoke(ctx.fetchImpl, session)
    signin.removeSession(path)
    return { text: `Signed out${revoked ? '' : ". id.pincast.fm wasn't told, so the sign-in ends on its own"}.\n`, json: { signedIn: false, revoked } }
  },

  async apps(ctx) {
    if (ctx.args.length) throw usage('apps takes no arguments.')
    const path = signin.sessionFile(ctx.env)
    const session = signin.readSession(path)
    if (!session) throw new Stop('Not signed in. Run pincast login first.', EXIT.signin, 'signin_required')
    const base = sessionBase(ctx, session)
    let res = null
    let data = null
    for (const force of [false, true]) {
      const token = await signin.accessToken({
        fetchImpl: ctx.fetchImpl, path, session, force,
        onWait: () => ctx.progress('Another run is renewing your sign-in, or was stopped while it did. Waiting for it, for less than a minute.\n'),
      })
      try {
        res = await ctx.fetchImpl(`${base}/developer/apps`, { headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(30_000) })
        data = await res.json().catch(() => null)
      } catch {
        throw new Stop("Pincast didn't answer. Check your connection and the address, then run it again.", EXIT.later, 'unreachable')
      }
      if (res.status !== 401) break
    }
    if (res.status === 200 && Array.isArray(data?.apps)) {
      const lines = data.apps.map(a => `  ${a.id}  ${a.name} (${a.state}${a.live ? `, live as ${a.live.id}` : ''})`)
      const n = data.apps.length
      return { text: `${session.person} owns ${n} app${n === 1 ? '' : 's'}.\n${lines.length ? `${lines.join('\n')}\n` : ''}`, json: { person: session.person, apps: data.apps } }
    }
    const code = data?.data?.code ?? `http_${res.status}`
    const fix = data?.data?.fix ? ` ${data.data.fix}` : ''
    throw new Stop(isUnnamed(code, res.status) ? unnamed(res.status) : `Pincast answered ${res.status} ${code}.${fix}`, exitCodeOf(code, res.status), code, { status: res.status })
  },

  async 'webhooks sign'(ctx) {
    if (ctx.args.length) throw usage('webhooks sign takes options only.')
    const { opts, conf } = ctx
    const secrets = String(conf.PINCAST_WEBHOOK_SECRET || '').split(/\s+/).filter(Boolean)
    if (!secrets.length) {
      throw new Stop("No webhook secret. Set PINCAST_WEBHOOK_SECRET to the endpoint's whsec_ secret, in the environment or in .env.", EXIT.key, 'secret_missing')
    }
    if (secrets.length > 2 || !secrets.every(secretBytes)) {
      throw new Stop('PINCAST_WEBHOOK_SECRET has to be one whsec_ secret, or two separated by a space during a change of secret.', EXIT.key, 'secret_invalid')
    }
    let to = null
    if (!opts.print) {
      if (!opts.to) throw usage('Name the receiver with --to, such as --to http://localhost:3000/webhooks, or pass --print.')
      try {
        to = new URL(opts.to)
      } catch {
        throw usage(`--to isn't a web address.`)
      }
      if (!['http:', 'https:'].includes(to.protocol) || !isLocalAddress(to)) {
        throw new Stop('webhooks sign posts only to this machine: localhost, 127.0.0.1 or ::1.', EXIT.usage, 'address_not_local')
      }
    }
    let body
    let type
    if (opts.event) {
      if (opts.type) throw usage('Pass --type or --event, not both.')
      const { bytes, value } = readJsonFile(ctx.cwd, opts.event)
      body = bytes
      type = typeof value?.type === 'string' ? value.type : null
    } else {
      type = opts.type ?? 'collect.created'
      if (!EVENT_TYPES.includes(type)) throw usage(`--type is one of ${EVENT_TYPES.join(', ')}.`)
      const info = keyInfo(conf.PINCAST_KEY)
      body = Buffer.from(JSON.stringify(sampleEvent(type, info ? { app: info.app, mode: info.test ? 'test' : 'live' } : {})))
    }
    const id = opts.id ?? newEventId()
    if (!ID_RE.test(id)) throw usage('--id is 1 to 255 letters, digits, underscores and hyphens.')
    const timestamp = opts.timestamp != null ? Number(opts.timestamp) : Math.floor(Date.now() / 1000)
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw usage('--timestamp is whole Unix seconds.')
    const headers = signedHeaders(secrets, id, timestamp, body)
    const sent = { id, type, timestamp, signatures: secrets.length, headers, bytes: body.length }
    if (opts.print) {
      return {
        text: `${Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${body.toString('utf8')}\n`,
        json: { ...sent, body: body.toString('utf8') },
      }
    }
    let res
    let reply = ''
    try {
      res = await ctx.fetchImpl(to.href, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json', 'User-Agent': WEBHOOK_AGENT },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      })
      reply = (await res.text()).slice(0, 500)
    } catch {
      throw new Stop(`Nothing answered at ${to.href}. Start your receiver, then run this again.`, EXIT.later, 'receiver_unreachable')
    }
    const result = { ...sent, to: to.href, status: res.status, reply }
    if (res.status < 200 || res.status > 299) {
      throw new Stop(`Your receiver answered ${res.status} to ${type ?? 'the event'} (${id}). Pincast counts anything but a 2xx as a failure and sends it again later.`, EXIT.receiver, 'receiver_refused', { status: res.status, result })
    }
    return {
      text: `Sent ${type ?? 'the event'} (${id}) to ${to.href}, signed with ${secrets.length} secret${secrets.length === 1 ? '' : 's'}. Your receiver answered ${res.status}.\n`,
      json: result,
    }
  },
}

function commandName(positionals) {
  const [a, b] = positionals
  if (a === 'sets' || a === 'webhooks') {
    const name = `${a} ${b}`
    if (!COMMANDS[name]) throw usage(`pincast ${[a, b].filter(Boolean).join(' ')} isn't a command.\n\n${USAGE}`)
    return { name, args: positionals.slice(2) }
  }
  if (!a || !COMMANDS[a]) throw usage(`${a ? `pincast ${a} isn't a command.` : 'Name a command.'}\n\n${USAGE}`)
  return { name: a, args: positionals.slice(1) }
}

const unnamed = status => `The answer was ${status} with no Pincast code, so it isn't Pincast's own. Check the address in --api or PINCAST_API.`

/** What came of a call that failed, in plain words. */
function apiFailure(e, redirect) {
  if (e.status == null && e.code === 'key_invalid') return `The key in PINCAST_KEY has a line break, a space or another character no key has, so nothing was sent. ${e.fix}`
  if (e.status == null) return "Pincast didn't answer. Check your connection and the address."
  if (redirect) return `Pincast's address answered ${e.status}, which points to another address. The command never follows one, because your key would go with it. Check the address in --api or PINCAST_API.`
  if (e.status < 300) return `Pincast answered ${e.status}, but the answer couldn't be read.`
  if (isUnnamed(e.code, e.status)) return unnamed(e.status)
  return `Pincast answered ${e.status}${e.code ? ` ${e.code}` : ''}${e.field ? ` (${e.field})` : ''}.${e.fix ? ` ${e.fix}` : ''}`
}

function describeError(e) {
  if (e instanceof PincastError) {
    const code = e.code ?? (e.status == null ? 'unreachable' : null)
    const kind = kindOf(code, e.status)
    const redirect = e.status >= 300 && e.status < 400
    let message = apiFailure(e, redirect)
    if (e.note) message += ` ${e.note}`
    // A collect that may have been recorded: running it as typed would count a second one.
    if (e.repeat) message += `\nTo send the same collect again, run this. Pincast counts it once, even if it already arrived:\n\n  ${e.repeat}`
    else if (code === 'unreachable' || isUnnamed(code, e.status) || (e.status != null && e.status < 400)) message += ' Then run it again.'
    return {
      code: redirect && !e.code ? 'redirected' : code ?? `http_${e.status}`, kind, exitCode: exitCodeOf(code, e.status), message,
      // The client's own fix for these names its baseUrl option, which this command doesn't have.
      status: e.status, field: e.field, fix: redirect || isUnnamed(code, e.status) ? null : e.fix, retryAfter: e.retryAfter, operation: e.operation, ...(e.repeat ? { repeat: e.repeat } : {}),
    }
  }
  if (e instanceof Stop) {
    const kind = e.code === 'usage' ? 'usage' : kindOf(e.code, e.status ?? null)
    return { code: e.code, kind, exitCode: EXIT[kind], message: e.message, status: e.status ?? null, retryAfter: e.retryAfter ?? null }
  }
  return { code: 'failed', kind: 'failed', exitCode: EXIT.failed, message: `Something went wrong${e?.code ? ` (${e.code})` : ''}. No key was printed.` }
}

/** Runs the command and answers its exit code. */
export async function main(argv, {
  env = process.env,
  cwd = process.cwd(),
  out = text => process.stdout.write(text),
  err = text => process.stderr.write(text),
  fetchImpl = globalThis.fetch,
  beforeCopy = () => {},
  firstRunTimeoutMs,
  sleep = ms => new Promise(done => setTimeout(done, ms)),
} = {}) {
  const wantsJson = argv.includes('--json')
  const say = text => out(hide(text))
  const sayJson = obj => out(`${hide(JSON.stringify(obj, null, 2))}\n`)
  let name = null
  try {
    let parsed
    try {
      parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true })
    } catch {
      const bad = argv.find(a => a.startsWith('-') && !Object.keys(OPTIONS).some(o => a === `--${o}` || a.startsWith(`--${o}=`) || (OPTIONS[o].short && a === `-${OPTIONS[o].short}`)))
      throw usage(`${bad ? `${bad} isn't an option here, or it needs a value.` : 'An option is missing its value.'}\n\n${USAGE}`)
    }
    const { values: opts, positionals } = parsed
    if (opts.version) {
      if (opts.json) sayJson({ ok: true, version: VERSION })
      else say(`${VERSION}\n`)
      return EXIT.ok
    }
    if (opts.help || !positionals.length) {
      if (!positionals.length && !opts.help) throw usage(`Name a command.\n\n${USAGE}`)
      if (opts.json) sayJson({ ok: true, usage: USAGE })
      else say(USAGE)
      return EXIT.ok
    }
    const found = commandName(positionals)
    name = found.name
    const extra = Object.keys(opts).filter(o => !COMMON.includes(o) && !ALLOWED[name].includes(o))
    if (extra.length) throw usage(`pincast ${name} doesn't take --${extra[0]}.\n\n${USAGE}`)
    const { conf, shell, file, fileName } = settings(env, cwd, opts['env-file'])
    // Only a text run hears about progress: under --json, stdout holds one JSON object and nothing else.
    const progress = opts.json ? () => {} : say
    const done = await COMMANDS[name]({ args: found.args, opts, conf, shell, file, fileName, cwd, env, fetchImpl, beforeCopy, firstRunTimeoutMs, progress, sleep, err: text => err(hide(text)) })
    if (done.stopped) {
      const error = describeError(done.stopped)
      if (opts.json) sayJson({ ok: false, command: name, error, result: done.json })
      else say(done.text)
      return error.exitCode
    }
    if (opts.json) sayJson({ ok: true, command: name, ...done.json })
    else say(done.text)
    return EXIT.ok
  } catch (e) {
    const error = describeError(e)
    if (wantsJson) {
      const result = e instanceof Stop && e.result ? e.result : undefined
      sayJson({ ok: false, command: name, error, ...(result ? { result } : {}) })
    } else {
      err(`${hide(error.message)}\n`)
    }
    return error.exitCode
  }
}
