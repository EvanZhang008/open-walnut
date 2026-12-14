/**
 * Ratchet: no sync fs call inside a loop of an async function.
 *
 * An async function can await; a loop multiplies whatever each turn costs. A sync read there holds
 * the server's event loop once per item, and under memory pressure one small read waits on page-ins
 * for milliseconds, so the whole loop holds it for seconds. 2026-12-01: with the daemon on the
 * server's own thread (in_process_daemon), listTaskDirs read 363 task-dir markers with readFileSync
 * in one turn and the Mac's server logged 32 `event-loop stall flight record` lines in an hour
 * (holds of 0.5 to 1.6 s, readFileSync / realpathSync / readdirSync on top of the profile).
 *
 * A hit is an `fs.<x>Sync(` call (or a named `<x>Sync` import from node:fs), or a call to a
 * same-file function whose own body makes one, lexically inside a for / while / do loop or an
 * array callback (forEach, map, ...) of an async function. Every existing site is grandfathered per
 * file below. A NEW one fails: use fs/promises (and Promise.all in batches for many small calls).
 * Fixed one? Lower or delete its number so the ratchet only tightens.
 *
 * The second block runs the task-dir sweeps and the web-asset mirror's refresh with every fs.*Sync
 * spied on: the fixed files stay at 0.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { syncFsInAsyncLoops } from '../helpers/sync-fs-in-async-loops.js'

const ROOT = path.resolve(__dirname, '../..')

/** Code that never shares the web server's event loop (same as event-loop-blocking-ratchet). */
const EXEMPT = [/^src\/workers\//, /^src\/hooks\/on-stop\.ts$/, /^src\/core\/cloud-setup\/steps\.ts$/, /^src\/providers\/daemon-child-spawn\.ts$/]

/** Grandfathered sites per file (2026-12-01). DO NOT raise a number: await the fs/promises call instead. */
const BASELINE: Record<string, number> = {
  'src/binary/selftest.ts': 1,
  'src/commands/ephemeral-slots.ts': 7,
  'src/commands/web-ephemeral.ts': 3,
  'src/core/audio-capture.ts': 4,
  'src/core/browser-control/browser-cli.ts': 2,
  'src/core/browser-control/extension-install.ts': 5,
  'src/core/host-server/host-file-build.ts': 2,
  'src/core/hosts/exec-grants.ts': 2,
  'src/core/instance-lock.ts': 1,
  'src/core/leader/switch/host-follow.ts': 1,
  'src/core/leader/switch/self-check.ts': 2,
  'src/core/leader/switch/session-carry.ts': 2,
  'src/core/leader/switch/settings.ts': 2,
  'src/core/leader/switch/switch-command.ts': 5,
  'src/core/leader/switch/takeover-settle.ts': 1,
  'src/core/leader/switch/target-job.ts': 3,
  'src/core/memory-dir-migration.ts': 5,
  'src/core/notes/locked-note-residue.ts': 1,
  'src/core/org/agents-follow.ts': 2,
  'src/core/pull-requests/providers.ts': 1,
  'src/core/secrets/fleet-secrets.ts': 1,
  'src/core/self-update/background-install.ts': 2,
  'src/core/self-update/binary-install.ts': 1,
  'src/core/self-update/install-lock.ts': 3,
  'src/core/session-db.ts': 1,
  'src/core/sessions/adopt-search-session.ts': 2,
  'src/core/subagents/left-runs.ts': 1,
  'src/integrations/git-sync-apply-journal.ts': 4,
  'src/integrations/git-sync-apply.ts': 4,
  'src/integrations/git-sync.ts': 7,
  'src/providers/acp-daemon.ts': 4,
  'src/providers/acp-survive.ts': 1,
  // The boot's pgid scan (one pass per daemon start, made async on 2026-12-01 for its `ps`): small reads and unlinks per file.
  'src/providers/daemon-idle-scan.ts': 3,
  'src/providers/daemon-session-state.ts': 1,
  'src/providers/host-exec-wait.ts': 2,
  'src/providers/in-process-daemon.ts': 1,
  'src/providers/service-set-net.ts': 4,
  'src/providers/session-io.ts': 3,
  // stampMarker: the sweep's stamp read and written in one turn, once per directory, so a session start cannot land between (on purpose);
  // its one caller, stampLooked, gives the loop back after each directory. Moved with it from task-dir-core.ts (2026-12-12).
  'src/providers/task-dir-markers.ts': 1,
  'src/providers/transcript-archive.ts': 5,
  'src/providers/wn-cli.ts': 1,
}

function sourceFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '--', 'src/'], { cwd: ROOT, encoding: 'utf8' })
  return out.split('\n').filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !/\.d\.ts$/.test(f) && !EXEMPT.some((re) => re.test(f)))
    .filter((f) => fs.existsSync(path.join(ROOT, f)))
}

describe('sync fs inside a loop of an async function', () => {
  it('finds the shapes it is meant to find, and nothing else', () => {
    const src = [
      "import fs from 'node:fs'",
      "import { readFileSync as rf, existsSync } from 'fs'",
      'function readOne(p: string) { return fs.readFileSync(p, "utf8") }',
      'async function a(ps: string[]) { for (const p of ps) fs.statSync(p) }', // 1
      'async function b(ps: string[]) { for (const p of ps) readOne(p) }', // 2: via a helper
      'async function c(ps: string[]) { ps.forEach((p) => rf(p)) }', // 3: array callback, named import
      'async function d(ps: string[]) { let i = 0; while (i++ < 3) existsSync("x") }', // 4
      'function e(ps: string[]) { for (const p of ps) fs.statSync(p) }', // sync function: not this class
      'async function f(p: string) { fs.statSync(p) }', // no loop
      'async function g(ps: string[]) { for (const p of ps) await fs.promises.stat(p) }', // async call
      'async function h(ps: string[]) { for (const p of ps) setTimeout(() => fs.statSync(p)) }', // a timer callback starts fresh
      'async function i(d: string) { for (const n of fs.readdirSync(d)) await fs.promises.stat(n) }', // the head runs once
      'async function j(ps: string[]) { return ps.map(readOne) }', // 13: a helper by name
      'function readTwo(p: string) { return readOne(p) + readOne(p) }',
      'async function k(ps: string[]) { for (const p of ps) readTwo(p) }', // 15: through two helpers
      'async function slow(p: string) { return fs.statSync(p) }',
      'async function l(ps: string[]) { for (const p of ps) await slow(p) }', // an async helper is judged on its own
    ].join('\n')
    expect(syncFsInAsyncLoops(src).map((h) => h.split(':')[0])).toEqual(['4', '5', '6', '7', '13', '15'])
  })

  it('no file has more sites than its grandfathered count', () => {
    const counts: Record<string, number> = {}
    const where: Record<string, string[]> = {}
    for (const f of sourceFiles()) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      // Parse only what can hold a hit: an async function and a sync call.
      if (!text.includes('async') || !/Sync\b/.test(text)) continue
      const hits = syncFsInAsyncLoops(text, f)
      if (hits.length) { counts[f] = hits.length; where[f] = hits }
    }
    const over = Object.entries(counts).filter(([f, n]) => n > (BASELINE[f] ?? 0)).map(([f, n]) => `${f}: ${n} > ${BASELINE[f] ?? 0} (${where[f].join(', ')})`)
    expect(over, 'a new sync fs call in a loop of an async function holds the event loop once per item: await fs/promises instead (batch with Promise.all)').toEqual([])
    const stale = Object.entries(BASELINE).filter(([f, n]) => (counts[f] ?? 0) < n).map(([f, n]) => `${f}: ${counts[f] ?? 0} < ${n}`)
    expect(stale, 'fewer sites than the baseline: lower the number (the ratchet only tightens)').toEqual([])
  })
})

describe('the sweeps over many files make no sync fs call', () => {
  const SYNC = Object.keys(fs).filter((k) => /Sync$/.test(k) && typeof (fs as unknown as Record<string, unknown>)[k] === 'function') as Array<keyof typeof fs>
  afterEach(() => { vi.restoreAllMocks() })

  it('listTaskDirs, removeTaskDirs, pruneTaskDirs, pruneTaskBuilds and taskDirInUse read the disk off the loop', async () => {
    const core = await import('../../src/providers/task-dir-core.js')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-fs-ratchet-'))
    try {
      const root = path.join(tmp, 'tasks')
      const ids = Array.from({ length: 12 }, (_, i) => `task-${i}`)
      for (const id of ids) {
        const dir = core.ensureTaskDir(root, id, undefined, new Date('2026-11-01T00:00:00Z'))!
        fs.mkdirSync(path.join(dir, 'app', 'node_modules', 'pkg'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'app', 'node_modules', 'pkg', 'index.js'), 'x')
        fs.writeFileSync(path.join(dir, 'notes.md'), 'kept')
      }
      const old = new Date('2026-11-01T00:00:00Z')
      for (const id of ids) {
        const dir = path.join(root, id)
        for (const p of [path.join(dir, 'app', 'node_modules', 'pkg', 'index.js'), path.join(dir, 'app', 'node_modules', 'pkg'), path.join(dir, 'app', 'node_modules'), path.join(dir, 'app'), dir]) fs.utimesSync(p, old, old)
      }
      const fakeGit: import('../../src/providers/task-dir-core.js').GitRunner = async () => ''
      // Only a call Walnut's own code makes: the first frame past the spy is under src/ (the test
      // harness's tmp reaper and source-map reader make sync calls of their own).
      const calls: string[] = []
      for (const k of SYNC) {
        const orig = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[k as string]
        vi.spyOn(fs, k as never).mockImplementation(function (this: unknown, ...a: unknown[]) {
          const stack = (new Error().stack ?? '').split('\n').slice(1)
          const caller = stack.find((l) => !l.includes('tinyspy')) ?? ''
          // stampMarker's read and write in one turn are the one sync step allowed (see its comment).
          const allowed = stack.some((l) => /\bstampMarker\b/.test(l))
          if (!allowed && /[\\/]src[\\/]/.test(caller) && !/node_modules/.test(caller)) calls.push(`${String(k)}(${JSON.stringify(a[0])}) ${caller.trim()}`)
          return orig.apply(this, a)
        } as never)
      }

      const listed = await core.listTaskDirs(root)
      expect(listed.map((d) => d.taskId).sort()).toEqual([...ids].sort())
      expect(await core.taskDirInUse(path.join(root, ids[0]), 'other', [{ cwd: path.join(root, ids[0], 'app') }])).toBe(true)
      const builds = await core.pruneTaskBuilds(root, ids.slice(0, 6), { git: fakeGit, idleBefore: Date.now() - 60_000, busy: async () => false })
      expect(builds.pruned.flatMap((p) => p.builds).length).toBe(6)
      const pruned = await core.pruneTaskDirs(root, ids.slice(6), { git: fakeGit, busy: () => false })
      expect(pruned.pruned.length).toBe(6)
      const removed = await core.removeTaskDirs(root, ['task-0'], { git: fakeGit, busy: async () => false })
      expect(removed.removed).toEqual(['task-0'])
      expect(calls, 'a sync fs call in a task-dir sweep holds the server loop once per directory').toEqual([])
      // An async busy that answers true keeps everything (a missed await would read a Promise as true or as not true).
      const busyTrue = async () => true
      expect((await core.removeTaskDirs(root, ['task-1'], { git: fakeGit, busy: busyTrue })).removed).toEqual([])
      expect((await core.pruneTaskDirs(root, ['task-7'], { git: fakeGit, busy: busyTrue })).kept.map((k) => k.taskId)).toEqual(['task-7'])
      fs.mkdirSync(path.join(root, 'task-2', 'app', 'node_modules', 'again'), { recursive: true })
      for (const p of [path.join(root, 'task-2', 'app', 'node_modules', 'again'), path.join(root, 'task-2', 'app', 'node_modules'), path.join(root, 'task-2', 'app')]) fs.utimesSync(p, old, old)
      const kept = await core.pruneTaskBuilds(root, ['task-2'], { git: fakeGit, idleBefore: Date.now() - 60_000, busy: busyTrue })
      expect(kept.pruned.flatMap((p) => p.builds)).toEqual([])
      expect(fs.existsSync(path.join(root, 'task-2', 'app', 'node_modules', 'again'))).toBe(true)
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  // 2026-12-14: synchronous, the mirror's copy, size walk and eviction held a host server's start
  // 1,853 ms (src/web/static-mirror.ts; tests/web/static-mirror-start-loop.test.ts holds the start).
  it('the web-asset mirror\'s refresh (copy in, size walk, eviction) reads the disk off the loop', async () => {
    const { refreshStaticMirror } = await import('../../src/web/static-mirror.js')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-fs-ratchet-mirror-'))
    try {
      const staticDir = path.join(tmp, 'static')
      const mirrorDir = path.join(tmp, 'mirror')
      const writeBuild = (dir: string, id: string) => {
        fs.mkdirSync(path.join(dir, 'assets', 'sub'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'index.html'), `<script type="module" src="/assets/index-${id}.js"></script>`)
        fs.writeFileSync(path.join(dir, 'assets', `index-${id}.js`), id)
        fs.writeFileSync(path.join(dir, 'assets', 'sub', 'chunk.js'), id)
      }
      for (let g = 0; g < 6; g++) {
        const dir = path.join(mirrorDir, 'gens', `OLD${g}`)
        writeBuild(dir, `OLD${g}`)
        const t = new Date(Date.now() - (10 - g) * 3_600_000)
        fs.utimesSync(dir, t, t)
      }
      // A killed copy's staging directory, and the older single-build layout, to sweep and adopt.
      fs.mkdirSync(path.join(mirrorDir, 'gens', 'X.partial-1'), { recursive: true })
      writeBuild(mirrorDir, 'LEGACY')
      writeBuild(staticDir, 'NEW')
      const calls: string[] = []
      for (const k of SYNC) {
        const orig = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[k as string]
        // Only the refresh touches the build's and the mirror's paths while it runs (the fixture is
        // written before; the runtime's own existsSync of the temp directory itself is not one).
        vi.spyOn(fs, k as never).mockImplementation(function (this: unknown, ...a: unknown[]) {
          if (typeof a[0] === 'string' && a[0].startsWith(tmp + path.sep)) calls.push(`${String(k)}(${JSON.stringify(a[0].slice(tmp.length))})`)
          return orig.apply(this, a)
        } as never)
      }
      const r = await refreshStaticMirror({ staticDir, mirrorDir })
      vi.restoreAllMocks()
      expect(r.copied).toBe(true)
      expect(r.evicted).toBe(2)
      expect(fs.readdirSync(path.join(mirrorDir, 'gens')).sort()).toEqual(['NEW', 'OLD2', 'OLD3', 'OLD4', 'OLD5', 'legacy-LEGACY'])
      expect(calls, 'a sync fs call in the mirror\'s refresh holds the server loop for the whole tree').toEqual([])
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
