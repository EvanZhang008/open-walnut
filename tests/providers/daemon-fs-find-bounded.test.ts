/**
 * The daemon's fs.find waits on the loop a bounded number of times, however many project
 * folders the transcripts root holds, and answers exactly what the serial walk answered.
 *
 * 2026-12-13: after a Walnut server restarted, the first history read of each open chat whose
 * transcript folder has a hashed name (a long cwd) waited 15 s in fs.find: one awaited readdir
 * per project folder, 1,910 folders, about 8 ms per loop turn while the server booted. The class:
 * a lookup whose cost grows with the number of project folders, paid on the loop per folder.
 *
 * The guard counts loop turns, not time: every readdir the find makes is held until the test
 * releases the whole batch waiting at that moment, one release per turn. A serial walk needs
 * one release per folder (2,001 here); the windowed walk needs about folders / window.
 *
 * MACHINE SAFETY: every tree is under a temp dir this file makes and removes.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createDaemonFsRead } from '../../src/providers/daemon-fs-read.js'
import { FIND_WINDOW, findWalk, type FsFindDirent } from '../../src/providers/fs-find-core.js'
import { locateTranscriptReadOnly } from '../../src/providers/history-ready-core.js'
import { resolveJsonlPathHostLocal } from '../../src/providers/session-changes-core.js'
import { archiveTranscripts, findNameMatch, setRemoteFetcher } from '../../src/providers/transcript-archive.js'
import { resetRemoteFailures } from '../../src/providers/transcript-remote-retry.js'
import { OFFLOAD_KEEP_MS, fetchRemoteArchive, offloadArchived } from '../../src/providers/transcript-offload.js'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-find-bounded-')))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
afterEach(() => { vi.restoreAllMocks(); setRemoteFetcher(null); resetRemoteFailures() })

const DAY = 86_400_000
const SID_LAST = '9f000000-0000-4000-8000-0000000000ff'
const SID = '5d61a450-0000-4000-8000-00000000c0de'
const LONG_CWD = '/work/' + 'deep-folder/'.repeat(20) + 'repo'
const ENCODED = LONG_CWD.replace(/[^a-zA-Z0-9]/g, '-')
const PREFIX = ENCODED.slice(0, 200) + '-'

function fsRead(home: string, projectsDirs: string[]) {
  return createDaemonFsRead({
    HOME_DIR: home,
    CLAUDE_CONFIG_HOME: path.join(home, '.claude'),
    CLAUDE_PROJECTS_DIRS: projectsDirs,
    childUse: {} as never,
  }).answers
}
type Find = (cmd: Record<string, unknown>) => Promise<Record<string, unknown>>
/** The command's answer as the reply carries it: `ok` with the data's fields. */
function finder(home: string, projectsDirs: string[]): Find {
  const cmd = fsRead(home, projectsDirs)['fs.find'] as unknown as (c: Record<string, unknown>) => Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }>
  return async (c) => {
    const a = await cmd(c)
    return { ok: a.ok, ...(a.data ?? {}), ...(a.error ? { error: a.error } : {}) }
  }
}

/** Run `fn` with every readdir, stat and access held until the whole batch waiting at that moment
 *  is released: one release is one loop turn of the lookup. */
async function inTurns<T>(fn: () => Promise<T>): Promise<{ value: T; turns: number; calls: number; widest: number }> {
  let waiting: Array<{ result: Promise<unknown>; release: () => void }> = []
  // readdir calls: what fs.find makes.
  let calls = 0
  const spies: Array<{ mockRestore(): void }> = []
  for (const name of ['readdir', 'stat', 'access'] as const) {
    const real = (fs.promises[name] as (...a: unknown[]) => Promise<unknown>).bind(fs.promises)
    spies.push(vi.spyOn(fs.promises, name).mockImplementation(((...a: unknown[]) => {
      if (name === 'readdir') calls++
      const result = real(...a)
      result.catch(() => { /* handed to the caller on release */ })
      return new Promise((resolve, reject) => { waiting.push({ result, release: () => { result.then(resolve, reject) } }) })
    }) as never))
  }
  let done = false
  const run = fn().finally(() => { done = true })
  let turns = 0
  // The most reads in flight at once: the walk's bound.
  let widest = 0
  while (!done) {
    await new Promise((r) => setImmediate(r))
    if (waiting.length === 0) continue
    const batch = waiting
    waiting = []
    widest = Math.max(widest, batch.length)
    await Promise.allSettled(batch.map((b) => b.result))
    turns++
    for (const b of batch) b.release()
  }
  // Each call spies afresh on the real functions (a spy of a spy would hold its own reads).
  for (const spy of spies) spy.mockRestore()
  return { value: await run, turns, calls, widest }
}

/** The serial walk fs.find had until 2026-12-13, as the reference for its answer and order. */
async function serialWalk(roots: string[], name: string, maxDepth: number): Promise<string[]> {
  const found: string[] = []
  async function walk(dir: string, depth: number) {
    if (depth > maxDepth || found.length >= 10) return
    let entries: fs.Dirent[]
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      if (found.length >= 10) return
      const full = path.join(dir, e.name)
      if (e.isFile() && findNameMatch(e.name, name)) { found.push(full); if (found.length >= 10) return }
      else if (e.isDirectory()) await walk(full, depth + 1)
    }
  }
  for (const r of roots) await walk(r, 0)
  return found
}

describe('fs.find over 2,000 project folders: loop turns are bounded', () => {
  const home = path.join(tmp, 'big-home')
  const projects = path.join(home, '.claude', 'projects')
  let hashedFile: string
  beforeAll(() => {
    for (let i = 0; i < 2000; i++) {
      const dir = path.join(projects, `-work-project-${String(i).padStart(4, '0')}`)
      fs.mkdirSync(dir, { recursive: true })
      for (let j = 0; j < 20; j++) fs.writeFileSync(path.join(dir, `00000000-0000-4000-8000-${String(i * 100 + j).padStart(12, '0')}.jsonl`), '')
    }
    const hashed = path.join(projects, PREFIX + 'k3x9q2')
    fs.mkdirSync(hashed)
    hashedFile = path.join(hashed, `${SID}.jsonl`)
    fs.writeFileSync(hashedFile, '{"type":"user"}\n')
    // The folder that sorts last: a lookup in sorted order meets it after every other one.
    fs.mkdirSync(path.join(projects, '-zzz-last'))
    fs.writeFileSync(lastFile(), '{"type":"user"}\n')
  }, 120_000)
  const lastFile = () => path.join(projects, '-zzz-last', `${SID_LAST}.jsonl`)
  const claudeHome = path.join(home, '.claude')
  const NOWHERE = '6e000000-0000-4000-8000-000000000000'

  // The same class: the history first screen's lookup (a stat per folder, read-only) and the
  // changes panel's (an access per folder, then a restore). Red on the serial loops: one turn per folder.
  it('history first screen (locateTranscriptReadOnly): the last folder, nowhere, and a long cwd, each bounded', async () => {
    const last = await inTurns(() => locateTranscriptReadOnly(SID_LAST, undefined, claudeHome))
    expect(last.value).toMatchObject({ path: lastFile(), archived: false })
    expect(last.turns).toBeLessThanOrEqual(150)
    expect(last.widest).toBeLessThanOrEqual(FIND_WINDOW)
    const none = await inTurns(() => locateTranscriptReadOnly(NOWHERE, undefined, claudeHome))
    expect(none.value).toBeNull()
    expect(none.turns).toBeLessThanOrEqual(150)
    const own = await inTurns(() => locateTranscriptReadOnly(SID, LONG_CWD, claudeHome))
    expect(own.value).toMatchObject({ path: hashedFile })
    expect(own.turns).toBeLessThanOrEqual(3)
  }, 60_000)

  it('changes panel (resolveJsonlPathHostLocal): the last folder, nowhere, and a long cwd, each bounded', async () => {
    const last = await inTurns(() => resolveJsonlPathHostLocal(SID_LAST, undefined, claudeHome))
    expect(last.value).toBe(lastFile())
    expect(last.turns).toBeLessThanOrEqual(150)
    expect(last.widest).toBeLessThanOrEqual(FIND_WINDOW)
    const none = await inTurns(() => resolveJsonlPathHostLocal(NOWHERE, undefined, claudeHome))
    expect(none.value).toBeNull()
    expect(none.turns).toBeLessThanOrEqual(150)
    const own = await inTurns(() => resolveJsonlPathHostLocal(SID, LONG_CWD, claudeHome))
    expect(own.value).toBe(hashedFile)
    expect(own.turns).toBeLessThanOrEqual(3)
  }, 60_000)

  it('finds a transcript in a hashed-name folder in a bounded number of turns (a serial walk takes one per folder)', async () => {
    const find = finder(home, [projects])
    const { value, turns, calls, widest } = await inTurns(() => find({ path: '~/.claude/projects', name: `${SID}.jsonl`, maxDepth: 1 }))
    expect(value).toMatchObject({ ok: true, files: [hashedFile] })
    // The root and its 2,002 folders.
    expect(calls).toBe(2003)
    expect(turns).toBeLessThanOrEqual(150)
    // Concurrent, but never more than the window at once.
    expect(widest).toBeGreaterThan(1)
    expect(widest).toBeLessThanOrEqual(FIND_WINDOW)
  }, 60_000)

  it('not there at all: no files, and still bounded', async () => {
    const find = finder(home, [projects])
    const { value, turns } = await inTurns(() => find({ path: '~/.claude/projects', name: '6e000000-0000-4000-8000-000000000000.jsonl', maxDepth: 1 }))
    expect(value).toMatchObject({ ok: true, files: [] })
    expect(turns).toBeLessThanOrEqual(150)
  }, 60_000)

  it('with the long cwd\'s folder prefix: the root and that folder only', async () => {
    const find = finder(home, [projects])
    const { value, turns, calls } = await inTurns(() => find({ path: '~/.claude/projects', name: `${SID}.jsonl`, maxDepth: 1, dirPrefix: PREFIX }))
    expect(value).toMatchObject({ ok: true, files: [hashedFile], dirs: 2 })
    expect(calls).toBe(2)
    expect(turns).toBeLessThanOrEqual(2)
  }, 60_000)
})

describe('fs.find answers what the serial walk answered', () => {
  it('in the first root and in the second (the daemon\'s CLAUDE_CONFIG_DIR)', async () => {
    const home = path.join(tmp, 'two-roots')
    const first = path.join(home, '.claude', 'projects')
    const second = path.join(home, 'config', 'projects')
    const a = path.join(first, '-work-a', 'a0000000-0000-4000-8000-000000000001.jsonl')
    const b = path.join(second, '-work-b', 'b0000000-0000-4000-8000-000000000002.jsonl')
    for (const f of [a, b]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{}\n') }
    const find = finder(home, [first, second])
    expect(await find({ path: '~/.claude/projects', name: path.basename(a), maxDepth: 1 })).toMatchObject({ ok: true, files: [a] })
    expect(await find({ path: '~/.claude/projects', name: path.basename(b), maxDepth: 1 })).toMatchObject({ ok: true, files: [b] })
  })

  it('archived as .jsonl.gz: answered restored, as its plain path', async () => {
    const home = path.join(tmp, 'archived')
    const projects = path.join(home, '.claude', 'projects')
    const sid = 'c0000000-0000-4000-8000-000000000003'
    const plain = path.join(projects, '-work-old', `${sid}.jsonl`)
    fs.mkdirSync(path.dirname(plain), { recursive: true })
    fs.writeFileSync(plain, '{"type":"user","message":{"content":"old"}}\n')
    const old = (Date.now() - 100 * 86_400_000) / 1000
    fs.utimesSync(plain, old, old)
    const opts = { olderThanMs: 60 * 86_400_000, now: Date.now() + 100 * 86_400_000 }
    await archiveTranscripts([projects], opts)
    await archiveTranscripts([projects], opts)
    expect(fs.existsSync(plain + '.gz')).toBe(true)
    expect(fs.existsSync(plain)).toBe(false)
    const find = finder(home, [projects])
    expect(await find({ path: '~/.claude/projects', name: `${sid}.jsonl`, maxDepth: 1 })).toMatchObject({ ok: true, files: [plain] })
    expect(fs.existsSync(plain)).toBe(true)
  })

  it('a manifest only (the history kept in remote storage): fetched, answered as its plain path', async () => {
    const home = path.join(tmp, 'manifest-only')
    const projects = path.join(home, '.claude', 'projects')
    const sid = 'd0000000-0000-4000-8000-000000000004'
    const dir = path.join(projects, '-work-kept')
    const plain = path.join(dir, `${sid}.jsonl`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(plain, '{"type":"user","message":{"content":"kept"}}\n')
    const old = (Date.now() - 5 * DAY) / 1000
    fs.utimesSync(plain, old, old)
    const archive = { olderThanMs: 60 * DAY, now: Date.now() + 100 * DAY }
    await archiveTranscripts([projects], archive)
    await archiveTranscripts([projects], archive)
    // An in-memory bucket: upload, then a later pass removes the local archive.
    const objects = new Map<string, Buffer>()
    const md5 = (b: Buffer) => crypto.createHash('md5').update(b).digest('hex')
    const store = {
      bucket: 'test-bucket',
      put: async (key: string, file: string) => { objects.set(key, fs.readFileSync(file)) },
      head: async (key: string) => { const b = objects.get(key); return b ? { size: b.length, etag: md5(b) } : null },
      readHash: async (key: string) => { const b = objects.get(key); return b ? { size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') } : null },
    }
    const tier = { olderThanMs: 180 * DAY, now: Date.now() + 300 * DAY, keyPrefix: 'history/test', store }
    await offloadArchived([projects], tier)
    const m = JSON.parse(fs.readFileSync(path.join(dir, `${sid}.walnut-archive.json`), 'utf8'))
    await offloadArchived([projects], { ...tier, now: m.remote.uploadedAt + OFFLOAD_KEEP_MS })
    expect(fs.readdirSync(dir)).toEqual([`${sid}.walnut-archive.json`])
    setRemoteFetcher(async (d, s) => { await fetchRemoteArchive(d, s, { get: async (_r, key, dst) => { fs.writeFileSync(dst, objects.get(key)!) } }) })
    const find = finder(home, [projects])
    expect(await find({ path: '~/.claude/projects', name: `${sid}.jsonl`, maxDepth: 1 })).toMatchObject({ ok: true, files: [plain] })
    expect(fs.readFileSync(plain, 'utf8')).toContain('kept')
  })

  it('two matches: both, in the serial walk\'s order (the first is the one a lookup takes)', async () => {
    const home = path.join(tmp, 'two-matches')
    const projects = path.join(home, '.claude', 'projects')
    const sid = 'e0000000-0000-4000-8000-000000000005'
    for (let i = 0; i < 40; i++) fs.mkdirSync(path.join(projects, `-work-p${i}`), { recursive: true })
    for (const i of [7, 31]) fs.writeFileSync(path.join(projects, `-work-p${i}`, `${sid}.jsonl`), '{}\n')
    const want = await serialWalk([projects], `${sid}.jsonl`, 1)
    expect(want).toHaveLength(2)
    expect(await finder(home, [projects])({ path: '~/.claude/projects', name: `${sid}.jsonl`, maxDepth: 1 })).toMatchObject({ ok: true, files: want })
  })

  it('a folder that vanishes during the lookup is skipped; the rest still answers', async () => {
    const home = path.join(tmp, 'vanish')
    const projects = path.join(home, '.claude', 'projects')
    const sid = 'f0000000-0000-4000-8000-000000000006'
    for (let i = 0; i < 50; i++) fs.mkdirSync(path.join(projects, `-work-v${i}`), { recursive: true })
    const kept = path.join(projects, '-work-v40', `${sid}.jsonl`)
    fs.writeFileSync(kept, '{}\n')
    fs.writeFileSync(path.join(projects, '-work-v3', `${sid}.jsonl`), '{}\n')
    const real = fs.promises.readdir.bind(fs.promises) as (...a: unknown[]) => Promise<unknown>
    vi.spyOn(fs.promises, 'readdir').mockImplementation(((...a: unknown[]) => {
      if (a[0] === path.join(projects, '-work-v3')) fs.rmSync(a[0] as string, { recursive: true, force: true })
      return real(...a)
    }) as never)
    expect(await finder(home, [projects])({ path: '~/.claude/projects', name: `${sid}.jsonl`, maxDepth: 1 })).toMatchObject({ ok: true, files: [kept] })
  })

  it('a root that does not exist: ok, no files', async () => {
    const home = path.join(tmp, 'no-root')
    fs.mkdirSync(home, { recursive: true })
    expect(await finder(home, [path.join(home, '.claude', 'projects')])({ path: '~/.claude/projects', name: `${SID}.jsonl`, maxDepth: 1 })).toMatchObject({ ok: true, files: [], dirs: 0 })
  })

  it('10 or more matches for another caller (a deeper find by a name part): the serial walk\'s first 10, in its order', async () => {
    const root = path.join(tmp, 'many')
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 4; j++) {
        const dir = path.join(root, `d${i}`, `e${j}`)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, `wf_${i}_${j}.json`), '{}')
        fs.writeFileSync(path.join(dir, `other_${i}_${j}.txt`), '')
      }
      fs.writeFileSync(path.join(root, `d${i}`, `wf_top_${i}.json`), '{}')
    }
    const want = await serialWalk([root], '.json', 2)
    expect(want).toHaveLength(10)
    const got = await finder(tmp, [])({ path: root, name: '.json', maxDepth: 2 })
    expect(got).toMatchObject({ ok: true, files: want })
    expect(await finder(tmp, [])({ path: root, name: '.json', maxDepth: 3 })).toMatchObject({ ok: true, files: await serialWalk([root], '.json', 3) })
    expect(await finder(tmp, [])({ path: root, name: 'wf_top', maxDepth: 1 })).toMatchObject({ ok: true, files: await serialWalk([root], 'wf_top', 1) })
  })

  it('a level beyond maxDepth is not read', async () => {
    const root = path.join(tmp, 'deep')
    const deepest = path.join(root, 'a', 'b', 'c', 'd')
    fs.mkdirSync(deepest, { recursive: true })
    fs.writeFileSync(path.join(root, 'a', 'b', 'c', 'at-3.mark'), '')
    fs.writeFileSync(path.join(deepest, 'at-4.mark'), '')
    const real = fs.promises.readdir.bind(fs.promises) as (...a: unknown[]) => Promise<unknown>
    const read: string[] = []
    vi.spyOn(fs.promises, 'readdir').mockImplementation(((...a: unknown[]) => { read.push(a[0] as string); return real(...a) }) as never)
    // The root is depth 0: at maxDepth 3, c (depth 3) is read and d (depth 4) is not.
    expect(await finder(tmp, [])({ path: root, name: '.mark', maxDepth: 3 })).toMatchObject({ ok: true, files: [path.join(root, 'a', 'b', 'c', 'at-3.mark')] })
    expect(read).not.toContain(deepest)
    expect(read).toContain(path.join(root, 'a', 'b', 'c'))
  })

  it('with a prefix folder holding only a temp file named for the id: the whole walk, the real one elsewhere', async () => {
    const home = path.join(tmp, 'prefix-only-temp')
    const projects = path.join(home, '.claude', 'projects')
    const pre = path.join(projects, PREFIX + 'q7')
    fs.mkdirSync(pre, { recursive: true })
    fs.writeFileSync(path.join(pre, `${SID}.jsonl.walnut-tmp-1`), '')
    const at = path.join(projects, '-local-elsewhere', `${SID}.jsonl`)
    fs.mkdirSync(path.dirname(at), { recursive: true })
    fs.writeFileSync(at, '{}\n')
    expect(await finder(home, [projects])({ path: '~/.claude/projects', name: `${SID}.jsonl`, maxDepth: 1, dirPrefix: PREFIX })).toMatchObject({ ok: true, files: [at] })
  })

  it('with a prefix that matches no folder (a cwd the CLI named from another path): the whole walk', async () => {
    const home = path.join(tmp, 'prefix-miss')
    const projects = path.join(home, '.claude', 'projects')
    const at = path.join(projects, '-local-elsewhere', `${SID}.jsonl`)
    fs.mkdirSync(path.dirname(at), { recursive: true })
    fs.writeFileSync(at, '{}\n')
    expect(await finder(home, [projects])({ path: '~/.claude/projects', name: `${SID}.jsonl`, maxDepth: 1, dirPrefix: PREFIX })).toMatchObject({ ok: true, files: [at] })
    // A prefix that could name a path elsewhere is not one: ignored, the whole walk.
    expect(await finder(home, [projects])({ path: '~/.claude/projects', name: `${SID}.jsonl`, maxDepth: 1, dirPrefix: '../x' })).toMatchObject({ ok: true, files: [at] })
  })
})

/** An in-memory tree for findWalk: a path's children, a name ending in '/' a folder. */
function fakeTree(spec: Record<string, string[]>) {
  const dirent = (n: string): FsFindDirent => ({ name: n.replace(/\/$/, ''), isFile: () => !n.endsWith('/'), isDirectory: () => n.endsWith('/') })
  return (dir: string) => (spec[dir] ?? []).map(dirent)
}
function serialFake(list: (d: string) => FsFindDirent[], root: string, name: string, maxDepth: number, limit = 10): string[] {
  const found: string[] = []
  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth || found.length >= limit) return
    for (const e of list(dir)) {
      if (found.length >= limit) return
      const full = path.posix.join(dir, e.name)
      if (e.isFile() && e.name.includes(name)) found.push(full)
      else if (e.isDirectory()) walk(full, depth + 1)
    }
  }
  walk(root, 0)
  return found.slice(0, limit)
}

describe('findWalk (the walk alone, an in-memory tree)', () => {
  // Three levels, matches at every level and between folders, so order is easy to get wrong.
  const spec: Record<string, string[]> = { '/r': [] }
  for (let i = 0; i < 5; i++) {
    spec['/r'].push(`a${i}/`, `hit-r${i}`)
    spec[`/r/a${i}`] = []
    for (let j = 0; j < 3; j++) {
      spec[`/r/a${i}`].push(`hit-a${i}${j}`, `b${j}/`)
      spec[`/r/a${i}/b${j}`] = [`hit-b${i}${j}`, `c/`]
      spec[`/r/a${i}/b${j}/c`] = [`hit-c${i}${j}`]
    }
  }
  const list = fakeTree(spec)

  it('window 2, reads that complete in reverse order, 3 levels: the serial walk\'s order', async () => {
    let pending: Array<() => void> = []
    let inFlight = 0, widest = 0
    const readdir = (dir: string) => new Promise<FsFindDirent[]>((resolve) => {
      inFlight++; widest = Math.max(widest, inFlight)
      pending.push(() => { inFlight--; resolve(list(dir)) })
    })
    let done = false
    const run = findWalk(['/r'], { name: 'hit', maxDepth: 3, readdir, match: (e, n) => e.includes(n), join: path.posix.join, window: 2, limit: 1000 }).finally(() => { done = true })
    while (!done) {
      await new Promise((r) => setImmediate(r))
      // The newest first: a later folder answers before an earlier one.
      const batch = pending.reverse(); pending = []
      for (const f of batch) f()
    }
    expect((await run).found).toEqual(serialFake(list, '/r', 'hit', 3, 1000))
    expect(widest).toBeLessThanOrEqual(2)
    // And with the cap of 10.
    pending = []; done = false
    const capped = findWalk(['/r'], { name: 'hit', maxDepth: 3, readdir, match: (e, n) => e.includes(n), join: path.posix.join, window: 2 }).finally(() => { done = true })
    while (!done) { await new Promise((r) => setImmediate(r)); const b = pending.reverse(); pending = []; for (const f of b) f() }
    expect((await capped).found).toEqual(serialFake(list, '/r', 'hit', 3))
  })

  it('reads no folder once the answer is final: walks still running stop (maxDepth 4)', async () => {
    // Ten hits in the first folder, then many deep folders the old walk never reached.
    const deep: Record<string, string[]> = { '/r': ['first/'], '/r/first': Array.from({ length: 10 }, (_, i) => `hit-${i}`) }
    for (let i = 0; i < 40; i++) {
      deep['/r'].push(`s${i}/`)
      deep[`/r/s${i}`] = ['t/']; deep[`/r/s${i}/t`] = ['u/']; deep[`/r/s${i}/t/u`] = ['v/']; deep[`/r/s${i}/t/u/v`] = ['x']
    }
    const l = fakeTree(deep)
    let calls = 0
    const readdir = async (dir: string) => { calls++; await new Promise((r) => setImmediate(r)); return l(dir) }
    const { found } = await findWalk(['/r'], { name: 'hit', maxDepth: 4, readdir, match: (e, n) => e.includes(n), join: path.posix.join })
    expect(found).toHaveLength(10)
    const atAnswer = calls
    for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r))
    expect(calls - atAnswer).toBe(0)
  })
})

describe('the two stat lookups answer what their serial loops answered', () => {
  const sid = 'aa000000-0000-4000-8000-0000000000a1'
  function tree(name: string) {
    const claudeHome = path.join(tmp, name, '.claude')
    const projects = path.join(claudeHome, 'projects')
    fs.mkdirSync(projects, { recursive: true })
    return { claudeHome, projects }
  }
  const put = (f: string, body = '{"type":"user"}\n') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body) }

  it('two copies: the first folder in sorted order wins, for both', async () => {
    const { claudeHome, projects } = tree('stat-two')
    for (let i = 0; i < 100; i++) fs.mkdirSync(path.join(projects, `-work-m${String(i).padStart(3, '0')}`))
    put(path.join(projects, '-work-m070', `${sid}.jsonl`))
    put(path.join(projects, '-work-m009', `${sid}.jsonl`))
    const first = path.join(projects, '-work-m009', `${sid}.jsonl`)
    expect(await locateTranscriptReadOnly(sid, undefined, claudeHome)).toMatchObject({ path: first })
    expect(await resolveJsonlPathHostLocal(sid, undefined, claudeHome)).toBe(first)
  })

  it('a long cwd: its own folder first, even when another copy sorts before it', async () => {
    const { claudeHome, projects } = tree('stat-prefix')
    put(path.join(projects, '-aaa-first', `${sid}.jsonl`))
    const own = path.join(projects, PREFIX + 'h4sh', `${sid}.jsonl`)
    put(own)
    expect(await locateTranscriptReadOnly(sid, LONG_CWD, claudeHome)).toMatchObject({ path: own })
    expect(await resolveJsonlPathHostLocal(sid, LONG_CWD, claudeHome)).toBe(own)
    // Without the cwd: sorted order, as before.
    expect(await resolveJsonlPathHostLocal(sid, undefined, claudeHome)).toBe(path.join(projects, '-aaa-first', `${sid}.jsonl`))
  })

  it('a symlinked folder is followed (stat and access follow links), for both', async () => {
    const { claudeHome, projects } = tree('stat-link')
    const outside = path.join(tmp, 'stat-link-target')
    put(path.join(outside, `${sid}.jsonl`))
    fs.symlinkSync(outside, path.join(projects, '-work-linked'))
    const via = path.join(projects, '-work-linked', `${sid}.jsonl`)
    expect(await locateTranscriptReadOnly(sid, undefined, claudeHome)).toMatchObject({ path: via })
    expect(await resolveJsonlPathHostLocal(sid, undefined, claudeHome)).toBe(via)
  })

  async function archivedAt(projects: string, folder: string) {
    const plain = path.join(projects, folder, `${sid}.jsonl`)
    put(plain, '{"type":"user","message":{"content":"old"}}\n')
    const old = (Date.now() - 5 * DAY) / 1000
    fs.utimesSync(plain, old, old)
    const opts = { olderThanMs: 60 * DAY, now: Date.now() + 100 * DAY }
    await archiveTranscripts([projects], opts)
    await archiveTranscripts([projects], opts)
    expect(fs.existsSync(plain)).toBe(false)
    return plain
  }

  it('history (read-only): an archived copy is answered as its .gz, and nothing is restored', async () => {
    const { claudeHome, projects } = tree('stat-archived-ro')
    for (let i = 0; i < 80; i++) fs.mkdirSync(path.join(projects, `-work-r${i}`))
    const plain = await archivedAt(projects, '-work-r50')
    expect(await locateTranscriptReadOnly(sid, undefined, claudeHome)).toMatchObject({ path: plain + '.gz', archived: true })
    expect(fs.existsSync(plain)).toBe(false)
    expect(fs.existsSync(path.join(projects, '-work-r50', `${sid}.walnut-archive.json`))).toBe(true)
  })

  it('changes: an archived copy is restored and answered as its plain path', async () => {
    const { claudeHome, projects } = tree('stat-archived-rw')
    for (let i = 0; i < 80; i++) fs.mkdirSync(path.join(projects, `-work-w${i}`))
    const plain = await archivedAt(projects, '-work-w50')
    expect(await resolveJsonlPathHostLocal(sid, undefined, claudeHome)).toBe(plain)
    expect(fs.existsSync(plain)).toBe(true)
  })

  it('history: the deadline is still honoured (timedOut), and a copy found before it is answered', async () => {
    const { claudeHome, projects } = tree('stat-deadline')
    for (let i = 0; i < 300; i++) fs.mkdirSync(path.join(projects, `-work-d${String(i).padStart(3, '0')}`))
    put(path.join(projects, '-work-d299', `${sid}.jsonl`))
    // Past the deadline from the start: nothing is looked at.
    expect(await locateTranscriptReadOnly(sid, undefined, claudeHome, { deadline: 0, now: () => 1 })).toEqual({ timedOut: true })
    // The clock passes the deadline after 100 looks: the last folder is never reached.
    let t = 0
    expect(await locateTranscriptReadOnly(sid, undefined, claudeHome, { deadline: 100, now: () => ++t })).toEqual({ timedOut: true })
    put(path.join(projects, '-work-d001', `${sid}.jsonl`))
    t = 0
    expect(await locateTranscriptReadOnly(sid, undefined, claudeHome, { deadline: 100, now: () => ++t })).toMatchObject({ path: path.join(projects, '-work-d001', `${sid}.jsonl`) })
  })
})
