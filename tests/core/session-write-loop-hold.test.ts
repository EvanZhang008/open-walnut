/**
 * A session write never holds the server's loop for its disk. With a slow disk under the store's WAL
 * (the walslow preload: each write to sessions.sqlite-wal sleeps WALSLOW_MS), each session write is
 * driven once in a child process that runs the store as a server does (tests/helpers/
 * session-write-loop-hold-proc.ts): every labelled write section (each label of transactionWhenFree,
 * runLockedSessionRowJob and session-db's whenFree in src/), and every write of the store outside
 * them (the hand-over and turn-end marks, a host replica's copy writes, the store's open).
 *
 * A write off the loop holds it at most LOOP_MAX_MS, and the loop's own thread wrote none of the WAL.
 * A write still on the loop is in STILL_ON_LOOP with the stage of the session writer's rollout that
 * moves it off (stage 2: the tracker's sections; 3: the handed rows, held lines and marks; 5: a host
 * replica's writes; 6: the store's open): the list only shrinks,
 * and a write listed there that no longer writes the WAL on the loop fails until its entry goes.
 *
 * Why: on a slow disk one session write holds the server's loop for the whole of its COMMIT (the WAL
 * is written on the loop thread; synchronous=NORMAL, so no fsync, only the writes). The shim gives the
 * test that disk: a write that commits on the loop holds it for every WAL write of its commit.
 *
 * Linux only: LD_PRELOAD of a shim the system C compiler builds (tests/helpers/walslow.ts).
 */
import { describe, it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildWalslow, walslowEnv } from '../helpers/walslow.js'

const ROOT = path.resolve(__dirname, '../..')
const CHILD = path.join(ROOT, 'tests/helpers/session-write-loop-hold-proc.ts')

/** Each WAL write's sleep: one is over the loop's bound by itself, so a commit on the loop always shows. */
const WALSLOW_MS = 60
/** The longest turn a write off the loop may give the loop, with the disk slow. */
const LOOP_MAX_MS = 50

/**
 * The writes that still commit on the loop, by drive name (the child's), with the stage of the plan
 * that moves each off it. Only shrinks.
 */
const STILL_ON_LOOP: Record<string, string> = {
  'create a session': 'stage 2',
  'a status write': 'stage 2',
  'a status batch': 'stage 2',
  'a conditional write': 'stage 2',
  'an import': 'stage 2',
  'an ACP prompt accepted': 'stage 2',
  'a rename': 'stage 2',
  'an ACP id staged': 'stage 2',
  'an ACP id rolled back': 'stage 2',
  'sessions re-pointed to a merged task': 'stage 2',
  'a task completed': 'stage 2',
  'sessions deleted': 'stage 2',
  'inherited pids scrubbed': 'stage 2',
  'a host channel batch': 'stage 2',
  'the served release noted': 'stage 2',
  'orphan prompt rows swept': 'stage 2',
  'a strip batch': 'stage 2',
  'the strip marker': 'stage 2',
  'a start handed to a host': 'stage 3',
  'handed lines pruned': 'stage 3',
  'rows held on a host': 'stage 3',
  'a held row gone': 'stage 3',
  'handover-marks.write (autocommit)': 'stage 3',
  'handover-marks.clear (autocommit)': 'stage 3',
  'turn-ends.clear (autocommit)': 'stage 3',
  'the leader\'s rows copied': 'stage 5',
  'replica: its own row written': 'stage 5',
  'replica: a starting row claimed (copy writer)': 'stage 5',
  'the store\'s open': 'stage 6',
}

interface Drive { name: string; label: string | null; hit: boolean; loopMs: number; mainWalWrites: number; commitMs: number; wallMs: number; error?: string }

/** Every write section's label in src/: the literal first argument of each call that opens one. */
function sectionLabels(): string[] {
  const labels = new Set<string>()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name)) {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(/\b(?:transactionWhenFree|runLockedSessionRowJob|whenFree)\(\s*'([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+)'/g)) labels.add(m[1]!)
      }
    }
  }
  walk(path.join(ROOT, 'src'))
  return [...labels].sort()
}

function runChild(env: NodeJS.ProcessEnv): Promise<{ stdout: string; stderr: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CHILD], { cwd: ROOT, env, timeout: 240_000, maxBuffer: 16 * 1024 * 1024 }, (error, out, err) => {
      resolve({ stdout: String(out), stderr: String(err), code: error ? (typeof error.code === 'number' ? error.code : null) : 0 })
    })
    child.stdin?.end()
  })
}

describe('a session write on a slow disk', () => {
  it.skipIf(process.platform !== 'linux' || !process.versions.bun)('holds the server\'s loop for none of its WAL writes', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'session-write-hold-'))
    try {
      const walnutHome = path.join(root, 'walnut-home')
      fs.mkdirSync(walnutHome, { recursive: true })
      const slow = walslowEnv(buildWalslow(root), path.join(walnutHome, 'sessions.sqlite-wal'), root, WALSLOW_MS)
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: root, WALNUT_HOME_OVERRIDE: root, OPEN_WALNUT_HOME: walnutHome, NODE_ENV: 'test', ...slow.env }
      for (const k of ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_HOST_SERVER', 'WALNUT_HOST_KEY', 'XDG_DATA_HOME']) delete env[k]
      const { stdout, stderr, code } = await runChild(env)
      expect(code, stderr.slice(-3000)).toBe(0)
      const { drives } = JSON.parse(stdout.trim().split('\n').pop()!) as { drives: Drive[] }
      console.info(['each write with the WAL slow:', ...drives.map((d) => `${d.name} [${d.label ?? 'no section'}]: loop ${d.loopMs} ms, ${d.mainWalWrites} WAL writes on the loop, COMMIT ${d.commitMs} ms on the loop, ${d.wallMs} ms wall`)].join('\n'))

      // Each drive ran and reached what it names; every section label in src/ has a drive.
      expect(drives.filter((d) => d.error).map((d) => `${d.name}: ${d.error}`)).toEqual([])
      expect(drives.filter((d) => !d.hit).map((d) => `${d.name} [${d.label ?? 'no section'}]: the ledger saw none of its calls`)).toEqual([])
      const driven = new Set(drives.map((d) => d.label).filter((l): l is string => l !== null))
      expect(sectionLabels().filter((l) => !driven.has(l)).map((l) => `${l}: a write section with no drive in ${path.relative(ROOT, CHILD)}`)).toEqual([])
      expect(Object.keys(STILL_ON_LOOP).filter((n) => !drives.some((d) => d.name === n)).map((n) => `STILL_ON_LOOP names ${n}, which no drive is`)).toEqual([])

      // Off the loop: no WAL write of its own, and the loop turned within the bound.
      const held = drives.filter((d) => !(d.name in STILL_ON_LOOP) && (d.mainWalWrites > 0 || d.loopMs > LOOP_MAX_MS))
      expect(held.map((d) => `${d.name} [${d.label ?? 'no section'}]: held the loop ${d.loopMs} ms, ${d.mainWalWrites} WAL writes on its thread (COMMIT ${d.commitMs} ms)`)).toEqual([])
      // Still listed: it still writes the WAL on the loop, or its entry goes.
      const moved = drives.filter((d) => d.name in STILL_ON_LOOP && d.mainWalWrites === 0)
      expect(moved.map((d) => `${d.name}: no WAL write on the loop any more (loop ${d.loopMs} ms): remove it from STILL_ON_LOOP`)).toEqual([])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }, 300_000)
})
