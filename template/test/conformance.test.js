// @vitest-environment jsdom
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach } from 'vitest'
import { ttConformance } from '@pincast/placecard-kit/conformance'
import { sampleCollects, toCollection } from '../server/collection.js'
import { config } from '../src/tabletop.js'

const here = dirname(fileURLToPath(import.meta.url))
const goldens = resolve(here, 'goldens')

// A golden that is missing, or that the markup no longer matches, fails with the command that writes it.
const isGolden = text => existsSync(goldens) && readdirSync(goldens).some(f => readFileSync(resolve(goldens, f), 'utf8') === text)
beforeEach(({ onTestFailed }) => onTestFailed(({ errors }) => {
  for (const e of errors) {
    if (e.message.includes('no golden')) e.message = e.message.replace('UPDATE_GOLDENS=1', '`npm run goldens`')
    else if (isGolden(e.expected)) e.message = `The markup no longer matches its golden. If you meant the change, write the goldens again with \`npm run goldens\` and read the difference.\n${e.message}`
  }
}))

ttConformance({
  name: 'lantern-walk',
  config,
  collection: toCollection(sampleCollects),
  css: [{ name: 'lantern.css', text: readFileSync(resolve(here, '../src/lantern.css'), 'utf8') }],
  base: 'cardroom',
  goldens,
})
