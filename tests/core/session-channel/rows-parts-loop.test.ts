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
 *     the leader reads them back and applies them as facts after the end; then once on a store that
 *     holds none of them (measured only, below).
 *
 * The longest turn of the measured loop, in its thread's CPU (tests/helpers/thread-cpu.ts), is held to
 * the loop budget (src/core/sqlite-loop-budget.ts, 25 ms). The leader runs its WAL checkpoints off the
 * loop, as the server does (sqlite-wal-checkpoint.ts). Linux only, as the other real-size guards.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { createRequire } from 'node:module'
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
import { LOOP_SQLITE_BUDGET_MS } from '../../../src/core/sqlite-loop-budget.js'
import { CJK_WORDS, fillHostReplicaSessions, REPLICA_HOST, rng, size, text } from '../../helpers/real-size-home.js'
import { threadCpuIsPrecise, threadCpuMs } from '../../helpers/thread-cpu.js'
import type { SessionRecord } from '../../../src/core/types.js'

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
function probeTurns(state: () => string = () => '', beforeTick: () => void = () => {}): { note(event: string, ms?: number): void; stop(): { turnMs: number; turns: number; over: string[]; longest: string } } {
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
    turnMs = Math.max(turnMs, d)
    lastHeap = heap
    events = []
    notedMs = null
    gcs = []
    turns++
    last = threadCpuMs()!
  }
  const probe = setInterval(tick, 1)
  return {
    note: (event, ms) => {
      events.push(event)
      if (ms !== undefined) notedMs = (notedMs ?? 0) + ms
    },
    stop: () => { tick(); clearInterval(probe); gcObserver?.disconnect(); return { turnMs, turns, over, longest } },
  }
}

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

/** The SQLite statements' CPU by kind while `observe` is on (src/lib/sqlite.ts setSqliteCallObserver). */
function sqlTimes(): { take(): string; observer: import('../../../src/lib/sqlite.js').SqliteCallObserver } {
  let t: Record<string, number> = {}
  const kindOf = (source: string, writes: boolean): string => {
    const sql = source.replace(/\s+/g, ' ').trim()
    if (/^COMMIT|^BEGIN/i.test(sql)) return 'commit'
    if (sql.startsWith('SELECT * FROM sessions WHERE claude_session_id IN (')) return 'snapshotRead'
    if (sql.startsWith('SELECT * FROM sessions WHERE claude_session_id = ?')) return 'rowRead'
    if (sql.includes('session_channel_cursor')) return 'cursor'
    return writes ? 'write' : 'read'
  }
  return {
    observer: {
      begin: () => threadCpuMs(),
      end: (source, token, writes) => { const k = kindOf(source, writes); t[k] = (t[k] ?? 0) + (threadCpuMs()! - (token as number)) },
    },
    take: () => { const out = Object.entries(t).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', '); t = {}; return out },
  }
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
    const { HostChannel, isChannelFrame } = await import('../../../src/core/session-channel/channel.js')
    const { WebSocket } = await import('#ws')
    const reports: string[] = []
    const turns: number[] = []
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
      const sent = (what: string, text: string): void => {
        noteJson()
        const at = threadCpuMs()!
        ws.send(text)
        const ms = threadCpuMs()! - at
        probe.note(`${what} ${(text.length / 1024) | 0}K ${ms.toFixed(1)}`, ms)
        noted += ms
      }
      const stringify = JSON.stringify
      const jsonSpy = vi.spyOn(JSON, 'stringify').mockImplementation(function (this: JSON, ...args: Parameters<typeof JSON.stringify>) {
        const at = threadCpuMs()!
        const out = stringify.apply(this, args)
        json.n++
        json.ms += threadCpuMs()! - at
        return out
      } as typeof JSON.stringify)
      const h = channel.attach({
        send: (f) => sent((f as { op: string }).op, JSON.stringify(f)), sendText: (t: string) => sent('part', t), buffered: () => ws.bufferedAmount, close: () => ws.close(), role: 'leader',
      } as never)
      ws.on('message', (raw) => {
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
      h.onClose()
      ws.close()
      await far.stop()
      await log.close()
      await fsp.rm(dir, { recursive: true, force: true })
      expect(Number(done.split(' ')[1])).toBe(own.length)
      turns.push(m.turnMs)
      reports.push(`run ${run}: ${m.turnMs.toFixed(1)} ms longest of ${m.turns} turns, ${(wallMs / 1000).toFixed(2)} s whole${m.over.length ? ` (over: ${m.over.join(' | ')})` : ` (longest: ${m.longest})`}`)
    }
    const report = `[rows send, host] ${own.length} rows: ${reports.join('; ')}`
    console.info(report)
    for (const t of turns) expect(t, report).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
  })

  it.runIf(threadCpuIsPrecise)('the host\'s end sends every own row whole once, live, to a caught-up leader, its loop no longer than the budget', { timeout: 300_000, retry: 0 }, async () => {
    // The emitter's start with a leader linked: each own row whole (a `resync` record), appended a
    // slice of the start budget at a time (host-emitter.ts wholeRows), made durable every
    // FACT_FLUSH_MS, each durable batch sent live (channel.ts live()).
    const { FactLog, FACT_FLUSH_MS } = await import('../../../src/core/session-channel/fact-log.js')
    const { HostChannel, isChannelFrame } = await import('../../../src/core/session-channel/channel.js')
    const { startLoopBudget } = await import('../../../src/core/session-channel/start-budget.js')
    const { WebSocket } = await import('#ws')
    const reports: string[] = []
    const turns: number[] = []
    for (let run = 0; run < 3; run++) {
      const far = farSide(['leader', '1', String(own.length)])
      const port = Number((await far.line('port ')).split(' ')[1])
      const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rows-parts-loop-live-'))
      const log = await FactLog.open({ dir, walnutId: WALNUT, flushMs: FACT_FLUSH_MS, durable: false })
      const channel = new HostChannel({ log, walnutId: WALNUT, hostId: REPLICA_HOST, ownRows: async () => [] })
      const ws = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: 64 * 1024 * 1024 })
      await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject) })
      let probe: ReturnType<typeof probeTurns> | null = null
      const sent = (what: string, text: string): void => {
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
        const was = writing
        writing = `${was} (a compaction under way)`
        try { await compactNow() } finally { writing = was }
      }
      const sending = channel as unknown as { live(recs: unknown[]): void }
      const live = sending.live.bind(channel)
      sending.live = (recs) => {
        const at = threadCpuMs()!
        live(recs)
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
      h.onClose()
      ws.close()
      await far.stop()
      await log.close()
      await fsp.rm(dir, { recursive: true, force: true })
      turns.push(m.turnMs)
      reports.push(`run ${run}: ${m.turnMs.toFixed(1)} ms longest of ${m.turns} turns, ${(wallMs / 1000).toFixed(2)} s whole${m.over.length ? ` (over: ${m.over.join(' | ')})` : ` (longest: ${m.longest})`}`)
    }
    const report = `[rows live, host] ${own.length} rows whole: ${reports.join('; ')}`
    console.info(report)
    for (const t of turns) expect(t, report).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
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
    const results: Array<{ name: string; turnMs: number; report: string; judged: boolean }> = []

    /** One send of the host's rows to this leader, the write lock held 200 ms after the third part. */
    async function once(name: string, records: 'none' | 'during', judged = true): Promise<void> {
      // A host this leader knew under another log: it sends its rows first (resume after -1).
      await applyHostChannelBatch({ hostId: REPLICA_HOST, rows: [], renames: [], cursor: { logId: 'old-log', seq: 3 } })
      let partBatches = 0
      let caught = false
      let held: Promise<void> | null = null
      collectBeforeRun()
      const probe = probeTurns(() => (lockHeld ? ', the other process holding the write lock' : ''))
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
          const kb = (b.rows.reduce((n, r) => n + (bytesOf.get(r.sid) ?? 0), 0) / 1024) | 0
          sql.take()
          const at = threadCpuMs()!
          const r = await applyHostChannelBatch(b)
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
        ws.on('message', () => { at = threadCpuMs()! })
        linkDoorSocket(ws, { hostKey: REPLICA_HOST, name: 'host-rows-parts' }, {
          walnutId: async () => WALNUT, standing: () => null, adopt: (k, s) => side.adopt(k, s), log: () => {},
        })
        ws.on('message', (raw) => { probe.note(`frame ${((raw as Buffer).length / 1024) | 0}K parsed and taken ${(threadCpuMs()! - at).toFixed(1)}`) })
      })
      const wallAt = performance.now()
      const host = farSide(['host', rowsFile, `ws://127.0.0.1:${(wss.address() as { port: number }).port}`, records, WALNUT, REPLICA_HOST])
      await host.line('linked')
      const end = Date.now() + 600_000
      while (!caught && Date.now() < end) await new Promise((r) => setTimeout(r, 20))
      if (held) await held
      const m = probe.stop()
      const wallMs = performance.now() - wallAt
      side.stop()
      await host.stop()
      await new Promise<void>((resolve) => wss.close(() => resolve()))
      expect(caught, name).toBe(true)
      expect(loadChannelCursor(REPLICA_HOST)?.logId, name).not.toBe('old-log')
      const report = `${name}: ${m.turnMs.toFixed(1)} ms longest of ${m.turns} turns, ${partBatches} part batches, ${(wallMs / 1000).toFixed(2)} s whole${m.over.length ? ` (over: ${m.over.join(' | ')})` : ` (longest: ${m.longest})`}`
      results.push({ name, turnMs: m.turnMs, report, judged })
    }

    try {
      // The store holds every row already (every wake of a leader), three times (more to look for a
      // rare long turn: ROWS_PARTS_LOOP_WARM_RUNS).
      const warmRuns = Number(process.env.ROWS_PARTS_LOOP_WARM_RUNS) || 3
      for (let run = 0; run < warmRuns; run++) await once(`warm ${run}`, 'none')
      // ROWS_PARTS_LOOP_WARM_ONLY: only those (a comparison of builds run by run).
      if (!process.env.ROWS_PARTS_LOOP_WARM_ONLY) {
        // Each row also whole in the host's log, written during the send: applied as facts after the end.
        await once('warm, rows whole in the log after the send\'s position', 'during')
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
    const report = `[rows send, leader] ${own.length} rows: ${results.map((r) => r.report).join('; ')}`
    console.info(report)
    for (const r of results) if (r.judged) expect(r.turnMs, report).toBeLessThanOrEqual(LOOP_SQLITE_BUDGET_MS)
  })
})
