# Changelog

Each release of `@pincast/cli`, newest first. The README's Versions section explains what a patch, a minor and a major mean for this package. There are no dates here because npm keeps them.

## 0.5.0

It depends on `@pincast/api` 0.4.0, pinned to that exact version. That release adds the name of one error, `claims_busy`, and every command works as it did in 0.4.0.

### Changed

- The `AGENTS.md` in a new app names `claims_busy`, the 503 a claim answers when something else held the same rows for 5 seconds. It tells a coding agent to wait the seconds in `Retry-After`, then send the same claim once.
- The starter app is copied from commit `a5c511e` of the example app. Only its `AGENTS.md` changed.

## 0.4.0

It depends on `@pincast/api` 0.3.0, pinned to that exact version. Its own changelog lists what changed.

### Read this before you update

- **`PINCAST_API` in a folder's `.env`.** It counts only for a `PINCAST_KEY` in the same file. With the key in your shell and an address in the file, the command now sends nothing and exits 2, with the code `address_from_file`. To use that address, pass it with `--api` or set `PINCAST_API` in your shell. A cloned folder could send your key to an address of its own before.
- **`pincast init` and the `.env` of the folder you run it in.** It takes an address from `--api` or your shell only, and no longer reads `PINCAST_API` or `PINCAST_CREATE_API` from that file. A cloned folder could have the new app made at an address of its own before, with a claim link to match.
- **A 4xx with no Pincast code.** It exits 7, kind `later`, except a 413. Pincast gives a code with every refusal, so something else at that address answered, and the message says to check the address. It used to exit 3, 4 or 5, as if Pincast had refused the call. When `init` meets one, `error.code` is `http_402` or the like, where it was `refused`.
- **`pincast apps` and other addresses.** The sign-in goes only to the address it was made for. If you use one with `--api` or `PINCAST_API` in your shell, run `pincast login` once more with it set. Until then `pincast apps` exits 2, with the code `address_not_signed_in`.
- **`PINCAST_ISSUER` and `PINCAST_CLIENT_ID`.** `pincast login` takes them from your shell only, and refuses a `.env` that sets them.
- **`pincast collect` always sends a time.** Without `--at` it is this machine's, so a clock more than five minutes fast is refused. The API's own clock was used before.

### Added

- `pincast collect` takes `--at`, the time of the collect. The same card, person and time count once, so a run with `--at` is safe to repeat.
- The starter collects a card. A form takes the code on a lantern's plaque, and the server checks it, then records the card for that browser's own guest. A check-in sent again counts once.
- When a collect's answer is lost, the command prints the same collect with its `--at`, ready to run again, and `--json` gives it as `error.repeat`. It used to say to run the command again, which counted a second collect.
- `at` in the JSON answer of `pincast collect`.

### Fixed

- `pincast apps` keeps you signed in when id.pincast.fm is busy or a proxy gets in the way. Only an answer that says the sign-in has ended removes it.
- Two runs of `pincast apps` at once no longer end the sign-in for both. A run that waits for another says so.
- A `pincast logout` or `pincast login` while another run renews the sign-in stands. The renewal used to write the old sign-in back.
- `--at` refuses a date that doesn't exist. February 30 used to be recorded as March 2.
- A key with a line break or a space inside it is refused before anything is sent, with exit code 3.
- A redirect is refused with the code `redirected`, and the key stays here.
- The `person.deleted` sample names the test person `test_demo` in test mode, as Pincast does.
- The starter writes its goldens with `npm run goldens`, and a failing golden names that command. The starter app is copied from commit `e4e3d64` of the example app.
- The starter's README no longer says to clone the app, and its `AGENTS.md` counts the API's eleven calls.

## 0.3.1

### Fixed

- The samples that `pincast webhooks sign` posts match what Pincast sends: review events always say `live`, and the `person.deleted` sample is a person who signed in with Pincast, not a guest.

### Changed

- `pincast --help` and the README list `webhooks sign` again, now that Pincast sends webhooks.
- The `AGENTS.md` that `pincast init` writes names the five webhook events, says browser keys only read public sets, and tells a coding agent never to open `.env`. It has the agent make test apps with `pincast init`, because the answer to `POST /test-apps` holds the key.
- The starter app is copied from commit `9dcc205` of the example app. Only its `AGENTS.md` changed.

## 0.3.0

It depends on `@pincast/api` 0.2.0, pinned to that exact version. That release is built from version 1.1.0 of the API file, and its own changelog lists what changed.

### Added

- `pincast init` puts two new files in every app: `AGENTS.md`, which tells a coding agent how the Placecard API works and what to send, and `CLAUDE.md`, whose one line has Claude Code read `AGENTS.md`.
- The starter's test mock answers each refused call with the code, field and fix the API reference gives for it.

### Changed

- `pincast --help` and the README no longer list `webhooks sign`, because Pincast doesn't send webhooks yet. The command still works.

## 0.2.0

### Added

- `pincast login`: signs you in with your Pincast account at id.pincast.fm through its device flow, and keeps the sign-in in a mode 600 file. No token is ever printed.
- `pincast apps`: lists the apps you own, test and live, through Pincast's developer API.
- `pincast logout`: ends the sign-in at id.pincast.fm and removes the file.
- Exit code 12, `signin`: not signed in, or the sign-in ended or lacks a permission.

## 0.1.0

The first release of the `pincast` command. It depends on `@pincast/api` 0.1.0, pinned to that exact version.

### Added

- `pincast init [folder]`: makes a starter app and one test app, with no account needed, and saves the key in `.env` (mode 600). Then it sends the starter's set and one collect for `test_demo`. If either of those doesn't go through, the app stays and the command prints what's left to send.
- `pincast sets put <file>` and `pincast sets get <set>`.
- `pincast collect <set> <card>` and `pincast collects <set>`, for a test person by default. A live key needs `--live` and `--person`.
- `pincast webhooks sign`, which signs a sample event by the Standard Webhooks rules and posts it to a receiver on your own machine.
- `--json` on every command: one JSON object on stdout, and nothing on stderr. `init --json` names the file that holds the key and never prints the key itself.
- An exit code for each kind of failure, listed in the README.
- `@pincast/cli/init`, the code that `npm create pincast` runs from its version 0.2.0 on.
