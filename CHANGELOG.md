# Changelog

Each release of `@pincast/cli`, newest first. The README's Versions section explains what a patch, a minor and a major mean for this package. There are no dates here because npm keeps them.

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
