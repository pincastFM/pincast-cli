# Lantern Walk

A small app that shows a person's cards on the [Placecard kit's](https://www.npmjs.com/package/@pincast/placecard-kit) card table, and collects one when they type the code on its plaque. It runs with no account and no key, on sample cards. Add a key, and the same page records and shows real collects.

It's built with Vite and Vue, and the only Pincast code in it is the public kit.

## Run it

You need Node 20.12 or later. In this folder:

```sh
npm ci
npm run dev
```

Open http://localhost:5173. With no key, five sample cards are on the table, three more wait under the Missing chip, and the app never calls Pincast.

## Collect a card

Type `BELL` under **Code on the plaque** and press **Collect**. With a key, the server records Bell Yard for this browser, and the table shows the cards this browser has collected. With no key, the page says what it would collect.

Pincast never checks where a person is, so the app does. Its check is a code for each lantern, in `CODES` in `server/check-in.js`. When you change the cards in `data/set.json`, change the codes too: a test fails until each card has one. To check a distance or a QR code instead, change that file.

Until this browser collects its first card, the table shows the cards of the person in `PINCAST_ACTOR`, if your `.env` names one. Leave `PINCAST_ACTOR` empty where other people use the app.

## Go live

A live key writes real data, and no API call deletes it. [Test and live](https://docs.pincast.fm/concepts/test-and-live) covers how to get a key and how to keep experiments out of sight.

1. Copy the settings file, then put your key in `PINCAST_KEY`:

   ```sh
   cp .env.example .env
   ```

2. In `shared/app.js`, change `APP.id` to your app's id: the part of your key between `pck_` and the next underscore. The app refuses a key for any other app.

3. Write the goldens again, because they carry the app id:

   ```sh
   npm run goldens
   ```

4. Register the set. Its `meta.listed` is `false`, which keeps it off the Placecard map and front page.

   ```sh
   set -a; . ./.env; set +a
   curl -X PUT https://api.pincast.fm/v1/sets/old-town-lanterns \
     -H "X-Pincast-Key: $PINCAST_KEY" \
     -H "Content-Type: application/json" \
     -d @data/set.json
   ```

5. Run `npm run dev` again. The line at the top of the page reads "Live from the Pincast API."

6. Type `BELL` and press **Collect**. The server records it for this browser's guest, and Bell Yard is on the table.

## Where things are

| File | What it does |
| :- | :- |
| `shared/app.js` | The app's id, name and color, its set, its face and its rarity words. |
| `data/set.json` | The set and its cards: the exact body of `PUT /v1/sets/:set`. The API doesn't send a set's cards back, so the app keeps this copy. |
| `data/sample-collects.json` | A saved answer of `GET /v1/sets/:set/collects`, used when there's no key. |
| `server/collection.js` | Turns the set and one person's collects into the kit's collection with `ttFromAppSet`. |
| `server/route.js` | `GET /api/collection`: the cards this browser's guest holds. |
| `server/check-in.js` | `POST /api/check-in`: checks the code, then records the collect. |
| `server/guest.js` | The guest's token and its cookie. |
| `server/pincast.js` | Reads the key and calls the API. |
| `server/index.js` | The production server. In development, Vite mounts the same routes. |
| `src/App.vue` | The page: the form and the table. |
| `src/check-in.js` | Sends the code, and keeps its time until the server answers. |
| `src/tabletop.js` | The table's config for `createTabletop`. |
| `src/lantern.css` | The theme, and the app's own face under `.ttf[data-face="lantern"]`. |
| `test/conformance.test.js` | The kit's `ttConformance` suite, run on this app's config. |
| `test/write-goldens.js` | `npm run goldens`: writes the suite's goldens, in `test/goldens`, again. |
| `test/route.test.js`, `test/check-in.test.js` | The two routes against a local mock of the API. The tests never reach Pincast. |

## Three rules this app follows

- **The key stays on the server.** Only `server/pincast.js` reads it. The page gets the finished collection.
- **The page doesn't choose the person.** The server makes a random guest token for each browser and keeps it in an HTTP-only cookie. If the page could send an id, anyone could read anyone's cards through your key. An app with its own sign-in takes the person from its session.
- **A check-in keeps its time.** The page makes the time once and sends the same one until the server's whole answer is here. Pincast counts the same card, person and time once, so a lost or cut-off answer never counts a card twice.

## Check it

```sh
npm test        # the routes' tests and the kit's conformance suite
npm run build   # builds the page into dist
npm start       # serves dist and the routes on http://127.0.0.1:4173
```

A change to the theme or the face's markup changes the goldens in `test/goldens`. Write them again with `npm run goldens`, then read the difference.

## License

MIT. See [LICENSE](LICENSE).
