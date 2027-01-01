/**
 * Ratchet: no sync fs call inside a loop of an async function; and none at all in the modules a
 * host_exec run, its adoption, or a transcript restore runs through on the server's loop.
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
 *
 * The third block is a class of files, not of loops. 2026-12-14, a stall flight record of the
 * production server: its loop was late by 1,466 ms, off CPU, and 98% of the hold's profile samples
 * were inside synchronous file calls (openSync 30%, writeFileSync 14%, appendFileSync 14%), none of
 * them in a loop: one call each, made per command, per run or per session, under the transcript
 * archive's lock (tryLock < lockWait < restoreSessionNow, 2,625 ms; readFileSync under unlock,
 * 1,245 ms), a host_exec run's start (writeMarker < ensureTaskDir 263 ms, audit 248 ms,
 * openRunLog 196 ms) and the orphan adoption (openSync under the audit's read, 268 ms). Every
 * module of the host_exec daemon side and server side, the transcript archive and the task
 * directory marker is a member, found by its name (a new one is a member at once and must be
 * listed); each holds at most its listed count of sync fs calls, with the reason it may; the
 * cleaned ones hold none.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { syncFsCalls, syncFsInAsyncLoops } from '../helpers/sync-fs-in-async-loops.js'
import { SyncFsReach } from '../helpers/sync-fs-via-helpers.js'

const ROOT = path.resolve(__dirname, '../..')

/** Code that never shares the web server's event loop (same as event-loop-blocking-ratchet). */
const EXEMPT = [/^src\/workers\//, /^src\/hooks\/on-stop\.ts$/, /^src\/core\/cloud-setup\/steps\.ts$/, /^src\/providers\/daemon-child-spawn\.ts$/,
  // Always a process of its own (`walnut share-checkout`), and nothing else runs in it.
  /^src\/providers\/checkout-share-run\.ts$/]

/** Grandfathered sites per file (2026-12-01). DO NOT raise a number: await the fs/promises call instead. */
const BASELINE: Record<string, number> = {
  'src/binary/selftest.ts': 1,
  'src/commands/ephemeral-slots.ts': 7,
  'src/commands/web-ephemeral.ts': 3,
  'src/core/audio-capture.ts': 4,
  'src/core/browser-control/browser-cli.ts': 2,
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

describe('the sweeps over many files and a start\'s marker make no sync fs call', () => {
  const SYNC = Object.keys(fs).filter((k) => /Sync$/.test(k) && typeof (fs as unknown as Record<string, unknown>)[k] === 'function') as Array<keyof typeof fs>
  afterEach(() => { vi.restoreAllMocks() })

  it('listTaskDirs, removeTaskDirs, pruneTaskDirs, pruneTaskBuilds and taskDirInUse read the disk off the loop', async () => {
    const core = await import('../../src/providers/task-dir-core.js')
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-fs-ratchet-'))
    try {
      const root = path.join(tmp, 'tasks')
      const ids = Array.from({ length: 12 }, (_, i) => `task-${i}`)
      for (const id of ids) {
        const dir = (await core.ensureTaskDir(root, id, undefined, new Date('2026-11-01T00:00:00Z')))!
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
      // Only a call Walnut's own code makes: the frame past the spy's own is under src/ (the test
      // harness's tmp reaper and source-map reader make sync calls of their own). The stack runs
      // this mock, then the spy, then that caller (the first frame not the spy's is this mock).
      const calls: string[] = []
      for (const k of SYNC) {
        const orig = (fs as unknown as Record<string, (...a: unknown[]) => unknown>)[k as string]
        vi.spyOn(fs, k as never).mockImplementation(function (this: unknown, ...a: unknown[]) {
          const stack = (new Error().stack ?? '').split('\n')
          const spy = stack.findIndex((l) => l.includes('tinyspy'))
          const caller = spy < 0 ? '' : stack[spy + 1] ?? ''
          // A stack with no spy frame is recorded too: a spy that stopped telling callers apart fails here.
          if (spy < 0) calls.push(`${String(k)}(${JSON.stringify(a[0])}) with no spy frame in its stack`)
          else if (/[\\/]src[\\/]/.test(caller) && !/node_modules/.test(caller)) calls.push(`${String(k)}(${JSON.stringify(a[0])}) ${caller.trim()}`)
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
      // A start's marker too (a session or a host_exec run): it takes its turn with the stamps, off the loop.
      expect(await core.ensureTaskDir(root, 'task-started')).toBe(path.join(root, 'task-started'))
      // A canary last in the window: sqliteHasOpen's fileIdOf stats with fs.statSync, and the spy
      // must see it, else it sees no call at all and the count below passes whatever src does.
      const seen = calls.length
      const { sqliteHasOpen } = await import('../../src/lib/sqlite.js')
      sqliteHasOpen(path.join(tmp, 'canary.db'))
      expect(calls.slice(seen).some((c) => / at fileIdOf /.test(c)), 'the spy saw the canary\'s fs.statSync').toBe(true)
      expect(calls.slice(0, seen), 'a sync fs call in a task-dir sweep or a start\'s marker holds the server loop').toEqual([])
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
    const { refreshStaticMirror, evictStaticMirror, RECONNECT_GRACE_MS } = await import('../../src/web/static-mirror.js')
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
      const copy = await refreshStaticMirror({ staticDir, mirrorDir })
      const r = await evictStaticMirror({ staticDir, mirrorDir, maxGenerations: 6, windows: () => new Map(), sinceStartMs: () => RECONNECT_GRACE_MS })
      vi.restoreAllMocks()
      expect(copy.copied).toBe(true)
      expect(r.evicted).toBe(2)
      expect(fs.readdirSync(path.join(mirrorDir, 'gens')).sort()).toEqual(['NEW', 'OLD2', 'OLD3', 'OLD4', 'OLD5', 'legacy-LEGACY'])
      expect(calls, 'a sync fs call in the mirror\'s refresh holds the server loop for the whole tree').toEqual([])
    } finally {
      vi.restoreAllMocks()
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

/**
 * The per-run and per-session class. A module is a member by its name (CLASS), as a module outside
 * those names that calls into these paths (CALLERS: a session start's or a transfer's ensureTaskDir,
 * a restore's archive checks), or as a module a member by name imports (a helper it runs, whatever
 * its name), unless OUTSIDE says why not. Its entry is the most sync fs calls it may make anywhere
 * (loop or not) and why; 0 for a module that makes none. The count may only fall. A member with
 * no entry fails, so a new module on these paths (a new helper a member imports too) is judged
 * when it is added. The scan reads fs reached by its import, and fs handed in under the name fs (a
 * parameter, a dynamic import's binding `const fs = await import('node:fs')`, a property `io.fs`).
 * What it still cannot see (none of the members is written so today, and each would hide a call
 * from the counts below): node:fs reached by require; a call on the import itself,
 * `(await import('node:fs')).existsSync(p)`; a sync function taken out of fs by destructuring
 * (`const { existsSync } = fs`); fs under another name (`nodeFs`, `fsx`); `fs.default.readFileSync`
 * and `fs['readFileSync']`; sync methods of a wrapper object (daemon-core.ts
 * `registryWriter.writeSync`, not in its count); and what a CALLER, a LOOP_MODULE or an imported
 * helper imports in turn, or a member imports dynamically.
 */
const CLASS = [
  /^src\/providers\/(?:host-exec-[\w-]+|host-script-[\w-]+|detached-[\w-]+|transcript-[\w-]+|task-dir-markers)\.ts$/,
  /^src\/core\/hosts\/host-exec[\w-]*\.ts$/,
]
/** Outside the names, each calls into these paths (ensureTaskDir, restoreSession, isArchivedAt). */
const CALLERS = [
  'src/providers/task-dir-core.ts',
  'src/core/sessions/task-dir-place.ts',
  'src/core/sessions/adopt-search-session.ts',
  'src/providers/daemon-acp-sessions.ts',
  'src/providers/daemon-host-transfer.ts',
  'src/providers/daemon-session-start.ts',
]
/**
 * Outside the names, each runs on the server's loop and a stall flight record of the Mac's server
 * caught it holding the loop in a sync fs call (2026-12-15, right after a wake: refreshInstalled's
 * reads 1,171 ms of one hold, getFdCount's readdirSync 423 ms; daemon-core's FIFO open 490 ms,
 * log-appender-core's flush 917 ms, offline-host-core's writeAtomic 248 ms, daemon-session-commands'
 * status stat 221 ms, acp-daemon's busy file 224 ms). Three of them reach fs through a parameter or a property named fs, which the
 * scan reads since then.
 */
const LOOP_MODULES = [
  'src/core/browser-control/extension-install.ts',
  'src/core/observability/process-health.ts',
  'src/providers/daemon-core.ts',
  'src/providers/log-appender-core.ts',
  'src/providers/offline-host-core.ts',
  'src/providers/daemon-session-commands.ts',
  'src/providers/acp-daemon.ts',
  // The writer that carries the busy file's and the slices' writes inside a server (reached through deps, not an import).
  'src/providers/state-file-writer-core.ts',
  // extension-install's shipped builds' folder: the static dir's walk, once per process (its downloads()).
  'src/web/static-dir.ts',
  // A read of a node's Threads (a GET, a node's view, a pass of the status sync): its check of each
  // threads file against the database and its read of config.yaml. 2026-12-15, a first fix of its
  // many stats made each one a statSync on the loop: the kind of call the records above caught at
  // hundreds of ms. They stay awaited, once per read (core/read-scope.ts).
  'src/core/read-scope.ts',
  'src/core/org/threads-sync.ts',
  'src/core/org/threads-db.ts',
  'src/core/org/threads-store.ts',
  'src/core/org/node-view.ts',
  'src/core/org/node-view-compute.ts',
  'src/web/routes/org-threads-v1.ts',
  'src/core/user-status-sync.ts',
  'src/core/config-store.ts',
  'src/core/config-file-io.ts',
]
/** Imported by a member by name, and no member: why. */
const OUTSIDE: Record<string, string> = {
  'src/constants.ts': 'the members take only WALNUT_HOME from it, a value made at its load; its sync calls are in path helpers no member calls',
}
const CLEAN = 'no sync fs call'
const PER_RUN: Record<string, { max: number; why: string }> = {
  // Cleaned 2026-12-14 (the stall record above): the lock, the restore around it, the registry of live CLIs, the archive checks.
  'src/providers/transcript-archive.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-archive-worker.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-offload.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-remote-retry.ts': { max: 0, why: CLEAN },
  'src/core/history-remote/credential-failure.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-read-through.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-retention.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-seek-store.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-archive-names.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-rewind-core.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-read-guard-awk.ts': { max: 0, why: CLEAN },
  'src/providers/transcript-read-guard-hook.ts': { max: 0, why: CLEAN },
  // Cleaned 2026-12-14: a start's marker and a sweep's stamp take turns per directory instead of one sync turn each.
  'src/providers/task-dir-markers.ts': { max: 0, why: CLEAN },
  // Cleaned 2026-12-14: the audit, the start (cwd, task dir, Command Line Tools check, log), the output's writes, the recall, the adoption.
  'src/providers/host-exec-recall.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-limits.ts': { max: 0, why: CLEAN },
  'src/providers/host-guards-core.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-adopt.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-clt.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-core.ts': { max: 2, why: 'endForUpdate and endForRollback: a daemon handover\'s note in each run\'s log, written before its stop signal so the log says why it ended; once per run per handover, from the synchronous stop path, never a start, a read or an adoption' },
  'src/providers/host-exec-line.ts': { max: 17, why: 'the read path (readLogLines, lineStartOf, charsBetween, placeIn: one host_exec_read or wait look, 15 calls) and findBash (2: once per daemon, its answer kept); openRunLog and resolveCwd, the start\'s, are clean' },
  'src/providers/host-exec-wait.ts': { max: 6, why: 'a wait_for\'s looks at the log (host_exec_read with wait_for), not a start or an adoption: left for its own change' },
  'src/providers/host-exec-matcher.ts': { max: 2, why: 'runWaitMatcher\'s heartbeat runs in the matcher child process, not the daemon; cpuOfPid reads /proc at once on purpose (the thread pool may be held by a mount that stopped answering, see there)' },
  'src/providers/host-exec-probe.ts': { max: 1, why: 'the WSL check: one read of /proc/sys/kernel/osrelease per process, its answer kept' },
  'src/utils/remove-tree.ts': { max: 5, why: 'removeTreeSync\'s own rm, the looks around it and its hold on the folder: its callers are counted where they call it, and a run or a restore calls removeTree' },
  'src/providers/host-script-detached.ts': { max: 12, why: 'a detached plugin script\'s result and output tails (exec.script, a command of its own): left for its own change' },
  'src/providers/host-script-core.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-guards.ts': { max: 0, why: CLEAN },
  // The kill check of a line before it is sent to the host, and the Bash hook's scanner it runs.
  'src/core/hosts/host-exec-kill.ts': { max: 0, why: CLEAN },
  'src/providers/pattern-kill-guard-hook.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-watch.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-group.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-job.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-pattern.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-run-id.ts': { max: 0, why: CLEAN },
  'src/providers/host-exec-script.ts': { max: 0, why: CLEAN },
  'src/providers/detached-run.ts': { max: 0, why: CLEAN },
  'src/providers/detached-registry.ts': { max: 0, why: CLEAN },
  // host-exec-core.ts reads its offLoopStart (the runtime's spawn, off the loop).
  'src/providers/daemon-child-spawn.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec.ts': { max: 0, why: CLEAN },
  'src/providers/daemon-drain-resend.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-grant.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-jobs.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-keep.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-legacy.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-line.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-prompts.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-redact.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-resend.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-sent-ids.ts': { max: 0, why: CLEAN },
  'src/core/observability/disk-writes.ts': { max: 0, why: CLEAN },
  'src/utils/held-append.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-slots.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-stale-reads.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-strict.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-target.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-exec-wait.ts': { max: 0, why: CLEAN },
  // CALLERS. Cleaned 2026-12-14: each awaits ensureTaskDir (the marker's read and write) and the archive's checks.
  'src/providers/task-dir-core.ts': { max: 0, why: CLEAN },
  'src/core/sessions/task-dir-place.ts': { max: 0, why: CLEAN },
  'src/core/sessions/adopt-search-session.ts': { max: 0, why: CLEAN },
  'src/providers/daemon-acp-sessions.ts': { max: 1, why: 'acpStart\'s check for a cancelled first start (existsSync of one small file, once per ACP worker start): left for its own change, the module is busy with other work' },
  'src/providers/daemon-host-transfer.ts': { max: 4, why: 'readDaemonOwnerStamp: one small file of the daemon\'s own, opened O_NONBLOCK and checked on its fd (a FIFO there never stalls it), once per transfer handover; the upload\'s ensureTaskDir is clean' },
  'src/providers/daemon-session-start.ts': { max: 17, why: 'a CLI session\'s spawn: the cancelled-start and cwd checks (2), the streams dir (1), and the pipe, output and stderr descriptors handed to the child and closed or removed after it (14), once per session start: left for its own change, the module is busy with other work; its ensureTaskDir is clean' },
  // LOOP_MODULES. Cleaned 2026-12-15: the extension folder's reads (each update check) and the fd count (each health tick).
  'src/core/browser-control/extension-install.ts': { max: 0, why: CLEAN },
  'src/core/observability/process-health.ts': { max: 0, why: CLEAN },
  'src/web/static-dir.ts': { max: 2, why: 'resolveStaticDir\'s walk up for dist/web/static (a stat of index.html, two candidates a level): extension-install walks once per process and keeps the answer, the web server once at its start' },
  // LOOP_MODULES, the Threads read (2026-12-15): each threads file's stat and config.yaml's read are awaited, once per read.
  'src/core/read-scope.ts': { max: 0, why: CLEAN },
  'src/core/org/threads-sync.ts': { max: 0, why: CLEAN },
  'src/core/org/threads-db.ts': { max: 1, why: 'open\'s mkdirSync of the database\'s folder: once per open of the handle (its first use in a process), not per read' },
  'src/core/org/threads-store.ts': { max: 0, why: CLEAN },
  'src/core/org/node-view.ts': { max: 0, why: CLEAN },
  'src/core/org/node-view-compute.ts': { max: 0, why: CLEAN },
  'src/web/routes/org-threads-v1.ts': { max: 0, why: CLEAN },
  'src/core/user-status-sync.ts': { max: 0, why: CLEAN },
  'src/core/config-store.ts': { max: 0, why: CLEAN },
  'src/core/config-file-io.ts': { max: 0, why: CLEAN },
  // Process manager modules (both version hash lists): each sync call is weighed for order and crash safety before it moves.
  'src/providers/daemon-core.ts': { max: 30, why: 'readRegistry at a start reads the registry and its args files (one read at boot, together the size the inline registry was before them); a session\'s stream file, line records and the restore of its files at start: their order against the CLI and on a crash is to be weighed first, left for its own change; a send\'s FIFO opens on the file pool, and opens here only when the pool does not answer within FIFO_OPEN_WAIT_MS' },
  'src/providers/log-appender-core.ts': { max: 1, why: 'one synchronous append (appendNowSync) for the exit flush (flushSync), a wedged pool\'s writes and an urgent line of a process manager of its own (urgentSync), so a line is on disk before the process may end; inside a server an error line is queued (tests/providers/daemon-loop-free.test.ts)' },
  'src/providers/acp-daemon.ts': { max: 31, why: 'an ACP worker\'s start (its dirs, pipes, files and their modes), its journal replay to a subscriber and the startup repair: once per worker or per attach, and a journal\'s modes on the sync paths (a worker\'s crash, a meta line), left for its own change; the busy file of a process manager of its own (written at once, as before: its thread is no server\'s). Inside a server the busy file goes off the loop (its busyWriter), and the modes a startup\'s repair and a start set are off the loop in both' },
  'src/providers/daemon-session-commands.ts': { max: 2, why: 'attach\'s read of a session\'s pgid file and its check for a stream file another daemon left (once per attach); a status\'s stat is off the loop' },
  'src/providers/offline-host-core.ts': { max: 5, why: 'writeAtomic (mkdir, write, rename) for a process manager of its own, and the reads of the slices at start; inside a server a copy is written off the loop, and a stop\'s flush through state-file-writer-core.ts' },
  'src/providers/state-file-writer-core.ts': { max: 8, why: 'the synchronous write of a stop, an exit and a wedged pool (flushSync, writeSlotNow): the temp unlink of a given-up write, mkdir, write, rename, the removal\'s unlink and the copied mtime, so a file is on disk before the process may end; every other write is on fs.promises' },
  // Imported by a member by name: helpers a run, an adoption or a restore runs through.
  'src/core/hosts/door-daemon-link.ts': { max: 0, why: CLEAN },
  'src/core/hosts/host-answer-margin.ts': { max: 0, why: CLEAN },
  'src/core/hosts/mac-places.ts': { max: 0, why: CLEAN },
  'src/core/hosts/repeat-answers.ts': { max: 0, why: CLEAN },
  'src/core/hosts/work-survives.ts': { max: 0, why: CLEAN },
  'src/core/own-machine.ts': { max: 0, why: CLEAN },
  'src/core/server-stopping.ts': { max: 0, why: CLEAN },
  'src/core/session-channel/leader-links.ts': { max: 0, why: CLEAN },
  'src/core/transcript-chain-prefilter.ts': { max: 0, why: CLEAN },
  'src/core/transcript-chain.ts': { max: 0, why: CLEAN },
  'src/lib/answer-by.ts': { max: 0, why: CLEAN },
  'src/lib/awake-deadline.ts': { max: 0, why: CLEAN },
  'src/lib/folder-limit.ts': { max: 0, why: CLEAN },
  'src/lib/sleep-ledger.ts': { max: 0, why: CLEAN },
  'src/lib/spawn-off-thread.ts': { max: 0, why: CLEAN },
  'src/lib/task-dir.ts': { max: 0, why: CLEAN },
  'src/lib/worker-census.ts': { max: 0, why: CLEAN },
  'src/logging/index.ts': { max: 0, why: CLEAN },
  'src/providers/appended-lines-cache.ts': { max: 0, why: CLEAN },
  'src/providers/conversation-stores.ts': { max: 0, why: CLEAN },
  'src/providers/tmp-path-awk.ts': { max: 0, why: CLEAN },
  'src/providers/daemon-capability-need.ts': { max: 0, why: CLEAN },
  'src/providers/daemon-reconnect-cause.ts': { max: 0, why: CLEAN },
  'src/providers/link-failure.ts': { max: 0, why: CLEAN },
  'src/providers/own-walnut-first.ts': { max: 0, why: CLEAN },
  'src/providers/screen-gate.ts': { max: 2, why: 'writeScreenPass (a user\'s own `walnut screen` pass, a command of its own); host-exec.ts takes only the gate\'s check and words' },
  'src/providers/session-changes-core.ts': { max: 0, why: CLEAN },
  'src/providers/sound-guard.ts': { max: 0, why: CLEAN },
  'src/providers/sound-rules.ts': { max: 0, why: CLEAN },
  'src/utils/format.ts': { max: 0, why: CLEAN },
  'src/utils/ps-program.ts': { max: 0, why: CLEAN },
}

/**
 * The relative modules a file imports at its load, for a value or for its side effects (a
 * type-only import runs nothing). A dynamic import is not followed: a member loads another
 * feature that way only when it needs it (host-exec.ts: the config, the inbox, the task store).
 */
function importsOf(file: string): string[] {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
  const specs = [
    ...[...src.matchAll(/^\s*(?:import|export)\s+(?!type\s)[^;'"]*?\bfrom\s+'(\.[^']+)'/gm)].map((m) => m[1]),
    ...[...src.matchAll(/^\s*import\s+'(\.[^']+)'/gm)].map((m) => m[1]),
  ]
  return specs.map((s) => path.posix.normalize(path.posix.join(path.posix.dirname(file), s)).replace(/\.js$/, '.ts'))
}

describe('the modules a host_exec run or a transcript restore runs through make no sync fs call', () => {
  const members = () => {
    const tracked = execFileSync('git', ['ls-files', '--', 'src/'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f && fs.existsSync(path.join(ROOT, f)))
    const named = tracked.filter((f) => CLASS.some((re) => re.test(f)))
    const all = new Set([...named, ...[...CALLERS, ...LOOP_MODULES].filter((f) => tracked.includes(f))])
    for (const f of named) for (const dep of importsOf(f)) if (tracked.includes(dep) && !Object.hasOwn(OUTSIDE, dep)) all.add(dep)
    return [...all]
  }

  it('the scan finds a sync fs call in every shape, and the class holds files it must', () => {
    const src = [
      "import fs from 'node:fs'",
      "import * as nfs from 'fs'",
      "import { readFileSync as rf, existsSync } from 'node:fs'",
      "import { promises as fsp, statSync } from 'fs'",
      'export function a(p: string) { return fs.openSync(p, "wx") }', // 5
      'export function b(p: string) { return nfs.statSync(p) }', // 6
      'export function c(p: string) { return rf(p) }', // 7
      'export const d = (p: string) => existsSync(p)', // 8
      'export async function e(p: string) { return fs.promises.open(p) }', // async: not one
      'export function f(p: string) { return fs.open(p, () => {}) }', // a callback form: not one
      'export async function g(p: string) { return fsp.stat(p) }', // async: not one
      'export function h(p: string) { return statSync(p) }', // 12
      // fs handed in: a parameter, a dynamic import's binding, a property named fs.
      "export function i(fs: typeof import('node:fs'), p: string) { return fs.openSync(p, 'r') }", // 13
      "export async function j(p: string) { const fs = await import('node:fs'); return fs.existsSync(p) }", // 14
      'export function k(io: { fs: { writeFileSync(p: string, d: string): void } }) { io.fs.writeFileSync("p", "d") }', // 15
      'export function l(o: { fsx: { writeFileSync(): void } }) { o.fsx.writeFileSync() }', // another name: not one
    ].join('\n')
    expect(syncFsCalls(src).map((h) => h.split(':')[0])).toEqual(['5', '6', '7', '8', '12', '13', '14', '15'])
    // A known sync call on a real member: the scan sees it there.
    expect(syncFsCalls(fs.readFileSync(path.join(ROOT, 'src/providers/host-exec-wait.ts'), 'utf8'))).toContainEqual(expect.stringMatching(/:fs\.statSync$/))
    const m = members()
    for (const f of ['src/providers/transcript-archive.ts', 'src/providers/host-exec-core.ts', 'src/providers/host-exec-recall.ts', 'src/providers/host-exec-adopt.ts', 'src/providers/task-dir-markers.ts', 'src/core/hosts/host-exec.ts']) expect(m).toContain(f)
    // A caller by name, and a helper by its import (task-dir.ts: the marker's name, imported by task-dir-markers.ts).
    for (const f of [...CALLERS, ...LOOP_MODULES]) expect(m).toContain(f)
    // A module that takes fs as a parameter (daemon-core.ts, `io.fs`): its calls are seen.
    expect(syncFsCalls(fs.readFileSync(path.join(ROOT, 'src/providers/daemon-core.ts'), 'utf8'))).toContainEqual(expect.stringMatching(/:io\.fs\.utimesSync$/))
    expect(importsOf('src/providers/task-dir-markers.ts')).toContain('src/lib/task-dir.ts')
    expect(m).toContain('src/lib/task-dir.ts')
    // The import scan: a value import (on one line or several, a re-export, a bare one) counts; a type-only or a dynamic one does not.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ratchet-imports-'))
    try {
      fs.mkdirSync(path.join(tmp, 'src/providers'), { recursive: true })
      fs.writeFileSync(path.join(tmp, 'src/providers/x.ts'), [
        "import { a } from './one.js'",
        'import {\n  b,\n  c,\n} from \'../lib/two.js\'',
        "import type { T } from './typed.js'",
        "export { d } from './three.js'",
        "const m = await import('./four.js')",
        "import './side.js'",
      ].join('\n'))
      const rel = path.relative(ROOT, path.join(tmp, 'src/providers/x.ts'))
      expect(importsOf(rel).map((f) => path.relative(path.relative(ROOT, tmp), f))).toEqual(['src/providers/one.ts', 'src/lib/two.ts', 'src/providers/three.ts', 'src/providers/side.ts'])
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
    // An OUTSIDE entry is still imported by a member (else it goes).
    for (const f of Object.keys(OUTSIDE)) expect(m.some((x) => importsOf(x).includes(f)), f).toBe(true)
  })

  it('each member is listed, holds at most its count, and a count above what it holds is lowered', () => {
    const problems: string[] = []
    const seen = new Set<string>()
    for (const f of members()) {
      seen.add(f)
      const hits = syncFsCalls(fs.readFileSync(path.join(ROOT, f), 'utf8'), f)
      const entry = PER_RUN[f]
      if (!entry) { problems.push(`${f}: a new module on a host_exec or transcript restore path, with ${hits.length} sync fs call(s) (${hits.join(', ')}): list it with 0, or with its count and the reason it may block the server's loop`); continue }
      if (hits.length > entry.max) problems.push(`${f}: ${hits.length} sync fs calls > ${entry.max} (${hits.join(', ')}): use fs/promises (the server's loop waits on the disk for every sync call)`)
      if (hits.length < entry.max) problems.push(`${f}: ${hits.length} < ${entry.max}: lower its count (the ratchet only tightens)`)
      if (entry.max > 0 && entry.why === CLEAN) problems.push(`${f}: a count above 0 needs its reason`)
    }
    for (const f of Object.keys(PER_RUN)) if (!seen.has(f)) problems.push(`${f}: listed but gone or no longer a member: remove its entry`)
    expect(problems, problems.join('\n')).toEqual([])
  })
})

/**
 * The request-path class: a route module's loop over a request's list, reaching a sync fs call
 * through helpers in other modules. The first block above follows helpers of the same file only,
 * and the third counts calls by module, so neither saw linkPathsStat (src/web/routes/files.ts):
 * its loop over a request's paths called assertPathAllowed (file-content.ts, a dynamic import),
 * whose sqliteHasOpen (lib/sqlite.ts) took fileIdOf's fs.statSync once or twice per path, two
 * modules from the loop. The live server's stall profiles (2026-12-22) had that chain on top of
 * its holds, under the task detail's link pills and POST /api/files/exists.
 *
 * A member is every module under src/web/routes/; a hit is a call in a loop or an array callback
 * of one of its async functions that reaches a sync fs call through any helpers, as
 * tests/helpers/sync-fs-via-helpers.ts follows them (it says there what it cannot see). A loop is
 * not told apart by what it walks: one over a list of the server's own counts as one over a
 * request's. Each member holds at most its count; a new one fails: take the helper's disk work on
 * fs/promises (file-content.ts statPathAllowed did it for this one).
 */
const REQUEST_MEMBERS = /^src\/web\/routes\/[^/]+\.ts$/
/** Helpers whose sync fs call runs once per process and is kept: the scan stops there. */
const READ_ONCE: Record<string, string> = {
  'src/lib/account.ts#accountInfo': 'the passwd entry, read once per process and kept (a failed read is tried again after 30 s)',
  'src/core/companion-journal.ts#readDrains': 'the kinds the Mac drains, read once per process and kept',
}
/** Grandfathered hits per route module (2026-12-22). DO NOT raise a number: await the helper's disk work instead. */
const REQUEST_BASELINE: Record<string, number> = {
  // The memory browser: listMemories' walk of each category's folder, and the telemetry file per store.
  'src/web/routes/memory.ts': 3,
  // The notes index's check that its database file is still there (reopenIfWiped), per attachment or note.
  'src/web/routes/notes-v2.ts': 3,
  // A session's history: each transcript file read whole.
  'src/web/routes/session-chat.ts': 1,
  // The speech engines' rows: the key file of one engine.
  'src/web/routes/stt-compare.ts': 1,
}

describe('a route module\'s loop reaches no sync fs call through helpers in other modules', () => {
  const routeModules = () => execFileSync('git', ['ls-files', '--', 'src/web/routes/'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter((f) => REQUEST_MEMBERS.test(f) && !/\.test\.ts$/.test(f) && fs.existsSync(path.join(ROOT, f)))

  it('the scan follows a helper through every import shape, and stops where it must', () => {
    const files: Record<string, string> = {
      'src/web/routes/r.ts': [
        "import { viaNamed } from '../../lib/named.js'",
        "import * as ns from '../../lib/named.js'",
        "import { again } from '../../lib/barrel.js'",
        "import { onceOnly } from '../../lib/once.js'",
        'export async function a(ps: string[]) {',
        "  const { check } = await import('./sandbox.js')",
        '  for (const p of ps) check(p)', // 7: a dynamic import's binding, two modules down
        '  for (const p of ps) viaNamed(p)', // 8: a named import
        '  for (const p of ps) ns.viaNamed(p)', // 9: a namespace import
        '  for (const p of ps) again(p)', // 10: a re-export, then export *
        "  for (const p of ps) (await import('./sandbox.js')).check(p)", // 11: called on the import
        '  ps.map(viaNamed)', // 12: handed to an array callback by name
        '  for (const p of ps) await check2(p)', // an async helper is judged on its own
        '  for (const p of ps) onceOnly(p)', // a read-once helper: stopped
        '  for (const p of ps) lazy(p)', // its sync call is in a nested function that may never run
        '  check(ps[0])', // no loop
        '}',
        'async function check2(p: string) { return p }',
        'function lazy(p: string) { return () => fs.statSync(p) }',
        "import fs from 'node:fs'",
      ].join('\n'),
      'src/web/routes/sandbox.ts': "import { hasOpen } from '../../lib/db.js'\nexport function check(p: string) { if (hasOpen(p)) throw new Error('open') }",
      'src/lib/db.ts': "import fs from 'node:fs'\nconst idOf = (p: string) => fs.statSync(p).ino\nexport function hasOpen(p: string) { return [p].map((x) => idOf(x)).length > 0 }",
      'src/lib/named.ts': "import { readFileSync } from 'node:fs'\nexport function viaNamed(p: string) { return readFileSync(p) }",
      'src/lib/barrel.ts': "export { again } from './barrel-two.js'",
      'src/lib/barrel-two.ts': "export * from './deep.js'",
      'src/lib/deep.ts': "import nfs from 'fs'\nexport function again(p: string) { return nfs.existsSync(p) }",
      'src/lib/once.ts': "import fs from 'node:fs'\nlet kept: string | undefined\nexport function onceOnly(p: string) { return (kept ??= fs.readFileSync(p, 'utf8')) }",
    }
    const read = (f: string) => { if (!(f in files)) throw new Error('none'); return files[f] }
    const scan = new SyncFsReach(ROOT, new Set(['src/lib/once.ts#onceOnly']), read)
    expect(scan.inAsyncLoops('src/web/routes/r.ts')).toEqual([
      '7:check > hasOpen > idOf > fs.statSync',
      '8:viaNamed > readFileSync',
      '9:ns.viaNamed > readFileSync',
      '10:again > nfs.existsSync',
      "11:(await import('./sandbox.js')).check > hasOpen > idOf > fs.statSync",
      '12:map(viaNamed) > readFileSync',
    ])
    // The chain this class was written for: the sandbox's sync form still reaches a stat.
    const real = new SyncFsReach(ROOT, new Set(Object.keys(READ_ONCE)))
    expect(real.reaches('src/lib/sqlite.ts', 'sqliteHasOpen')).toEqual(['fileIdOf', 'fs.statSync'])
    expect(real.reaches('src/web/routes/file-content.ts', 'assertPathAllowed')).not.toBeNull()
    // A read-once helper still reaches a sync call (else its entry goes).
    for (const key of Object.keys(READ_ONCE)) {
      const [file, name] = key.split('#')
      expect(new SyncFsReach(ROOT).reaches(file!, name!), key).not.toBeNull()
    }
  })

  it('each route module holds at most its count, and a count above what it holds is lowered', () => {
    const scan = new SyncFsReach(ROOT, new Set(Object.keys(READ_ONCE)))
    const problems: string[] = []
    for (const f of routeModules()) {
      const hits = scan.inAsyncLoops(f)
      const allowed = REQUEST_BASELINE[f] ?? 0
      if (hits.length > allowed) problems.push(`${f}: ${hits.length} > ${allowed} (${hits.join(', ')}): a loop of a request's handler reaches a sync fs call through its helpers, once per item: take the helper's disk work on fs/promises`)
      if (hits.length < allowed) problems.push(`${f}: ${hits.length} < ${allowed}: lower its count (the ratchet only tightens)`)
    }
    const members = new Set(routeModules())
    for (const f of Object.keys(REQUEST_BASELINE)) if (!members.has(f)) problems.push(`${f}: listed but gone: remove its entry`)
    expect(problems, problems.join('\n')).toEqual([])
  })
})
