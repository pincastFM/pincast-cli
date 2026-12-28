// One of several real processes that renew the same sign-in at the same moment, for signin.test.js.
import { accessToken, readSession } from '../src/signin.js'

process.on('message', async ({ path, at }) => {
  const session = readSession(path)
  while (Date.now() < at); // so that all of them start together
  let said = 'ok'
  try { await accessToken({ fetchImpl: fetch, path, session }) } catch (e) { said = e.code ?? String(e) }
  process.send(said)
})
