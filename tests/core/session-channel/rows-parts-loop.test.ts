/**
 * A host's rows send holds neither end's loop longer than the loop budget, on the rows of a busy dev
 * host with their spawn prompts (872 own rows of about 20 KB, 38.2 MB as one frame).
 *
 * 2026-12-15 (restart/c17-frame.log): the one rows frame took 406 to 444 ms of the host's loop in one
 * call (its JSON.stringify, then ws.send masking every byte in JS), and 115 to 126 ms of the far
 * side's to parse, twice on a host-dialed link (host-door.ts and leader-side.ts each parsed it); its
 * apply was one transaction of every row. In parts (channel.ts rows-part, rows-end) each end works a
 * part at a time, a turn between parts.
 *
 *   - the host's end: a HostChannel sends to a leader in another process over a real ws link it
 *     dialed (it masks), the rows given (their read is host-own-rows-loop.test.ts's);
 *   - the leader's end: the real leader side (leader-side.ts) takes a host-dialed socket of the real
 *     door (host-door.ts linkDoorSocket) and applies to the real store (applyHostChannelBatch), the
 *     host in another process; another process holds the store's write lock for 200 ms after the
 *     third part, so the parts that come meanwhile wait and then apply after it. Three times on a
 *     store that already holds the rows (every wake of the leader); once more with each row also
 *     whole in the host's log (the emitter's start, a `resync` record) written during the send, so
 *     the leader reads them back and applies them as facts after the end, the probe on until the
 *     leader's position reaches the log's head; then once on a store that holds none of them
 *     (measured only, below).
 *
 * A turn the code under test ran in is one in which a step the guard names (the host's reads of its
 * rows and their JSON, its sends and frames in, the emitter's appends, the log's writes and
 * compactions, the leader's frames and applies) started or was under way: each step says so itself
 * as it starts (probeTurns mark, note, begin and end), never a profile. A turn with no step measures
 * the runtime and this host (at a load of 200 its time moves run to run), so it is judged by its
 * work, not its time. Each case is judged four ways, every one a hard assertion (judge()):
 *   1. the work each step does at once, whatever the load (workBounds): a rows part, a facts frame, a
 *      write of the log, a batch the leader applies, each at most its size by construction, and a
 *      turn of the loop between the steps the code yields between. The same on every run.
 *   2. time, by the median: each judged scenario runs a fixed three times, and the median of the
 *      three runs' longest turns with a step, in the thread's CPU (tests/helpers/thread-cpu.ts), is
 *      at most the loop budget (src/core/sqlite-loop-budget.ts, 25 ms).
 *   3. time, a hard top: no turn with a step of any judged run past CALL_CPU_FLOOR_MS (50 ms), the
 *      least CPU cap of one call the loop tests hold (tests/helpers/loop-sqlite-verdict.ts capOf).
 *   4. work, in a turn with no step: none of the code's work the probes see (probeTurns work: a
 *      SQLite statement on the loop, a write of the log, a frame sent, a batch applied) ran in a turn
 *      with no step. Work of the code that is meant there is named as a step, never let pass.
 * A turn with no step is reported, not judged by time: each run's count of them, the longest with its
 * wall time and the kernel's schedstat for it (on a CPU, waiting to run, slices), and each one past
 * 25 ms. (2026-12-16, restart/r3/final2.log: the warm case's 52.6 ms turn with no step, 46.1 ms of
 * its 100.2 waiting to run, sliced 99 times at a load of 206, made verdict 2 red when it counted all.)
 * Not one run's single turn against 25 ms: at a load of 100 to 190 on this host, one turn's CPU came
 * to 35.3 ms with none of the send's steps in it and the heap unchanged (2026-12-16,
 * restart/c129-alt-1.log), and the same work read the same bytes in 44 ms once and 14 to 19 the
 * other five times on another guard. Each report says how many turns were past 25 ms of how many.
 * Turns with no step: 47.8 ms of thread CPU in 75.7 ms wall, the kernel counting 47.9 on a CPU, no
 * JS frame in a 100 us profile and the heap unchanged; and 64.4 ms once (2026-12-16,
 * restart/c154-diag-summary.txt, c148-final.log): what the runtime does, not this code's work.
 *
 * The leader runs its WAL checkpoints off the loop, as the server does (sqlite-wal-checkpoint.ts).
 * Linux only, as the other real-size guards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { PerformanceObserver } from 'node:perf_hooks'
import path from 'node:path'
import readline from 'node:readline'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-rows-parts-loop', { CLOUD_MODE: false }))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { LOOP_SQLITE_BUDGET_MS as PRODUCT_BUDGET_MS } from '../../../src/core/sqlite-loop-budget.js'
import { CJK_WORDS, fillHostReplicaSessions, HOST_JUDGED_ROWS, REPLICA_HOST, rng, size, text } from '../../helpers/real-size-home.js'
import { threadCpuIsPrecise, threadCpuMs } from '../../helpers/thread-cpu.js'
import { CALL_CPU_FLOOR_MS as SHARED_TOP_MS } from '../../helpers/loop-sqlite-verdict.js'
import { turnDiag, type TurnDiag } from '../../helpers/turn-diag.js'
import type { SessionRecord } from '../../../src/core/types.js'

/**
 * The sizes and times this guard was measured at, written here, not read from the product: a size
 * raised in the product would raise its bound with it (a 4 MB part within "its" bound). Each is held
 * equal to the product's own (each case's first assertion, and the last describe's for the two
 * times), so a change of one fails here: another size is a new measurement, made here on purpose.
 */
const MEASURED = {
  ROWS_PART_BYTES: 512 * 1024, ROWS_PART_ROWS: 64,
  REPLAY_BATCH: 256, REPLAY_FRAME_BYTES: 512 * 1024, FACT_WRITE_BYTES: 1024 * 1024,
  FACTS_APPLY_MAX_RECS: 1024, FACTS_APPLY_ROW_BYTES: 256 * 1024,
  LOOP_SQLITE_BUDGET_MS: 25, CALL_CPU_FLOOR_MS: 50,
} as const
const { LOOP_SQLITE_BUDGET_MS, CALL_CPU_FLOOR_MS } = MEASURED
/** A product constant and the value this guard was measured at, as one object each, for a pin's message. */
const pinOf = <K extends keyof typeof MEASURED>(product: Record<K, number>): [Record<K, number>, Record<K, number>] =>
  [product, Object.fromEntries(Object.keys(product).map((k) => [k, MEASURED[k as K]])) as Record<K, number>]

const ENV = ['WALNUT_ROLE', 'WALNUT_HOST_KEY'] as const
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
const PROMPT_CHARS = 20_000
/**
 * Three rows in ten have a prompt a third of whose words are Chinese (made up, real-size-home.ts
 * CJK_WORDS), as a user who writes Chinese has: an estimate, not counted on a real home. Such a
 * row's JSON is 16-bit text to encode, where all English made each part's send 0.3 to 0.5 ms
 * lighter than one with Chinese (2026-12-16, restart/c100-encode.log).
 */
const CJK_ROWS = 0.3
const CJK_WORD_SHARE = 1 / 3
/**
 * A row's spawn prompt, as before (the busy dev host's sizes, from `r`), and in CJK_ROWS of the rows
 * a third of its words Chinese, cut to the same UTF-8 bytes: the rows' sizes and every draw of `r`
 * stay what they were, so only the text's kind changes. `rc` draws the Chinese.
 */
function promptOf(r: () => number, rc: () => number): string {
  const t = text(r, size(r, PROMPT_CHARS))
  if (rc() >= CJK_ROWS) return t
  let mixed = t.split(' ').map((w) => (rc() < CJK_WORD_SHARE ? CJK_WORDS[Math.floor(rc() * CJK_WORDS.length)]! : w)).join(' ')
  while (Buffer.byteLength(mixed) > t.length) mixed = mixed.slice(0, Math.floor((mixed.length * t.length) / Buffer.byteLength(mixed)))
  return mixed
}
const WALNUT = 'w1'
const FAR_SIDE = path.resolve(__dirname, '../../helpers/rows-parts-far-side.ts')

let own: SessionRecord[] = []
let rowsFile = ''
/** The largest own row's JSON, in UTF-8 bytes: a part holds at least one row, never cut. */
let largestRow = 0

const mb = (n: number): string => (n / (1024 * 1024)).toFixed(1)
/**
 * The JS heap's size now: JSC's own count (bun:jsc heapSize), which a collection lowers at once;
 * process.memoryUsage().heapUsed did not move inside a turn on bun 1.4.4 (2026-12-15, c50-loop32.log).
 */
const heapNow: () => number = (() => {
  try {
    const jsc = createRequire(import.meta.url)('bun:jsc') as { heapSize(): number }
    return () => jsc.heapSize()
  } catch { return () => process.memoryUsage().heapUsed }
})()

/**
 * The longest turn of this thread's loop, in its CPU, from now until `stop()`, and what ran in each
 * turn past the budget: the events `note` was told in it, with the CPU of the turn outside the
 * events whose CPU it was told (`other`), the heap before and after it (a heap that shrank inside
 * the turn: a collection ran in it), the collections perf_hooks reported in it, and `state()`
 * (whether the other process held the write lock then). A red then names its turn.
 *
 * bun 1.4.4 took a `gc` observer and reported no entry, also while the heap fell 10 MB
 * (2026-12-16, restart/c91-from.log): a heap that shrank is then the only sign of a collection.
 *
 * The heap is read between turns, outside every turn's count: a window closes at the tick's first
 * clock read and the next opens after the tick's own work. heapSize() walks the heap, 0.5 ms a call
 * at 118 MB and 2.4 at 396 (restart/c105-heapsize.log), work the server never does: read inside the
 * windows it was 0.2 to 1.9 ms of each turn, and up to 22 percent of the samples of the host's
 * longest turns (c107-probe.log, c104-stacks-host-send.txt).
 */
/**
 * ROWS_PARTS_LOOP_DIAG=1: each probe also profiles its run and reports, after it, what filled each
 * turn past the budget (tests/helpers/turn-diag.ts). A measurement of its own, for a diagnosis only.
 */
const DIAG = !!process.env.ROWS_PARTS_LOOP_DIAG

/** The diagnosis of a run's turns past the budget, printed when ROWS_PARTS_LOOP_DIAG is set. */
async function sayDiag(label: string, m: Probed): Promise<void> {
  if (DIAG) console.info(`[turn diag] ${label}: ${await m.diag.report(LOOP_SQLITE_BUDGET_MS)}`)
}

/** This thread's [ns on a CPU, ns waiting to run, slices] (Linux /proc/thread-self/schedstat), or null. */
function schedstat(): [number, number, number] | null {
  try {
    const [a, b, c] = readFileSync('/proc/thread-self/schedstat', 'utf8').trim().split(/\s+/).map(Number)
    return [a!, b!, c!]
  } catch { return null }
}

/**
 * A probe's handle: `note` an event of a step (it marks the turn too), `mark` a step's start in this
 * turn, `begin`/`end` a step that spans turns; `work` the code's work a hook saw (verdict 4), which
 * marks nothing.
 */
interface Probe { note(event: string, ms?: number): void; mark(): void; begin(): void; end(): void; work(kind: string): void; stop(): Probed }

function probeTurns(state: () => string = () => '', beforeTick: () => void = () => {}): Probe {
  const diag = turnDiag(DIAG)
  // A turn the code under test ran in: a step started in it (mark, note), or one was under way (begin..end).
  let stepped = false
  let active = 0
  let steppedMs = 0
  const idle: IdleTurns = { count: 0, cpuMs: 0, longest: '', over: [] }
  /** The code's work the hooks saw in this turn, by kind; and each turn with no step that had some. */
  let turnWork: Record<string, number> = {}
  const unsteppedWork: string[] = []
  let sched = schedstat()
  let wallAt = performance.now()
  let lastHeap = heapNow()
  let last = threadCpuMs()!
  let turnMs = 0
  let turns = 0
  let events: string[] = []
  let notedMs: number | null = null
  let gcs: number[] = []
  const over: string[] = []
  let longest = ''
  let gcObserver: PerformanceObserver | null = null
  try {
    gcObserver = new PerformanceObserver((list) => { for (const e of list.getEntries()) gcs.push(e.duration) })
    gcObserver.observe({ entryTypes: ['gc'] })
  } catch { gcObserver = null }
  const tick = () => {
    beforeTick()
    const d = threadCpuMs()! - last
    // The window is closed: from here on, the probe's own work.
    const heap = heapNow()
    const fell = heap < lastHeap ? ` (fell ${mb(lastHeap - heap)} MB: a collection ran in it)` : ''
    const gc = gcs.length ? `, gc ${gcs.length} of ${gcs.reduce((a, b) => a + b, 0).toFixed(1)} ms` : ''
    const other = notedMs === null ? '' : ` (other ${(d - notedMs).toFixed(1)})`
    const what = `${d.toFixed(1)} ms, heap ${mb(lastHeap)} -> ${mb(heap)} MB${fell}${gc}${state()}: ${events.join(' ') || 'none of the send\'s own steps'}${other}`
    if (d > LOOP_SQLITE_BUDGET_MS) over.push(what)
    if (d > turnMs) longest = what
    diag.tick(d, `${mb(lastHeap)} -> ${mb(heap)} MB`)
    const wall = performance.now() - wallAt
    const sched1 = schedstat()
    if (stepped) steppedMs = Math.max(steppedMs, d)
    else {
      const kernel = sched && sched1 ? `${((sched1[0] - sched[0]) / 1e6).toFixed(1)} ms on a CPU, ${((sched1[1] - sched[1]) / 1e6).toFixed(1)} ms waiting to run, ${sched1[2] - sched[2]} slices` : 'no schedstat'
      const line = `${d.toFixed(1)} ms CPU in ${wall.toFixed(1)} ms wall, ${kernel}, heap ${mb(lastHeap)} -> ${mb(heap)} MB`
      idle.count++
      if (d > idle.cpuMs) { idle.cpuMs = d; idle.longest = line }
      if (d > LOOP_SQLITE_BUDGET_MS) idle.over.push(line)
      const work = Object.entries(turnWork)
      if (work.length) unsteppedWork.push(`${work.map(([k, n]) => `${k} ${n}`).join(', ')} in a turn of ${d.toFixed(1)} ms`)
    }
    turnWork = {}
    stepped = active > 0
    turnMs = Math.max(turnMs, d)
    lastHeap = heap
    events = []
    notedMs = null
    gcs = []
    turns++
    sched = schedstat()
    wallAt = performance.now()
    last = threadCpuMs()!
  }
  const probe = setInterval(tick, 1)
  return {
    note: (event, ms) => {
      stepped = true
      events.push(event)
      if (ms !== undefined) notedMs = (notedMs ?? 0) + ms
    },
    mark: () => { stepped = true },
    begin: () => { active++; stepped = true },
    end: () => { active--; stepped = true },
    work: (kind) => { turnWork[kind] = (turnWork[kind] ?? 0) + 1 },
    stop: () => { tick(); clearInterval(probe); gcObserver?.disconnect(); return { turnMs, steppedMs, idle, unsteppedWork, turns, over, longest, load: os.loadavg()[0]!, diag } },
  }
}

/** The turns with no step in them: how many, the longest (its CPU and its line), and each past LOOP_SQLITE_BUDGET_MS. */
interface IdleTurns { count: number; cpuMs: number; longest: string; over: string[] }
/**
 * `turnMs`: the longest turn of all (reported); `steppedMs`: the longest a step was in (verdicts 2
 * and 3); `unsteppedWork`: each turn with no step in which a hook saw the code's work (verdict 4).
 */
interface Probed { turnMs: number; steppedMs: number; idle: IdleTurns; unsteppedWork: string[]; turns: number; over: string[]; longest: string; load: number; diag: TurnDiag }

/** One run's line: its longest turn and what was in it, the turns past the budget of all, the load. */
function runLine(name: string, m: Probed, wallMs: number, extra = ''): string {
  const idle = `${m.idle.count} turns with no step, the longest ${m.idle.longest || 'none'}${m.idle.over.length ? `, past ${LOOP_SQLITE_BUDGET_MS} ms: ${m.idle.over.join(' | ')}` : ''}${m.unsteppedWork.length ? `, the code's work in ${m.unsteppedWork.length} of them: ${m.unsteppedWork.slice(0, 5).join(' | ')}` : ''}`
  return `${name}: ${m.turnMs.toFixed(1)} ms longest of ${m.turns} turns (${m.steppedMs.toFixed(1)} ms the longest with a step)${extra}, ${(wallMs / 1000).toFixed(2)} s whole, ${m.over.length} of ${m.turns} turns past ${LOOP_SQLITE_BUDGET_MS} ms, load ${m.load.toFixed(0)}; ${idle}${m.over.length ? ` (over: ${m.over.join(' | ')})` : ` (longest: ${m.longest})`}`
}

/** A judged run, for verdicts 2 to 4: its longest turn with a step in it, and the code's work in turns with none. */
type RunTurns = Pick<Probed, 'steppedMs' | 'unsteppedWork'>

/** Verdicts 2, 3 and 4 for one scenario's runs: each one failed, its number first ('2. ...'). */
function turnVerdicts(runs: readonly RunTurns[]): string[] {
  const all = runs.map((r) => r.steppedMs)
  const sorted = [...all].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
  const stepped = Math.max(...all)
  const work = runs.flatMap((r, i) => r.unsteppedWork.map((w) => `run ${i}: ${w}`))
  const failed: string[] = []
  if (!(median <= LOOP_SQLITE_BUDGET_MS)) failed.push(`2. the median of ${all.length} runs' longest turns with a step (${all.map((t) => t.toFixed(1)).join(', ')} ms) past ${LOOP_SQLITE_BUDGET_MS} ms`)
  if (!(stepped <= CALL_CPU_FLOOR_MS)) failed.push(`3. a turn with a step in it past ${CALL_CPU_FLOOR_MS} ms (${all.map((t) => t.toFixed(1)).join(', ')} ms the longest a run)`)
  if (work.length) failed.push(`4. the code's work in ${work.length} turns with no step (name it as a step): ${work.slice(0, 5).join(' | ')}`)
  return failed
}

/**
 * The four verdicts of a case (the header), each judged and named apart: 1, its work within bounds;
 * 2, the median of its judged runs' longest turns with a step at most the budget; 3, no turn with a
 * step past CALL_CPU_FLOOR_MS; 4, none of the code's work in a turn with no step.
 */
function judge(report: string, runs: readonly RunTurns[], problems: string[]): void {
  expect.soft(problems, `1. work past its bounds: ${report}`).toEqual([])
  judgeTurns(report, runs)
}

/** Verdicts 2 to 4 of judge() for one scenario's runs. */
function judgeTurns(report: string, runs: readonly RunTurns[]): void {
  for (const f of turnVerdicts(runs)) expect.soft(f, `${f}: ${report}`).toBe('')
}

/**
 * Whether the loop turned since `arm()`: an immediate queued then has run. A step the code yields
 * before (nextTurn, yieldTurn: immediates) finds it run; one that follows the step before in the
 * same synchronous run, or only in its microtasks, does not. By the order of the loop's phases,
 * not by time.
 */
function turnMarker(): { arm(): void; turned(): boolean } {
  let pending = false
  return { arm: () => { pending = true; setImmediate(() => { pending = false }) }, turned: () => !pending }
}

const utf8 = (s: string): number => Buffer.byteLength(s)

/**
 * A full collection, now, before a run's count and clock start: what the fixture left (a store of
 * a real user's size, hundreds of large prompts, the run before) is collected here, so a collection
 * inside a judged turn collects only what the send made in it, and counts. In run 0 the fixture's
 * garbage was collected inside judged turns instead: the live send's 27.4 ms, the heap falling
 * 119.3 MB in that turn, and the leader's 25.2, 58 MB (2026-12-16, restart/c120-alt.log).
 */
function collectBeforeRun(): void {
  (globalThis as { Bun?: { gc(force: boolean): void } }).Bun?.gc(true)
}

/**
 * The SQLite statements' CPU by kind while `observe` is on (src/lib/sqlite.ts setSqliteCallObserver);
 * `tap`, when set, is told each statement's kind as it ends (a probe's work, verdict 4).
 */
function sqlTimes(): { take(): string; observer: import('../../../src/lib/sqlite.js').SqliteCallObserver; tap: ((kind: string) => void) | null } {
  let t: Record<string, number> = {}
  const kindOf = (source: string, writes: boolean): string => {
    const sql = source.replace(/\s+/g, ' ').trim()
    if (/^COMMIT|^BEGIN/i.test(sql)) return 'commit'
    if (sql.startsWith('SELECT * FROM sessions WHERE claude_session_id IN (')) return 'snapshotRead'
    if (sql.startsWith('SELECT * FROM sessions WHERE claude_session_id = ?')) return 'rowRead'
    if (sql.includes('session_channel_cursor')) return 'cursor'
    return writes ? 'write' : 'read'
  }
  const out = {
    tap: null as ((kind: string) => void) | null,
    observer: {
      begin: () => threadCpuMs(),
      end: (source: string, token: unknown, writes: boolean) => { const k = kindOf(source, writes); t[k] = (t[k] ?? 0) + (threadCpuMs()! - (token as number)); out.tap?.(`sql ${k}`) },
    },
    take: () => { const said = Object.entries(t).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', '); t = {}; return said },
  }
  return out
}

/** A bun process of the far side; `lines` waits for a stdout line that starts with `prefix`. */
function farSide(args: string[]): { child: ChildProcess; line(prefix: string, ms?: number): Promise<string>; send(line: string): void; stop(): Promise<void> } {
  const child = spawn(process.execPath, [FAR_SIDE, ...args], { stdio: ['pipe', 'pipe', 'inherit'] })
  const seen: string[] = []
  const waiters: Array<{ prefix: string; resolve(v: string): void }> = []
  readline.createInterface({ input: child.stdout! }).on('line', (l) => {
    const w = waiters.findIndex((x) => l.startsWith(x.prefix))
    if (w >= 0) waiters.splice(w, 1)[0]!.resolve(l)
    else seen.push(l)
  })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  return {
    child,
    line: (prefix, ms = 120_000) => {
      const i = seen.findIndex((l) => l.startsWith(prefix))
      if (i >= 0) return Promise.resolve(seen.splice(i, 1)[0]!)
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`the far side did not say ${prefix}`)), ms)
        waiters.push({ prefix, resolve: (v) => { clearTimeout(timer); resolve(v) } })
      })
    },
    send: (l) => { child.stdin!.write(`${l}\n`) },
    stop: async () => { child.kill('SIGTERM'); await exited },
  }
}

beforeAll(async () => {
  if (process.platform !== 'linux') return
  // The server's own work only: the tests' check of each frame's kept JSON makes it again.
  const { _checkKeptRecordTextForTesting } = await import('../../../src/core/session-channel/channel.js')
  _checkKeptRecordTextForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_HOST_KEY = REPLICA_HOST
  _resetServerRoleForTesting()
  const { judged } = await fillHostReplicaSessions()
  const sdb = await import('../../../src/core/session-db.js')
  const { getSessionByClaudeIdSync, _dropSessionStoreCacheForTesting } = await import('../../../src/core/session-tracker.js')
  const r = rng(73)
  const rc = rng(97)
  for (let b = 0; b < judged.length; b += 100) {
    const rows = judged.slice(b, b + 100).map((sid) => getSessionByClaudeIdSync(sid)!)
    sdb._asCopyWriterForTesting((handle) => {
      for (const row of rows) sdb.putSessionRow(handle, row, { appliedAppendSystemPrompt: promptOf(r, rc) })
    })
  }
  _dropSessionStoreCacheForTesting()
  const { ownSessionRows } = await import('../../../src/core/session-channel/host-boot.js')
  own = await ownSessionRows(REPLICA_HOST)
  largestRow = Math.max(...own.map((r) => Buffer.byteLength(JSON.stringify(r))))
  // What every case judges is there: the 872 rows, their 38 MB, the largest row, the Chinese text
  // (measured at the tip: 38,098,136 bytes, the largest 566,665, about 3 rows in 10 with Chinese).
  // Fewer own rows (a change to who owns a row) would leave every list a bound walks empty.
  expect(own.length, 'the fixture: own rows').toBe(HOST_JUDGED_ROWS)
  expect(own.reduce((n, r) => n + Buffer.byteLength(JSON.stringify(r)), 0), 'the fixture: bytes of the rows\' JSON').toBeGreaterThan(36_000_000)
  expect(largestRow, 'the fixture: the largest row').toBeGreaterThan(400 * 1024)
  expect(own.filter((r) => /[\u4e00-\u9fff]/.test(JSON.stringify(r))).length, 'the fixture: rows with Chinese text').toBeGreaterThan(own.length * 0.2)
  rowsFile = path.join(os.tmpdir(), `rows-parts-loop-${process.pid}.json`)
  await fsp.writeFile(rowsFile, JSON.stringify(own))
  // From here this process is the leader: the store holds the host's rows as a leader's copy does,
  // opened again as a leader opens it (a host replica's handle reads only).
  for (const k of ENV) delete process.env[k]
  _resetServerRoleForTesting()
  sdb.closeDb()
  const { _resetSessionTrackerForTesting } = await import('../../../src/core/session-tracker.js')
  _resetSessionTrackerForTesting()
}, 900_000)

afterAll(async () => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  _resetServerRoleForTesting()
  if (rowsFile) await fsp.rm(rowsFile, { force: true }).catch(() => {})
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.skipIf(process.platform !== 'linux')('a host\'s rows send, on a busy dev host\'s rows with their prompts', () => {
  it.runIf(threadCpuIsPrecise)('the host\'s end holds its loop no longer than the budget', { timeout: 300_000, retry: 0 }, async () => {
    const { FactLog } = await import('../../../src/core/session-channel/fact-log.js')
    const channelJs = await import('../../../src/core/session-channel/channel.js')
    const { HostChannel, isChannelFrame } = channelJs
    const { WebSocket } = await import('#ws')
    const reports: string[] = []
    const turns: RunTurns[] = []
    const problems: string[] = []
    {
      const [product, measured] = pinOf({ ROWS_PART_BYTES: channelJs.ROWS_PART_BYTES, ROWS_PART_ROWS: channelJs.ROWS_PART_ROWS })
      expect(product, 'the sizes this guard was measured at: another is a new measurement').toEqual(measured)
    }
    const { ROWS_PART_BYTES, ROWS_PART_ROWS } = MEASURED
    for (let run = 0; run < 3; run++) {
      const far = farSide(['leader', '1'])
      const port = Number((await far.line('port ')).split(' ')[1])
      const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rows-parts-loop-host-'))
      const log = await FactLog.open({ dir, walnutId: WALNUT, flushMs: 1, durable: false })
      const channel = new HostChannel({ log, walnutId: WALNUT, hostId: REPLICA_HOST, ownRows: async () => own })
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: 64 * 1024 * 1024 })
      await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject) })
      collectBeforeRun()
      const wallAt = performance.now()
      // The host's own steps a turn, each with its CPU: the rows' JSON (HostChannel's rowText), each
      // send, and the frames from the far side; the turn's CPU outside them is its `other`.
      let json = { n: 0, ms: 0 }
      let noted = 0
      const noteJson = () => { if (json.n) { probe.note(`json(${json.n}) ${json.ms.toFixed(1)}`, json.ms); noted += json.ms; json = { n: 0, ms: 0 } } }
      const probe = probeTurns(() => '', noteJson)
      // For the work bounds, read after the run: each frame of rows sent, the JSON made before it
      // since the one before, and whether the loop turned between the two.
      const marker = turnMarker()
      let made: string[] = []
      const rowFrames: Array<{ text: string; madeBefore: string[]; turned: boolean }> = []
      const sent = (what: string, text: string): void => {
        probe.mark()
        probe.work('frame')
        noteJson()
        const rows = /^\{"ch":"sf","op":"rows(-part)?"/.test(text)
        if (rows) { rowFrames.push({ text, madeBefore: made, turned: rowFrames.length === 0 || marker.turned() }); made = [] }
        const at = threadCpuMs()!
        ws.send(text)
        const ms = threadCpuMs()! - at
        if (rows) marker.arm()
        probe.note(`${what} ${(text.length / 1024) | 0}K ${ms.toFixed(1)}`, ms)
        noted += ms
      }
      const stringify = JSON.stringify
      const jsonSpy = vi.spyOn(JSON, 'stringify').mockImplementation(function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
        probe.mark()
        const at = threadCpuMs()!
        const out = stringify.apply(this, args)
        json.n++
        json.ms += threadCpuMs()! - at
        if (typeof out === 'string') made.push(out)
        return out
      } as typeof JSON.stringify)
      const h = channel.attach({
        send: (f) => sent((f as { op: string }).op, JSON.stringify(f)), sendText: (t: string) => sent('part', t), buffered: () => ws.bufferedAmount, close: () => ws.close(), role: 'leader',
      } as never)
      ws.on('message', (raw) => {
        probe.mark()
        noteJson()
        const before = noted
        const at = threadCpuMs()!
        const f = JSON.parse(String(raw)) as unknown
        if (isChannelFrame(f)) h.onFrame(f)
        noteJson()
        // Less the steps noted inside it (a resume starts the send).
        const ms = threadCpuMs()! - at - (noted - before)
        probe.note(`in(${(f as { op?: string }).op}) ${ms.toFixed(1)}`, ms)
      })
      const done = await far.line('done ')
      jsonSpy.mockRestore()
      const m = probe.stop()
      const wallMs = performance.now() - wallAt
      await sayDiag(`host send run ${run}`, m)
      h.onClose()
      ws.close()
      await far.stop()
      await log.close()
      await fsp.rm(dir, { recursive: true, force: true })
      expect(Number(done.split(' ')[1])).toBe(own.length)
      // The work bounds (channel.ts sendRowsInParts): a part of more than one row holds at most
      // ROWS_PART_BYTES of rows' JSON and ROWS_PART_ROWS rows (a row is never cut: alone it may be
      // more); the loop turns before each part (nextTurn); and between two parts the rows' JSON made
      // is at most one part and the row that did not fit (the next part's first), plus the small
      // frames' JSON (the hello and the rows-end: at most 64 KB of slack).
      const most = { rows: 0, partBytes: 0, made: 0, unturned: 0 }
      let rowsSeen = 0
      for (const [k, f] of rowFrames.entries()) {
        const rs = (JSON.parse(f.text) as { rows: unknown[] }).rows
        rowsSeen += rs.length
        const rowsBytes = rs.reduce<number>((n, r) => n + utf8(JSON.stringify(r)), 0)
        most.rows = Math.max(most.rows, rs.length)
        if (rs.length > 1) most.partBytes = Math.max(most.partBytes, rowsBytes)
        most.made = Math.max(most.made, f.madeBefore.reduce((n, t) => n + utf8(t), 0))
        if (!f.turned) most.unturned++
        if (rs.length > ROWS_PART_ROWS) problems.push(`run ${run} frame ${k}: ${rs.length} rows, past ${ROWS_PART_ROWS}`)
        if (rs.length > 1 && rowsBytes > ROWS_PART_BYTES) problems.push(`run ${run} frame ${k}: ${rs.length} rows of ${rowsBytes} bytes, past ${ROWS_PART_BYTES}`)
        if (!f.turned) problems.push(`run ${run} frame ${k}: sent with no turn of the loop since the frame before`)
        const madeBytes = f.madeBefore.reduce((n, t) => n + utf8(t), 0)
        if (madeBytes > ROWS_PART_BYTES + largestRow + 64 * 1024) problems.push(`run ${run} frame ${k}: ${madeBytes} bytes of JSON made since the frame before, past ${ROWS_PART_BYTES + largestRow + 64 * 1024}`)
      }
      // What the bounds walked was there: a frame of rows not found by its text leaves them empty.
      if (rowsSeen !== own.length) problems.push(`run ${run}: the rows frames seen hold ${rowsSeen} of ${own.length} rows`)
      if (!(m.steppedMs > 0)) problems.push(`run ${run}: no turn had a step`)
      turns.push(m)
      reports.push(runLine(`run ${run}`, m, wallMs, `, work: ${rowFrames.length} frames of rows, at most ${most.rows} rows and ${most.partBytes} bytes of rows a part of more than one, at most ${most.made} bytes of JSON made between two, ${most.unturned} sent with no turn before`))
    }
    const report = `[rows send, host] ${own.length} rows: ${reports.join('; ')}${problems.length ? `; work past its bounds: ${problems.slice(0, 5).join(' | ')}` : ''}`
    console.info(report)
    judge(report, turns, problems)
  })

  it.runIf(threadCpuIsPrecise)('the host\'s end sends every own row whole once, live, to a caught-up leader, its loop no longer than the budget', { timeout: 300_000, retry: 0 }, async () => {
    // The emitter's start with a leader linked: each own row whole (a `resync` record), appended a
    // slice of the start budget at a time (host-emitter.ts wholeRows), made durable every
    // FACT_FLUSH_MS, each durable batch sent live (channel.ts live()).
    const { FactLog, FACT_FLUSH_MS } = await import('../../../src/core/session-channel/fact-log.js')
    const channelJs = await import('../../../src/core/session-channel/channel.js')
    const { HostChannel, isChannelFrame } = channelJs
    const factLogJs = await import('../../../src/core/session-channel/fact-log.js')
    const { startLoopBudget } = await import('../../../src/core/session-channel/start-budget.js')
    const { WebSocket } = await import('#ws')
    const reports: string[] = []
    const turns: RunTurns[] = []
    const problems: string[] = []
    {
      const [product, measured] = pinOf({ REPLAY_BATCH: channelJs.REPLAY_BATCH, REPLAY_FRAME_BYTES: channelJs.REPLAY_FRAME_BYTES, FACT_WRITE_BYTES: factLogJs.FACT_WRITE_BYTES })
      expect(product, 'the sizes this guard was measured at: another is a new measurement').toEqual(measured)
    }
    const { REPLAY_BATCH, REPLAY_FRAME_BYTES, FACT_WRITE_BYTES } = MEASURED
    for (let run = 0; run < 3; run++) {
      const far = farSide(['leader', '1', String(own.length)])
      const port = Number((await far.line('port ')).split(' ')[1])
      const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rows-parts-loop-live-'))
      const log = await FactLog.open({ dir, walnutId: WALNUT, flushMs: FACT_FLUSH_MS, durable: false })
      const channel = new HostChannel({ log, walnutId: WALNUT, hostId: REPLICA_HOST, ownRows: async () => [] })
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: 64 * 1024 * 1024 })
      await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject) })
      let probe: ReturnType<typeof probeTurns> | null = null
      // For the work bounds, read after the run: each facts frame, and whether it went inside the
      // live send of a durable batch (channel.ts live()); each write of the log's files, and how many
      // were under way at once.
      let inLive = false
      const factsFrames: Array<{ text: string; inLive: boolean }> = []
      const writes: Array<{ chars?: number; bytes?: number }> = []
      let inFlight = 0
      let atOnce = 0
      // How often each hook ran: one that never runs (a renamed or bound method, another write call) sees nothing.
      const ran = { lives: 0, flushes: 0, compactions: 0 }
      const open = fsp.open
      const openSpy = vi.spyOn(fsp, 'open').mockImplementation((async (...a: Parameters<typeof fsp.open>) => {
        const fh = await open(...a)
        if (!String(a[0]).startsWith(dir)) return fh
        const write = fh.write.bind(fh) as (...w: unknown[]) => Promise<unknown>
        ;(fh as { write: unknown }).write = async (...w: unknown[]) => {
          probe?.work('log write')
          writes.push(typeof w[0] === 'string' ? { chars: w[0].length } : { bytes: (w[0] as Buffer).length })
          atOnce = Math.max(atOnce, ++inFlight)
          try { return await write(...w) } finally { inFlight-- }
        }
        return fh
      }) as typeof fsp.open)
      const sent = (what: string, text: string): void => {
        probe?.mark()
        probe?.work('frame')
        if (text.startsWith('{"ch":"sf","op":"facts"')) factsFrames.push({ text, inLive })
        const at = threadCpuMs()!
        ws.send(text)
        probe?.note(`${what} ${(text.length / 1024) | 0}K ${(threadCpuMs()! - at).toFixed(1)}`)
      }
      const h = channel.attach({
        send: (f) => sent((f as { op: string }).op, JSON.stringify(f)), sendText: (t: string) => sent('part', t), buffered: () => ws.bufferedAmount, close: () => ws.close(), role: 'leader',
      } as never)
      ws.on('message', (raw) => { const f = JSON.parse(String(raw)) as unknown; if (isChannelFrame(f)) h.onFrame(f) })
      // The log's own write of a durable batch, named in a turn past budget: its first turn's CPU,
      // and while it is under way the batch's size.
      const logged = log as unknown as { buffered: Array<{ line: string }>; writeBuffered(): Promise<void> }
      const writeBuffered = logged.writeBuffered.bind(log)
      let writing = ''
      logged.writeBuffered = async () => {
        // A step under way until its last piece is written: each turn of it is one the code ran in.
        ran.flushes++
        const p = probe
        p?.begin()
        try { await writeOne() } finally { p?.end() }
      }
      const writeOne = async () => {
        const at = threadCpuMs()!
        const kb = (logged.buffered.reduce((n, b) => n + b.line.length, 0) / 1024) | 0
        writing = ` (a log write of ${kb}K under way)`
        const run = writeBuffered()
        probe?.note(`flush ${kb}K ${(threadCpuMs()! - at).toFixed(1)}`)
        try { await run } finally { writing = '' }
      }
      // Its compaction (a file past compactBytes), and the channel's live send of a durable batch.
      const compacting = log as unknown as { compactNow(): Promise<void> }
      const compactNow = compacting.compactNow.bind(log)
      compacting.compactNow = async () => {
        ran.compactions++
        const was = writing
        writing = `${was} (a compaction under way)`
        const p = probe
        p?.begin()
        try { await compactNow() } finally { writing = was; p?.end() }
      }
      const sending = channel as unknown as { live(recs: unknown[]): void }
      const live = sending.live.bind(channel)
      sending.live = (recs) => {
        ran.lives++
        probe?.mark()
        const at = threadCpuMs()!
        inLive = true
        try { live(recs) } finally { inLive = false }
        probe?.note(`live(${recs.length} records) ${(threadCpuMs()! - at).toFixed(1)}`)
      }
      await far.line('done ')
      while (!channel.leaderLive()) await new Promise((r) => setTimeout(r, 5))
      collectBeforeRun()
      const wallAt = performance.now()
      probe = probeTurns(() => writing)
      let appended = 0
      let appendMs = 0
      for (const row of own) {
        probe.mark()
        if (startLoopBudget.over()) {
          probe.note(`appends(${appended}) ${appendMs.toFixed(1)}`)
          appended = 0
          appendMs = 0
          await startLoopBudget.yieldTurn()
        }
        const at = threadCpuMs()!
        log.append(row.claudeSessionId, 'row', { resync: true, patch: row })
        appended++
        appendMs += threadCpuMs()! - at
      }
      probe.note(`appends(${appended}) ${appendMs.toFixed(1)}`)
      await far.line('recs ')
      const m = probe.stop()
      const wallMs = performance.now() - wallAt
      await sayDiag(`live run ${run}`, m)
      h.onClose()
      ws.close()
      await far.stop()
      await log.close()
      openSpy.mockRestore()
      await fsp.rm(dir, { recursive: true, force: true })
      // The work bounds: no facts frame goes inside the live send of a durable batch (channel.ts
      // live(): from the outbox, in a turn of its own); a facts frame of more than one record holds at
      // most REPLAY_FRAME_BYTES of records' JSON and REPLAY_BATCH records (factsFrameOf); the log
      // writes one piece at a time, the next made once the one before is written, a piece at most
      // FACT_WRITE_BYTES (characters of the flush's text, bytes of the compaction's) and the line that
      // passed it (fact-log.ts writeBuffered, compactNow): a record is a row and its envelope, at most
      // the largest row and 4 KB.
      const line = largestRow + 4096
      const most = { inLive: 0, recs: 0, frameBytes: 0, write: 0 }
      let recsSeen = 0
      for (const [k, f] of factsFrames.entries()) {
        const recs = (JSON.parse(f.text) as { recs: unknown[] }).recs
        recsSeen += recs.length
        const recsBytes = recs.reduce<number>((n, r) => n + utf8(JSON.stringify(r)), 0)
        if (f.inLive) most.inLive++
        most.recs = Math.max(most.recs, recs.length)
        if (recs.length > 1) most.frameBytes = Math.max(most.frameBytes, recsBytes)
        if (f.inLive) problems.push(`run ${run} facts frame ${k}: sent inside the live send of its batch`)
        if (recs.length > REPLAY_BATCH) problems.push(`run ${run} facts frame ${k}: ${recs.length} records, past ${REPLAY_BATCH}`)
        if (recs.length > 1 && recsBytes > REPLAY_FRAME_BYTES) problems.push(`run ${run} facts frame ${k}: ${recs.length} records of ${recsBytes} bytes, past ${REPLAY_FRAME_BYTES}`)
      }
      if (atOnce > 1) problems.push(`run ${run}: ${atOnce} writes of the log under way at once`)
      for (const [k, w] of writes.entries()) {
        const n = w.chars ?? w.bytes!
        most.write = Math.max(most.write, n)
        if (n > FACT_WRITE_BYTES + line) problems.push(`run ${run} write ${k}: ${n} ${w.chars !== undefined ? 'characters' : 'bytes'}, past ${FACT_WRITE_BYTES + line}`)
      }
      // What the bounds walked was there, and every hook ran.
      if (recsSeen < own.length) problems.push(`run ${run}: the facts frames seen hold ${recsSeen} of ${own.length} records`)
      if (ran.lives === 0 || ran.flushes === 0 || ran.compactions === 0 || writes.length === 0) problems.push(`run ${run}: a hook never ran (live ${ran.lives}, log writes ${ran.flushes}, compactions ${ran.compactions}, pieces ${writes.length})`)
      if (!(m.steppedMs > 0)) problems.push(`run ${run}: no turn had a step`)
      turns.push(m)
      reports.push(runLine(`run ${run}`, m, wallMs, `, work: ${factsFrames.length} facts frames, ${most.inLive} inside a live send, at most ${most.recs} records and ${most.frameBytes} bytes of records a frame of more than one; ${writes.length} writes of the log, at most ${most.write} a piece, at most ${atOnce} under way at once`))
    }
    const report = `[rows live, host] ${own.length} rows whole: ${reports.join('; ')}${problems.length ? `; work past its bounds: ${problems.slice(0, 5).join(' | ')}` : ''}`
    console.info(report)
    judge(report, turns, problems)
  })

  it.runIf(threadCpuIsPrecise)('the leader\'s end, through its leader side and door, holds its loop no longer than the budget', { timeout: 900_000, retry: 0 }, async () => {
    const { WebSocketServer } = await import('#ws')
    const { createLeaderSide } = await import('../../../src/core/session-channel/leader-side.js')
    const { linkDoorSocket } = await import('../../../src/core/session-channel/host-door.js')
    const { applyHostChannelBatch, listSessions, _dropSessionStoreCacheForTesting } = await import('../../../src/core/session-tracker.js')
    const { loadChannelCursor, SESSION_DB_PATH } = await import('../../../src/core/session-db.js')
    const { noteHostJudged } = await import('../../../src/core/sessions/judge-of.js')
    const { handStart } = await import('../../../src/core/session-channel/handed-sessions.js')
    const sdb = await import('../../../src/core/session-db.js')
    const { setSqliteCallObserver } = await import('../../../src/lib/sqlite.js')
    await listSessions()
    const bytesOf = new Map(own.map((r) => [r.claudeSessionId, Buffer.byteLength(JSON.stringify(r))]))
    const sql = sqlTimes()
    setSqliteCallObserver(sql.observer)
    let lockHeld = false

    // As the server runs: WAL checkpoints on a worker thread, never inside a commit on the loop (server.ts).
    const { startWalCheckpointer, stopWalCheckpointer } = await import('../../../src/core/sqlite-wal-checkpoint.js')
    startWalCheckpointer()
    const locker = farSide(['lock', SESSION_DB_PATH])
    await locker.line('ready')
    const channelJs = await import('../../../src/core/session-channel/channel.js')
    const leaderApplyJs = await import('../../../src/core/session-channel/leader-apply.js')
    const results: Array<{ name: string; steppedMs: number; unsteppedWork: string[]; report: string; judged: boolean; scenario: string }> = []
    const problems: string[] = []
    {
      const [product, measured] = pinOf({ ROWS_PART_ROWS: channelJs.ROWS_PART_ROWS, FACTS_APPLY_MAX_RECS: leaderApplyJs.FACTS_APPLY_MAX_RECS, FACTS_APPLY_ROW_BYTES: leaderApplyJs.FACTS_APPLY_ROW_BYTES })
      expect(product, 'the sizes this guard was measured at: another is a new measurement').toEqual(measured)
    }
    const { ROWS_PART_ROWS, FACTS_APPLY_MAX_RECS, FACTS_APPLY_ROW_BYTES } = MEASURED

    /** One send of the host's rows to this leader, the write lock held 200 ms after the third part. */
    async function once(name: string, records: 'none' | 'during', judged = true, scenario = name): Promise<void> {
      // A host this leader knew under another log: it sends its rows first (resume after -1).
      await applyHostChannelBatch({ hostId: REPLICA_HOST, rows: [], renames: [], cursor: { logId: 'old-log', seq: 3 } })
      let partBatches = 0
      const most = { part: 0, end: 0, facts: 0 }
      let caught = false
      // The read-back's applies (the rows whole in the host's log) and the rows the parts' batches took.
      let factsTo = 0
      let factRows = 0
      let factBatches = 0
      let partRows = 0
      let mostFactBytes = 0
      let held: Promise<void> | null = null
      collectBeforeRun()
      const probe = probeTurns(() => (lockHeld ? ', the other process holding the write lock' : ''))
      sql.tap = (kind) => probe.work(kind)
      const side = createLeaderSide({
        walnutId: async () => WALNUT, permit: () => ({ permitNumber: 0, epoch: 1 }), switchNow: async () => () => true,
        openStream: async () => { throw new Error('no daemon link here') },
        applyBatch: async (b) => {
          if ((b as { part?: unknown }).part && ++partBatches === 3) {
            const locked = locker.line('locked')
            locker.send('lock')
            await locked
            lockHeld = true
            held = (async () => {
              await new Promise((r) => setTimeout(r, 200))
              const freed = locker.line('free')
              locker.send('go')
              await freed
              lockHeld = false
            })()
          }
          const kind = (b as { part?: unknown }).part ? 'part' : b.snapshot ? 'end' : 'facts'
          // The work bounds (leader-apply.ts): a part's batch at most a part's rows (ROWS_PART_ROWS);
          // a batch that settles the host's rows (a rows-end) carries none (they came in parts); a
          // batch of facts at most FACTS_APPLY_MAX_RECS records, and at most FACTS_APPLY_ROW_BYTES of
          // whole rows' JSON or one row (a row costs by its size: 6 rows of 823 KB were 24.4 ms).
          most[kind] = Math.max(most[kind], b.rows.length)
          if (kind === 'part' && b.rows.length > ROWS_PART_ROWS) problems.push(`${name}: a part's batch of ${b.rows.length} rows, past ${ROWS_PART_ROWS}`)
          if (kind === 'end' && b.rows.length > 0) problems.push(`${name}: a batch settling the rows carries ${b.rows.length} rows`)
          if (kind === 'facts' && b.rows.length > FACTS_APPLY_MAX_RECS) problems.push(`${name}: a facts batch of ${b.rows.length} records, past ${FACTS_APPLY_MAX_RECS}`)
          const bytes = b.rows.reduce((n, r) => n + (bytesOf.get(r.sid) ?? 0), 0)
          if (kind === 'facts' && b.rows.length > 1 && bytes > FACTS_APPLY_ROW_BYTES) problems.push(`${name}: a facts batch of ${b.rows.length} rows and ${bytes} bytes, past ${FACTS_APPLY_ROW_BYTES}`)
          if (kind === 'facts') mostFactBytes = Math.max(mostFactBytes, b.rows.length > 1 ? bytes : 0)
          const kb = (bytes / 1024) | 0
          sql.take()
          const at = threadCpuMs()!
          probe.begin()
          probe.work('applyBatch')
          let r: Awaited<ReturnType<typeof applyHostChannelBatch>>
          try { r = await applyHostChannelBatch(b) } finally { probe.end() }
          const took = (r as { taken?: number }).taken ?? b.rows.length
          if (kind === 'part') partRows += took
          if (kind === 'facts') { factBatches++; factRows += took; factsTo = Math.max(factsTo, b.cursor.seq) }
          probe.note(`${kind}(${b.rows.length} rows ${kb}K, took ${(r as { taken?: number }).taken ?? b.rows.length}) ${(threadCpuMs()! - at).toFixed(1)} [${sql.take()}]`)
          return r
        },
        ownerOf: () => REPLICA_HOST, loadCursor: async (h) => loadChannelCursor(h),
        emit: () => {}, noteLive: () => {}, noteRename: () => {}, noteHostJudged: (sid, h) => noteHostJudged(sid, h),
        onCaughtUp: () => { caught = true }, log: () => {},
      })
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 64 * 1024 * 1024 })
      await new Promise<void>((resolve) => wss.once('listening', () => resolve()))
      wss.on('connection', (ws) => {
        // Before and after the door's own handler: its unmask is done, its parse and the channel's
        // take of the frame are what runs between the two.
        let at = 0
        ws.on('message', () => { probe.mark(); at = threadCpuMs()! })
        linkDoorSocket(ws, { hostKey: REPLICA_HOST, name: 'host-rows-parts' }, {
          walnutId: async () => WALNUT, standing: () => null, adopt: (k, s) => side.adopt(k, s), log: () => {},
        })
        ws.on('message', (raw) => { probe.note(`frame ${((raw as Buffer).length / 1024) | 0}K parsed and taken ${(threadCpuMs()! - at).toFixed(1)}`) })
      })
      const wallAt = performance.now()
      const host = farSide(['host', rowsFile, `ws://127.0.0.1:${(wss.address() as { port: number }).port}`, records, WALNUT, REPLICA_HOST])
      await host.line('linked')
      // The host's log holds each own row once, seq 1 to own.length, written after its hello (head
      // 0): the leader is caught up at the rows end, so the wait is for the position itself, and the
      // read-back's apply is inside the window (it stopped at the rows end before, review round 3).
      const head = records === 'during' ? own.length : 0
      const end = Date.now() + 600_000
      while ((!caught || factsTo < head) && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
      if (held) await held
      const m = probe.stop()
      sql.tap = null
      const wallMs = performance.now() - wallAt
      await sayDiag(`leader ${name}`, m)
      side.stop()
      await host.stop()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      expect(caught, name).toBe(true)
      expect(loadChannelCursor(REPLICA_HOST)?.logId, name).not.toBe('old-log')
      // What the case judges was there (verdict 1, so the run's turns are still judged and said):
      // every row came in parts, and the log's rows applied as facts.
      if (partRows !== own.length) problems.push(`${name}: the parts' batches took ${partRows} of ${own.length} rows`)
      if (factsTo !== head) problems.push(`${name}: the read-back applied up to ${factsTo}, the host log's head ${head}`)
      if (factRows !== head) problems.push(`${name}: ${factRows} of the log's ${head} rows applied as facts`)
      if (!(m.steppedMs > 0)) problems.push(`${name}: no turn had a step`)
      const report = runLine(name, m, wallMs, `, ${partBatches} part batches, ${factBatches} facts batches of ${factRows} rows, work: at most ${most.part} rows a part's batch, ${most.end} rows in the batch settling the rows, ${most.facts} records a facts batch, ${mostFactBytes} bytes of rows a facts batch of more than one`)
      results.push({ name, steppedMs: m.steppedMs, unsteppedWork: m.unsteppedWork, report, judged, scenario })
    }

    try {
      // The store holds every row already (every wake of a leader), three times (more to look for a
      // rare long turn: ROWS_PARTS_LOOP_WARM_RUNS).
      const warmRuns = Number(process.env.ROWS_PARTS_LOOP_WARM_RUNS) || 3
      for (let run = 0; run < warmRuns; run++) await once(`warm ${run}`, 'none', true, 'warm')
      // ROWS_PARTS_LOOP_WARM_ONLY: only those (a comparison of builds run by run).
      if (!process.env.ROWS_PARTS_LOOP_WARM_ONLY) {
        // Each row also whole in the host's log, written during the send: applied as facts after the end.
        for (let run = 0; run < 3; run++) await once(`warm, rows whole in the log after the send's position, run ${run}`, 'during', true, 'rows in the log')
        // A store that holds none of them, each handed first, as a start hands it. Measured, not held:
        // its batches are one row each, and one new row's write with its prompt is the store's own
        // cost (writeSessionRowSqlite: 10 to 15 ms of CPU a row at load 135, one of 90 ms, 2026-12-15),
        // not this channel's. A leader takes a row it lacks only when it handed that session
        // (session-tracker applyHostChannelBatch handForNewSession), so a store missing hundreds of
        // handed rows is not a state a leader reaches by a host's reset (its rows stay here).
        sdb._asCopyWriterForTesting((handle) => { for (const row of own) handle.prepare('DELETE FROM sessions WHERE claude_session_id = ?').run(row.claudeSessionId) })
        _dropSessionStoreCacheForTesting()
        await listSessions()
        for (const row of own) await handStart(REPLICA_HOST, row.claudeSessionId, { taskId: row.taskId ?? '' })
        await once('cold (measured, not held)', 'none', false)
      }
    } finally {
      locker.send('exit')
      await locker.stop()
      stopWalCheckpointer()
      setSqliteCallObserver(null)
    }
    const report = `[rows send, leader] ${own.length} rows: ${results.map((r) => r.report).join('; ')}${problems.length ? `; work past its bounds: ${problems.slice(0, 5).join(' | ')}` : ''}`
    console.info(report)
    expect.soft(problems, `1. work past its bounds: ${report}`).toEqual([])
    // Each judged scenario by itself: the store already holding the rows, and the rows whole in the log too.
    for (const scenario of new Set(results.filter((r) => r.judged).map((r) => r.scenario))) {
      judgeTurns(`${scenario}: ${report}`, results.filter((r) => r.judged && r.scenario === scenario))
    }
  })
})

describe('verdict 3 judges the turns a step ran in, and reports the others', () => {
  /** This thread's CPU spent here, `ms` of it, in one turn. */
  const spin = (ms: number): void => { const at = threadCpuMs()!; while (threadCpuMs()! - at < ms) { /* the turn's CPU */ } }
  const turnsPass = () => new Promise((r) => setTimeout(r, 20))

  it.runIf(threadCpuIsPrecise)('a named step dragged to 60 ms fails verdicts 2 and 3; a 60 ms turn with no step fails none, and is listed', async () => {
    const stepped = probeTurns()
    await turnsPass()
    stepped.begin()
    spin(60)
    stepped.end()
    await turnsPass()
    const a = stepped.stop()
    await sayDiag('self-check, a step', a)
    expect(a.steppedMs).toBeGreaterThanOrEqual(60)
    expect(turnVerdicts([a, a, a]).map((f) => f.slice(0, 2))).toEqual(['2.', '3.'])

    const idle = probeTurns()
    await turnsPass()
    spin(60)
    await turnsPass()
    const b = idle.stop()
    await sayDiag('self-check, no step', b)
    expect(b.turnMs).toBeGreaterThanOrEqual(60)
    expect(b.steppedMs).toBe(0)
    // No verdict judges a turn with no step by its time, and it did none of the code's work.
    expect(turnVerdicts([b, b, b])).toEqual([])
    // Listed: its CPU, wall time and the kernel's count, past the budget.
    const line = runLine('no step', b, 0)
    const over = b.idle.over.find((l) => parseFloat(l) >= 60)
    expect(over, line).toBeDefined()
    expect(line).toContain(`past ${LOOP_SQLITE_BUDGET_MS} ms: `)
    expect(line).toContain(over!)
    expect(over).toMatch(/^\d+\.\d ms CPU in [0-9.]+ ms wall, ([0-9.]+ ms on a CPU, [0-9.]+ ms waiting to run, \d+ slices|no schedstat)/)
  })

  it.runIf(threadCpuIsPrecise)('a SQLite write in a turn with no step fails verdict 4; the same write in a turn with a step does not', async () => {
    const { default: Database } = await import('../../../src/lib/sqlite.js')
    const { setSqliteCallObserver } = await import('../../../src/lib/sqlite.js')
    const file = path.join(os.tmpdir(), `rows-parts-loop-self-${process.pid}.sqlite`)
    const db = new Database(file)
    db.exec('CREATE TABLE IF NOT EXISTS t (v TEXT)')
    const insert = db.prepare('INSERT INTO t (v) VALUES (?)')
    const sql = sqlTimes()
    setSqliteCallObserver(sql.observer)
    try {
      const bare = probeTurns()
      sql.tap = (kind) => bare.work(kind)
      await turnsPass()
      insert.run('a write no step names')
      await turnsPass()
      const a = bare.stop()
      expect(a.unsteppedWork.join(' | ')).toContain('sql write 1')
      const failed = turnVerdicts([a, a, a])
      expect(failed.map((f) => f.slice(0, 2))).toEqual(['4.'])
      expect(runLine('a bare write', a, 0)).toContain('the code\'s work in 1 of them')

      const named = probeTurns()
      sql.tap = (kind) => named.work(kind)
      await turnsPass()
      named.mark()
      insert.run('a write a step names')
      await turnsPass()
      const b = named.stop()
      expect(b.unsteppedWork).toEqual([])
      expect(turnVerdicts([b, b, b])).toEqual([])
    } finally {
      sql.tap = null
      setSqliteCallObserver(null)
      db.close()
      await fsp.rm(file, { force: true })
    }
  })

  it.runIf(threadCpuIsPrecise)('a step started by mark() or note() names its turn, and a step under way names every turn between its begin and its end', async () => {
    const marked = probeTurns()
    await turnsPass()
    marked.mark()
    spin(60)
    await turnsPass()
    const a = marked.stop()
    expect(a.steppedMs, 'mark() then 60 ms in its turn').toBeGreaterThanOrEqual(60)

    const noted = probeTurns()
    await turnsPass()
    noted.note('a step')
    spin(60)
    await turnsPass()
    const b = noted.stop()
    expect(b.steppedMs, 'note() then 60 ms in its turn').toBeGreaterThanOrEqual(60)

    // The long turn holds neither the begin nor the end: only the step under way names it (a log
    // write between its pieces, an apply that waited for the lock).
    const spanned = probeTurns()
    await turnsPass()
    spanned.begin()
    await turnsPass()
    spin(60)
    await turnsPass()
    spanned.end()
    await turnsPass()
    const c = spanned.stop()
    expect(c.steppedMs, '60 ms in a turn between a begin and an end').toBeGreaterThanOrEqual(60)
    expect(c.idle.over, 'no turn with no step past the top').toEqual([])
  })

  it('the budget and the top are the values this guard was measured at (another is a new measurement)', () => {
    const [product, measured] = pinOf({ LOOP_SQLITE_BUDGET_MS: PRODUCT_BUDGET_MS, CALL_CPU_FLOOR_MS: SHARED_TOP_MS })
    expect(product).toEqual(measured)
  })
})
