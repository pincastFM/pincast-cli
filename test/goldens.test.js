// The starter's goldens: the files its conformance test compares the card table with. An agent whose
// allowed commands are a list, such as npm and npx, can't run a line that starts with a variable, so the
// starter writes them with a plain npm script, and everything a person or an agent reads names that script.
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { manifest } from '../src/init/index.js'

const TEMPLATE = fileURLToPath(new URL('../template', import.meta.url))
const read = file => readFileSync(join(TEMPLATE, file), 'utf8')

describe('the starter: npm run goldens', () => {
  it('is a node script, with no variable, flag or operator a shell reads its own way', () => {
    const { scripts, dependencies, devDependencies } = JSON.parse(read('package.json'))
    assert.match(scripts.goldens ?? '', /^node test\/[a-z-]+\.js$/)
    assert.ok(manifest.files[scripts.goldens.slice(5)], 'the script is one of the starter files')
    assert.ok(!Object.keys({ ...dependencies, ...devDependencies }).includes('cross-env'))
  })

  it('is what the README and the failing test name, and the old line is gone from what people read', () => {
    assert.ok(read('README.md').includes('npm run goldens'))
    assert.ok(read('test/conformance.test.js').includes('npm run goldens'))
    for (const file of Object.keys(manifest.files).filter(f => f.endsWith('.md'))) assert.doesNotMatch(read(file), /UPDATE_GOLDENS/, file)
    for (const file of ['src/cli.js', 'src/init/index.js', 'src/init/starter.js']) {
      assert.doesNotMatch(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), /UPDATE_GOLDENS/, file)
    }
  })

  // This one runs the starter's own tests, so it needs the starter's packages: run npm ci in a copy of the
  // starter and name its node_modules. CI does (.github/workflows/ci.yml).
  const modules = process.env.STARTER_NODE_MODULES
  it('writes the goldens again after a change, and the failure before it names the command', { skip: modules ? false : 'set STARTER_NODE_MODULES to run it' }, () => {
    const app = mkdtempSync(join(tmpdir(), 'pincast-goldens-'))
    try {
      cpSync(TEMPLATE, app, { recursive: true })
      symlinkSync(modules, join(app, 'node_modules'), 'dir')
      const env = { ...process.env, CI: '1', NO_COLOR: '1', VITEST_MAX_FORKS: '2', VITEST_MIN_FORKS: '1' }
      delete env.UPDATE_GOLDENS
      delete env.NODE_TEST_CONTEXT
      const npm = (args, more = {}) => {
        const r = spawnSync('npm', args, { cwd: app, encoding: 'utf8', env: { ...env, ...more } })
        return { code: r.status, text: r.stdout + r.stderr }
      }
      const goldens = () => readdirSync(join(app, 'test/goldens')).map(f => readFileSync(join(app, 'test/goldens', f), 'utf8')).join('')

      // A new app id, in shared/app.js alone: the goldens no longer match.
      const appFile = join(app, 'shared/app.js')
      writeFileSync(appFile, readFileSync(appFile, 'utf8').replace("{ id: 'lantern-walk',", "{ id: 'test-changed',"))
      const stale = npm(['test'])
      assert.equal(stale.code, 1, stale.text)
      assert.match(stale.text, /write the goldens again with `npm run goldens`/)
      const wrote = npm(['run', 'goldens'])
      assert.equal(wrote.code, 0, wrote.text)
      assert.ok(goldens().includes('data-id="test-changed:'))
      assert.equal(npm(['test']).code, 0)

      // No goldens at all: the kit's message, with the command in place of its variable.
      for (const f of readdirSync(join(app, 'test/goldens'))) rmSync(join(app, 'test/goldens', f))
      const missing = npm(['test'])
      assert.equal(missing.code, 1, missing.text)
      assert.match(missing.text, /no golden .+: write it once with `npm run goldens`/)

      // The old line still works.
      assert.equal(npm(['test'], { UPDATE_GOLDENS: '1' }).code, 0)
      assert.equal(npm(['test']).code, 0)
    } finally {
      rmSync(app, { recursive: true, force: true })
    }
  })
})
