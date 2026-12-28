# @pincast/cli

The `pincast` command. Make a Placecard app with its own test key, send its set and its collects, and test your webhook receiver on your own machine.

It runs on Node 20.12 or later. Its one dependency is `@pincast/api`.

```sh
npx @pincast/cli init my-app
```

Or install it once and run `pincast`:

```sh
npm install --global @pincast/cli
```

## Start with a test app

`pincast init` makes a test app from this machine. It needs no account.

```sh
pincast init my-app
cd my-app
```

The folder has to be new or empty. The command copies a starter app into it, makes one test app, and saves the key in `.env`. Only your account can read that file, and git ignores it. Then it sends the starter's set and one collect for the test person `test_demo`, so the app's first screen shows a real card. It prints a claim link once. Open that link while signed in to Pincast to keep the app past its end date.

If the set or the collect doesn't go through, you still get your app. The command says which one is missing and prints the commands that send it.

## Commands

Run these in your app's folder, where `.env` holds the key.

| Command | What it does |
|:-|:-|
| `pincast init [folder]` | Makes a starter app and a test app. The folder defaults to `pincast-app` |
| `pincast sets put <file> [--set <set>]` | Registers a set from a JSON file, or updates it. The set id comes from `--set`, or from an `id` in the file |
| `pincast sets get <set>` | Reads a set |
| `pincast collect <set> <card> [--at <time>]` | Records a collect. It uses a test person unless you name one with `--person` |
| `pincast collects <set>` | Reads the cards a person holds in a set |
| `pincast webhooks sign --to <address>` | Signs a sample event and posts it to your receiver on this machine |
| `pincast login` | Signs you in with your Pincast account at id.pincast.fm |
| `pincast apps` | Lists the apps you own, test and live. Needs `pincast login` |
| `pincast logout` | Signs you out on this machine |

For example, in the app `init` made. `init` already sent this set once, and `sets put` sends it again after you change it:

```sh
pincast sets put data/set.json --set old-town-lanterns
pincast collect old-town-lanterns lantern:ferry-steps
pincast collects old-town-lanterns
```

Each run of `collect` counts one more collect, at the time you run it. To make a run safe to repeat, give it the time of the collect with `--at`. The same card, person and time count once, however often you send them. A date that doesn't exist, such as February 30, is refused:

```sh
pincast collect old-town-lanterns lantern:ferry-steps --at 2026-11-14T15:04:05Z
```

When Pincast's answer to a collect is lost, the collect may have been recorded. The command then prints the same collect with its `--at`, ready to run again, and gives it as `error.repeat` with `--json`. Run that one. The command as you first typed it would count a second collect.

## Keys

The command reads the key from `PINCAST_KEY`, in the environment or in `.env` in this folder. `--env-file <file>` names another file. A value in the environment wins over the file.

The command never prints a key. Anything shaped like one is shown as `[key hidden]`, in text and in JSON. It takes no key on the command line, because a command line ends up in your shell history.

A test key collects only for test people, whose ids start with `test_`. With no `--person`, `collect` and `collects` use `PINCAST_ACTOR` from `.env`, or `test_demo`.

A live key writes real data. `collect` refuses a live key unless you pass `--live`, and then you name the person with `--person`.

`--api <address>` or `PINCAST_API` points the command at another copy of the API. The address has to use https, or http on this machine.

A folder's `.env` can come from anyone, so it never decides where a key it doesn't hold is sent. `PINCAST_API` in the file counts only for a `PINCAST_KEY` in the same file. `pincast init` and `pincast login` never read it: they take an address from `--api` or your shell, and `init` saves that one in the new app's `.env`. When the key comes from your shell and the file names another address, the command sends nothing and prints the `--api` that would. The command never follows a redirect either.

## Test your webhook receiver

Your endpoint's secret is on your app's Webhooks tab at pincast.fm. Put it in `PINCAST_WEBHOOK_SECRET`, then send a signed sample event to your receiver:

```sh
PINCAST_WEBHOOK_SECRET=whsec_... pincast webhooks sign --to http://localhost:3000/webhooks
```

It signs the event as Pincast does, by the Standard Webhooks rules. The headers are `webhook-id`, `webhook-timestamp` and `webhook-signature`, and the body is the event as JSON.

- `--type` picks the event: `collect.created` (the default), `review.approved`, `review.declined`, `person.deleted` or `webhook.test`.
- `--event <file>` sends your own JSON file, signed byte for byte.
- `--id` and `--timestamp` set those headers, so a run can be repeated.
- `--print` prints the headers and the body without sending them.

During a change of secret, put both secrets in `PINCAST_WEBHOOK_SECRET` with a space between them. The header then carries both signatures, as Pincast sends them.

It posts only to this machine: `localhost`, `127.0.0.1` or `::1`. It never follows a redirect. Your receiver has to answer with a 2xx, or the command exits 10.

The samples have the shape Pincast sends. Review events always carry `mode: "live"`, and `person.deleted` names a person who signed in with Pincast, or the test person `test_demo` in test mode. The [Webhooks guide](https://docs.pincast.fm/guides/webhooks) lists every field.

## Sign in for your own apps

`pincast login` prints an address and a code. Open the address in any browser, sign in to your Pincast account and confirm the code. The command waits until you do, then keeps the sign-in in `~/.config/pincast/session.json` (mode 600), or the file `PINCAST_SESSION_FILE` names. `pincast apps` then lists the apps you own, and nobody else's. `pincast logout` ends the sign-in at id.pincast.fm and removes the file.

The sign-in goes only to the address it was made for: `https://api.pincast.fm/v1`, or the one in `--api` or your shell's `PINCAST_API` when you ran `pincast login`. `pincast apps` refuses any other and says what to run. `PINCAST_ISSUER` and `PINCAST_CLIENT_ID`, for a test sign-in server, work from the shell only.

The command never prints a token. It asks id.pincast.fm for the `apps:read` permission on Pincast's developer API and nothing more, and it refreshes the sign-in on its own until it ends. One run refreshes it at a time. When another run is at it, or was stopped in the middle of it, `pincast apps` says so and waits, for less than a minute. Under `--json` it waits without a word. Keys stay as they are: sets and collects still use `PINCAST_KEY`.

## JSON

Add `--json` to any command. It then prints one JSON object on stdout and nothing on stderr. The one exception is `pincast login --json`, which writes the sign-in address and code to stderr, because you have to see them before it can answer.

A success reads `{ "ok": true, "command": ..., ... }`. A failure reads `{ "ok": false, "command": ..., "error": { "code", "kind", "exitCode", "message", ... } }`. When Pincast refused the call, `code` is the API's own error code, and `status`, `field`, `fix` and `retryAfter` come with it.

`pincast init --json` names the file that holds the key, in `env` and `keyIn`. It never prints the key itself. Read `PINCAST_KEY` from that file. `firstRun` says whether Pincast confirmed the starter's set and its one collect (`setConfirmed`, `collectConfirmed`, and `why` when it didn't), and `next` lists only the steps still left.

The command never prompts and never reads standard input, so it runs the same in a script, in CI or for an agent.

## Exit codes

| Code | Kind | Meaning |
|-:|:-|:-|
| 0 | | Done |
| 1 | `failed` | Something unexpected, or an answer the command couldn't read |
| 2 | `usage` | A command, option or argument it doesn't know, or one that's missing, or an address a key or a sign-in doesn't go to |
| 3 | `key` | No key or webhook secret, or Pincast refused the key |
| 4 | `refused` | Pincast refused the call as sent. Fix what `fix` names |
| 5 | `not_found` | The set or card isn't registered |
| 6 | `wait` | Too many calls. Try again after `retryAfter` seconds. The command never waits on its own |
| 7 | `later` | No answer, a redirect, a server error, or a 4xx with no Pincast code, which something else at that address gave. Check the address, or try again later. For a collect, run the command in `error.repeat` |
| 8 | `local` | A file or folder on this machine, such as a folder that isn't empty |
| 9 | `live` | A live key without `--live` |
| 10 | `receiver` | Your webhook receiver answered with something other than a 2xx |
| 11 | `waiting` | The person isn't linked yet. Send their sign-in token, then send it again |
| 12 | `signin` | Not signed in, or the sign-in ended or lacks a permission. Run `pincast login` |
| 130 | `stopped` | Stopped with Ctrl-C. During `init`'s set and collect, the app is kept and the steps still print |

## For create-pincast

`npm create pincast` runs the same `init` code. Its package calls `runCreate` from `@pincast/cli/init`:

```js
import { runCreate } from '@pincast/cli/init'

process.exitCode = await runCreate(process.argv.slice(2), { command: 'npm create pincast' })
```

## Versions

Every release follows one rule. [CHANGELOG.md](CHANGELOG.md) lists what each one changed.

- **Patch** (0.1.0 to 0.1.1): a fix, or a change a script can't see, such as clearer text.
- **Minor** (0.1.1 to 0.2.0): something new. A new command, option, exit code or JSON field is a minor.
- **Major** (1.0.0 to 2.0.0): a change that would break your script. A command, option or JSON field removed or renamed is one. So is an exit code that changes meaning, and so is raising the lowest Node version the command runs on.

While the version starts with 0, a change that would break your script raises the minor, from 0.1 to 0.2, and that version's changelog entry says first what to change. `npx @pincast/cli` runs the newest command, so a script that needs 0.1 names it: `npx @pincast/cli@0.1`.

`@pincast/api` is pinned to one exact version. A release that moves the pin takes the larger of the two changes.

## License

MIT
