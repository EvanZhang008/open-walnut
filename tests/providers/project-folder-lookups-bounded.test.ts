/**
 * The class guard of the lookups that look for one session's transcript in every project folder:
 * each waits on the loop a bounded number of times, however many folders there are.
 *
 * The class: one awaited fs call per project folder, in series. 2026-12-13: on a host whose
 * server had just restarted (its loop busy, about 8 ms a turn), fs.find over 1,910 folders took
 * 15 s, the history first screen's lookup passed its own 5 s deadline, and the server's own
 * findLocalJsonlPath waited two turns a folder. Every lookup of the class is run here on the same
 * 2,000-folder fixture through tests/helpers/fs-turns.ts, which counts loop turns (every async fs
 * call held to the next release) and sync fs calls (which hold the loop instead). Each must find
 * the transcript in the folder that sorts last, and answer "not there", in at most 80 turns
 * (a pass over 2,000 folders 64 at a time is about 32, two passes about 65; a serial loop takes
 * one or two per folder: 2,000 to 4,000) and with at most a few sync calls. Self-check: on the
 * "not there" run the helper must have seen at least one fs call per folder, so a lookup whose
 * per-folder calls it cannot see (a named import, a callback API) fails instead of passing on
 * its one listing. The source ratchet (project-folder-lookups-ratchet.test.ts) makes a new
 * lookup of the class join this table.
 *
 * MACHINE SAFETY: every tree is under a temp dir this file makes and removes.
 */
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonFsRead } from '../../src/providers/daemon-fs-read.js'
import { FIND_WINDOW, firstInOrder } from '../../src/providers/fs-find-core.js'
import { locateTranscriptReadOnly } from '../../src/providers/history-ready-core.js'
import { resolveJsonlPathHostLocal } from '../../src/providers/session-changes-core.js'
import { findLocalJsonlPath } from '../../src/core/session-file-reader.js'
import { scanSessionCost, resetSessionCostCachesForTests } from '../../src/providers/session-cost-core.js'
import { findCronTranscript } from '../../src/providers/daemon-cron-host.js'
import { createStreamFold } from '../../src/providers/stream-fold-core.js'
import { findIn } from '../../src/core/transfer/engine-records.js'
import { scanCostState } from '../../src/providers/usage-scan-core.js'
import { archivedDirsOf } from '../../src/providers/transcript-archive.js'
import { MANIFEST_SUFFIX } from '../../src/providers/transcript-archive-names.js'
import { inTurns } from '../helpers/fs-turns.js'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-folder-lookups-')))
const home = path.join(tmp, 'home')
const claudeHome = path.join(home, '.claude')
const projects = path.join(claudeHome, 'projects')
const SID = '5d61a450-0000-4000-8000-00000000c0de'
const SID_LAST = '9f000000-0000-4000-8000-0000000000ff'
const NOWHERE = '6e000000-0000-4000-8000-000000000000'
const LONG_CWD = '/work/' + 'deep-folder/'.repeat(20) + 'repo'
const PREFIX = LONG_CWD.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200) + '-'
const hashedFile = path.join(projects, PREFIX + 'k3x9q2', `${SID}.jsonl`)
const lastFile = path.join(projects, '-zzz-last', `${SID_LAST}.jsonl`)
const savedConfigDir = process.env.CLAUDE_CONFIG_DIR

beforeAll(() => {
  for (let i = 0; i < 2000; i++) {
    const dir = path.join(projects, `-work-project-${String(i).padStart(4, '0')}`)
    fs.mkdirSync(dir, { recursive: true })
  }
  for (const f of [hashedFile, lastFile]) {
    fs.mkdirSync(path.dirname(f), { recursive: true })
    fs.writeFileSync(f, '{"type":"user","message":{"role":"user","content":"hi"}}\n')
  }
  // The last folder also keeps an archive's manifest of its session, for the start's lookup.
  fs.writeFileSync(path.join(path.dirname(lastFile), SID_LAST + MANIFEST_SUFFIX), '{}')
  // The server's own lookup reads the local CLI's config dir.
  process.env.CLAUDE_CONFIG_DIR = claudeHome
}, 120_000)
afterAll(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir
  fs.rmSync(tmp, { recursive: true, force: true })
})
afterEach(() => { vi.restoreAllMocks(); resetSessionCostCachesForTests() })

const fsFind = async (sid: string, cwd?: string): Promise<string | null> => {
  const find = createDaemonFsRead({ HOME_DIR: home, CLAUDE_CONFIG_HOME: claudeHome, CLAUDE_PROJECTS_DIRS: [projects], childUse: {} as never }).answers['fs.find'] as unknown as
    (c: Record<string, unknown>) => Promise<{ ok: boolean; data?: { files?: string[] } }>
  const prefix = cwd ? cwd.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 200) + '-' : undefined
  const a = await find({ path: '~/.claude/projects', name: `${sid}.jsonl`, maxDepth: 1, ...(prefix ? { dirPrefix: prefix } : {}) })
  return a.data?.files?.[0] ?? null
}
// Only its transcript lookup is used here: the fold's own steps are stand-ins.
const streamFold = createStreamFold({
  fs, path, foldLine: (s: never) => s, initialFoldState: (v: number) => ({ v }) as never, emptyTaskState: () => ({}),
  applyTaskEvent: () => undefined, checkpoint: { load: () => null, write: () => false, restampTaskState: (t: never) => t },
  maxLineBytes: 1024, now: Date.now, firstInOrder,
} as never)

/** Each lookup of the class, answering the transcript's path or null. `long`: it narrows by a long cwd. */
/** `own`: the turns with a long cwd (its own folder first): its direct checks, the listing, that folder. */
const LOOKUPS: Array<{ name: string; long: boolean; own?: number; find: (sid: string, cwd?: string) => Promise<string | null> }> = [
  // The roots' realpath, the root, the folder.
  { name: 'fs.find (daemon-fs-read.ts)', long: true, own: 3, find: fsFind },
  {
    // The listing, the folder.
    name: 'history first screen (history-ready-core.ts locateTranscriptReadOnly)', long: true, own: 2,
    find: async (sid, cwd) => {
      const r = await locateTranscriptReadOnly(sid, cwd, claudeHome)
      if (!r || !('path' in r)) return null
      expect(r).toMatchObject({ archived: false })
      return r.path
    },
  },
  // The listing, the folder.
  { name: 'changes panel (session-changes-core.ts resolveJsonlPathHostLocal)', long: true, own: 2, find: (sid, cwd) => resolveJsonlPathHostLocal(sid, cwd, claudeHome) },
  // Its own path and its archive's manifest there (the cut name, a miss), the listing, the folder.
  { name: 'server (session-file-reader.ts findLocalJsonlPath)', long: true, own: 4, find: (sid, cwd) => findLocalJsonlPath(sid, cwd) },
  {
    name: 'session cost (session-cost-core.ts claudeFiles)', long: false,
    // It answers no path: found, with the one transcript file, stands for the last folder's.
    find: async (sid) => { const r = await scanSessionCost({ engine: 'claude', sessionId: sid, projectsDir: projects }); return r.found !== false && r.files === 1 ? lastFile : null },
  },
  {
    name: 'cron restore (daemon-cron-host.ts findCronTranscript)', long: false,
    find: (sid) => findCronTranscript(sid, '/nowhere/x', claudeHome, new AbortController().signal).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw e
    }),
  },
  { name: 'stream rotation (stream-fold-core.ts transcriptPathOf)', long: false, find: (sid) => streamFold.transcriptPathOf([projects], sid) },
  {
    name: 'cost state on a resume (usage-scan-core.ts scanCostState)', long: false,
    // It answers a cost state (none in this transcript): the bytes it read stand for the file.
    find: async (sid) => { const stats = { bytesRead: 0 }; await scanCostState({ projectsDir: projects, sessionId: sid, stats }); return stats.bytesRead > 0 ? lastFile : null },
  },
  {
    name: 'archive check at every start (transcript-archive.ts archivedDirsOf)', long: false,
    // It answers the folders keeping an archive of the session: the last one's stands for its file.
    find: async (sid) => { const dirs = await archivedDirsOf([projects], sid); return dirs.length ? path.join(dirs[0]!, `${sid}.jsonl`) : null },
  },
]
const FOLDERS = 2002

describe('every lookup of one transcript over 2,000 project folders waits a bounded number of turns', () => {
  for (const l of LOOKUPS) {
    it(l.name, async () => {
      const last = await inTurns(() => l.find(SID_LAST))
      expect(last.value).toBe(lastFile)
      // Self-check: the helper saw this lookup's fs calls (a lookup it cannot see counts 0).
      expect(last.turns).toBeLessThanOrEqual(80)
      expect(last.widest).toBeLessThanOrEqual(FIND_WINDOW)
      expect(last.syncCalls).toBeLessThanOrEqual(5)
      const none = await inTurns(() => l.find(NOWHERE))
      expect(none.value).toBeNull()
      // Self-check: every folder was looked at through calls the helper sees.
      expect(Object.values(none.calls).reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(FOLDERS)
      expect(none.turns).toBeLessThanOrEqual(80)
      expect(none.widest).toBeLessThanOrEqual(FIND_WINDOW)
      expect(none.syncCalls).toBeLessThanOrEqual(5)
      if (l.long) {
        const own = await inTurns(() => l.find(SID, LONG_CWD))
        expect(own.value).toBe(hashedFile)
        expect(own.turns).toBeLessThanOrEqual(l.own!)
        expect(own.syncCalls).toBeLessThanOrEqual(5)
      }
    }, 60_000)
  }

  it('a standby copy\'s folders (engine-records.ts findIn): its checks to the host, 16 at once, never one by one', async () => {
    const folders = Array.from({ length: 2000 }, (_, i) => ({ name: `-work-${i}`, type: 'directory' }))
    let waiting: Array<() => void> = []
    let calls = 0
    const io = {
      list: async () => folders,
      exists: (_h: string, p: string) => new Promise<boolean>((resolve) => { calls++; waiting.push(() => resolve(p.includes('-work-1999/') || p.includes('-work-7/'))) }),
    }
    let done = false
    const run = findIn(io as never, 'standby', '/copy', SID).finally(() => { done = true })
    let turns = 0, widest = 0
    while (!done) {
      await new Promise((r) => setImmediate(r))
      if (waiting.length === 0) continue
      const batch = waiting; waiting = []
      widest = Math.max(widest, batch.length); turns++
      for (const f of batch) f()
    }
    // Two copies: `many`, as the serial loop said; every folder checked.
    expect(await run).toEqual({ kind: 'many' })
    expect(calls).toBe(2000)
    expect(widest).toBe(16)
    expect(turns).toBeLessThanOrEqual(2000 / 16 + 5)
  })
})

describe('the server\'s own lookup (findLocalJsonlPath) puts a long cwd\'s own folder first', () => {
  const sid = 'aa000000-0000-4000-8000-0000000000b2'
  const put = (f: string) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, '{"type":"user"}\n') }
  it('two copies: the first in sorted order; with a long cwd, its own folder\'s copy, though another sorts first', async () => {
    // Sorted before the long cwd's folder (-work-deep...), and before -work-project-1500.
    const a = path.join(projects, '-work-a-first', `${sid}.jsonl`)
    const b = path.join(projects, '-work-project-1500', `${sid}.jsonl`)
    put(b); put(a)
    try {
      expect(await findLocalJsonlPath(sid)).toBe(a)
      const own = path.join(projects, PREFIX + 'k3x9q2', `${sid}.jsonl`)
      put(own)
      expect(await findLocalJsonlPath(sid, LONG_CWD)).toBe(own)
      expect(await findLocalJsonlPath(sid)).toBe(a)
      fs.rmSync(own)
    } finally { fs.rmSync(path.dirname(a), { recursive: true, force: true }); fs.rmSync(b, { force: true }) }
  })
})
