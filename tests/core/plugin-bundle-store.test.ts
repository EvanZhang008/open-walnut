/**
 * A start with an unchanged plugin writes none of its bundles again (src/lib/bundle-names.ts,
 * src/core/plugins/plugin-bundle-store.ts).
 *
 * 2026-12-22: every start of the live server (31 a day, most of them deploys) wrote about 65 MB of
 * one plugin's bundles again: the job bundle, and the server load's 3,450 files. Their code had not
 * changed: the text named the deploy's own folder in Bun's `// <path>` lines, and every file of the
 * server load named the process that wrote it. Pinned here with two deploys of one source, each in
 * a folder of its own as scripts/dev-prod.sh stages them: the second writes nothing, a change
 * writes its own chunk, the bundle still runs, and its lines still say which source they are from.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { chunkNamer, pathLabeler } from '../../src/lib/bundle-names.js'
import { bundleSources, placesWritten } from '../../src/lib/bundle-sources.js'
import { bundleEsm, bundleEsmText } from '../../src/lib/transpile.js'
import { createJobBundler } from '../../src/core/plugin-jobs/bundle.js'
import { bundleWarmUp, type GateModule } from '../../src/core/plugins/plugin-bundle-gate.js'
import { newBundleEntry, resetBundleFilesForTesting } from '../../src/core/plugins/plugin-bundle-files.js'
import { pluginBundleLabels } from '../../src/core/plugins/plugin-source-tree.js'
import { BUNDLE_STORE_STALE_MS, openBundleStore } from '../../src/core/plugins/plugin-bundle-store.js'
import { _resetDiskWritesForTesting, diskWritesSkipped, diskWritesTotals } from '../../src/core/observability/disk-writes.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const BANNER = 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);'
let dir: string

beforeEach(async () => {
  dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'plugin-bundle-store-')))
  _resetDiskWritesForTesting()
})
afterEach(async () => {
  vi.restoreAllMocks()
  resetBundleFilesForTesting()
  await fsp.rm(dir, { recursive: true, force: true })
})

/** Walnut's source as one deploy stages it, in that deploy's own folder, its packages links into a shared copy of the install. */
async function stage(n: number, changes: Record<string, string> = {}): Promise<string> {
  const root = path.join(dir, `open-walnut-stage.17979${n}.${n}`, 'plugin-source')
  const files: Record<string, string> = {
    'src/integrations/none.txt': '',
    'src/core/tasks.ts': 'import { stamp } from "./stamp.js"\nexport const tasks = () => ["tasks", stamp()]\nexport const lazy = async () => (await import("./report.js")).report()\n',
    'src/core/stamp.ts': 'export const stamp = () => "stamp"\n',
    'src/core/report.ts': 'import { stamp } from "./stamp.js"\nimport { table } from "./table.js"\nexport const report = async () => ["report", stamp(), table(), (await import("./table.js")).wide(), (await import("./other.js")).default]\n',
    'src/core/table.ts': 'export const table = () => "table"\nexport const wide = () => "wide"\n',
    'src/core/other.ts': 'export default "other"\n',
    ...changes,
  }
  const pool = path.join(dir, `deps.${n}`)
  await fsp.mkdir(path.join(pool, 'node_modules', 'dep'), { recursive: true })
  await fsp.writeFile(path.join(pool, 'node_modules', 'dep', 'package.json'), JSON.stringify({ name: 'dep', main: 'index.js' }))
  await fsp.writeFile(path.join(pool, 'node_modules', 'dep', 'index.js'), 'module.exports = "dep"\n')
  await fsp.mkdir(path.join(root, 'node_modules'), { recursive: true })
  await fsp.symlink(path.join(pool, 'node_modules', 'dep'), path.join(root, 'node_modules', 'dep'))
  await fsp.writeFile(path.join(root, '.walnut-plugin-deps'), `${pool}\n`)
  for (const [name, text] of Object.entries(files)) {
    await fsp.mkdir(path.dirname(path.join(root, name)), { recursive: true })
    await fsp.writeFile(path.join(root, name), text)
  }
  return root
}

/** The plugin, outside every deploy. */
async function plugin(): Promise<string> {
  const at = path.join(dir, 'plugins', 'demo')
  await fsp.mkdir(at, { recursive: true })
  await fsp.writeFile(path.join(at, 'index.ts'), 'import dep from "dep"\nimport { tasks, lazy } from "../../core/tasks.js"\nexport const run = async () => JSON.stringify([dep, tasks(), await lazy(), (await import("./own.js")).own])\n')
  await fsp.writeFile(path.join(at, 'own.ts'), 'export const own = "own"\n')
  return at
}

const request = (at: string, root: string) => ({
  entry: path.join(at, 'index.ts'),
  banner: BANNER,
  labels: pluginBundleLabels({ srcIntegrationsDir: path.join(root, 'src', 'integrations'), nodeModulesRoot: root }, at),
  resolveParent: (specifier: string, importer: string) => (importer.startsWith(`${at}/`) ? path.join(root, 'src', specifier.replace(/^(?:\.\.\/)+/, '').replace(/\.js$/, '.ts')) : undefined),
})

/** A start on this deploy: the server load's split bundle, written as integration-loader.ts writes it. */
async function load(at: string, root: string): Promise<{ files: string[]; gate: string; entry: string }> {
  const entry = newBundleEntry(path.join(root, '.plugin-cache'), 'demo')
  const store = openBundleStore('demo', path.join(dir, 'store'))
  const warmUp = bundleWarmUp(entry, store.write)
  const files = await bundleEsm({ ...request(at, root), outfile: entry, split: true, transform: warmUp.transform, write: store.write })
  const gate = (await warmUp.finish())!
  await store.finish()
  return { files: [...files, gate], gate, entry }
}
const jobText = (at: string, root: string) => bundleEsmText({ ...request(at, root), selfContained: true, fallbackPackageRoot: root })
const inodes = (files: string[]) => files.map((f) => `${path.basename(f)} ${fs.statSync(f).ino}`).sort()
const written = () => [...diskWritesTotals().values()].reduce((n, t) => n + t.writes, 0)
/** Runs the bundle where the server runs it: bun itself, not the test runner's module loader. */
function run(entry: string): unknown {
  const r = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(entry)}).then(async (m) => console.log(await m.run()))`], { encoding: 'utf8', timeout: 30_000 })
  expect(r.stderr).toBe('')
  return JSON.parse(r.stdout)
}
const RESULT = ['dep', ['tasks', 'stamp'], ['report', 'stamp', 'table', 'wide', 'other'], 'own']

describe('two deploys of one source', () => {
  it('the second server load writes no file: each is the first one\'s, and the bundle runs once the first deploy is gone', async () => {
    const at = await plugin()
    const [one, two] = [await stage(1), await stage(2)]
    const first = await load(at, one)
    expect(first.files.length).toBeGreaterThan(4)
    expect(written()).toBe(first.files.length)

    const spy = vi.spyOn(fsp, 'writeFile')
    const second = await load(at, two)

    expect(spy.mock.calls.map((c) => String(c[0]))).toEqual([])
    expect(written()).toBe(first.files.length)
    expect(diskWritesSkipped().writes).toBe(first.files.length)
    expect(inodes(second.files)).toEqual(inodes(first.files))
    expect(path.dirname(second.entry)).not.toBe(path.dirname(first.entry))
    await fsp.rm(path.dirname(one), { recursive: true })
    await fsp.rm(path.join(dir, 'deps.1'), { recursive: true })
    expect(run(second.entry)).toEqual(RESULT)
    // The gate reads every import of the bundle's own files (none counted as unknown): its warm-up is on.
    expect((await import(second.gate) as GateModule).graph.unread).toBe(0)
  })

  it('give one job bundle: the second start keeps the first one\'s file, and it runs', async () => {
    const at = await plugin()
    /** One start's job bundler (a new process: nothing kept in memory) on this deploy. */
    const start = (root: string) => createJobBundler({ cacheDir: path.join(dir, 'jobs'), bundle: () => jobText(at, root), now: () => Date.now() })
      .bundle({ id: 'demo', dir: at, entry: path.join(at, 'index.ts') }) as Promise<{ sha256: string; data: Buffer; file: string }>
    const first = await start(await stage(1))
    const before = written()
    const spy = vi.spyOn(fsp, 'writeFile')
    const two = await stage(2)
    spy.mockClear()
    const second = await start(two)
    expect(spy.mock.calls.map((c) => String(c[0]))).toEqual([])
    expect(written()).toBe(before)
    expect(second.file).toBe(first.file)
    const text = second.data.toString()
    // Every module's line says what it is: Walnut's, a package's, the plugin's own (one written in two parts has two).
    expect([...new Set(text.split('\n').filter((l) => /^\/\/ .*\.[jt]s$/.test(l)))].sort()).toEqual([
      '// node_modules/dep/index.js', '// plugin/demo/index.ts', '// plugin/demo/own.ts',
      ...['other', 'report', 'stamp', 'table', 'tasks'].map((m) => `// walnut/src/core/${m}.ts`),
    ])
    expect(run(second.file)).toEqual(RESULT)
    // A change of the source is another bundle.
    const third = await start(await stage(3, { 'src/core/table.ts': 'export const table = () => "table two"\nexport const wide = () => "wide"\n' }))
    expect(third.sha256).not.toBe(first.sha256)
    expect(third.data.toString()).toContain('table two')
  })

  it('a changed module writes its own chunk, not the chunks that import it', async () => {
    const at = await plugin()
    const first = await load(at, await stage(1))
    const before = written()
    const second = await load(at, await stage(2, { 'src/core/table.ts': 'export const table = () => "table two"\nexport const wide = () => "wide"\n' }))
    const kept = new Set(inodes(first.files))
    const fresh = second.files.filter((f) => !kept.has(`${path.basename(f)} ${fs.statSync(f).ino}`))
    expect(fresh).toHaveLength(1)
    expect(await fsp.readFile(fresh[0]!, 'utf8')).toContain('table two')
    expect(written() - before).toBe(1)
    expect(run(second.entry)).toEqual(['dep', ['tasks', 'stamp'], ['report', 'stamp', 'table two', 'wide', 'other'], 'own'])
    // The first bundle, still running in the server before the deploy, has its own chunk.
    expect(run(first.entry)).toEqual(RESULT)
  })
})

describe('the store', () => {
  const store = () => openBundleStore('demo', path.join(dir, 'store'))
  const at = async (name: string): Promise<string> => { await fsp.mkdir(path.join(dir, name)); return path.join(dir, name, 'a.mjs') }

  it('never trusts a kept file: one with other bytes is written again, and the bundle that has it keeps its own', async () => {
    const [one, two] = [await at('one'), await at('two')]
    await store().write(one, 'code 1')
    await store().write(two, 'code 2')
    expect([fs.readFileSync(one, 'utf8'), fs.readFileSync(two, 'utf8')]).toEqual(['code 1', 'code 2'])
    expect(fs.readFileSync(path.join(dir, 'store', 'demo', 'a.mjs'), 'utf8')).toBe('code 2')
  })

  it('a file system with no hard links, or another volume, costs the writes and nothing else', async () => {
    vi.spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error('cross-device link'), { code: 'EXDEV' }))
    for (const name of ['one', 'two']) {
      const file = await at(name)
      const s = store()
      await s.write(file, 'code')
      await s.finish()
      expect(fs.readFileSync(file, 'utf8')).toBe('code')
    }
    expect(fs.readdirSync(path.join(dir, 'store', 'demo'))).toEqual([])
  })

  it('keeps the last bundle\'s files alone, and gives back a plugin not bundled for two weeks', async () => {
    const s1 = store()
    await s1.write(await at('one'), 'code')
    await s1.write(path.join(dir, 'one', 'b.mjs'), 'gone in the next bundle')
    await s1.finish()
    const old = path.join(dir, 'store', 'removed-plugin')
    await fsp.mkdir(old)
    await fsp.writeFile(path.join(old, 'x.mjs'), 'x')
    const then = new Date(Date.now() - BUNDLE_STORE_STALE_MS - 60_000)
    await fsp.utimes(old, then, then)
    const s2 = store()
    await s2.write(await at('two'), 'code')
    await s2.finish()
    expect(fs.readdirSync(path.join(dir, 'store'))).toEqual(['demo'])
    expect(fs.readdirSync(path.join(dir, 'store', 'demo'))).toEqual(['a.mjs'])
  })
})

describe('what a bundle calls its sources', () => {
  it('names a path in a labelled folder by its label, one line for one line, and touches nothing but Bun\'s own lines', () => {
    const labels = [{ dir: '/srv/stage.1/root', label: 'walnut' }, { dir: '/srv/stage.1/root/node_modules', label: 'node_modules' }]
    const code = [
      '// ../../srv/stage.1/root/src/a.ts', 'const p = "/srv/stage.1/root/src/a.ts"',
      '// /srv/stage.1/root/node_modules/x/i.js', 'const s = `// ../../srv/stage.1/root/b.ts`',
      '// ../../srv/stage.1/root2/a.ts', '// ../../other/srv/stage.1/root/a.ts',
    ]
    expect(pathLabeler(labels, '/home/me')(code.join('\n')).split('\n')).toEqual(['// walnut/src/a.ts', code[1], '// node_modules/x/i.js', ...code.slice(3)])
    // From a folder beside it the path is shorter, and from inside it there is none to name.
    expect(pathLabeler(labels, '/srv/app')('// ../stage.1/root/src/a.ts\n')).toBe('// walnut/src/a.ts\n')
    expect(pathLabeler(labels, '/srv/stage.1/root')('// src/a.ts\n// ../x/a.ts\n')).toBe('// src/a.ts\n// ../x/a.ts\n')
    expect(pathLabeler(labels, '/srv/stage.1/root/src/core')('// ../a.ts\n// ../../b.ts\n')).toBe('// ../a.ts\n// ../../b.ts\n')
  })

  it('the names of chunks follow what they are, whatever order the bundler gives them in', () => {
    const chunks: Array<[string, string]> = [
      ['h1aaaaaa', 'import {\n  a2\n} from "./s-h2aaaaaa.mjs";\nexport {\n  a2 as default\n};\n'],
      ['h2aaaaaa', '// walnut/a.ts\nvar a2 = 1;\nexport { a2 };\n'],
      ['h3aaaaaa', 'import {\n  b2\n} from "./s-h4aaaaaa.mjs";\nexport {\n  b2 as default\n};\n'],
      ['h4aaaaaa', '// walnut/b.ts\nvar b2 = 1;\nexport { b2 };\n'],
    ]
    const keys = (list: typeof chunks) => { const n = chunkNamer('s'); for (const c of list) n.add(...c); return n.keys() }
    const named = keys(chunks)
    expect(new Set(named.values()).size).toBe(4)
    for (const key of named.values()) expect(key).toMatch(/^[0-9a-f]{12}(?:x2)?$/)
    const reversed = keys([...chunks].reverse())
    for (const [hash, key] of named) expect(reversed.get(hash)).toBe(key)
  })
})

describe('what a bundle was made from (bundleSources)', () => {
  const file = async (name: string, text: string) => { await fsp.mkdir(path.dirname(path.join(dir, name)), { recursive: true }); await fsp.writeFile(path.join(dir, name), text) }
  const digest = (since: number, to = 'x/b.js') => bundleSources({ inputs: { 'x/a.js': { imports: [{ path: to, kind: 'import-statement', original: './b' }] }, 'x/b.js': {} } }, { since, seed: 's', name: (f) => f, cwd: dir })
  const LATER = Date.now() + 60 * 60_000

  it('changes with a file\'s content, with what an import resolves to and with the settings over a file, and with nothing else', async () => {
    await file('x/a.js', 'a')
    await file('x/b.js', 'b')
    await file('x/package.json', '{"sideEffects":true}')
    const first = await digest(LATER)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    await file('x/README.md', 'not a source')
    expect(await digest(LATER)).toBe(first)
    expect(await digest(LATER, 'x/c.js')).not.toBe(first)
    await file('x/package.json', '{"sideEffects":false}')
    const settings = await digest(LATER)
    expect(settings).not.toBe(first)
    await file('x/b.js', 'b2')
    expect(await digest(LATER)).not.toBe(settings)
  })

  it('is not known for a file that changed after the build began, or that is gone', async () => {
    await file('x/a.js', 'a')
    await file('x/b.js', 'b')
    expect(await digest(Date.now())).toBeUndefined()
    await fsp.rm(path.join(dir, 'x/b.js'))
    expect(await digest(LATER)).toBeUndefined()
  })

  it('takes in a folder Bun wrote into the code, which a package may read its own files from', () => {
    expect(placesWritten('var a = 1;\n  var __dirname = "/srv/deps/x";\nvar __filename = "/srv/deps/x/i.js";\nvar __name = "f";\n')).toEqual(['  var __dirname = "/srv/deps/x";', 'var __filename = "/srv/deps/x/i.js";'])
  })
})

describe('the loader\'s own bundles', () => {
  // Run from another folder, as an install is: Bun then names Walnut's files by their path from there.
  it('name Walnut\'s source by what it is, never by where this build lies', async () => {
    const at = path.join(dir, 'plugins', 'demo')
    await fsp.mkdir(at, { recursive: true })
    await fsp.writeFile(path.join(at, 'index.ts'), 'import { isProcessAlive } from "../../utils/process.js"\nexport const jobs = { alive: () => isProcessAlive(process.pid) }\n')
    const script = `import(${JSON.stringify(path.join(REPO, 'src/core/integration-loader.ts'))}).then(async (m) => { const r = await m.bundlePluginJobText(${JSON.stringify(at)}, ${JSON.stringify(path.join(at, 'index.ts'))}); console.log('LINES' + JSON.stringify((r.code ?? r.error).split('\\n').filter((l) => l.startsWith('// ')))); process.exit(0) })`
    const r = spawnSync(process.execPath, ['-e', script], { cwd: dir, encoding: 'utf8', timeout: 80_000, env: { ...process.env, WALNUT_HOME: path.join(dir, 'home') } })
    const lines = JSON.parse(/LINES(.*)/.exec(r.stdout)?.[1] ?? 'null') as string[]
    expect(lines).toContain('// walnut/src/utils/process.ts')
    expect(lines.filter((l) => l.includes(REPO.slice(1)))).toEqual([])
    // A new process reads the loader's own source first: seconds on a busy host.
  }, 90_000)
})
