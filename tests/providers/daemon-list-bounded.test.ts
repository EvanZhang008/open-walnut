/**
 * The runtime's `list` (daemon-session-state.ts cmdList) reads its streams dir with no synchronous
 * fs call and a bounded number of loop turns, however many sessions the dir keeps, and answers as
 * the synchronous walk it replaced did.
 *
 * 2026-12-13, clouddev: 25 s after a host server's start, readFileSync was 0.63 of a 1,890 ms hold
 * of its loop. The boot's own-session attach (host-judged-lines.ts startOwnAttach) asks `list` once
 * a pass, and `list` read each of the 1,902 .pgid files among the dir's 8,927 entries, then
 * statSync'ed its stream, one after another on the loop. A .pgid file stays with its stream family
 * until the 90-day retention takes it, so the count grows with use. This builds a dir of that shape
 * and counts, through tests/helpers/fs-turns.ts, the loop turns `list` waits (every async fs call
 * held to the next release) and its sync fs calls.
 *
 * MACHINE SAFETY: the dir is a temp dir this file makes and removes. The pids in its .pgid files are
 * past any pid_max (kill(pid, 0) answers ESRCH), but for one, this process's own pid.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonSessionState, LIST_READ_WINDOW } from '../../src/providers/daemon-session-state.js'
import { inTurns } from '../helpers/fs-turns.js'

/** clouddev's streams dir, 2026-12-13. */
const ENTRIES = 8_927
const PGIDS = 1_902
const NO_PID = 2_000_000_000

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-daemon-list-')))
const sid = (i: number) => `5e000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
const LIVE = sid(7)
const MEMORY_ONLY = '6f000000-0000-4000-8000-000000000001'

beforeAll(() => {
  let made = 0
  for (let i = 0; i < PGIDS; i++) {
    fs.writeFileSync(path.join(dir, `${sid(i)}.pgid`), String(sid(i) === LIVE ? process.pid : NO_PID + i))
    // Most streams have their .jsonl; a few do not (a stat that fails answers mtime null, size 0).
    if (i % 50 !== 3) fs.writeFileSync(path.join(dir, `${sid(i)}.jsonl`), 'x'.repeat(i % 97))
    made += i % 50 !== 3 ? 2 : 1
  }
  // One .pgid that is not a number, as a torn write leaves it.
  fs.writeFileSync(path.join(dir, `${sid(PGIDS)}.pgid`), 'not a pid')
  made++
  const kinds = ['.jsonl.err', '.jsonl.lines', '.jsonl.fold', '.jsonl.compact']
  for (let i = 0; made < ENTRIES; i++, made++) fs.writeFileSync(path.join(dir, `${sid(i % PGIDS)}${kinds[Math.floor(i / PGIDS) % kinds.length]}${i >= PGIDS * kinds.length ? `.${i}` : ''}`), '')
  expect(fs.readdirSync(dir)).toHaveLength(ENTRIES)
}, 120_000)
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }) })

type Row = { sid: string; pid: number | null; alive: boolean; mtime: string | null; size: number }

/** The synchronous walk `list` was before (the answer it must keep). */
function serialList(sessions: Map<string, { state: string; pid: number | null }>): Row[] {
  const result: Row[] = []
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.pgid')) continue
    const s = f.replace('.pgid', '')
    try {
      const pid = parseInt(fs.readFileSync(path.join(dir, f), 'utf-8').trim(), 10)
      let alive = false
      try { process.kill(pid, 0); alive = true } catch {}
      let mtime: string | null = null, size = 0
      try { const st = fs.statSync(path.join(dir, s + '.jsonl')); mtime = st.mtime.toISOString(); size = st.size } catch {}
      result.push({ sid: s, pid, alive, mtime, size })
    } catch {}
  }
  for (const [s, session] of sessions) {
    if (result.find((r) => r.sid === s)) continue
    let alive = session.state === 'running' && session.pid !== null
    if (alive && session.pid) { try { process.kill(session.pid, 0) } catch { alive = false } }
    result.push({ sid: s, pid: session.pid, alive, mtime: null, size: 0 })
  }
  return result
}

function list(sessions: Map<string, { state: string; pid: number | null }>): Promise<Row[]> {
  return new Promise((resolve, reject) => {
    const state = createDaemonSessionState({
      STREAMS_DIR: dir, sessions, followerReads: { ownerOf: () => undefined, ownRows: (_home: string | null, rows: unknown[]) => rows },
      demoQuiesce: { fenced: false }, followerHomeOf: () => null, isProcessGroupAlive: () => false, logMsg: () => {},
      sendOk: (_ws: unknown, _id: number | null, data: { sessions: Row[] }) => resolve(data.sessions),
      sendError: (_ws: unknown, _id: number | null, error: string) => reject(new Error(error)),
    } as never)
    void state.cmdList({ data: {} } as never, 1)
  })
}

describe('the runtime\'s list, over a streams dir of a busy host\'s size', () => {
  it('no sync fs call, a bounded number of loop turns, and the same answer as the synchronous walk', async () => {
    const sessions = new Map<string, { state: string; pid: number | null }>([
      [LIVE, { state: 'running', pid: process.pid }],
      [MEMORY_ONLY, { state: 'running', pid: process.pid }],
    ])
    const expected = serialList(sessions)
    const run = await inTurns(() => list(sessions))
    expect(run.value).toEqual(expected)
    // The answer is the dir's: every .pgid, the live one alive, the one in memory only at the end.
    expect(run.value).toHaveLength(PGIDS + 2)
    expect(run.value.filter((r) => r.alive).map((r) => r.sid).sort()).toEqual([LIVE, MEMORY_ONLY].sort())
    expect(run.value.at(-1)?.sid).toBe(MEMORY_ONLY)
    expect(run.syncCalls, 'sync fs calls in one list').toBe(0)
    // Self-check: every .pgid was read through the helper's spies (a read it cannot see would pass on the listing alone).
    expect(run.calls.readFile).toBe(PGIDS + 1)
    // A pass of reads LIST_READ_WINDOW at once, two awaited calls each (the pid, the stream's stat),
    // and the listing: about 2 x 1,903 / 64 = 60 turns. The serial walk waited 3,805 calls.
    expect(run.turns, `loop turns of one list (${JSON.stringify(run.calls)})`).toBeLessThanOrEqual(2 * Math.ceil((PGIDS + 1) / LIST_READ_WINDOW) + 4)
    expect(run.widest).toBeLessThanOrEqual(LIST_READ_WINDOW)
  }, 120_000)
})
