/**
 * The copies a host replica keeps in one file each (kinds/file-copy.ts) are read from memory:
 * a read touches no file and parses nothing while the copy has not changed, a round that changes
 * it is seen by the very next read, and a caller that changes what it got changes no later read.
 *
 * 2026-12-15, three starts of a host replica: the stall profiles of its loop put a file read and
 * a whole JSON.parse of a copy at every read at the top of what held the loop while the tasks
 * decoded. Its getConfig read two copies per call (config, and prefs for the favorites, 423 KB on
 * that host) and ran the config allowlist over every row again. Red before the change (two reads
 * and two parses per getConfig), green after.
 *
 * Real config.yaml and ui prefs on disk, real rounds through the real follower route
 * (copy-kind-harness.ts). The file system and JSON.parse are watched by spies that call through;
 * each count has its own check that the spies do see a read (after a reset, one per copy).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import yaml from 'js-yaml'
import { createMockConstants } from '../../../helpers/mock-constants.js'
import { startCopyHarness, type CopyHarness } from '../../../helpers/copy-kind-harness.js'
import { fullConfigFixture } from '../../../helpers/full-config-fixture.js'

vi.mock('../../../../src/constants.js', () => createMockConstants('walnut-copy-reads', { CLOUD_MODE: false }))

import { CONFIG_FILE, UI_PREFS_FILE, WALNUT_HOME } from '../../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../../src/core/server-role.js'
import { runCopyRound, type CopyKind } from '../../../../src/core/replication/kinds/copy-kind.js'
import { CONFIG_KIND, configCopyHeardAt, configFollower, readConfigCopy, _resetConfigCopyForTesting } from '../../../../src/core/replication/kinds/config.js'
import { PREFS_KIND, readFavoritesCopy, readUiPrefCopy, readUiPrefsCopy, _resetPrefsCopyForTesting } from '../../../../src/core/replication/kinds/prefs.js'
import { createFileCopy } from '../../../../src/core/replication/kinds/file-copy.js'
import { copyStateFile } from '../../../../src/core/replication/kinds/gate.js'
import { buildKindManifest } from '../../../../src/core/replication/kind-leader.js'
import { _resetReplicaStatusForTesting, forgetKindManifests } from '../../../../src/core/replication/replica-status.js'
import { getConfig } from '../../../../src/core/config-manager.js'

const ENV = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER'] as const
const saved: Record<string, string | undefined> = {}
let h: CopyHarness
const configKind = { ...CONFIG_KIND, watch: () => () => {} }
const prefsKind = { ...PREFS_KIND, watch: () => () => {} }
const N = 50

async function round<R>(kind: CopyKind<R>) {
  forgetKindManifests([kind.kind])
  return runCopyRound(kind, await buildKindManifest(kind, [...await kind.rows()]), h.target, { asOf: Date.now() })
}

async function writeMacConfig(edit: (c: Record<string, unknown>) => void = () => {}): Promise<void> {
  const c = fullConfigFixture() as Record<string, unknown>
  edit(c)
  await fsp.writeFile(CONFIG_FILE, yaml.dump(c), 'utf8')
}

const MAC_PREFS = {
  'open-walnut-sidebar-width': { v: '312', ts: 1_000 },
  'walnut-todo-collapsed': { v: '["Acme"]', ts: 2_000 },
}

/**
 * Counts what `fn` does to the copies' files: async and sync reads and stats of a path under
 * cache/replica, and parses of a copy's text (it holds `"hashes"` and `"rows"`). The spies call through.
 */
async function copyIo<T>(fn: () => Promise<T>): Promise<{ value: T; reads: number; stats: number; parses: number }> {
  const inCopies = (p: unknown): boolean => String(p).includes(`${path.sep}cache${path.sep}replica${path.sep}`)
  const spies = {
    readFile: vi.spyOn(fs.promises, 'readFile'),
    stat: vi.spyOn(fs.promises, 'stat'),
    readFileSync: vi.spyOn(fs, 'readFileSync'),
    statSync: vi.spyOn(fs, 'statSync'),
    parse: vi.spyOn(JSON, 'parse'),
  }
  try {
    const value = await fn()
    const on = (s: { mock: { calls: unknown[][] } }) => s.mock.calls.filter((a) => inCopies(a[0])).length
    return {
      value,
      reads: on(spies.readFile) + on(spies.readFileSync),
      stats: on(spies.stat) + on(spies.statSync),
      parses: spies.parse.mock.calls.filter((a) => typeof a[0] === 'string' && a[0].includes('"hashes"') && a[0].includes('"rows"')).length,
    }
  } finally {
    for (const s of Object.values(spies)) s.mockRestore()
  }
}

function setReplica(on: boolean): void {
  if (on) Object.assign(process.env, { WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_SERVER: '1' })
  else for (const k of ENV) delete process.env[k]
  _resetServerRoleForTesting()
}

beforeAll(async () => {
  for (const k of ENV) saved[k] = process.env[k]
  setReplica(true)
  h = await startCopyHarness()
})

afterAll(async () => {
  await h.close()
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  _resetServerRoleForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(async () => {
  setReplica(true)
  _resetConfigCopyForTesting()
  _resetPrefsCopyForTesting()
  _resetReplicaStatusForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(path.dirname(UI_PREFS_FILE), { recursive: true })
  await fsp.writeFile(UI_PREFS_FILE, JSON.stringify(MAC_PREFS))
  await writeMacConfig()
  expect(await round(configKind)).toMatchObject({ action: 'synced' })
  expect(await round(prefsKind)).toMatchObject({ action: 'synced' })
})

describe('a host replica reads its config and prefs copies from memory', () => {
  it('getConfig and the copies\' readers read no file and parse no copy while the copies stay', async () => {
    const first = await getConfig()
    expect(first.defaults.project).toBe('Acme')
    expect(first.favorites).toEqual({ projects: ['Acme'], notes: ['Notes/acme.md'] })

    const many = await copyIo(async () => {
      for (let i = 0; i < N; i++) {
        await getConfig()
        await readConfigCopy()
        await configCopyHeardAt()
        await readFavoritesCopy()
        await readUiPrefsCopy()
      }
      return getConfig()
    })
    expect(many.value).toEqual(first)
    expect({ reads: many.reads, stats: many.stats, parses: many.parses }).toEqual({ reads: 0, stats: 0, parses: 0 })

    // The spies see these reads: forgotten, the copies are each read and parsed once, then not again.
    _resetConfigCopyForTesting()
    _resetPrefsCopyForTesting()
    const again = await copyIo(async () => { for (let i = 0; i < N; i++) await getConfig() })
    expect({ reads: again.reads, parses: again.parses }).toEqual({ reads: 2, parses: 2 })
  })

  it('a round that changes a copy is read by the next call, with no reset between', async () => {
    expect((await getConfig()).defaults.project).toBe('Acme')
    await writeMacConfig((c) => {
      (c.defaults as Record<string, unknown>).project = 'Beta'
      c.favorites = { projects: ['Beta'], notes: [] }
    })
    await round(configKind)
    // The config copy changed, the prefs copy (the favorites) not yet.
    const mid = await getConfig()
    expect(mid.defaults.project).toBe('Beta')
    expect(mid.favorites).toEqual({ projects: ['Acme'], notes: ['Notes/acme.md'] })
    expect((await readConfigCopy())?.defaults).toMatchObject({ project: 'Beta' })
    await round(prefsKind)
    expect((await getConfig()).favorites).toEqual({ projects: ['Beta'], notes: [] })
    expect(await readFavoritesCopy()).toEqual({ projects: ['Beta'], notes: [] })
    // heardAt is the file's own clock, as written by the last round.
    const onDisk = JSON.parse(await fsp.readFile(copyStateFile('config'), 'utf8')) as { at: number }
    expect(await configCopyHeardAt()).toBe(onDisk.at)
  })

  it('the host\'s choice turning the config copy off is seen at once: getConfig answers the defaults', async () => {
    expect((await getConfig()).defaults.project).toBe('Acme')
    expect(await configFollower().step('purge', {})).toMatchObject({ ok: true, purged: true })
    expect(await readConfigCopy()).toBeNull()
    expect(await configCopyHeardAt()).toBe(0)
    const c = await getConfig()
    expect(c.defaults.project).toBeUndefined()
    expect(c.hosts).toBeUndefined()
  })

  it('a caller that changes what it got changes no later read', async () => {
    const before = structuredClone(await getConfig())
    const c = await getConfig()
    c.defaults.project = 'Mutated'
    c.hosts!.devbox!.hostname = 'mutated.invalid'
    c.favorites!.projects.push('Mutated')
    c.agent.main_model = 'mutated-model'
    delete (c as Partial<typeof c>).provider
    expect(await getConfig()).toEqual(before)

    const copy = (await readConfigCopy())!
    ;(copy.hosts as Record<string, { hostname: string }>).devbox!.hostname = 'mutated.invalid'
    delete copy.defaults
    expect((await readConfigCopy())!.hosts).toEqual(before.hosts)
    expect((await readConfigCopy())!.defaults).toBeDefined()

    const fav = (await readFavoritesCopy())!
    fav.projects.length = 0
    expect(await readFavoritesCopy()).toEqual({ projects: ['Acme'], notes: ['Notes/acme.md'] })

    const prefs = (await readUiPrefsCopy())!
    prefs['open-walnut-sidebar-width']!.v = 'mutated'
    expect((await readUiPrefsCopy())!['open-walnut-sidebar-width']).toEqual({ v: '312', ts: 1_000 })
  })

  it('search\'s recent touches read the one copied pref they need, and see a round that changes it', async () => {
    const { readRecentTouches } = await import('../../../../src/web/routes/ui-prefs.js')
    const opened = (id: string, at: string) => ({ v: JSON.stringify([{ id, at, human: true }]), ts: Date.parse(at) })
    await fsp.writeFile(UI_PREFS_FILE, JSON.stringify({ ...MAC_PREFS, 'walnut-todo-recent-opened': opened('task-a', '2026-12-15T10:00:00.000Z') }))
    await round(prefsKind)
    expect([...await readRecentTouches()]).toEqual([['task-a', Date.parse('2026-12-15T10:00:00.000Z')]])
    expect(await readUiPrefCopy('walnut-todo-recent-opened')).toEqual(opened('task-a', '2026-12-15T10:00:00.000Z'))
    expect(await readUiPrefCopy('open-walnut-no-such-pref')).toBeUndefined()
    await fsp.writeFile(UI_PREFS_FILE, JSON.stringify({ ...MAC_PREFS, 'walnut-todo-recent-opened': opened('task-b', '2026-12-15T11:00:00.000Z') }))
    await round(prefsKind)
    expect([...await readRecentTouches()]).toEqual([['task-b', Date.parse('2026-12-15T11:00:00.000Z')]])
  })

  it('with no copy, a caller that changes the defaults it got changes no later getConfig', async () => {
    await configFollower().step('purge', {})
    const c = await getConfig()
    c.defaults.priority = 'immediate'
    ;(c.user as Record<string, unknown>).name = 'Mutated'
    const next = await getConfig()
    expect(next.defaults.priority).toBe('none')
    expect(next.user).toEqual({})
  })
})

// --- Every kind kept in one file: the factory itself ---

interface AcmeRow { key: string; n: number; nested: { list: number[] } }
const isAcme = (v: unknown): v is AcmeRow => {
  const r = v as Partial<AcmeRow> | null
  return !!r && typeof r.key === 'string' && typeof r.n === 'number' && Array.isArray(r.nested?.list)
}
const row = (key: string, n: number): AcmeRow => ({ key, n, nested: { list: [n, n + 1] } })

describe('createFileCopy: what every file copy kind reads through', () => {
  it('read, readRow, derive and heardAt read no file and parse nothing while the copy stays; a change is seen next', async () => {
    let made = 0
    const copy = createFileCopy<AcmeRow>({ kind: 'acme-reads', schemaVersion: 1, label: 'acme copy', removalFloor: Number.MAX_SAFE_INTEGER, isRow: isAcme, key: (r) => r.key })
    const sum = copy.derive((rows) => { made++; return Object.values(rows).reduce((s, r) => s + r.n, 0) })
    expect(await copy.follower().step('put', { rows: [row('a', 1), row('b', 2)], last: true })).toMatchObject({ ok: true, stored: 2 })

    const many = await copyIo(async () => {
      for (let i = 0; i < N; i++) {
        await copy.read()
        await copy.readRow('a')
        await copy.heardAt()
        await sum()
      }
      return { rows: await copy.read(), b: await copy.readRow('b'), none: await copy.readRow('zz'), proto: await copy.readRow('__proto__'), sum: await sum() }
    })
    expect(many.value).toEqual({ rows: { a: row('a', 1), b: row('b', 2) }, b: row('b', 2), none: undefined, proto: undefined, sum: 3 })
    expect({ reads: many.reads, stats: many.stats, parses: many.parses }).toEqual({ reads: 0, stats: 0, parses: 0 })
    expect(made).toBe(1)

    // A put that changes a row, and a manifest that removes one: the next read has each.
    const v0 = copy.version()
    await copy.follower().step('put', { rows: [row('a', 10)], last: true })
    expect(copy.version()).toBeGreaterThan(v0)
    expect(await copy.readRow('a')).toEqual(row('a', 10))
    expect(await sum()).toBe(12)
    const hashes = (JSON.parse(await fsp.readFile(copyStateFile('acme-reads'), 'utf8')) as { hashes: Record<string, string> }).hashes
    expect(await copy.follower().step('sync', { entries: [{ k: 'a', h: hashes.a }], keep: [], leftOut: [], asOf: Date.now() })).toMatchObject({ ok: true, removed: 1 })
    expect(await copy.read()).toEqual({ a: row('a', 10) })
    const onDisk = JSON.parse(await fsp.readFile(copyStateFile('acme-reads'), 'utf8')) as { at: number; rows: unknown }
    expect(await copy.heardAt()).toBe(onDisk.at)
    expect(onDisk.rows).toEqual(await copy.read())

    // The reads still see the file once forgotten (the spies count it): one read, one parse.
    copy.reset()
    const fresh = await copyIo(async () => { for (let i = 0; i < N; i++) await copy.read(); return copy.read() })
    expect(fresh.value).toEqual({ a: row('a', 10) })
    expect({ reads: fresh.reads, parses: fresh.parses }).toEqual({ reads: 1, parses: 1 })

    // Purged: no copy, at once.
    expect(await copy.follower().step('purge', {})).toMatchObject({ ok: true, purged: true })
    expect([await copy.read(), await copy.readRow('a'), await sum(), await copy.heardAt()]).toEqual([null, null, null, 0])
  })

  it('a caller that changes what it read changes no later read', async () => {
    const copy = createFileCopy<AcmeRow>({ kind: 'acme-mutate', schemaVersion: 1, label: 'acme copy', removalFloor: Number.MAX_SAFE_INTEGER, isRow: isAcme, key: (r) => r.key })
    const list = copy.derive((rows) => Object.values(rows))
    await copy.follower().step('put', { rows: [row('a', 1)], last: true })
    const all = (await copy.read())!
    all.a!.nested.list.push(99)
    delete all.a
    const one = (await copy.readRow('a'))!
    one.n = 99
    const made = (await list())!
    made[0]!.nested.list.length = 0
    made.push(row('x', 0))
    expect([await copy.read(), await copy.readRow('a'), await list()]).toEqual([{ a: row('a', 1) }, row('a', 1), [row('a', 1)]])
  })

  /**
   * The first read of `file` is held after it has read the file, until the returned release runs:
   * the read's answer is the file as it was, and it comes back after whatever the test does meanwhile.
   */
  function holdFirstRead(file: string): { held: () => boolean; release: () => void; restore: () => void } {
    const real = fs.promises.readFile.bind(fs.promises) as (...a: unknown[]) => Promise<unknown>
    let armed = true
    let held = false
    let release = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const spy = vi.spyOn(fs.promises, 'readFile').mockImplementation((async (...a: unknown[]) => {
      const out = await real(...a)
      if (armed && String(a[0]) === file) { armed = false; held = true; await gate }
      return out
    }) as never)
    return { held: () => held, release: () => release(), restore: () => spy.mockRestore() }
  }

  it('a read that started before a round never puts the older file back', async () => {
    const copy = createFileCopy<AcmeRow>({ kind: 'acme-race', schemaVersion: 1, label: 'acme copy', removalFloor: Number.MAX_SAFE_INTEGER, isRow: isAcme, key: (r) => r.key })
    await copy.follower().step('put', { rows: [row('a', 1)], last: true })
    copy.reset()
    const hold = holdFirstRead(copyStateFile('acme-race'))
    try {
      // The first read takes the file as it is (n: 1) and is held; a round writes n: 2 meanwhile.
      const early = copy.readRow('a')
      expect(await copy.follower().step('put', { rows: [row('a', 2)], last: true })).toMatchObject({ ok: true, stored: 1 })
      expect(hold.held()).toBe(true)
      hold.release()
      expect(await early).toEqual(row('a', 2))
      expect(await copy.readRow('a')).toEqual(row('a', 2))
    } finally {
      hold.restore()
    }
  })

  it('a read that started before a write that then failed never puts the older file back', async () => {
    const copy = createFileCopy<AcmeRow>({ kind: 'acme-race-failed', schemaVersion: 1, label: 'acme copy', removalFloor: Number.MAX_SAFE_INTEGER, isRow: isAcme, key: (r) => r.key })
    const file = copyStateFile('acme-race-failed')
    await copy.follower().step('put', { rows: [row('a', 1)], last: true })
    copy.reset()
    const hold = holdFirstRead(file)
    const realRename = fs.promises.rename.bind(fs.promises)
    const rename = vi.spyOn(fs.promises, 'rename')
    try {
      // Held with the file as it was (n: 1); a round writes n: 2; the next one fails at its rename,
      // which leaves the reads to read the file again (n: 2 on disk).
      const early = copy.readRow('a')
      await copy.follower().step('put', { rows: [row('a', 2)], last: true })
      rename.mockImplementation((async (from: string, to: string) => {
        if (to === file) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
        return realRename(from, to)
      }) as never)
      await expect(copy.follower().step('put', { rows: [row('a', 3)], last: true })).rejects.toThrow('disk full')
      rename.mockRestore()
      expect(hold.held()).toBe(true)
      hold.release()
      expect(await early).toEqual(row('a', 2))
      expect(await copy.readRow('a')).toEqual(row('a', 2))
    } finally {
      rename.mockRestore()
      hold.restore()
    }
  })

  it('every file copy kind reads its file only through createFileCopy', () => {
    const dir = path.resolve(import.meta.dirname, '../../../../src/core/replication/kinds')
    const kinds = fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && f !== 'file-copy.ts')
      .filter((f) => /\bcreateFileCopy</.test(fs.readFileSync(path.join(dir, f), 'utf8')))
    // The seven kinds of 2026-12-15; a new one joins by itself.
    expect(kinds.length).toBeGreaterThanOrEqual(7)
    for (const f of kinds) {
      const text = fs.readFileSync(path.join(dir, f), 'utf8')
      // No read of its own of the copy's file (its path is copyStateFile's), nor a stat of it to see a change.
      expect([f, /\bcopyStateFile\(/.test(text)]).toEqual([f, false])
      expect([f, /cache['"]?\s*,\s*['"]replica/.test(text)]).toEqual([f, false])
    }
  })

  it('nothing but file-copy.ts writes a file copy kind\'s file (the reads keep it in memory on that word)', () => {
    const repo = path.resolve(import.meta.dirname, '../../../..')
    const kindsDir = path.join(repo, 'src/core/replication/kinds')
    // The kinds built on createFileCopy, by their own words: a new one joins by itself.
    const fileKinds = new Set<string>()
    for (const f of fs.readdirSync(kindsDir).filter((x) => x.endsWith('.ts'))) {
      for (const m of fs.readFileSync(path.join(kindsDir, f), 'utf8').matchAll(/createFileCopy<[^>]*>\(\{\s*kind:\s*'([^']+)'/g)) fileKinds.add(m[1]!)
    }
    expect(fileKinds.size).toBeGreaterThanOrEqual(7)
    const offences = writerScan(fileKinds)
    // The scan sees what it is for (planted lines, each in a file of no exception).
    expect([
      ...offences('src/x.ts', "await writeCopyFile(copyStateFile('prefs'), doc)"),
      ...offences('src/x.ts', "await markCopyOff('config')"),
      ...offences('src/x.ts', 'await markCopyOff(kind)'),
      ...offences('scripts/x.ts', "fs.writeFileSync(path.join(home, 'cache', 'replica', 'personas.json'), t)"),
      ...offences('src/x.ts', 'await fsp.rm(path.join(WALNUT_HOME, "cache/replica/stt-vocab.json"))'),
      ...offences('src/x.ts', "await fsp.rm(path.join(WALNUT_HOME, 'cache', 'replica'), { recursive: true })"),
    ]).toHaveLength(6)
    expect(offences('src/x.ts', "const f = path.join(WALNUT_HOME, 'cache', 'replica', 'sessions.json')")).toEqual([])

    const files: string[] = []
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p) } else if (/\.(ts|mts|js|mjs|sh)$/.test(e.name)) files.push(p)
      }
    }
    walk(path.join(repo, 'src'))
    walk(path.join(repo, 'scripts'))
    expect(files.length).toBeGreaterThan(100)
    const found = files.flatMap((p) => offences(path.relative(repo, p).split(path.sep).join('/'), fs.readFileSync(p, 'utf8')))
    // A new writer of these files would leave the reads of file-copy.ts stale: review it with them.
    expect(found).toEqual([])
  })

})

/**
 * The lines of `text` (the file `rel` of the repo) that could write a file copy kind's state file
 * (cache/replica/<kind>.json) other than through file-copy.ts: the helpers that name a kind's state
 * file, given one of those kinds or (outside the modules that are handed a kind) any variable; a
 * path to one of those files by hand; the replica cache dir by hand with no fixed file under it.
 * Comment lines are skipped. The exceptions say why each writes none of these files.
 */
function writerScan(fileKinds: ReadonlySet<string>): (rel: string, text: string) => string[] {
  const kindAlt = [...fileKinds].map((k) => k.replace(/-/g, '\\-')).join('|')
  const HELPERS = /\b(copyStateFile|markCopyOff|copyStateIo)\(\s*([^),]*)/g
  const HANDED_A_KIND = new Set(['src/core/replication/kinds/gate.ts', 'src/core/replication/kinds/state-io.ts'])
  /** A kind with a store of its own, by the one name it hands the helpers: never a file copy kind's. */
  const OWN_KIND: Record<string, string> = { 'src/core/replication/kinds/threads-follower.ts': 'THREADS_KIND_NAME' }
  const KIND_FILE = new RegExp(`'cache'\\s*,\\s*'replica'\\s*,\\s*'(${kindAlt})\\.json'|cache/replica/(${kindAlt})\\.json`)
  const KIND_FILE_READERS: Record<string, string> = {
    'scripts/leader-switch/door-host-rehearsal.ts': 'reads the config copy of the host it checks',
  }
  const DIR = /'cache'\s*,\s*'replica'|cache\/replica(?!-)/
  const FIXED_FILE = /'cache'\s*,\s*'replica'\s*,\s*'[\w.-]+'|cache\/replica\/[\w.-]+/
  const DIR_OK: Record<string, string> = {
    'src/core/replication/kinds/gate.ts': 'copyStateFile and copyPath themselves',
    'src/core/replication/kinds/inbox.ts': 'its own state files, named inbox and inbox-bodies',
    'src/providers/conversation-stores.ts': 'a pattern that tells which paths are copies (no write)',
    'src/core/home-manifest/home-nested-entries.ts': 'the backup manifest\'s entry for the dir (no write)',
  }
  return (rel, text) => {
    if (rel === 'src/core/replication/kinds/file-copy.ts') return []
    const out: string[] = []
    text.split('\n').forEach((line, i) => {
      if (/^\s*(\*|\/\/|\/\*|#)/.test(line)) return
      const at = `${rel}:${i + 1}`
      for (const m of line.matchAll(HELPERS)) {
        const arg = m[2]!.trim()
        const literal = /^['"`]([^'"`$]*)['"`]$/.exec(arg)?.[1]
        if (literal !== undefined ? fileKinds.has(literal) : !HANDED_A_KIND.has(rel) && OWN_KIND[rel] !== arg) out.push(`${at} ${m[1]}(${arg})`)
      }
      if (KIND_FILE.test(line)) { if (!(rel in KIND_FILE_READERS)) out.push(`${at} names a file copy kind's file`) }
      else if (DIR.test(line) && !FIXED_FILE.test(line) && !(rel in DIR_OK)) out.push(`${at} names the replica cache dir with no fixed file`)
    })
    return out
  }
}
