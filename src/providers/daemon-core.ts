/**
 * Daemon core primitives — pure functions with dependency injection.
 *
 * This module contains the lifecycle primitives (P1..P5 in the plan):
 *   P1  reapSession          — idempotent single death funnel
 *   P2  readRegistry / persistRegistry — write-ahead inventory
 *   P3  startOrphanPoll      — 1s adopted-session watchdog
 *   P4  reconcileRegistry    — startup adopt/reap sweep
 *   P5  broadcastSessionState — authoritative state channel
 *
 * All I/O + clock + process calls flow through the injected `deps` so the
 * functions are unit-testable in vitest without a real FIFO, SIGCHLD, or
 * /proc. The Bun adapter (daemon-standalone.ts) constructs this with real
 * deps.
 */

import { execSync as nodeExecSync } from 'node:child_process'
import type { ChildProcessUse } from './daemon-child-spawn.js'
import type { SpawnedArgv } from './cli-argv-files-core.js'
import { dirname, join as pathJoin } from 'node:path'
import { userLineContent } from './user-line-images-core.js'
import { networkCausedAuthError } from './network-cause-core.js'
import { settledTurnEnd, streamBirthMs, type FoldState } from './daemon-fold.js'
import { createRegistryWriter, registryArgsDir, type PackedArgs } from './registry-writer-core.js'
import { armFilePoolDeadline } from './file-pool-deadline.js'
import { newWaitingScan, scanWaiting, waitingLines, type WaitingLine } from './waiting-lines-core.js'
import { lineFateScan, lineFateVerdict, lineReachedSession, lineTornEnd, lineWriteBegun, lineWriteCut, lineWrittenPart, transcriptLineScan, transcriptLineVerdict, type LineFate, type LineFateKind, type LineFateScan, type LineReached, type LineWritten, type TranscriptLineScan } from './line-fate-core.js'
import { clause } from '../utils/format.js'
import { sharedLoopBudget, type LoopBudget } from './loop-budget.js'
import { libprocStartTime } from './proc-start-time.js'

// ── Shared types ──

/**
 * Permission modes. Mirrors core/types.ts SessionMode — the daemon can't import
 * from core/ (it ships as a standalone bun binary), so this is a deliberate
 * duplicate kept in sync by tests/providers/daemon-standalone-vs-source-parity.
 */
export type SessionMode = 'bypass' | 'plan' | 'accept' | 'default' | 'auto' | 'dontAsk'

/** Walnut mode id → `claude --permission-mode` value. Mirrors SESSION_MODE_CLI_MAP. */
export const MODE_CLI: Readonly<Record<SessionMode, string>> = {
  bypass: 'bypassPermissions',
  accept: 'acceptEdits',
  plan: 'plan',
  default: 'default',
  auto: 'auto',
  dontAsk: 'dontAsk',
}

export interface RegistryEntry {
  pid: number
  startTime: string | null
  pipePath: string
  jsonlPath: string
  pgidPath: string
  cwd: string
  args: string[]
  /**
   * The args file (registry-writer-core.ts packArgs) holding this entry's inline args; `args` is
   * then the argv the CLI runs. readRegistry puts the inline args back into `args` and drops this.
   */
  argsFile?: string
  spawnedAt: string
  parented: boolean
  mode?: SessionMode
  pendingCtrl?: PendingCtrl | null
  budgetGracefulStop?: boolean
  /** Turn-retry streak (see decideTurnRetry). Persisted so a daemon restart
   *  mid-outage RESUMES the same 12h budget instead of granting a fresh one —
   *  otherwise a restart loop would make the budget unbounded. */
  turnRetry?: TurnRetryState | null
  /** PID identity is scoped to one OS boot. */
  bootId?: string
  cliVersion?: string
  cronMetadataOrigin?: import('./daemon-cron-metadata.js').CronMetadataOrigin
  /** Where the last daemon's cron tracker stood on the stream: the next one reads on from there (daemon-cron-replay.ts). */
  cronMetadataCursor?: import('./daemon-cron-replay.js').CronMetadataCursor
  /** See CoreSessionData: kept across a restart so the next daemon quotes the same stderr. */
  stderrStartOffset?: number
  stderrAtLastResult?: number
}

/**
 * The subset of session fields that core primitives read/write. The Bun
 * adapter's SessionData extends this with `proc`, `watchers`, and `offset`
 * fields that core doesn't need to know about.
 */
export interface PendingCtrl {
  reqId: string
  toolName: string
  request: Record<string, unknown>
  receivedAt: number
}

export interface CoreSessionData {
  pipePath: string
  jsonlPath: string
  pgidPath: string
  pid: number | null
  state: 'running' | 'dead'
  exitCode: number | null
  exitReason: string | null
  exitedAt: number | null
  /** When this daemon saw the CLI exit as it happened (its child's exit, the 1 s poll of an adopted pid);
   *  never set by a death found late or by a stop. In memory only: what daemon-leftover-group.ts proves a
   *  leftover group against. */
  exitWatchedAt?: number
  parented: boolean
  startTime: string | null
  /** A session just spawned: the start-time read still in flight (the async `ps` where libproc cannot
   *  answer), while `startTime` is null. The reap's group signals wait for it, so a CLI that fails fast
   *  never has its group signalled on an unproven identity. Cleared once `startTime` is filled. */
  startTimeRead?: Promise<string | null> | null
  cwd: string
  args: string[]
  orphanPollTimer: ReturnType<typeof setInterval> | null
  mode: SessionMode
  pendingCtrl: PendingCtrl | null
  /** Epoch ms at which somebody DELIBERATELY asked this session to stop.
   *
   *  Two writers, and both must stamp it BEFORE the first signal, because the
   *  death arrives asynchronously: the process dies, the orphan poll notices
   *  ESRCH, and reapSession is called with 'orphan-poll-dead' — by then the
   *  reason is gone.
   *    - the daemon's own idle scanner (no subscribers, no output past the
   *      threshold);
   *    - `cmdStop`, i.e. ANY `stop` RPC. Nobody sends `stop` by accident, so an
   *      explicit stop is by definition not a crash. This covers the server's
   *      idle reaper, which kills through the stop RPC rather than through the
   *      daemon's own scan and therefore left the stamp unset — a local session
   *      auto-stopped after 2h idle came back as a red "Session ended
   *      unexpectedly and no cause was recorded" (2026-09-03).
   *
   *  Presence means reapSession reports exit code 0 (see the normalization
   *  block there). Optional so adapters and test fixtures stay type-compatible. */
  intentionalStopAt?: number | null
  /** Bytes the stream file and its `.err` held when THIS daemon spawned the
   *  process (a `--resume` appends to both). The clean-exit check and the
   *  stderr tail read only what this process wrote: a resumed CLI that fails at
   *  startup writes only to stderr, so the whole-file tail was the previous
   *  turn's `result` and its exit 1 was reported as a clean 0 (Claude Code
   *  2.1.314 now exits 1 with a message on every startup failure). An adopted
   *  process takes them from its registry entry (its spawn's record); unset when
   *  no spawn recorded them, and then the whole stream is read as this process's. */
  outputStartOffset?: number
  stderrStartOffset?: number
  /** The daemon's fold of this session's stream (daemon-fold.ts): a death is judged by it
   *  (settledTurnEnd). Every daemon session has one; a record without one never reads clean. */
  foldState?: FoldState
  /** The stream file's identity (dev:ino:birthtimeMs; daemon-session-types.ts), filled lazily: a
   *  reap reads the birth from the file itself and falls back to this. It dates a carried cron job
   *  of unknown end, as the snapshot does. */
  streamEpoch?: string | null
  /** Bytes the `.err` held before the read that brought this process's last non-error result
   *  (the tailer sets it; the spawn sets it to stderrStartOffset): what the CLI wrote to stderr
   *  before its last finished turn is never the cause of its death. */
  stderrAtLastResult?: number
  /** Budget stops retain CLI stop hooks; their owner confirms SIGINT/SIGTERM without a force kill. */
  budgetGracefulStop?: boolean
  /** Turn-retry streak — see decideTurnRetry. Optional so adapters that don't
   *  implement the retry policy stay type-compatible. */
  turnRetry?: TurnRetryState
  /** ── TTFT instrumentation (inc-1786665503510) ──
   *  Epoch ms of the last FIFO send; the tailer logs "first stream_event after
   *  send" and "first text_delta after send" latencies against it, then clears
   *  it. This is the CLI-side half of the text-latency attribution: a big gap
   *  HERE is Bedrock TTFB / model behavior, not walnut's pipeline. Optional so
   *  test fixtures stay type-compatible. */
  ttftSendTs?: number | null
  /** One-shot flag: first stream_event line since ttftSendTs already logged. */
  ttftSawFirstLine?: boolean
  /** Per-session FIFO write serializer. Async writes (writeFifoFullyAsync) must
   *  not interleave — two concurrent partial writes would splice their bytes
   *  into one corrupted line. Each send chains behind the previous one. */
  fifoWriteChain?: Promise<unknown>
  /** Epoch ms this daemon spawned the CLI, and whether its first init line has
   *  been seen since. Together they say the CLI is still booting (it has not
   *  taken its first line yet), which is what a boot-wait send waits through.
   *  Optional: an adopted process has neither, and never gets the longer wait. */
  spawnTs?: number
  sawInit?: boolean
  /** The deadline of the latest boot-wait write queued on this session: a write
   *  queued behind it gets its own plain window once its turn comes. */
  fifoBootWaitUntil?: number
  bootId?: string
  cliVersion?: string
  cronMetadataOrigin?: import('./daemon-cron-metadata.js').CronMetadataOrigin
  cronMetadataCursor?: import('./daemon-cron-replay.js').CronMetadataCursor
}

export interface DaemonCoreDeps<S extends CoreSessionData = CoreSessionData> {
  fs: typeof import('node:fs')
  clock: () => number
  /** `process.kill(pid, sig)` — throws on ESRCH/EPERM. sig===0 is a liveness probe. */
  killFn: (pid: number, sig: number | string) => void
  /** Kernel start time of a pid, the daemon's one non-blocking reader (createAsyncStartTimeReader):
   *  the orphan poll, the reap's group signal and the boot reconcile all ask it, and requests that
   *  arrive together share one `ps` on macOS. A runtime inside the server's process must never
   *  start a synchronous `ps` (2026-12-01: 2 to 4 s event-loop stalls under load), so the
   *  synchronous defaultReadStartTime is not a dep of the runtime. Absent ⇒ readStartTimeFn. */
  readStartTimeAsyncFn?: (pid: number) => Promise<string | null>
  /** A synchronous reader, for a caller that has no async one (tests, a tool). The runtime passes none. */
  readStartTimeFn?: (pid: number) => string | null
  /** How often a live orphan's start time is re-read. Default 30s. */
  orphanStartTimeCheckMs?: number
  /** Send signal to an entire process group (pgid===pid for detached spawns). */
  killProcessGroupFn: (pid: number, signal: string) => boolean | Promise<boolean>
  /** Supervised mode: end what a CLI whose exit was watched left in its group (daemon-leftover-group.ts
   *  endLeftCli). The reap itself cannot: the leader whose start time it would compare is gone. */
  endLeftoverAfterExitFn?: (sid: string, session: CoreSessionData) => void
  setIntervalFn?: typeof setInterval
  clearIntervalFn?: typeof clearInterval
  setTimeoutFn?: typeof setTimeout
  /** A FIFO write's wait for its open off the thread (FIFO_OPEN_WAIT_MS); tests shorten it. */
  fifoOpenWaitMs?: number
  streamsDir: string
  /** Walnut's picture folders on this host (`<daemon dir>/images/`, `<daemon dir>-images/`):
   *  a user line's pictures there go as image blocks (user-line-images-core.ts). */
  pictureRoots?: readonly string[] | (() => readonly string[])
  registryFile: string
  orphanPollIntervalMs?: number
  /** Budget for one FIFO send (chain wait + write) while nothing of it is in, ms,
   *  and how long a reader may stop draining once a prefix is in (the write then
   *  follows the reader, at most fifoBootWriteDeadlineMs past the deadline). Default 20s. A write past
   *  the client's 30s RPC timeout is settled by its send-outcome confirm (dedupe
   *  sends queued behind it in the chain read the line's fate once it is written). */
  fifoWriteDeadlineMs?: number
  /** How long after its spawn a booting CLI may take to start reading a
   *  boot-wait send (`bootWait`), ms. Default 120s: `claude --resume` of a
   *  transcript over 100MB took 18 to 22s on a loaded Mac just after a wake
   *  (2026-10-30), past the 20s above, and was killed twice mid-boot. */
  fifoBootWriteDeadlineMs?: number
  /** How long after its spawn a booting CLI may hold part of a line before it is reaped, ms (FIFO_BOOT_HOLD_MAX_MS). */
  fifoBootHoldMaxMs?: number
  /** Checked inside the final FIFO serializer, before any cost-producing line. */
  allowBudgetFn?: (sid: string) => Promise<BudgetGate>
  /** The Claude Code transcript of this session's CLI, or null (line-answer-v1 asks it when the stream lost a line's frames). */
  transcriptPathFn?: (sid: string, session: S) => Promise<string | null>
  logger: (level: string, msg: string, meta?: Record<string, unknown>) => void
  /** Broadcasts `{ev:'session_state', sid, state, ...extra}` to all wsClients. */
  broadcastSessionStateFn: (payload: Record<string, unknown>) => void
  /**
   * Legacy exit fan-out to per-session watchers. Gets the session so adapter
   * can iterate `watchers`. Core doesn't know the watcher type.
   */
  broadcastExitToWatchersFn: (session: S, code: number, stderrTail: string | undefined) => void
  /** The live in-memory session map. Core reads/writes this directly. */
  sessions: Map<string, S>
  /**
   * Factory for materializing an adopted (orphan) session. Core calls this
   * during reconcileRegistry so the adapter can fill in its own extra fields
   * (watchers: new Map(), proc: null, offset: 0, ...). May fold the stream
   * asynchronously (daemon-standalone.ts: stream-fold-core.ts foldFile).
   */
  createAdoptedSession: (sid: string, entry: RegistryEntry) => S | Promise<S>
  /** How long the boot reconcile runs before it gives the loop back (setImmediate), ms. Default 8. */
  reconcileSliceMs?: number
  /** Each registry write as it starts (registry-writer-core.ts onWrite; tests, the stall bench). */
  onRegistryWrite?: (kind: 'async' | 'sync' | 'hold') => void
  /** An async registry write in flight longer than this is made synchronously (a wedged pool; tests shorten it). Default 2000. */
  registryAsyncDeadlineMs?: number
  /** How long a registry mark asked for with persistRegistryLater may wait for a write of its own (tests). Default 5 min. */
  registryLaterMs?: number
  /** Each registry write's bytes, for the disk-write ledger of the process this runs in. */
  noteDiskWrite?: (file: string, bytes: number) => void
  /** A session's args as the registry stores them (registry-writer-core.ts packArgs): absent, inline. */
  packRegistryArgs?: (args: string[]) => PackedArgs | null
  /**
   * How long the pool probe at that deadline may take before the pool counts as wedged
   * (file-pool-deadline.ts; default 500 ms). A runtime inside a server's process passes a longer
   * one: there a sync write runs on the web server's thread, so a busy pool must not read as wedged.
   */
  poolProbeMs?: number
  /**
   * C1 session-snapshot hooks (docs/plan/session-snapshot-source-of-truth.md §4).
   * Optional so unit-test fixtures and pre-C1 adapters keep working unchanged.
   *
   * pushSnapshotFn — assemble + push the session's snapshot to subscribers.
   * `immediate=true` skips the 50ms coalesce window (death paths). Core calls
   * it on reapSession (immediate) and when handleSendRawCommand clears
   * pendingCtrl; the adapter's tailer calls it after each batch.
   */
  pushSnapshotFn?: (sid: string, immediate: boolean) => void
  /**
   * drainFoldFn (C18) — synchronously fold every COMPLETE line the tailer
   * hasn't reached yet, from the watcher's published boundary to EOF. Called by
   * reapSession BEFORE assembling the death snapshot: the CLI writes its final
   * `result` + companion `idle` microseconds before exiting, and the tailer's
   * poll does nothing once `state !== 'running'` — so without the drain the
   * death push (and every later getState pull, which re-assembles the same
   * frozen fold) reports turnActive=true for a turn that provably ended on
   * disk. Bounded by the tailer carry cap in the adapter.
   */
  drainFoldFn?: (session: S) => void
  /**
   * Daemon-hook rule evaluation (see the Daemon hooks block below). Adapters
   * pass their live pushed-config evaluator so core intercept points
   * (session.reap) honor the same user-defined rules as the tailer points.
   * Absent ⇒ no hooks ⇒ core intervenes in nothing.
   */
  hookActionsFn?: (point: DaemonHookPoint, ctx: Record<string, unknown>) => string[]
  /** Current boot id, set only by the service caller (probed asynchronously after taking the lock), so core reads it fresh each time and never caches it; absent = old behavior with no fence. */
  bootId?: string
}

/** send-markers-v1: one turn-opening marker written as part of this delivery. */
export interface UserMarkerInput {
  message: string
  messageId: string
}

/**
 * The exit code a CLI's death is recorded with. A process a signal ended has no code of its own:
 * it reads as the shell's 128 + n (SIGTERM 143, SIGKILL 137), so the reap can tell a signal from
 * the CLI's own failure (until 2026-12-12 it read 1, a CLI's own code). `signals` is
 * os.constants.signals.
 */
export function cliExitCode(code: number | null, signal: string | null, signals: Readonly<Record<string, number>>): number {
  if (code !== null) return code
  const n = signal ? signals[signal] : undefined
  return typeof n === 'number' ? 128 + n : 1
}

/**
 * Reap reasons of a death found late: the pid was already gone when a check that had not been
 * watching it looked (a restart's reconcile, the idle scan's missed exit, the attach and status
 * kill checks). Their death is judged at the CLI's last write, never at the reap (reapSession).
 */
export const FOUND_LATE = /^(reconcile-|idle-scan-missed-exit$|attach-kill-check$|status-kill-check$)/

/** How far back a send-dedupe-v1 check reads the stream file for a line's lifecycle frames. */
export const DEDUPE_SCAN_BYTES = 8 * 1024 * 1024
/** One async read of that window: the check scans piece by piece and yields to the loop between reads. */
export const DEDUPE_SCAN_CHUNK_BYTES = 256 * 1024
/** How much of the write-record file (`<stream>.lines`) a check reads. */
export const LINE_RECORD_SCAN_BYTES = 256 * 1024

/** The daemon's record of whole lines it wrote, next to the stream file (send-dedupe-v1). */
export function lineRecordPath(jsonlPath: string): string {
  return jsonlPath + '.lines'
}

/**
 * A live session's stdin FIFO is write-only, for its owner too (mode 0200).
 * A FIFO has one byte stream and any reader takes from it. On 2026-10-05 an
 * agent ran `grep … $(ls -t)` in the streams dir: the listing named every
 * `<sid>.pipe`, grep (Claude Code's grep reads a FIFO named on its command
 * line) opened them, and the lines Walnut wrote for three sessions went to grep
 * instead of their CLIs. The CLI never needs the path: it reads the O_RDWR
 * descriptor the daemon opened before this chmod, and the daemon's own writes
 * open O_WRONLY. Any other open for reading by a non-root user now fails with
 * EACCES, whatever names the FIFO (a listing, a glob, a recursive search, the
 * full path). A FIFO a previous daemon made (0644) is locked when a daemon
 * adopts its session.
 */
export const LIVE_FIFO_MODE = 0o200

/** send-boot-wait-v1: how long after its spawn a booting CLI may take to start
 *  reading a boot-wait send. */
export const FIFO_BOOT_WRITE_DEADLINE_MS = 120_000

/**
 * How long a FIFO write waits for its open on the file pool (writeFifoFullyAsync) before it opens
 * on this thread as before. 2026-12-15: a stall flight record of the Mac's server had 490 ms of one
 * hold in this openSync. A pool that does not answer (wedged by other work) never fails a send and
 * never holds it to the write's deadline: past this wait the send opens synchronously.
 */
export const FIFO_OPEN_WAIT_MS = 750
/**
 * How long after its spawn a CLI that has not shown its init may hold part of a
 * line before the write gives up and reaps it (the boot hold). Past the boot
 * deadline a part-written line used to reap the CLI at once: 2026-11-11, under
 * memory pressure, a resume's 11 KB first line went 8 KB in and the CLI was
 * killed and started again three times (each 4 to 5 minutes after its spawn),
 * so the message took 16.6 minutes; the fourth start read it 106 s after its
 * spawn. A CLI still booting is slow, not broken: the write waits for it to
 * read on, and only a CLI that never boots is reaped.
 */
export const FIFO_BOOT_HOLD_MAX_MS = 15 * 60_000

/** Lock a live stdin FIFO against readers (LIVE_FIFO_MODE). False when the chmod failed. */
export function lockLiveFifo(fs: typeof import('node:fs'), pipePath: string): boolean {
  try { fs.chmodSync(pipePath, LIVE_FIFO_MODE); return true } catch { return false }
}

/**
 * May a cost-producing line go: 'ok'; 'budget_paused' (the session is over its
 * budget, or being stopped for it); 'budget_checking' (no check decided in time;
 * the server keeps the message queued and sends it again).
 */
export type BudgetGate = 'ok' | 'budget_paused' | 'budget_checking'
export const BUDGET_CHECKING_TEXT = 'Not sent yet: the session budget is still being checked. Retry in a moment.'

/** A paused session may still receive stop controls and negative permission answers. */
export function budgetControlExempt(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw.trim())
    if (parsed.type === 'control_request') return ['interrupt', 'stop_task', 'get_settings'].includes(parsed.request?.subtype)
    if (parsed.type === 'control_response') return parsed.response?.subtype === 'error' || parsed.response?.response?.behavior === 'deny'
    return parsed.type === 'control_cancel_request'
  } catch { return false }
}

/** Outcome of a cmdSend attempt — mirrors the wire envelope sent to clients. */
export type SendResult =
  // cut: an earlier write of this line into this process died inside it (lineWriteCut):
  // the line is written, but the CLI may exit on what that write left without running it.
  // writtenAt / quiet: a waiting line's write time, and that the CLI printed nothing since (line-fate-core.ts).
  // noticeLeftOut: a host delivery's line went without its instruction notice (createNoticeOnce).
  | { ok: true; duplicate?: true; fate?: LineFateKind; state?: string; writtenAt?: number; quiet?: true; answer?: 'yes' | 'pending'; cut?: true; noticeLeftOut?: true }
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'budget_paused' | 'budget_checking' }
  // written (on a user line's failed write): how much of it went into the pipe
  // (lineWrittenPart). 'prefix' / 'body': the CLI may hold part or all of it, so the
  // failure is no proof that nothing was sent. Absent from an older daemon.
  | { ok: false; reason: 'session_dead'; exitCode: number | null; written?: LineWritten }
  | { ok: false; reason: 'ENXIO'; exitCode: number | null; written?: LineWritten }
  | { ok: false; reason: 'EAGAIN'; retriable: true }
  | { ok: false; reason: 'partial_write' }
  | { error: string; written?: LineWritten }  // missing sid/message or non-classified write failure

/** Read-only line lookup: unknown is never an invitation to write the line. */
export type LineFateQueryResult = ({ ok: true } & LineFate)
  | { ok: false; fate: 'unknown'; reason: 'not_found' | 'invalid_query' | 'unknown' }

/** Self-contained for the source twin's text injection. Marker bounds match markers.find. */
export function validLineFateQuery(sid: unknown, uuid: unknown, messageIds: unknown): boolean {
  if (typeof sid !== 'string' || !sid || sid.length > 200) return false
  if (typeof uuid !== 'string' || !uuid || uuid.length > 200) return false
  if (!Array.isArray(messageIds) || messageIds.length > 200) return false
  for (const id of messageIds) {
    if (typeof id !== 'string' || !id || id.length > 200) return false
  }
  return true
}

export interface DaemonCore<S extends CoreSessionData = CoreSessionData> {
  readRegistry: () => Record<string, RegistryEntry>
  /** A change to remember: written soon, coalesced, off the thread (registry-writer-core.ts). Never throws. */
  persistRegistry: () => void
  /**
   * A change that only moves a mark the next runtime starts from (a finished turn's stderr offset,
   * a cron cursor): it rides the next write, or is written within minutes, or at the exit
   * (registry-writer-core.ts requestLater). Never throws.
   */
  persistRegistryLater: () => void
  /**
   * Resolves once a write that took the inventory after this call is on disk: the write-ahead
   * before a spawn answers ok, and every reply that says a registry change happened. `strict`
   * (default: a managed service) rejects when the write could not be made durable.
   */
  persistRegistryDurable: (strict?: boolean) => Promise<void>
  /** One synchronous write now: a process that exits before an await could finish (the bail, the exit cleanup). */
  persistRegistrySync: (opts?: { strict?: boolean; unlessClean?: boolean }) => void
  /** Write the registry once and keep it through an exit's reap (daemon-standalone.ts stopDaemon). */
  holdRegistryForExit: () => Promise<void>
  /** How many registry writes ran (async, sync) and how many changes asked for one. */
  registryWriteStats: () => { async: number; sync: number; requests: number }
  readStartTimeAsync: (pid: number) => Promise<string | null>
  /** `leaveGroup`: send the group no signal (it is gone, or a stop could not prove it the session's own). */
  reapSession: (sid: string, code: number, reason: string, leaveGroup?: boolean) => void
  startOrphanPoll: (sid: string) => void
  /** The boot reconcile: async, gives the loop back every reconcileSliceMs, liveness before each fold. */
  reconcileRegistry: () => Promise<void>
  broadcastSessionState: (sid: string, state: 'running' | 'dead', extra?: Record<string, unknown>) => void
  /**
   * Strict-ack send handler. Takes sid + message, returns the SendResult the
   * client should receive. Side-effects: may call reapSession on precheck-dead
   * or ENXIO to converge the death funnel synchronously with the request.
   *
   * ASYNC since the boot-race fix (2026-08-13 incident): a freshly-spawned CLI
   * takes 2–7s before it starts draining stdin, so a full FIFO must be retried
   * with an async continuation (bounded by fifoWriteDeadlineMs) instead of the
   * old 500ms sync budget that reaped a healthy booting process.
   *
   * `uuid` — OPTIONAL pre-assigned v4 uuid the caller wants the CLI to persist
   * this user line under (harness contract: stream-json `uuid` → the transcript
   * line's uuid). Absent ⇒ the envelope carries no `uuid` key, byte-identical to
   * every payload written before this parameter existed.
   *
   * `markers` (send-markers-v1): written to disk after the body enters the pipe and before the final newline, so the CLI can never answer before the marker exists.
   *
   * `opts.dedupe` (send-dedupe-v1): the caller never heard how an earlier send of
   * this line went. Write nothing when the evidence says what became of it
   * (line-fate-core.ts): `{ok:true, duplicate:true, fate}`, fate = ran /
   * cancelled / dropped / waiting. The check runs in the per-session write
   * chain, after any earlier write of the same line settled. Every whole line
   * written with markers is recorded (`<stream>.lines`) after its newline.
   *
   * `opts.lostPid` (send-lost-line-v1, with dedupe): the server proved that
   * this CLI process read past the line without taking it, so the daemon's
   * records for that process no longer say it waits there (the CLI's frames
   * still decide). Written again into that same process, the line goes after a
   * lone newline: a fragment the CLI holds is then ended on its own, never glued
   * onto the line (a whole body that only lacked its newline parses as the
   * first copy, and the CLI skips this one by its uuid).
   *
   * `opts.answers` (line-answer-v1, with dedupe): the server tells a taken
   * line from an answered one. A line a process that is gone took and never
   * answered is then `unanswered` (else `ran`, as before), and when the stream
   * no longer holds the line's frames the CLI's transcript is asked
   * (transcriptPathFn, transcriptLineScan).
   */
  handleSendCommand: (
    sid: string | undefined,
    message: string | undefined,
    uuid?: string,
    markers?: UserMarkerInput[],
    opts?: { dedupe?: boolean; lostPid?: number | null; bootWait?: boolean; fromHost?: boolean; answers?: boolean; progress?: { sent: number; length: number; lead: number } },
  ) => Promise<SendResult>
  /**
   * Same as handleSendCommand but writes `raw` to the FIFO verbatim without
   * the `{type:"user",...}` wrapping. Used for control_response messages from
   * the --permission-prompt-tool stdio protocol — the CLI expects its own
   * control envelope and rejects anything wrapped in user-message shape.
   */
  handleSendRawCommand: (sid: string | undefined, raw: string | undefined) => Promise<SendResult>
  /** Read existing evidence, including dead sessions. Never writes, signals, reaps or starts a CLI. */
  handleLineFateQuery: (sid: unknown, uuid: unknown, messageIds: unknown) => Promise<LineFateQueryResult>
  /**
   * trigger-resume-once: did a line with these ids (and this uuid) already reach
   * the session whose stream file is `jsonlPath`, in ANY of its processes
   * (lineReachedSession)? A host resume asks before it starts a stopped session
   * again for a fire. Reads the stream's tail and the write records, async.
   */
  lineReachedBefore: (jsonlPath: string, uuid: string, messageIds: string[]) => Promise<LineReached | null>
  /** The message ids of the lines written whole under these uuids (session-act-core.ts: what an interrupt cancelled). */
  idsOfLines: (sid: string, uuids: string[]) => Promise<string[]>
  /** The lines the session's CLI holds unread now, oldest first (waiting-lines-core.ts). */
  linesWaiting: (sid: string) => Promise<WaitingLine[]>
  /**
   * Append a walnut-injected user marker line to the session's stream file.
   * The CLI never echoes stdin user messages to its stream-json stdout, so
   * without this line the stream file records every turn's END (result) but
   * no turn's START — the reconciler's backward anchor scan then lands on a
   * PREVIOUS turn's user line and adopts that turn's stale result as the
   * current turn's verdict (incident inc-1783644415695). The daemon owns the
   * stream file, so it is the one writer that can place the marker at the
   * true delivery point. Returns the post-append file size (the delivery
   * watermark in the same byte coordinate as `v`/consumedOffset).
   */
  handleAppendUserMarker: (
    sid: string | undefined,
    message: string | undefined,
    messageId: string | undefined,
  ) => { ok: true; size: number } | { ok: false; reason: 'not_found' } | { error: string }
}

/**
 * Why a registry entry is reaped at boot, or null when it is a live CLI of ours to adopt: the
 * boot fence (supervised mode only: a pid from another boot may belong to someone else, so it is
 * refused before probing), kill(pid, 0), then the start time (pid recycling; in supervised mode
 * the identity must be proven before adoption). Read before the entry's fold.
 */
export function reconcileVerdict(
  entry: { pid: number; startTime?: string | null; bootId?: string | null },
  io: { bootId: string | null | undefined; kill: (pid: number, sig: number) => void; startTimeOf: (pid: number) => string | null },
): string | null {
  const pid = entry.pid
  const currentBoot = io.bootId
  if (currentBoot && (!entry.bootId || entry.bootId !== currentBoot)) {
    return entry.bootId ? 'reconcile-previous-boot' : 'reconcile-identity-unknown'
  }
  try {
    io.kill(pid, 0)
  } catch (err) {
    const errCode = err && (err as { code?: string }).code
    if (errCode === 'EPERM') return 'reconcile-not-ours'
    // An unknown errno must not be taken as death.
    if (errCode !== 'ESRCH') return 'reconcile-identity-unknown'
    return 'reconcile-dead'
  }
  // A thread id answers kill(pid, 0) but is never a CLI (readProcStartTime's thread-of-<tgid>),
  // with or without a recorded start time.
  const current = io.startTimeOf(pid)
  if (current?.startsWith('thread-of-')) return 'reconcile-pid-recycled'
  if (entry.startTime) {
    if (current && current !== entry.startTime) return 'reconcile-pid-recycled'
    if (currentBoot && !current) return 'reconcile-identity-unknown'
  } else if (currentBoot) {
    return 'reconcile-identity-unknown'
  }
  return null
}

/**
 * Keeps this daemon's own runtime files in its dir (2026-11-02). The temp cleanup removes
 * files nobody touched for days from /tmp (macOS after 3, systemd-tmpfiles after 10 on many
 * Linuxes) while the daemon runs, and a server or a join that comes later sees no daemon
 * there and starts a second one beside it: a Mac whose Walnut had run 26 days had lost
 * daemon.pid, daemon.port and sessions.json while its daemon still served its sessions.
 * Freshens the times of the files a later process or this daemon only reads (`touch`: the
 * gateway shim and its copy of the daemon, sidecars, daemon.owner, bridge.json; never the logs,
 * whose age the server's log pruning reads), and writes back an identity file that is gone, only
 * while the pid file is this daemon's or gone (never over another daemon's). Returns the paths
 * written back.
 */
export function keepRuntimeFiles(io: {
  fs: {
    readFileSync(p: string, enc: 'utf-8'): string; writeFileSync(p: string, data: string): void; utimesSync(p: string, a: Date, m: Date): void
    readdirSync(p: string): string[]
  }
  pid: number
  pidFile: string
  files: Array<{ file: string; text: string }>
  /** Files to freshen: exact paths, and every name in `dir` that `match` takes. */
  touch: string[]
  touchDirs: Array<{ dir: string; match: RegExp }>
  registryFile: string
  persistRegistry: () => void
  now: Date
}): string[] {
  const gone = (err: unknown): boolean => (err as { code?: string } | null)?.code === 'ENOENT'
  let owner = ''
  try { owner = String(io.fs.readFileSync(io.pidFile, 'utf-8')).trim() } catch (err) { if (!gone(err)) return [] }
  if (owner && owner !== String(io.pid)) return []
  const touch = io.touch.slice()
  for (const { dir, match } of io.touchDirs) {
    let names: string[] = []
    try { names = io.fs.readdirSync(dir) } catch { continue }
    for (const name of names) if (match.test(name)) touch.push(dir + '/' + name)
  }
  for (const file of touch) {
    try { io.fs.utimesSync(file, io.now, io.now) } catch { /* not there: nothing to keep */ }
  }
  const restored: string[] = []
  for (const { file, text } of io.files) {
    try { io.fs.utimesSync(file, io.now, io.now) } catch (err) {
      if (!gone(err)) continue
      // Dated `now` like the files freshened above: a daemon.pid newer than daemon.stamp reads as
      // an earlier daemon's stamp (daemon-live-sh.ts w_stamp), never this daemon's.
      try { io.fs.writeFileSync(file, text); restored.push(file); try { io.fs.utimesSync(file, io.now, io.now) } catch { /* written */ } } catch { /* the dir is gone or not writable */ }
    }
  }
  try { io.fs.utimesSync(io.registryFile, io.now, io.now) } catch (err) {
    if (gone(err)) { try { io.persistRegistry(); restored.push(io.registryFile) } catch { /* logged by persistRegistry */ } }
  }
  return restored
}

/** How often keepRuntimeFiles runs: well inside the shortest cleanup age (3 days). */
export const RUNTIME_KEEP_MS = 60 * 60_000

/** A gone daemon's log is kept this long after its last line. */
export const DAEMON_LOG_KEEP_MS = 14 * 24 * 3600_000
/** A picture nobody read or wrote for this long is removed (systemd-tmpfiles' age for /tmp, the longer of the two cleanups). */
export const DAEMON_PICTURE_KEEP_MS = 10 * 24 * 3600_000
const DAEMON_LOG_NAME = /^daemon-(exit-)?d-\d+-[0-9a-f]+\.log$/

/** The fs.promises calls the scratch prune makes (pruneDaemonScratch; the daemon passes fs.promises). */
export interface DirPassFs {
  readdir(p: string, o: { withFileTypes: true }): Promise<Array<{ name: string; isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }>>
  lstat(p: string): Promise<{ mtimeMs: number; atimeMs: number; isFile(): boolean; isDirectory(): boolean }>
  unlink(p: string): Promise<void>
}

/** How many fs calls a pass over a directory keeps in flight (libuv's pool has 4 threads, which the CLIs' reads share). */
export const DIR_PASS_CONCURRENCY = 8

/**
 * Runs `each` over `items`, `concurrency` at a time, and gives the loop back between batches once
 * this turn's budget is spent (loop-budget.ts). A pass over a directory on a daemon clock goes this
 * way, never through the sync fs: the runtime can share the web server's loop (experiment
 * in_process_daemon), and the hourly scratch prune's lstatSync walk over a big picture tree held it
 * 1.1 to 1.8 s every hour (2026-11-27). Stops before the next batch once `aborted()`.
 */
export async function eachInBatches<T>(items: readonly T[], each: (item: T) => Promise<void>, opts: { concurrency?: number; budget?: LoopBudget; aborted?: () => boolean } = {}): Promise<void> {
  const size = Math.max(1, opts.concurrency ?? DIR_PASS_CONCURRENCY)
  const budget = opts.budget ?? sharedLoopBudget
  for (let i = 0; i < items.length; i += size) {
    if (opts.aborted?.()) return
    if (budget.over()) await budget.yieldTurn()
    await Promise.all(items.slice(i, i + size).map((item) => each(item).catch(() => { /* one item's failure is its own */ })))
  }
}

/** The passes of pruneDaemonScratch still running, by dir: a clock tick that comes while one runs joins it. */
const scratchPasses = new Map<string, Promise<string[]>>()

/**
 * Removes what the system's temp cleanup removed for this daemon while its dir was in /tmp. The dir
 * is in the home now (lib/daemon-dir.ts), which nothing empties, so the daemon ages its own scratch:
 * the logs of daemons that are gone (`daemon-<instance>.log`, `daemon-exit-<instance>.log`, never
 * `ownLogs`) once their last line is DAEMON_LOG_KEEP_MS old, and the pictures under `images/` and
 * `<dir>-images/` (a session's attachments: the CLI read them when the message was sent) once
 * nobody read or wrote them for DAEMON_PICTURE_KEEP_MS. Regular files only, never through a
 * symlink, never a dir. Async, in bounded batches that yield the loop (eachInBatches); a call while
 * a pass of the same dir runs gets that pass. Resolves to the paths removed.
 */
export function pruneDaemonScratch(io: { fs: DirPassFs; dir: string; ownLogs: string[]; now: number; aborted?: () => boolean; budget?: LoopBudget }): Promise<string[]> {
  const running = scratchPasses.get(io.dir)
  if (running) return running
  const pass = scratchPass(io).finally(() => { scratchPasses.delete(io.dir) })
  scratchPasses.set(io.dir, pass)
  return pass
}

async function scratchPass(io: { fs: DirPassFs; dir: string; ownLogs: string[]; now: number; aborted?: () => boolean; budget?: LoopBudget }): Promise<string[]> {
  const removed: string[] = []
  const batches = { budget: io.budget, aborted: io.aborted }
  const list = async (p: string) => { try { return await io.fs.readdir(p, { withFileTypes: true }) } catch { return [] } }
  const removeOld = (files: string[], olderThan: number, age: (st: { mtimeMs: number; atimeMs: number }) => number) => eachInBatches(files, async (file) => {
    const st = await io.fs.lstat(file)
    if (!st.isFile() || age(st) > olderThan) return
    await io.fs.unlink(file)
    removed.push(file)
  }, batches)
  const own = new Set(io.ownLogs.map((p) => p.slice(p.lastIndexOf('/') + 1)))
  const logs = (await list(io.dir)).filter((e) => e.isFile() && DAEMON_LOG_NAME.test(e.name) && !own.has(e.name)).map((e) => io.dir + '/' + e.name)
  await removeOld(logs, io.now - DAEMON_LOG_KEEP_MS, (st) => st.mtimeMs)
  // Breadth first, one dir's listing at a time: a dir at depth 4 is not entered. A root that is a symlink is not walked.
  const dirs: Array<{ p: string; depth: number }> = []
  for (const root of [io.dir + '/images', io.dir + '-images']) {
    try { if ((await io.fs.lstat(root)).isDirectory()) dirs.push({ p: root, depth: 0 }) } catch { /* none */ }
  }
  for (let next = dirs.shift(); next && !io.aborted?.(); next = dirs.shift()) {
    // Listed a while ago: a dir that became a symlink since is not entered.
    try { if (!(await io.fs.lstat(next.p)).isDirectory()) continue } catch { continue }
    const files: string[] = []
    for (const e of await list(next.p)) {
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) { if (next.depth < 4) dirs.push({ p: next.p + '/' + e.name, depth: next.depth + 1 }) }
      else if (e.isFile()) files.push(next.p + '/' + e.name)
    }
    await removeOld(files, io.now - DAEMON_PICTURE_KEEP_MS, (st) => Math.max(st.mtimeMs, st.atimeMs))
  }
  return removed
}

/**
 * The Walnut instruction notice (core/sessions/instruction-notice.ts) reaches a session by two
 * paths: the server's queue and this host's own same-host delivery (offline-host-core.ts
 * withTaskRouting). Each learns of the other's delivery only later (the host slice is pushed
 * after a debounce, the host's journal is drained after a moment), so both could lead a line with
 * the same notice (2026-10-30: Main got one twice, 4 s apart). Both write here, so a line of one
 * path goes without a notice the OTHER path wrote into the same CLI process in the last 2 minutes.
 * Only across paths: each path records what it told by itself (the server when the CLI takes the
 * line, the host when it journals its delivery), so a notice its own path has to say again (a
 * line the CLI never ran, a compaction since) is said again. A resend (`dedupe`) keeps it, and a
 * host line that went without one tells the host so (`noticeLeftOut`), so it does not record it.
 * The opening is instruction-notice-flight.ts NOTICE_OPENING (tests/providers/daemon-notice-once.test.ts).
 */
export function createNoticeOnce() {
  const OPENING = '<walnut-message kind="notification" from="Walnut" outcome="task-routing-policy"'
  const CLOSE = '</walnut-message>'
  const WINDOW_MS = 2 * 60_000
  const KEEP = 4
  type Marker = { message: string; messageId: string }
  type Given = Map<string, number>
  const book = new Map<string, { pid: number | null | undefined; server: Given; host: Given }>()
  // The notice leads an agent's line, and follows a person's words in his (core/sessions/person-words-first.ts).
  const split = (text: string): { notice: string; rest: string } | null => {
    const t = text.trimStart()
    if (t.startsWith(OPENING)) {
      const end = t.indexOf(CLOSE)
      if (end < 0) return null
      const notice = t.slice(0, end + CLOSE.length)
      return { notice, rest: t.slice(notice.length).trimStart() }
    }
    // After them it ends the line; one quoted inside his words is no notice.
    const at = t.lastIndexOf(`\n\n${OPENING}`)
    if (at < 0) return null
    const close = t.indexOf(CLOSE, at)
    if (close < 0 || t.slice(close + CLOSE.length).trim()) return null
    return { notice: t.slice(at + 2, close + CLOSE.length), rest: t.slice(0, at).replace(/\s+$/, '') }
  }
  return {
    /**
     * `message` and its markers as process `pid` should get them from this path (`fromHost`):
     * without a leading notice the other path gave it lately. `given` is what to record once the
     * write succeeded.
     */
    once(sid: string, pid: number | null | undefined, message: string, markers: Marker[], opts: { resend?: boolean; fromHost?: boolean }, now: number): { message: string; markers: Marker[]; stripped: boolean; given?: string } {
      const lead = split(message)
      if (!lead) return { message, markers, stripped: false }
      const entry = book.get(sid)
      const other = entry && pid != null && entry.pid === pid ? (opts.fromHost ? entry.server : entry.host) : undefined
      const at = other?.get(lead.notice)
      if (opts.resend || at === undefined || now - at >= WINDOW_MS || !lead.rest) return { message, markers, stripped: false, given: lead.notice }
      const strip = (m: string) => {
        const l = split(m)
        return l && l.notice === lead.notice && l.rest ? l.rest : m
      }
      return { message: lead.rest, markers: markers.map((m) => ({ message: strip(m.message), messageId: m.messageId })), stripped: true }
    },
    /** Remember that this path (`fromHost`) gave `pid` the notice now. */
    given(sid: string, pid: number | null | undefined, notice: string, fromHost: boolean, now: number): void {
      if (pid == null) return
      let entry = book.get(sid)
      if (!entry || entry.pid !== pid) { entry = { pid, server: new Map(), host: new Map() }; book.set(sid, entry) }
      const side = fromHost ? entry.host : entry.server
      side.delete(notice)
      side.set(notice, now)
      while (side.size > KEEP) side.delete(side.keys().next().value as string)
      if (book.size > 2_000) book.delete(book.keys().next().value as string)
    },
  }
}

export function createDaemonCore<S extends CoreSessionData = CoreSessionData>(
  deps: DaemonCoreDeps<S>,
): DaemonCore<S> {
  const {
    fs,
    clock,
    killFn,
    readStartTimeFn,
    killProcessGroupFn,
    streamsDir,
    pictureRoots = [],
    registryFile,
    logger,
    broadcastSessionStateFn,
    broadcastExitToWatchersFn,
    sessions,
    createAdoptedSession,
    pushSnapshotFn,
    drainFoldFn,
  } = deps
  // Instruction notices each session's CLI process was given (createNoticeOnce).
  const noticeOnce = createNoticeOnce()
  const setIntervalFn = deps.setIntervalFn ?? setInterval
  const clearIntervalFn = deps.clearIntervalFn ?? clearInterval
  const setTimeoutFn = deps.setTimeoutFn ?? setTimeout
  const orphanPollIntervalMs = deps.orphanPollIntervalMs ?? 1000
  const orphanStartTimeCheckMs = deps.orphanStartTimeCheckMs ?? 30_000
  const readStartTimeAsync = deps.readStartTimeAsyncFn
    ?? ((pid: number) => Promise.resolve(readStartTimeFn ? readStartTimeFn(pid) : null))
  const fifoWriteDeadlineMs = deps.fifoWriteDeadlineMs ?? 20_000
  const fifoBootWriteDeadlineMs = deps.fifoBootWriteDeadlineMs ?? FIFO_BOOT_WRITE_DEADLINE_MS
  const fifoBootHoldMaxMs = deps.fifoBootHoldMaxMs ?? FIFO_BOOT_HOLD_MAX_MS
  const fifoOpenWaitMs = deps.fifoOpenWaitMs ?? FIFO_OPEN_WAIT_MS

  /** send-boot-wait-v1: the deadline of a boot-wait send into a CLI that has not
   *  taken its first line since this daemon spawned it, else none (the plain
   *  budget). A line bigger than the pipe buffer goes in part way and waits for
   *  the CLI to read; a fixed 20s reaped a healthy CLI still loading a huge
   *  transcript. Death still ends the wait at once (the write's abandon check). */
  function bootWriteDeadline(session: S): number | undefined {
    if (session.sawInit !== false || typeof session.spawnTs !== 'number') return undefined
    const until = session.spawnTs + fifoBootWriteDeadlineMs
    return until > clock() + fifoWriteDeadlineMs ? until : undefined
  }

  /** A CLI this daemon spawned that has not shown its init yet, alive, within the boot hold: part of a line in its pipe waits for it. */
  function stillBooting(session: S): boolean {
    return session.sawInit === false && session.state !== 'dead' && typeof session.spawnTs === 'number'
      && clock() - session.spawnTs < fifoBootHoldMaxMs
  }

  /** The registry's args files: beside the CLI argv files (streams/argv/registry). */
  function registryArgsDirOf(): string { return registryArgsDir(pathJoin(streamsDir, 'argv')) }

  function readRegistry(): Record<string, RegistryEntry> {
    try {
      const raw = fs.readFileSync(registryFile, 'utf-8')
      const data = JSON.parse(raw)
      if (
        data
        && typeof data === 'object'
        && !Array.isArray(data)
        && data.sessions
        && typeof data.sessions === 'object'
        && !Array.isArray(data.sessions)
        && (!deps.bootId || data.version === 1)
      ) {
        const entries = data.sessions as Record<string, RegistryEntry>
        // The inline args of an entry a newer writer packed: from its args file (registry-writer-core.ts).
        const onDisk: string[] = []
        for (const [sid, entry] of Object.entries(entries)) {
          if (!entry || typeof entry !== 'object' || typeof entry.argsFile !== 'string') continue
          const name = entry.argsFile
          delete entry.argsFile
          if (!/^[0-9a-f]{32}\.json$/.test(name)) continue
          try {
            const kept = JSON.parse(fs.readFileSync(pathJoin(registryArgsDirOf(), name), 'utf-8')) as { v?: number; args?: unknown }
            if (kept && kept.v === 1 && Array.isArray(kept.args) && kept.args.every((a) => typeof a === 'string')) {
              entry.args = kept.args as string[]
              onDisk.push(name)
              continue
            }
            logger('warn', 'registry: an args file is not a list of args; the session keeps the argv its CLI runs', { sid, argsFile: name })
          } catch (error) {
            logger('warn', 'registry: an args file could not be read; the session keeps the argv its CLI runs', { sid, argsFile: name, error: (error as Error).message })
          }
        }
        registryWriter.argsFilesOnDisk(onDisk)
        return entries
      }
      if (deps.bootId) throw new Error('Invalid managed session registry')
    } catch (error) {
      if (deps.bootId && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    return {}
  }

  // The write-ahead inventory (registry-writer-core.ts): coalesced async writes, one sync write
  // for an exit, and the exit hold (a stop that reaps without blocking writes the registry once
  // first and keeps it: the reaped CLIs' exits must not drop them from it, as the old synchronous
  // reap never let them; the next daemon reads the sessions it may resume there).
  const registryWriter = createRegistryWriter({
    fs,
    dirname,
    file: registryFile,
    sessions,
    now: clock,
    strict: () => !!deps.bootId,
    log: (level, msg, meta) => logger(level, msg, meta),
    onWrite: deps.onRegistryWrite,
    pid: process.pid,
    asyncDeadlineMs: deps.registryAsyncDeadlineMs,
    laterMs: deps.registryLaterMs,
    noteWrite: deps.noteDiskWrite,
    packArgs: deps.packRegistryArgs,
    argsDir: registryArgsDirOf(),
    armDeadline: deps.poolProbeMs ? (o) => armFilePoolDeadline({ ...o, probeMs: deps.poolProbeMs }) : armFilePoolDeadline,
  })
  /**
   * The boot reconcile writes once, at its end: a reap in the middle of it wrote the entries
   * reconciled so far, and every live CLI later in the pass was missing on disk until the next
   * change (a daemon dying then left them out, and the next one's .pgid sweep killed them).
   */
  let reconciling = 0
  let reconcileAsked = false
  function persistRegistry(): void {
    if (reconciling > 0) { reconcileAsked = true; return }
    registryWriter.request()
  }
  let reconcileLaterAsked = false
  function persistRegistryLater(): void {
    if (reconciling > 0) { reconcileLaterAsked = true; return }
    registryWriter.requestLater()
  }
  function holdRegistryForExit(): Promise<void> { return registryWriter.hold() }

  function broadcastSessionState(
    sid: string,
    state: 'running' | 'dead',
    extra: Record<string, unknown> = {},
  ): void {
    broadcastSessionStateFn({ sid, state, ...extra })
  }

  /**
   * Idempotent single death funnel. All death paths converge here:
   *   - proc.on('exit') SIGCHLD (parented sessions)
   *   - orphan poll ESRCH / pid-recycled (adopted sessions)
   *   - cmdSend ENXIO (FIFO write detected dead reader)
   *   - idle scanner missed-exit fallback
   *   - a DELIBERATE stop (our idle scanner, or any `stop` RPC through cmdStop)
   *     — arrives through one of the paths above, recognizable ONLY by the
   *     `intentionalStopAt` stamp left before signalling, and reported as a
   *     clean exit (see below)
   *   - startup reconcile (dead pids, pid-recycled, not-ours)
   *
   * Guard `state === 'dead'` makes concurrent callers safe. Every step is
   * isolated in try/catch so an unlink race or missing file cannot wedge the
   * rest of cleanup (persist + broadcast must still run).
   */
  function reapSession(sid: string, code: number, reason: string, leaveGroup = false): void {
    const session = sessions.get(sid)
    if (!session) return
    if (session.state === 'dead') return  // idempotent guard

    // The pid is not ours: only record state and notify; never touch the pipe / cron of a CLI that may still be alive, and never send a group signal.
    const unownedReap = /not-ours|pid-recycled|previous-boot|identity-unknown/.test(reason)

    // Fold what the CLI wrote last before judging the death (C18: the tailer stops reading once
    // the state is dead, so its last lines are drained here, before anything reads the fold).
    // Marked dead first so the tailer takes no read of its own meanwhile.
    session.state = 'dead'
    if (drainFoldFn) { try { drainFoldFn(session) } catch {} }

    // When this process was last seen alive. A death the daemon watched (the exit of its child,
    // the 1 s poll of an adopted pid, a send that found no reader) is noticed at once, so now is
    // its time. A death found late (FOUND_LATE: a restart's reconcile, after a host reboot or a
    // restart that took minutes, and the checks that find a pid gone without having watched it)
    // happened no later than the CLI's last write to its stream or its stderr, and "now" could be
    // long after (2026-12-12 review: a /loop session's 270 s wakeup, past by the time the new
    // daemon reaps, read as nothing pending and the loop stopped silently). Such a death is judged
    // at that write (settledTurnEnd lastWriteMs).
    const statOf = (file: string): { size: number; mtimeMs: number; birthtimeMs: number } | null => { try { return fs.statSync(file) } catch { return null } }
    const outStat = statOf(session.jsonlPath)
    const errPath = session.jsonlPath + '.err'
    const errStat = statOf(errPath)
    const now = clock()
    const lastWriteMs = FOUND_LATE.test(reason)
      ? Math.min(now, Math.max(outStat?.mtimeMs ?? 0, errStat?.mtimeMs ?? 0))
      : undefined

    // Did the process end with nothing in flight? Judged by the daemon's fold, the same reading
    // the snapshot and the status use (daemon-fold.ts settledTurnEnd): the last turn of THIS
    // process ended with a result that is no failure, and no background task, team, cron,
    // wakeup (still due at its death) or prompt is left. Then the death lost nothing: an adopted
    // CLI (no exit code seen, -1) or one a signal ended reads as a clean end of its turn. Before
    // 2026-12-12 the check read only the stream's last line, and Claude Code ends every turn with
    // lines after its result, so no adopted CLI that ended while idle ever read clean. Every
    // daemon session carries a fold (daemon-session-types.ts); a record without one is judged
    // not clean, the cautious reading.
    const cleanExit = !!session.foldState
      && settledTurnEnd(session.foldState, { fromOffset: session.outputStartOffset ?? 0, pendingCtrl: session.pendingCtrl, nowMs: now, bornMs: outStat ? Math.floor(outStat.birthtimeMs) : streamBirthMs(session.streamEpoch), lastWriteMs })
    // An exit code that says what happened (0, or a CLI's own 1 with its message) is kept: only an
    // unknown one (-1: nobody saw it) or a signal's (128 + n) is replaced by the clean verdict.
    const codeSaysNothing = code === -1 || (code > 128 && code < 160)
    const jsonlAgeMs: number | null = outStat ? now - outStat.mtimeMs : null
    // A DELIBERATE stop is not a failure, and the JSONL tail cannot tell us it
    // happened. Both writers (our idle scanner, and any `stop` RPC via cmdStop)
    // stamp `intentionalStopAt` before signalling; the death then lands here
    // through whichever path notices it (usually orphan-poll ESRCH → code -1).
    // Verified production case: the last line was a `control_response` (the
    // reply to a Walnut-issued control request — a routine shape), so
    // the last-line check of the time said false, exitCode stayed -1, and
    // projectProcessStatus painted a red "Error" over a healthy, fully
    // resumable session that was stopped on purpose.
    // Checked FIRST and unconditionally: the flag carries information the tail
    // simply does not contain.
    const intentionalStop = session.intentionalStopAt != null
    if (intentionalStop && code !== 0) {
      logger('info', 'reapSession: intentional stop, normalizing exit code', {
        sid, pid: session.pid, originalCode: code, originalReason: reason,
        jsonlAgeMs, cleanExit, intentionalStopAt: session.intentionalStopAt,
      })
      code = 0
      reason = reason + '+intentional-stop'
    } else if (cleanExit && codeSaysNothing) {
      logger('info', 'reapSession: turn-complete detected, normalizing exit code', {
        sid, pid: session.pid, originalCode: code, originalReason: reason, jsonlAgeMs,
      })
      code = 0
      reason = reason + '+turn-complete'
    }

    // The transition is logged before the exit fields are written (the state itself was set
    // above, before the drain).
    logger('info', 'state_transition', {
      sid,
      oldState: 'running',
      newState: 'dead',
      reason,
      source: 'reapSession',
      pid: session.pid,
      code,
      cleanExit,
      jsonlAgeMs,
    })
    session.exitCode = code
    session.exitReason = reason
    session.exitedAt = clock()

    logger('info', 'reapSession', {
      sid, pid: session.pid, code, reason, cleanExit, jsonlAgeMs,
    })

    // Stop orphan watchdog if we were polling kill(pid,0) for this session.
    if (session.orphanPollTimer) {
      try { clearIntervalFn(session.orphanPollTimer) } catch {}
      session.orphanPollTimer = null
    }

    // Unlink FIFO — prevents future writers from thinking the session is alive.
    // kernel buffers on a readerless FIFO silently swallow writes; deleting the
    // path means next open(O_WRONLY|O_NONBLOCK) returns ENXIO instead.
    if (!unownedReap) { try { fs.unlinkSync(session.pipePath) } catch {} }

    // ── Hook point session.reap (see the Daemon hooks block below): no
    // adoptable durable crons. A durable task whose creator just died is the
    // 2026-08-09 incident in waiting: the next lock holder in this directory
    // would execute it as a bare user message. Strip our own rows (never a
    // live sibling's) — the only enforcement point the model cannot decline.
    if (!unownedReap && session.cwd
      && deps.hookActionsFn?.('session.reap', { sid, cwd: session.cwd })
        ?.includes('strip-own-rows')) {
      try {
        const tasksPath = pathJoin(session.cwd, '.claude', 'scheduled_tasks.json')
        let raw: string | null = null
        try { raw = fs.readFileSync(tasksPath, 'utf-8') } catch {}
        const strip = stripDurableTasksForSession(raw, sid)
        if (strip.changed && strip.text != null) {
          // Same-dir atomic replace (EXDEV-safe) so a concurrent CLI read never
          // sees a truncated file.
          const tmp = tasksPath + '.walnut-' + String(session.pid ?? 0) + '.tmp'
          fs.writeFileSync(tmp, strip.text, { mode: 0o600 })
          fs.renameSync(tmp, tasksPath)
          logger('warn', 'stripped dead session durable crons (Walnut policy: session-scoped only)', {
            sid, removed: strip.removed, tasksPath,
          })
        }
      } catch (err) {
        logger('warn', 'durable-cron strip failed', { sid, error: (err as Error).message })
      }
    }

    // Kill any residual process group members (MCP servers outliving claude).
    // Re-verify identity before every signal: SIGKILL waits 2s, and by then the sid may have been replaced and the pid recycled.
    const groupPid = session.pid ?? 0
    const groupStartRead = session.startTimeRead
    let groupStartTime = session.startTime
    const groupBootId = session.bootId
    // Identity is read async (a `ps` on macOS held the server's loop for seconds under load, 2026-12-01):
    // the sync checks run at once, the start time after, and the signal follows the proof.
    const maySignalGroup = async (): Promise<boolean> => {
      if (unownedReap || leaveGroup || session.budgetGracefulStop) return false
      if (!Number.isSafeInteger(groupPid) || groupPid <= 1) return false
      if (sessions.get(sid) !== session) return false
      // A session reaped inside its start-time window: the identity it will have is what that read answers.
      if (!groupStartTime && groupStartRead) {
        groupStartTime = await groupStartRead.catch(() => null) ?? session.startTime
        if (sessions.get(sid) !== session) return false
      }
      const currentBoot = deps.bootId
      if (currentBoot) {
        // Supervised mode: both the boot and the start identity must be proven; if either is missing, send no signal.
        if (!groupBootId || groupBootId !== currentBoot) return false
        if (!groupStartTime) return false
        const current = await readStartTimeAsync(groupPid)
        return sessions.get(sid) === session && current === groupStartTime
      }
      if (groupStartTime) {
        const current = await readStartTimeAsync(groupPid)
        if (sessions.get(sid) !== session) return false
        if (current && current !== groupStartTime) return false
      }
      return true
    }
    void maySignalGroup().then(async (ok) => {
      if (!ok) return
      try { await killProcessGroupFn(groupPid, 'SIGTERM') } catch {}
      setTimeoutFn(() => {
        void maySignalGroup().then(async (again) => {
          if (again) { try { await killProcessGroupFn(groupPid, 'SIGKILL') } catch {} }
        }, () => {})
      }, 2000)
    }, (err) => logger('warn', 'reap: group identity read failed; no group signal', { sid, error: (err as Error).message }))

    // A stop ends its own leftovers, inside its answer.
    if (deps.bootId && !unownedReap && !leaveGroup && !session.budgetGracefulStop && !intentionalStop && session.exitWatchedAt !== undefined) {
      try { deps.endLeftoverAfterExitFn?.(sid, session) } catch {}
    }

    // Drain tail of stderr for diagnostics before broadcast.
    let stderrTail: string | undefined
    try {
      if (!errStat) throw new Error('no stderr file')
      // What this process wrote (a resume appends to the previous process's), and only after its
      // last finished turn: what it printed before that (the user's shell start-up, written when
      // the CLI first runs a command: 2026-12-12, a prompt theme's `tput` with no terminal, hours
      // before the death) is not why it ended, and is logged instead of quoted.
      const errStart = Math.min(session.stderrStartOffset ?? 0, errStat.size)
      const errFrom = Math.min(Math.max(errStart, session.stderrAtLastResult ?? 0), errStat.size)
      if (errFrom > errStart) {
        logger('info', 'reapSession: stderr written before the last finished turn is not quoted as the cause', {
          sid, errBytesBefore: errFrom - errStart, errBytesAfter: errStat.size - errFrom,
        })
      }
      if (errStat.size > errFrom) {
        const readLen = Math.min(errStat.size - errFrom, 4096)
        const start = Math.max(errFrom, errStat.size - readLen)
        const fd = fs.openSync(errPath, 'r')
        const buf = Buffer.alloc(readLen)
        fs.readSync(fd, buf, 0, readLen, start)
        fs.closeSync(fd)
        stderrTail = buf.toString('utf-8').trim() || undefined
      }
    } catch {}

    // Persist registry change before broadcasting so a daemon crash between
    // broadcast and persist can't leave a stale entry pointing at a dead pid.
    try { persistRegistry() } catch {}

    // C18: the tailer was drained at the top (before the verdict), so the death snapshot below
    // serves the fold with the CLI's final result/idle lines in it, never one stuck at turnActive.

    // C1: death snapshots push IMMEDIATELY (skip the 50ms coalesce), and MUST
    // run BEFORE the exit fan-out below — the adapter's exit broadcast clears
    // session.subscribers, so a later push would fan out to an empty set.
    // exitCode is already normalized by the fold's verdict above.
    if (pushSnapshotFn) { try { pushSnapshotFn(sid, true) } catch {} }

    // Legacy exit fan-out to per-session watchers (backcompat).
    try { broadcastExitToWatchersFn(session, code, stderrTail) } catch {}

    // Authoritative session_state=dead to ALL clients.
    broadcastSessionState(sid, 'dead', { exitCode: code, reason, stderr: stderrTail })
  }

  /**
   * 1s orphan poll — adopted sessions have no ChildProcess, so SIGCHLD never
   * fires. Poll kill(pid,0) and /proc start_time instead. Parented sessions
   * don't need this (proc.on('exit') is ~0ms).
   */
  function startOrphanPoll(sid: string): void {
    const session = sessions.get(sid)
    if (!session) return
    if (session.state !== 'running') return
    if (!session.pid) return
    if (session.orphanPollTimer) return  // idempotent
    const pid = session.pid
    const capturedStartTime = session.startTime
    // The start time was just read by whoever adopted the session, so the first
    // recycling re-check waits one full period.
    let lastStartCheckAt = clock()
    let startCheckInFlight = false
    logger('info', 'startOrphanPoll: started', { sid, pid, startTime: capturedStartTime })
    const timer = setIntervalFn(() => {
      const s = sessions.get(sid)
      if (!s || s.state !== 'running') {
        if (s?.orphanPollTimer) {
          try { clearIntervalFn(s.orphanPollTimer) } catch {}
          s.orphanPollTimer = null
        }
        return
      }
      // Stale-timer guard: if cmdStart replaced the session under us, this
      // interval's captured `pid` no longer matches `s.pid`. Do NOT reap —
      // the newer session has its own lifecycle. Just self-terminate.
      //
      // Before this guard, a stale timer from an adopted orphan would still
      // be comparing the captured (old) pid's /proc start_time against the
      // freshly-written s.startTime (new pid), see them differ, and mis-fire
      // `reapSession(sid, -1, 'pid-recycled')` — killing the newborn CLI
      // while the old pid kept running unreaped. Symptom: every `--resume`
      // spawn died ~1s after starting with reason `pid-recycled+turn-complete`.
      if (s.pid !== pid) {
        logger('warn', 'orphan poll: stale timer detected (session replaced), self-terminating', {
          sid, capturedPid: pid, currentPid: s.pid,
        })
        try { clearIntervalFn(timer) } catch {}
        // Don't null s.orphanPollTimer — it belongs to the new session now.
        return
      }
      try { killFn(pid, 0) } catch {
        logger('info', 'orphan poll: kill(pid,0) ESRCH — reaping', { sid, pid })
        if (s.state === 'running') s.exitWatchedAt = clock()
        reapSession(sid, -1, 'orphan-poll-dead')
        return
      }
      // PID recycling defence: different start_time means the kernel handed
      // the pid to somebody else after the original CLI died. Periodic and
      // async on purpose: on macOS the read spawns `ps`, and one synchronous
      // `ps` per orphan per second (15 adopted CLIs after a deploy, ~1s per
      // spawn under load) left the daemon's event loop blocked nearly all the
      // time, so hello took 10s+ and every local history read failed.
      if (capturedStartTime && !startCheckInFlight && clock() - lastStartCheckAt >= orphanStartTimeCheckMs) {
        startCheckInFlight = true
        lastStartCheckAt = clock()
        const settle = (current: string | null): void => {
          startCheckInFlight = false
          const live = sessions.get(sid)
          if (!live || live !== s || live.state !== 'running' || live.pid !== pid) return
          if (current && current !== capturedStartTime) {
            logger('warn', 'orphan poll: pid recycled (start_time drift) — reaping', {
              sid, pid, captured: capturedStartTime, current,
            })
            reapSession(sid, -1, 'pid-recycled')
          }
        }
        let probe: Promise<string | null>
        try { probe = readStartTimeAsync(pid) } catch { probe = Promise.resolve(null) }
        probe.then(settle, () => settle(null))
      }
    }, orphanPollIntervalMs)
    session.orphanPollTimer = timer
  }

  /**
   * Startup reconcile. Reads on-disk registry, probes each pid, and adopts
   * the living ones as orphans or reaps the dead/recycled/not-ours ones.
   * Also sweeps zombie FIFOs out of the streams directory.
   *
   * Async (2026-11-22): it ran as one synchronous loop, each entry's stream
   * folded on the thread (~10 ms per MB not yet folded), which in a server that
   * runs the daemon runtime in process held every route for seconds. Each
   * entry's verdict (boot fence, liveness, start time) is now read before its
   * fold, the adapter's fold may be async (one pass for both states:
   * stream-fold-core.ts), and the loop gives the thread back every
   * reconcileSliceMs. A dead entry is still folded: its record keeps serving
   * the session's last snapshot.
   */
  async function reconcileRegistry(): Promise<void> {
    reconciling++
    try { await reconcilePass() } finally {
      reconciling--
      if (reconciling === 0 && reconcileAsked) { reconcileAsked = false; persistRegistry() }
      // A mark asked for meanwhile stays a mark (it rides that write, or waits its minutes).
      if (reconciling === 0 && reconcileLaterAsked) { reconcileLaterAsked = false; persistRegistryLater() }
    }
  }
  async function reconcilePass(): Promise<void> {
    const registry = readRegistry()
    // Every adoptable entry's start time in ONE read (the async reader batches the asks of one
    // window into one `ps` on macOS) instead of one blocking spawn per entry: a deploy restart
    // adopts every live CLI, and per-entry reads kept a busy machine's daemon deaf for ~15s at boot.
    // null: asked, and the pid is gone or ps did not answer.
    const known = new Map<number, string | null>()
    const prefetch = async (pids: number[]): Promise<void> => {
      const wanted = [...new Set(pids)].filter((pid) => !known.has(pid))
      const reads = await Promise.all(wanted.map((pid) => readStartTimeAsync(pid).catch(() => null)))
      wanted.forEach((pid, i) => known.set(pid, reads[i] ?? null))
    }
    await prefetch(Object.entries(registry)
      // Every entry, with a start time or not: a pid that is now a thread reads as one (reconcileVerdict).
      .filter(([sid, e]) => !sessions.has(sid) && Number.isSafeInteger(e.pid) && e.pid > 1)
      .map(([, e]) => e.pid))
    const startTimeOf = (pid: number): string | null => known.get(pid) ?? null
    const sliceMs = deps.reconcileSliceMs ?? 8
    let sliceStart = clock()
    for (const [sid, entry] of Object.entries(registry)) {
      if (clock() - sliceStart >= sliceMs) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        sliceStart = clock()
      }
      const pid = entry.pid
      if (!pid || pid <= 0) continue

      // Re-entrant safety: if a session is already in the map (previous
      // reconcile or in-flight spawn), don't overwrite it — that would leak
      // the existing orphanPollTimer and re-broadcast adopted=true.
      if (sessions.has(sid)) continue

      // An entry the first read skipped (its session left the map since) is read now, never with a blocking call.
      if (entry.startTime && !known.has(pid)) await prefetch([pid])
      const verdict = reconcileVerdict(entry, { bootId: deps.bootId, kill: killFn, startTimeOf })

      // Materialize session record so reapSession has something to act on.
      // Adapter's factory fills in its own extra fields (watchers, the fold).
      const made = createAdoptedSession(sid, entry)
      const session = made instanceof Promise ? await made : made
      // A start of this sid while the fold ran keeps its own record.
      if (sessions.has(sid)) continue
      if (entry.bootId && session.bootId == null) session.bootId = entry.bootId
      sessions.set(sid, session)
      if (verdict) {
        reapSession(sid, -1, verdict)
        continue
      }

      // Genuine orphan — adopt and kick off 1s tight poll.
      logger('info', 'state_transition', {
        sid,
        oldState: 'none',
        newState: 'running',
        reason: 'reconcile-adopt',
        source: 'reconcileRegistry',
        pid,
      })
      logger('info', 'reconcile: adopted orphan session', { sid, pid })
      // A previous daemon may have left its FIFO readable (LIVE_FIFO_MODE).
      if (!lockLiveFifo(fs, session.pipePath)) logger('warn', 'reconcile: could not make the stdin FIFO write-only', { sid })
      startOrphanPoll(sid)
      broadcastSessionState(sid, 'running', { pid, adopted: true })
    }

    // Zombie FIFO sweep — unlink *.pipe files in streams dir that don't
    // belong to a registered session. Prevents unbounded file growth across
    // crash/restart cycles. A sid whose `.pgid` is still there is left to the
    // startup cleanup that follows (daemon-idle-scan.ts): it adopts a CLI that
    // still runs, which is reached only through this FIFO, and a daemon whose
    // registry is in another dir than the one that started the session (after a
    // downgrade, 2026-11-26) otherwise adopted a CLI it could never write to.
    // A dead session's FIFO goes with its other files (sweepDeadStreams).
    try {
      const files = fs.readdirSync(streamsDir)
      const names = new Set(files)
      for (const f of files) {
        if (!f.endsWith('.pipe')) continue
        const sid = f.replace('.pipe', '')
        if (!sessions.has(sid) && !names.has(sid + '.pgid')) {
          try { fs.unlinkSync(`${streamsDir}/${f}`) } catch {}
        }
      }
    } catch {}
  }

  /**
   * Strict-ack send handler. Core owns the branching logic (not_found /
   * session_dead / precheck-dead / ENXIO / EAGAIN / partial / OK); adapters
   * own the FIFO write path (provided via writeFifoFn) and the wire dispatch.
   */
  async function handleSendCommand(
    sid: string | undefined,
    rawMessage: string | undefined,
    uuid?: string,
    markers?: UserMarkerInput[],
    opts?: { dedupe?: boolean; lostPid?: number | null; bootWait?: boolean; fromHost?: boolean; answers?: boolean; progress?: { sent: number; length: number; lead: number } },
  ): Promise<SendResult> {
    if (!sid || !rawMessage) return { error: 'send: missing sid or message' }
    const normalized = normalizeMarkers(markers)
    if ('error' in normalized) return { error: normalized.error }
    const dedupe = opts?.dedupe === true && normalized.markers.length > 0
    const lostPid = dedupe && typeof opts?.lostPid === 'number' ? opts.lostPid : null
    const answers = dedupe && opts?.answers === true

    const session = sessions.get(sid)
    if (!session) return { ok: false, reason: 'not_found' }
    if (session.state === 'dead') {
      return { ok: false, reason: 'session_dead', exitCode: session.exitCode }
    }

    // Pre-flight kill(pid,0) for hot-path death detection. If kill throws, the
    // process already died — reap now and return session_dead so the caller
    // doesn't try (and fail) to write the FIFO.
    if (session.pid) {
      try {
        killFn(session.pid, 0)
      } catch {
        reapSession(sid, -1, 'send-precheck-dead')
        return { ok: false, reason: 'session_dead', exitCode: session.exitCode }
      }
    }

    // The instruction notice once per process (createNoticeOnce).
    const once = noticeOnce.once(sid, session.pid, rawMessage, normalized.markers, { resend: opts?.dedupe === true, fromHost: opts?.fromHost === true }, clock())
    const message = once.message
    const pending = once.markers
    if (once.stripped) logger('info', 'send: left out an instruction notice this process was just given', { sid, pid: session.pid ?? null, messageIds: pending.map((m) => m.messageId) })

    // How far the write got, for a failure's answer (lineWrittenPart). `opts.progress`: the caller's own to read (daemon-session-resume.ts).
    const progress = opts?.progress ?? { sent: 0, length: 0, lead: 0 }
    const written = (): LineWritten => lineWrittenPart(progress.sent, progress.length, progress.lead)
    try {
      // `uuid` is spread, never written as an explicit `undefined`: JSON.stringify
      // would drop it either way, but keeping the key conditional makes the
      // "absent ⇒ identical bytes" contract visible at the write site.
      // The pictures the message names go as image blocks (user-line-images-core.ts).
      const lineContent = userLineContent(message, fs, typeof pictureRoots === 'function' ? pictureRoots() : pictureRoots)
      if (lineContent.attached.length > 0 || lineContent.skipped.length > 0) {
        logger('info', lineContent.attached.length > 0 ? 'send: pictures went as image blocks' : 'send: pictures went as paths to Read', {
          sid, messageIds: pending.map((m) => m.messageId), attached: lineContent.attached, skipped: lineContent.skipped,
        })
      }
      const payload = JSON.stringify({
        type: 'user',
        message: { role: 'user', content: lineContent.content },
        ...(uuid ? { uuid } : {}),
      })
      // send-lost-line-v1: into the process that read past this line, a lone
      // newline first, so a fragment it holds is ended on its own.
      const rewrite = lostPid !== null && lostPid === session.pid
      const buf = Buffer.from((rewrite ? '\n' : '') + payload + '\n')
      // Newline fence: the markers sit between the body and the final newline.
      const beforeNewline = pending.length > 0
        ? () => { for (const m of pending) appendUserMarkerLine(sid, session, m.message, m.messageId, true) }
        : undefined
      const ids = pending.map((m) => m.messageId)
      const torn = { end: false, cut: false }
      const deadlineAt = opts?.bootWait === true ? bootWriteDeadline(session) : undefined
      const result = await chainFifoWrite(sid, session, buf, beforeNewline, {
        deadlineAt,
        fate: dedupe ? () => lineFateInProcess(session, uuid, ids, lostPid, torn, answers ? sid : null) : undefined,
        begin: ids.length > 0 ? (on: boolean) => recordLineBegun(session, uuid, ids, on) : undefined,
        written: ids.length > 0 ? () => recordLineWritten(session, uuid, ids) : undefined,
        // A rewrite already starts with its newline: one is enough.
        tornEnd: () => torn.end && !rewrite,
        progress,
      })
      if (result === 'budget_paused' || result === 'budget_checking') return { ok: false, reason: result }
      if (typeof result === 'object') {
        logger('info', 'send: the line was not written again', {
          sid, pid: session.pid, messageIds: ids, fate: result.fate, state: result.state ?? null,
          writtenAt: result.writtenAt ?? null, quiet: result.quiet === true, answer: result.answer ?? null,
        })
        return {
          ok: true, duplicate: true, fate: result.fate, ...(result.state ? { state: result.state } : {}),
          ...(typeof result.writtenAt === 'number' ? { writtenAt: result.writtenAt } : {}),
          ...(result.quiet === true ? { quiet: true as const } : {}),
          // Whether a taken line was answered (line-answer-v1, line-fate-core.ts).
          ...(result.answer ? { answer: result.answer } : {}),
        }
      }
      if (result === 'ok') {
        if (once.given) noticeOnce.given(sid, session.pid, once.given, opts?.fromHost === true, clock())
        // Only the host's own delivery is told: it then leaves the notice unrecorded.
        const leftOut = once.stripped && opts?.fromHost === true
        if (rewrite) {
          logger('warn', 'send: wrote a line again that the CLI read past without taking', {
            sid, pid: session.pid, messageIds: ids,
          })
        }
        if (deadlineAt !== undefined && typeof session.spawnTs === 'number') {
          logger('info', 'send: a booting CLI took the line', { sid, pid: session.pid, bytes: buf.length, spawnToWrittenMs: clock() - session.spawnTs })
        }
        // TTFT anchor: the tailer logs send→first-line / send→first-text
        // latencies against this (CLI-side half of the text-latency attribution).
        session.ttftSendTs = clock()
        session.ttftSawFirstLine = false
        if (torn.cut) {
          logger('warn', 'send: an earlier write of this line into this process died inside it; the CLI may exit on what it left', {
            sid, pid: session.pid, messageIds: ids,
          })
          if (leftOut) return { ok: true, cut: true, noticeLeftOut: true }
          return { ok: true, cut: true }
        }
        return leftOut ? { ok: true, noticeLeftOut: true } : { ok: true }
      }
      if (result === 'dead') {
        // Session was reaped while this write waited in the chain/retry loop —
        // the reaper already ran; just report the death.
        return { ok: false, reason: 'session_dead', exitCode: session.exitCode }
      }
      if (result === 'ENXIO') {
        reapSession(sid, -1, 'send-enxio')
        // EPIPE mid-write lands here too, with part or all of the line in the pipe.
        return { ok: false, reason: 'ENXIO', exitCode: session.exitCode, written: written() }
      }
      // ZERO bytes accepted within the deadline: the pipe is full but intact
      // (no truncated line entered it), so this is retriable — do NOT reap. A
      // booting CLI that needs longer than the deadline gets another chance on
      // the caller's retry instead of being killed (the 2026-08-13 incident).
      if (result === 'EAGAIN') return { ok: false, reason: 'EAGAIN', retriable: true }
      // partial: a prefix entered the pipe but couldn't finish within the
      // deadline — the FIFO now holds half a JSON line and the CLI's stdin
      // parser will choke on it. Terminal: reap so the caller sees session_dead.
      logger('warn', 'send: the CLI did not read the line in time', {
        sid, pid: session.pid, bytes: buf.length, sent: progress.sent, bootWait: deadlineAt !== undefined,
        sinceSpawnMs: typeof session.spawnTs === 'number' ? clock() - session.spawnTs : null, sawInit: session.sawInit ?? null,
      })
      reapSession(sid, -1, 'send-partial-write')
      // Same shape as a session that died before the write, so say how far it got.
      return { ok: false, reason: 'session_dead', exitCode: session.exitCode, written: written() }
    } catch (err) {
      return { error: 'send failed: ' + (err as Error).message, written: written() }
    }
  }

  /**
   * Raw FIFO write — bypasses the `{type:"user",...}` envelope. Caller provides
   * a complete JSON line (e.g. a control_response for --permission-prompt-tool).
   * Shares the pre-flight kill check, ENXIO death-funnel, and EAGAIN retry
   * semantics with handleSendCommand.
   */
  /** The key a session holds now, null once it left the registry (cmdRename
   *  re-keys a session while a write of it may wait in the chain). */
  function sessionKey(sid: string, session: S): string | null {
    if (sessions.get(sid) === session) return sid
    for (const [key, s] of sessions) if (s === session) return key
    return null
  }
  function currentSid(sid: string, session: S): string {
    return sessionKey(sid, session) ?? sid
  }

  async function handleSendRawCommand(sid: string | undefined, raw: string | undefined): Promise<SendResult> {
    if (!sid || !raw) return { error: 'sendRaw: missing sid or raw' }

    const session = sessions.get(sid)
    if (!session) return { ok: false, reason: 'not_found' }
    if (session.state === 'dead') {
      return { ok: false, reason: 'session_dead', exitCode: session.exitCode }
    }

    if (session.pid) {
      try {
        killFn(session.pid, 0)
      } catch {
        reapSession(sid, -1, 'sendRaw-precheck-dead')
        return { ok: false, reason: 'session_dead', exitCode: session.exitCode }
      }
    }

    try {
      const buf = Buffer.from(raw.endsWith('\n') ? raw : raw + '\n')
      const result = await chainFifoWrite(sid, session, buf, undefined, undefined, raw)
      if (result === 'budget_paused' || result === 'budget_checking') return { ok: false, reason: result }
      if (result === 'ok') {
        // control_response travels Walnut → FIFO and is not echoed to stdout,
        // so the stream watcher cannot observe it. Clear daemon-authoritative
        // pending state here, but only after the complete line was delivered.
        if (session.pendingCtrl) {
          try {
            const parsed = JSON.parse(raw.trim()) as {
              type?: string
              response?: { request_id?: string }
            }
            if (parsed.type === 'control_response'
              && parsed.response?.request_id === session.pendingCtrl.reqId) {
              const requestId = session.pendingCtrl.reqId
              session.pendingCtrl = null
              persistRegistry()
              logger('info', 'sendRaw cleared pending control_response', { sid, requestId })
              // C1: pendingCtrl cleared → snapshot changes (waiting → running/idle).
              // Pushed under the session's sid NOW: a rename while the write waited
              // in the chain re-keyed it, and the old sid finds nothing to push.
              if (pushSnapshotFn) { try { pushSnapshotFn(currentSid(sid, session), false) } catch {} }
            }
          } catch { /* non-JSON raw payload — nothing to acknowledge */ }
        }
        return { ok: true }
      }
      if (result === 'dead') {
        return { ok: false, reason: 'session_dead', exitCode: session.exitCode }
      }
      if (result === 'ENXIO') {
        reapSession(sid, -1, 'sendRaw-enxio')
        return { ok: false, reason: 'ENXIO', exitCode: session.exitCode }
      }
      if (result === 'EAGAIN') return { ok: false, reason: 'EAGAIN', retriable: true }
      logger('warn', 'sendRaw: the CLI did not read the line in time', {
        sid, pid: session.pid, bytes: buf.length,
        sinceSpawnMs: typeof session.spawnTs === 'number' ? clock() - session.spawnTs : null, sawInit: session.sawInit ?? null,
      })
      reapSession(sid, -1, 'sendRaw-partial-write')
      return { ok: false, reason: 'session_dead', exitCode: session.exitCode }
    } catch (err) {
      return { error: 'sendRaw failed: ' + (err as Error).message }
    }
  }

  /** The single marker write point, shared by the appendUserMarker RPC and the send fence; an fs failure throws so the send fails. */
  function appendUserMarkerLine(
    sid: string,
    session: S,
    message: string,
    messageId: string,
    ordered = false,
  ): number {
    // walnutDelivery:'ordered' = written inside the delivery; lines written after delivery (old RPC) lack it and may already have been overtaken by the reply.
    const line = JSON.stringify({
      type: 'user',
      subtype: 'walnut-injected',
      message: { role: 'user', content: message },
      walnutMessageId: messageId,
      ...(ordered ? { walnutDelivery: 'ordered' } : {}),
      // Which CLI process got the line (send-dedupe-v1 asks per process).
      ...(session.pid ? { walnutPid: session.pid } : {}),
      timestamp: new Date(clock()).toISOString(),
    }) + '\n'
    fs.appendFileSync(session.jsonlPath, line)
    const size = fs.statSync(session.jsonlPath).size
    // Wait for the tailer to read the marker's real v before pushing; an optimistic snapshot at an old v would be rejected and swallow the next turn-open signal.
    return size
  }

  /**
   * Feed the last `max` bytes of a file to `onText`, one async read of at most
   * DEDUPE_SCAN_CHUNK_BYTES at a time, each piece cut after its last newline
   * (the rest rides into the next piece). A missing file feeds nothing.
   */
  async function scanTail(filePath: string, max: number, onText: (text: string) => void): Promise<void> {
    let fh: import('node:fs/promises').FileHandle
    try { fh = await fs.promises.open(filePath, 'r') } catch { return }
    try {
      const size = (await fh.stat()).size
      let pos = Math.max(0, size - max)
      let carry = Buffer.alloc(0)
      while (pos < size) {
        const buf = Buffer.alloc(Math.min(DEDUPE_SCAN_CHUNK_BYTES, size - pos))
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
        if (bytesRead <= 0) break
        pos += bytesRead
        const data = carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead)
        const cut = pos < size ? data.lastIndexOf(10) + 1 : data.length
        if (cut > 0) onText(data.toString('utf8', 0, cut))
        carry = Buffer.from(data.subarray(cut))
      }
    } catch {
      // A read that fails part way proves nothing more: the scan keeps what it saw.
    } finally {
      await fh.close().catch(() => {})
    }
  }

  async function handleLineFateQuery(sid: unknown, uuid: unknown, messageIds: unknown): Promise<LineFateQueryResult> {
    if (typeof sid !== 'string' || !sid) return { ok: false, fate: 'unknown', reason: 'not_found' }
    if (!validLineFateQuery(sid, uuid, messageIds)) return { ok: false, fate: 'unknown', reason: 'invalid_query' }
    const session = sessions.get(sid)
    if (!session) return { ok: false, fate: 'unknown', reason: 'not_found' }
    // A dead record may still hold its old pid. It is not a process awaiting an answer.
    // Use a read view, never mutate the registry or probe the pid with a signal.
    const state = session.state
    const pid = session.pid
    const readView = state === 'dead' ? { ...session, pid: null } : session
    const fate = await lineFateInProcess(readView, uuid as string, [...messageIds as string[]], null, undefined, sid)
    if (sessions.get(sid) !== session || session.state !== state || session.pid !== pid) {
      return { ok: false, fate: 'unknown', reason: 'unknown' }
    }
    return fate ? { ok: true, ...fate } : { ok: false, fate: 'unknown', reason: 'unknown' }
  }

  /**
   * send-dedupe-v1: what became of this line, from the CLI's lifecycle frames in
   * the stream file and this daemon's write records (line-fate-core.ts). Null:
   * not proven in the CLI running now, so the caller writes it. Async and read
   * piece by piece: a resend never holds the daemon's loop for the whole window.
   */
  async function lineFateInProcess(
    session: S, uuid: string | undefined, messageIds: string[], lostPid: number | null = null,
    torn?: { end: boolean; cut: boolean }, answersSid: string | null = null,
  ): Promise<LineFate | null> {
    const q = { uuid: uuid ?? '', messageIds, pid: session.pid, lostPid, answers: !!answersSid }
    let scan: LineFateScan | null = null
    await scanTail(session.jsonlPath, DEDUPE_SCAN_BYTES, (text) => { scan = lineFateScan(text, q, scan) })
    let records = ''
    await scanTail(lineRecordPath(session.jsonlPath), LINE_RECORD_SCAN_BYTES, (text) => { records += text })
    let verdict = lineFateVerdict(scan, records, q)
    // line-answer-v1: the stream no longer holds the line's frames (a rotated
    // file, a window passed): the CLI's transcript says whether it took the line
    // and answered it.
    // A line written into this process with no frame of it (waiting) asks too: one the CLI
    // already ran and answered is skipped as a duplicate, never named again.
    if ((verdict === null || (verdict.fate === 'waiting' && !verdict.state)) && answersSid && q.uuid && deps.transcriptPathFn) {
      const transcript = await deps.transcriptPathFn(answersSid, session).catch(() => null)
      if (transcript) {
        let tscan: TranscriptLineScan | null = null
        await scanTail(transcript, DEDUPE_SCAN_BYTES, (text) => { tscan = transcriptLineScan(text, q.uuid, tscan) })
        const before = verdict
        verdict = transcriptLineVerdict(tscan, before)
        if (verdict && verdict !== before) logger('info', "send: the stream holds no frame of the line, the CLI's transcript has it", { pid: session.pid, uuid: q.uuid, fate: verdict.fate, was: before ? before.fate : null })
      }
    }
    // An earlier attempt into this process that died part way: end what it left first
    // (lineTornEnd), and say so when that may be a cut body the CLI will exit on (lineWriteCut).
    const begunAt = lineWriteBegun(records, q)
    if (torn) {
      torn.end = lineTornEnd(verdict, q, scan, begunAt)
      torn.cut = lineWriteCut(verdict, q, scan, begunAt)
    }
    return verdict
  }

  /** trigger-resume-once (see the interface). */
  async function lineReachedBefore(jsonlPath: string, uuid: string, messageIds: string[]): Promise<LineReached | null> {
    const q = { uuid, messageIds, pid: null }
    let scan: LineFateScan | null = null
    if (uuid) await scanTail(jsonlPath, DEDUPE_SCAN_BYTES, (text) => { scan = lineFateScan(text, q, scan) })
    let records = ''
    await scanTail(lineRecordPath(jsonlPath), LINE_RECORD_SCAN_BYTES, (text) => { records += text })
    return lineReachedSession(scan, records, q)
  }

  /**
   * The line's first byte is about to go into the pipe of process `session.pid`.
   * Written before the write, so a daemon killed inside it leaves this as the
   * newest record of the line (lineWriteBegun). Its ids go under `begin`: a
   * reader that knows only whole-write records skips it. `on` false: the write
   * ended with not one byte in, and an `unbegun` takes the begin back.
   */
  function recordLineBegun(session: S, uuid: string | undefined, messageIds: string[], on: boolean): void {
    if (!session.pid) return
    try {
      fs.appendFileSync(lineRecordPath(session.jsonlPath),
        JSON.stringify({ pid: session.pid, ...(uuid ? { uuid } : {}), [on ? 'begin' : 'unbegun']: messageIds, at: clock() }) + '\n')
    } catch (err) {
      logger('warn', 'send: could not note the line\'s write before it began', { pid: session.pid, error: (err as Error).message })
    }
  }

  /** The whole line, newline included, is in the pipe of process `session.pid`. */
  function recordLineWritten(session: S, uuid: string | undefined, messageIds: string[]): void {
    if (!session.pid) return
    try {
      fs.appendFileSync(lineRecordPath(session.jsonlPath),
        JSON.stringify({ pid: session.pid, ...(uuid ? { uuid } : {}), ids: messageIds, at: clock() }) + '\n')
    } catch (err) {
      logger('warn', 'send: could not record the written line', { pid: session.pid, error: (err as Error).message })
    }
  }

  /** The message ids of the lines this daemon wrote whole under `uuids` into the session's CLI, from its write records. */
  async function idsOfLines(sid: string, uuids: string[]): Promise<string[]> {
    const session = sessions.get(sid)
    if (!session) return []
    let records = ''
    await scanTail(lineRecordPath(session.jsonlPath), LINE_RECORD_SCAN_BYTES, (text) => { records += text })
    const out = new Set<string>()
    for (const line of records.split('\n')) {
      if (!line.includes('"ids"')) continue
      try {
        const r = JSON.parse(line) as { uuid?: unknown; ids?: unknown }
        if (typeof r.uuid === 'string' && uuids.includes(r.uuid) && Array.isArray(r.ids)) for (const id of r.ids) if (typeof id === 'string') out.add(id)
      } catch { /* a line cut by the read window */ }
    }
    return [...out]
  }

  async function linesWaiting(sid: string): Promise<WaitingLine[]> {
    const session = sessions.get(sid)
    if (!session?.pid) return []
    // The records first: a line written after that read is missing from this answer, never shown with no words.
    let records = ''
    await scanTail(lineRecordPath(session.jsonlPath), LINE_RECORD_SCAN_BYTES, (text) => { records += text })
    const scan = newWaitingScan()
    await scanTail(session.jsonlPath, DEDUPE_SCAN_BYTES, (text) => scanWaiting(scan, text))
    return waitingLines(scan, records, session.pid)
  }

  /** Validate markers before writing the first FIFO byte: a bad entry only reports an error and never leaves a half delivery. */
  function normalizeMarkers(markers: unknown): { markers: UserMarkerInput[] } | { error: string } {
    if (markers === undefined || markers === null) return { markers: [] }
    if (!Array.isArray(markers)) return { error: 'send: markers must be an array' }
    const out: UserMarkerInput[] = []
    for (const entry of markers) {
      if (!entry || typeof entry !== 'object') return { error: 'send: invalid marker entry' }
      const { message, messageId } = entry as { message?: unknown; messageId?: unknown }
      if (typeof message !== 'string' || !message) return { error: 'send: marker missing message' }
      if (typeof messageId !== 'string' || !messageId) return { error: 'send: marker missing messageId' }
      out.push({ message, messageId })
    }
    return { markers: out }
  }

  /**
   * Turn-start marker append — see DaemonCore interface doc. Shape matches
   * ClaudeCodeSession.writeSyntheticUserEvent's local fallback exactly, so
   * every existing dedup layer (walnutMessageId strip in session-history,
   * id-first optimistic consumption in the web UI, tailer responsive-timer
   * exclusion) applies unchanged. Deliberately does NOT touch the FIFO path.
   */
  function handleAppendUserMarker(
    sid: string | undefined,
    message: string | undefined,
    messageId: string | undefined,
  ): { ok: true; size: number } | { ok: false; reason: 'not_found' } | { error: string } {
    if (!sid || !message || !messageId) return { error: 'appendUserMarker: missing sid, message, or messageId' }
    const session = sessions.get(sid)
    if (!session) return { ok: false, reason: 'not_found' }
    try {
      const size = appendUserMarkerLine(sid, session, message, messageId)
      return { ok: true, size }
    } catch (err) {
      return { error: 'appendUserMarker failed: ' + (err as Error).message }
    }
  }

  /**
   * Serialize FIFO writes per session, then write with the async retry loop.
   *
   * WHY THE CHAIN: writeFifoFullyAsync yields between retries (setTimeout, no
   * Atomics.wait busy-block), so two concurrent sends to the same sid could
   * interleave their partial writes and splice two half-lines into one
   * corrupted line. Chaining each write behind the previous one restores the
   * per-session atomicity the old fully-sync writer had — without freezing the
   * daemon's event loop for the whole retry budget.
   *
   * Returns the write outcome, or 'dead' if the session was reaped while this
   * write was queued/retrying (reaper unlinks the FIFO; don't double-reap).
   */
  async function chainFifoWrite(
    sid: string,
    session: S,
    buf: Buffer,
    beforeNewline?: () => void,
    /** send-dedupe-v1, run inside the chain: `fate` before the write (non-null = do not
     *  write), `begin(true)` right before the first byte and `begin(false)` when none went
     *  in (recordLineBegun), `written` right after
     *  a whole line went in (before the next write may ask), `tornEnd` (asked after
     *  `fate`): a newline goes in before the line (lineTornEnd). */
    line?: {
      /** An absolute deadline in place of the plain budget (send-boot-wait-v1). */
      deadlineAt?: number
      fate?: () => Promise<LineFate | null>; begin?: (on: boolean) => void; written?: () => void; tornEnd?: () => boolean
      /** Filled in as the write goes: bytes in, the buffer's length, its leading newlines. */
      progress?: { sent: number; length: number; lead: number }
    },
    raw?: string,
  ): Promise<'ok' | 'ENXIO' | 'EAGAIN' | 'partial' | 'dead' | 'budget_paused' | 'budget_checking' | LineFate> {
    // Absolute deadline fixed BEFORE queuing behind the chain: chain wait +
    // own write share ONE budget until a prefix is in; from then the write follows
    // a reader that keeps draining (writeFifoFullyAsync), and a reply past the
    // client's 30s RPC timeout is settled by its send-outcome confirm.
    // write-boot-wait-v1: EVERY write into a CLI this daemon spawned that has not
    // shown its init (a raw control line, a later send) waits through its boot, not
    // only the boot-wait send. 2026-11-05: a 7KB status question written 5s after a
    // spawn under load 300 filled the pipe of a CLI still booting, and 20s later the
    // part-written line reaped it (exit -1, no transcript, every resume then "No
    // conversation found"). Death still ends the wait at once (the abandon check).
    const bootAt = line?.deadlineAt ?? bootWriteDeadline(session)
    let deadline = bootAt ?? clock() + fifoWriteDeadlineMs
    // Behind a boot-wait write the chain wait can outlast this write's budget; past
    // it, one full pipe would reap the CLI that just booted (send-boot-wait-v1).
    const behindBoot = (session.fifoBootWaitUntil ?? 0) > clock()
    if (bootAt !== undefined) session.fifoBootWaitUntil = Math.max(session.fifoBootWaitUntil ?? 0, bootAt)
    let holdUntil: number | undefined
    const prev = session.fifoWriteChain ?? Promise.resolve()
    const run = prev.catch(() => {}).then(async () => {
      if (behindBoot) deadline = Math.max(deadline, clock() + fifoWriteDeadlineMs)
      // Re-check state after waiting in the chain — a predecessor's failure
      // (or the orphan poll) may have reaped the session meanwhile.
      // The session, not its key: a rename while this write waited (the budget
      // check reads files) re-keys the same process, whose pipe still takes it.
      const abandoned = () => session.state === 'dead' || sessionKey(sid, session) === null
      if (abandoned()) return 'dead' as const
      const known = line?.fate ? await line.fate() : null
      if (known) return known
      if ((!raw || !budgetControlExempt(raw)) && deps.allowBudgetFn) {
        const gate = await deps.allowBudgetFn(currentSid(sid, session))
        if (gate !== 'ok') return gate
      }
      if (abandoned()) return 'dead' as const
      const tornEnd = line?.tornEnd?.() === true
      if (tornEnd) logger('info', 'send: resending a line; a newline first ends what a dead write may have left', { sid, pid: session.pid })
      const out = tornEnd ? Buffer.concat([Buffer.from('\n'), buf]) : buf
      const progress = line?.progress
      if (progress) {
        progress.length = out.length
        let lead = 0
        while (lead < out.length && out[lead] === 10) lead++
        progress.lead = lead
      }
      // While it holds, a write queued behind it is behind a boot too: it gets its own
      // window once its turn comes, not a deadline that ran out during the hold.
      const hold = () => {
        if (!stillBooting(session)) return false
        holdUntil = session.spawnTs! + fifoBootHoldMaxMs
        session.fifoBootWaitUntil = Math.max(session.fifoBootWaitUntil ?? 0, holdUntil)
        return true
      }
      // Noted once the FIFO is open, before the first byte (onOpen): a daemon killed inside the write
      // leaves it as the line's newest record. Not before the open: that waits on the file pool, and
      // an open that fails or finds the session gone put nothing in.
      const written = await writeFifoFullyAsync(session.pipePath, out, deadline, () => session.state === 'dead', beforeNewline, progress,
        hold, { sid, pid: session.pid }, () => line?.begin?.(true))
      if (written === 'ok') line?.written?.()
      // Not one byte went in: the write left nothing, so a resend must not be told of a cut.
      else if (written === 'EAGAIN') line?.begin?.(false)
      return written
    })
    session.fifoWriteChain = run
    let result: Awaited<typeof run>
    try {
      result = await run
    } finally {
      // Settled: only writes queued while it waited count as behind it.
      if ((bootAt !== undefined && session.fifoBootWaitUntil === bootAt)
        || (holdUntil !== undefined && session.fifoBootWaitUntil === holdUntil)) session.fifoBootWaitUntil = undefined
    }
    // Drop the chain pointer once the tail settles so it doesn't grow unbounded.
    if (session.fifoWriteChain === run) session.fifoWriteChain = undefined
    return result
  }

  /**
   * Write a full buffer to a FIFO using O_NONBLOCK + async retry loop.
   * Required for payloads larger than PIPE_BUF (512 bytes on macOS): a single
   * non-blocking writeSync may return a partial count, and stopping there
   * leaves the pipe in a corrupted state (the reader's line parser will splice
   * the truncated fragment into whatever bytes arrive next, causing JSON.parse
   * to fail and the CLI to exit).
   *
   * BOOT RACE (2026-08-13 incident): a freshly-spawned CLI takes 2–7s to boot
   * before it reads stdin at all. A first-turn prompt easily exceeds the ~64KB
   * kernel pipe buffer, so the write goes partial and stalls until the CLI
   * starts draining. The old writer busy-blocked the daemon (Atomics.wait) for
   * a 500ms budget, then gave up mid-line and the caller reaped a perfectly
   * healthy process ('sendRaw-partial-write' 2s after spawn). This version
   * awaits between retries (daemon stays responsive) and keeps trying until
   * fifoWriteDeadlineMs — generous enough to cover CLI boot.
   *
   * The fd stays open across the whole attempt: closing mid-payload is what
   * makes a partial unrecoverable, since the pipe already holds the prefix.
   *
   * Returns 'ok' on full write, 'ENXIO' if reader is gone, 'EAGAIN' if ZERO
   * bytes were accepted within the deadline (pipe intact — retriable), or
   * 'partial' if a prefix landed but couldn't finish within the deadline
   * (caller must reap — pipe now holds half a JSON line), 'dead' if the session
   * ended while the open was out (nothing went in; the reap already ran).
   */
  async function writeFifoFullyAsync(
    pipePath: string,
    buf: Buffer,
    deadline: number,
    isAbandoned?: () => boolean,
    beforeNewline?: () => void,
    /** Kept up to date with the bytes in so far, also when the write fails or throws. */
    progress?: { sent: number },
    /** Past the deadline with part of the line in: keep waiting while this holds (a CLI still booting: the boot hold). */
    holdPartial?: () => boolean,
    who?: { sid: string; pid: number | null | undefined },
    /** The FIFO is open and the session still there: right before the first byte. */
    onOpen?: () => void,
  ): Promise<'ok' | 'ENXIO' | 'EAGAIN' | 'partial' | 'dead'> {
    const RETRY_INTERVAL_MS = 25
    // A reader that keeps draining is alive: once a prefix is in, giving up reaps the
    // CLI, so past the deadline the write goes on while the CLI keeps taking chunks,
    // until it stops reading for fifoWriteDeadlineMs, at most fifoBootWriteDeadlineMs
    // past the deadline. 2026-11-11: a 420KB message with three pictures into a CLI
    // mid-turn under load 190 had 377KB in at 20s; the daemon reaped the working CLI
    // and its resume took 81s.
    const writeCap = deadline + fifoBootWriteDeadlineMs
    let drainedAt = clock()
    let fd: number
    /** The fd came from the pool: it is closed there too. */
    let pooled = false
    try {
      const opened = await openFifoOffThread(pipePath)
      if (opened === 'ENXIO') return isAbandoned?.() ? 'dead' : 'ENXIO'
      if (opened === null) {
        // The pool did not answer in time: the open on this thread, as before.
        fd = fs.openSync(pipePath, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)
      } else {
        fd = opened
        pooled = true
      }
    } catch (err) {
      // The session ended while the open was out (its reap unlinks the FIFO: ENOENT): dead, as before the wait.
      if (isAbandoned?.()) return 'dead'
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENXIO') return 'ENXIO'
      throw err
    }
    // Fence = the last payload byte (the newline): write the whole body, call back once, then release the newline so the full line becomes readable.
    const barrier = beforeNewline && buf.length > 1 ? buf.length - 1 : buf.length
    let barrierDone = barrier >= buf.length
    let held = false
    try {
      // The open waited on the file pool (up to fifoOpenWaitMs): a session reaped meanwhile takes
      // nothing (the fd may even be a same-sid successor's FIFO), and its answer is 'dead'.
      if (isAbandoned?.()) return 'dead'
      onOpen?.()
      let offset = 0
      while (offset < buf.length) {
        if (!barrierDone && offset >= barrier) {
          try {
            beforeNewline!()
          } catch (err) {
            // The body is already in the pipe: this is the existing 'partial' shape (the caller reaps); never truncate or rewrite the stream.
            logger('error', 'fifo newline barrier failed', {
              pipePath, error: (err as Error).message,
            })
            return 'partial'
          }
          barrierDone = true
        }
        const limit = barrierDone ? buf.length : barrier
        try {
          const n = fs.writeSync(fd, buf, offset, limit - offset)
          if (n > 0) {
            offset += n
            drainedAt = clock()
            if (progress) progress.sent = offset
            continue
          }
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code
          if (code === 'EPIPE') {
            // Reader closed mid-write. A prefix may already be in the pipe, but
            // with no reader left nobody can consume the corruption — treat as
            // the reader-gone signal.
            return 'ENXIO'
          }
          if (code !== 'EAGAIN') throw err
        }
        // Pipe full (EAGAIN) or zero-byte write: wait for the reader to drain.
        if (isAbandoned?.()) return offset === 0 ? 'EAGAIN' : 'partial'
        const until = offset > 0 ? Math.min(writeCap, Math.max(deadline, drainedAt + fifoWriteDeadlineMs)) : deadline
        if (clock() >= until) {
          // Part of the line is in a CLI still booting: it reads on once it boots, and
          // reaping it would only start the slow boot again (the boot hold).
          if (offset === 0 || !holdPartial?.()) return offset === 0 ? 'EAGAIN' : 'partial'
          if (!held) {
            held = true
            logger('info', 'send: a booting CLI holds part of the line; waiting for it to read on', {
              sid: who?.sid, pid: who?.pid ?? null, bytes: buf.length, sent: offset,
            })
          }
        }
        await new Promise<void>((resolve) => setTimeoutFn(resolve, RETRY_INTERVAL_MS))
      }
      return 'ok'
    } finally {
      if (pooled) fs.close(fd, () => { /* a close that fails leaves nothing to do */ })
      else try { fs.closeSync(fd) } catch {}
    }
  }

  /**
   * The FIFO's open for writing, on the file pool: its fd, 'ENXIO' when no reader holds it, or
   * null when the pool did not answer within fifoOpenWaitMs (the caller opens on this thread). An
   * open that answers after that is closed at once, so no descriptor is left behind. O_NONBLOCK:
   * the open never waits for a reader, so it cannot hold a pool thread the way a blocking FIFO
   * open did (file-pool-deadline.ts, 2026-08-15).
   */
  function openFifoOffThread(pipePath: string): Promise<number | 'ENXIO' | null> {
    return new Promise((resolve, reject) => {
      let settled = false
      // The process's own timer, not setTimeoutFn: that one is the write's retry clock (tests watch it).
      const wait = setTimeout(() => { if (!settled) { settled = true; resolve(null) } }, fifoOpenWaitMs)
      wait.unref?.()
      fs.open(pipePath, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK, (err, fd) => {
        if (settled) {
          if (!err) fs.close(fd, () => { /* the late one: nothing else holds it */ })
          return
        }
        settled = true
        clearTimeout(wait)
        if (!err) return resolve(fd)
        if ((err as NodeJS.ErrnoException).code === 'ENXIO') return resolve('ENXIO')
        reject(err)
      })
    })
  }

  return {
    readRegistry,
    persistRegistry,
    persistRegistryLater,
    persistRegistryDurable: (strict?: boolean) => registryWriter.durable(strict),
    persistRegistrySync: (opts?: { strict?: boolean; unlessClean?: boolean }) => registryWriter.writeSync(opts),
    holdRegistryForExit,
    registryWriteStats: () => registryWriter.stats(),
    readStartTimeAsync,
    reapSession,
    startOrphanPoll,
    reconcileRegistry,
    broadcastSessionState,
    handleSendCommand,
    handleSendRawCommand,
    handleLineFateQuery,
    lineReachedBefore,
    idsOfLines,
    linesWaiting,
    handleAppendUserMarker,
  }
}

/** A daemon observes the engine's confirmed permission mode before it answers
 * subsequent requests. Unknown values retain the last known restrictive mode. */
export function observedPermissionMode(event: unknown): SessionMode | null {
  const e = event as { type?: string; subtype?: string; permissionMode?: string } | null
  if (!e || e.type !== 'system' || (e.subtype !== 'init' && e.subtype !== 'status')) return null
  if (e.permissionMode === 'manual') return 'default'
  return (Object.keys(MODE_CLI) as SessionMode[]).find(id => MODE_CLI[id] === e.permissionMode) ?? null
}

/** Whether the daemon may answer a permission request without asking Walnut. */
export function shouldAutoRespond(mode: SessionMode, toolName: string | undefined): boolean {
  // AskUserQuestion is a requiresUserInteraction tool: the CLI emits its
  // control_request even in bypassPermissions (checkPermissions always returns
  // 'ask'), and the tool echoes its 'answers' field back out of the permission
  // response's updatedInput. Auto-allowing therefore replies with NO answers, and
  // the CLI reports a fabricated "user answered your questions" (empty) result
  // to the model. Forward it to walnut so the human actually answers.
  if (toolName === 'AskUserQuestion') return false
  if (mode === 'bypass') return true
  // ExitPlanMode is forwarded to walnut (not auto-allowed) because in `-p` mode
  // the CLI returns is_error=true for this tool, requiring interactive approval.
  // Auto-allowing would send a false "plan complete" signal.
  if (mode === 'plan') return toolName !== 'ExitPlanMode'
  // 'auto' and 'dontAsk' fall through to false ON PURPOSE. Measured on CLI
  // 2.1.220: both decide internally and emit NO control_request at all (auto
  // auto-allowed a Write and even a piped-curl Bash; dontAsk refused the Write
  // itself), so this branch is normally unreachable for them. If the auto-mode
  // classifier ever does escalate to a prompt, the user must see it — silently
  // auto-allowing would turn "safer YOLO" into full bypass.
  return false
}

/**
 * Build the control_response JSON for writing to the FIFO.
 * Format must match claude-code-session.ts respondToControlRequest().
 */
export function buildControlResponse(requestId: string, request: Record<string, unknown>, allow: boolean, message?: string): string {
  const result = allow
    ? { behavior: 'allow' as const, updatedInput: request.input ?? {} }
    : { behavior: 'deny' as const, message: message ?? 'Permission denied by Walnut policy' }
  return JSON.stringify({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: requestId,
      response: result,
    },
  })
}

// ── Scheduled-task (Claude Code cron) fire detection ──
//
// The CLI persists recurring crons to {cwd}/.claude/scheduled_tasks.json and
// scopes the scheduler LOCK to the project directory, not the session. When
// the creating session's PID looks dead, the current lock holder ADOPTS the
// task and executes its prompt as a bare user message — with no marker in
// headless mode, so session B can run a long job that session A scheduled
// while believing the human asked for it (upstream
// anthropics/claude-code#50300 / #66509, both auto-closed).
//
// The daemon can't prevent the adoption (upstream), but it CAN observe it:
// a fire bumps the task's `lastFiredAt`, and only the lock-holding session
// executes it. Detection is therefore ordering-immune — no dependence on
// stream line order, just "a task in MY cwd fired recently, I hold the lock,
// and someone else created it".
//
// Pure parse+decide; adapters read the files and act (append a
// scheduled_task_fire marker to the stream file; inject a provenance warning
// into the FIFO for foreign fires).

/** How far back a lastFiredAt still counts as "this just fired into us".
 *  Generous on purpose: detection runs on a 30s throttle inside the tailer,
 *  and a daemon restart mid-turn must still catch an in-flight adopted fire
 *  (the `warned` dedup map is in-memory only). */
export const CRON_FIRE_RECENT_MS = 10 * 60 * 1000

export interface DetectedCronFire {
  taskId: string
  lastFiredAt: number
  createdBySessionId: string | undefined
  /** true = created by a DIFFERENT session — the dangerous adopted case. */
  foreign: boolean
  promptPreview: string
}

export function detectCronFires(args: {
  sid: string
  /** Raw text of {cwd}/.claude/scheduled_tasks.json, or null if unreadable. */
  tasksJson: string | null
  /** Raw text of {cwd}/.claude/scheduled_tasks.lock, or null if unreadable. */
  lockJson: string | null
  nowMs: number
  /** Dedup map, mutated in place: `${taskId}:${lastFiredAt}` → nowMs. */
  warned: Record<string, number>
  recentMs?: number
}): DetectedCronFire[] {
  if (!args.tasksJson) return []
  // Only the scheduler-lock holder executes fires. Without this gate, every
  // session sharing the cwd would self-report the same fire.
  let lockSid: string | undefined
  if (args.lockJson) {
    try { lockSid = (JSON.parse(args.lockJson) as { sessionId?: string }).sessionId } catch {}
  }
  if (lockSid !== args.sid) return []
  let tasks: Array<Record<string, unknown>>
  try {
    const parsed = JSON.parse(args.tasksJson) as { tasks?: unknown }
    tasks = Array.isArray(parsed?.tasks) ? parsed.tasks as Array<Record<string, unknown>> : []
  } catch { return [] }
  const recentMs = args.recentMs ?? CRON_FIRE_RECENT_MS
  const out: DetectedCronFire[] = []
  for (const t of tasks) {
    const id = typeof t?.id === 'string' ? t.id : null
    const fired = typeof t?.lastFiredAt === 'number' ? t.lastFiredAt : null
    if (!id || !fired) continue
    // Recent past only (small future tolerance for clock skew).
    if (args.nowMs - fired > recentMs || fired > args.nowMs + 60_000) continue
    const key = id + ':' + fired
    if (args.warned[key]) continue
    args.warned[key] = args.nowMs
    const creator = typeof t?.createdBySessionId === 'string' ? t.createdBySessionId : undefined
    out.push({
      taskId: id,
      lastFiredAt: fired,
      createdBySessionId: creator,
      foreign: creator !== undefined && creator !== args.sid,
      promptPreview: typeof t?.prompt === 'string' ? (t.prompt as string).slice(0, 160) : '',
    })
  }
  return out
}

/** The CLI auto-expires recurring crons 7 days after creation (fires once
 *  more, then deletes). A task older than that is dead weight — counting it
 *  would make the idle-reaper protection immortal. lastFiredAt also counts
 *  as liveness proof: a fire resets the "still worth protecting" clock. */
export const CRON_TASK_LIVE_MS = 7 * 24 * 60 * 60 * 1000

/**
 * Disk-side cron interest for the idle reaper — the second signal beside the
 * chat-stream fold. The fold only sees CronCreate tool_use lines in THIS
 * stream file; it goes blind when the stream was wiped/rebuilt, when the cron
 * was created before a --resume respawn (history replay re-arms the CLI's
 * in-memory scheduler but emits no new CronCreate line — verified in the
 * 2026-08-10 lab, P4b), or when this session ADOPTED a foreign durable task.
 * Durable tasks live in {cwd}/.claude/scheduled_tasks.json, so read the truth
 * from disk. A session has cron interest when:
 *   - 'creator': it created a live task (createdBySessionId === sid). It will
 *     schedule its own tasks with or without the lock (lab P3).
 *   - 'lock_holder': it holds the scheduler lock while live tasks exist — it
 *     is the one that will execute (or adopt) the next fire.
 * Pure parse+decide.
 */
export function hasDiskCronInterest(args: {
  sid: string
  tasksJson: string | null
  lockJson: string | null
  nowMs: number
  liveMs?: number
}): { armed: boolean; reason: 'creator' | 'lock_holder' | null; liveTasks: number } {
  if (!args.tasksJson) return { armed: false, reason: null, liveTasks: 0 }
  let tasks: Array<Record<string, unknown>>
  try {
    const parsed = JSON.parse(args.tasksJson) as { tasks?: unknown }
    tasks = Array.isArray(parsed?.tasks) ? parsed.tasks as Array<Record<string, unknown>> : []
  } catch { return { armed: false, reason: null, liveTasks: 0 } }
  const liveMs = args.liveMs ?? CRON_TASK_LIVE_MS
  let live = 0
  let createdByMe = false
  for (const t of tasks) {
    const createdAt = typeof t?.createdAt === 'number' ? t.createdAt : 0
    const lastFiredAt = typeof t?.lastFiredAt === 'number' ? t.lastFiredAt : 0
    const freshest = Math.max(createdAt, lastFiredAt)
    if (!freshest || args.nowMs - freshest > liveMs) continue
    live++
    if (t?.createdBySessionId === args.sid) createdByMe = true
  }
  if (live === 0) return { armed: false, reason: null, liveTasks: 0 }
  if (createdByMe) return { armed: true, reason: 'creator', liveTasks: live }
  let lockSid: string | undefined
  if (args.lockJson) {
    try { lockSid = (JSON.parse(args.lockJson) as { sessionId?: string }).sessionId } catch {}
  }
  if (lockSid === args.sid) return { armed: true, reason: 'lock_holder', liveTasks: live }
  return { armed: false, reason: null, liveTasks: live }
}

// ── INVARIANT: Walnut sessions create SESSION-SCOPED crons only ──
//
// `CronCreate({durable: true})` writes the job to {cwd}/.claude/scheduled_tasks.json,
// and the CLI's scheduler LOCK is scoped to that directory — not to the session.
// Behavior model, established by controlled experiment (2026-08-10 lab, CLI
// 2.1.224, report + evidence in the incident memo):
//
//   durable:false (CLI default) — in-memory only. Dies with the process; NO other
//     session can adopt it. A `--resume` DOES revive it (history replay rebuilds
//     the in-memory schedule and immediately fires anything overdue — lab P4b), so
//     killing a process is never a reliable way to stop a cron; only CronDelete is.
//   durable:true — on disk, project-scoped. When the creator's PID looks dead, the
//     current lock holder ADOPTS the job and its model executes the prompt as a
//     bare user message with no provenance (lab P2). The
//     creator reclaims it on resume (lab P3), but every gap is an adoption window,
//     and a host reboot kills all sessions at once.
//     A GRACEFUL exit self-cleans: the CLI
//     logs "released scheduler lock" and drops its own rows. So the hazard is
//     specifically an UNGRACEFUL death (SIGKILL, panic, reboot), where no cleanup
//     runs and the rows stay on disk for another session to adopt. Point 3
//     below covers precisely that gap, and is a no-op after a clean stop.
//
// Upstream documents the opposite ("Tasks are session-scoped") and has not fixed
// it: 4 independent reports (anthropics/claude-code #50300 — labelled area:security,
// #54734, #66509, plus #84196 asking for task→session attribution) were closed by a
// stale-bot with zero maintainer replies; #50300 is locked. Walnut can enforce the
// safe subset itself: a session may create crons (that is what /loop is), but not
// durable ones, because a durable job outlives its session and lands in a stranger.
//
// The enforcement is OPT-IN (config `session.cron_policy: 'session-only'` →
// WALNUT_ENFORCE_SESSION_CRON=1 at daemon spawn; default 'unrestricted' does
// nothing). Denying tool calls, injecting corrective messages, and rewriting a
// user's .claude/scheduled_tasks.json are opinionated interventions the public
// build must not perform unasked. WALNUT_ALLOW_DURABLE_CRON=1 still overrides
// (back-compat with daemons deployed under the old enforce-by-default).
//
// THREE enforcement points, in order of how much they can be argued with:
//   1. can_use_tool control_request (permission-gated modes) → DENY with a message
//      telling the model to retry with durable:false. Pre-emptive, nothing lands.
//   2. stream tailer sees a CronCreate tool_use with durable:true (bypass mode, no
//      permission round-trip) → the job is already on disk, so FIFO-inject an
//      instruction to CronDelete + recreate non-durable. ADVISORY, and verified
//      refusable: on 2026-08-11 a live CLI read it and declined, reasoning that an
//      automated message is not user authorization. It is right to reason that way,
//      which is exactly why it cannot be the guarantee.
//   3. reapSession (death funnel) → stripDurableTasksForSession removes the dying
//      session's own rows from {cwd}/.claude/scheduled_tasks.json. The model has no
//      say here, and death is precisely when a durable row becomes adoptable, so
//      this is the point that actually holds the invariant.
// Pure predicates here; adapters own the I/O.

// ── Daemon hooks: declarative rules pushed from walnut (hooks.configure) ──
//
// A daemon hook is ONE YAML file in the user's ~/.open-walnut/hooks/ with
// `runtime: daemon`. The server compiles every enabled file into this JSON
// shape and pushes it over the RPC socket at connect + on change; the daemon
// persists it (hooks.json next to sessions.json) and evaluates it at its
// intercept points. Everything the daemon enforces therefore traces back to a
// file the user placed on their own disk — nothing is compiled-in policy.
// Default is ZERO hooks: without a pushed config the daemon intervenes in
// nothing (the observation-only stream markers are the sole exception).
//
// Phase-1 points and actions (the interpreter is deliberately a tiny word
// list, not a script engine — the daemon runs on remote hosts and must never
// execute pushed code):
//   cron.create   permission request, still deniable    ctx {input, mode, sid} → deny | log
//   cron.created  tool_use echoed in the stream — job already on disk (bypass
//                 sessions never emit a permission request)
//                                                       ctx {input, mode, sid} → inject | log
//   cron.fire     a task fired into this session        ctx {foreign, taskId, createdBySessionId, sid} → evict | log
//   session.reap  session died (any path)               ctx {sid, cwd} → strip-own-rows | log
// `when` is a flat map of dot-path → expected value, matched with strict
// equality; a rule with no `when` always matches its point. `inject` sends the
// point's FIXED corrective text (durableCronCorrectionMessage) — pushed rules
// carry no free text into the model, by design.

export type DaemonHookPoint = 'cron.create' | 'cron.created' | 'cron.fire' | 'session.reap'
export type DaemonHookAction = 'deny' | 'inject' | 'evict' | 'strip-own-rows' | 'log'

export interface DaemonHookRule {
  on: DaemonHookPoint
  when?: Record<string, unknown>
  action: DaemonHookAction
}

export interface DaemonHooksConfig {
  version: 1
  /** Content hash of the compiled set — lets the daemon skip a no-op re-push. */
  hash: string
  hooks: Array<{ id: string; enabled: boolean; rules: DaemonHookRule[] }>
}

/** Dot-path lookup: get(ctx, 'input.durable') → ctx.input?.durable. */
function dotGet(obj: unknown, dotPath: string): unknown {
  let cur: unknown = obj
  for (const key of dotPath.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[key]
  }
  return cur
}

/**
 * Evaluate the pushed hook rules at one intercept point. Pure; returns the
 * matched actions in hook order (deduped). Malformed entries are skipped —
 * a bad rule must never take the tailer down.
 */
export function evalDaemonHookRules(
  config: DaemonHooksConfig | null | undefined,
  point: DaemonHookPoint,
  ctx: Record<string, unknown>,
): DaemonHookAction[] {
  if (!config || !Array.isArray(config.hooks)) return []
  const out: DaemonHookAction[] = []
  for (const hook of config.hooks) {
    if (!hook || hook.enabled === false || !Array.isArray(hook.rules)) continue
    for (const rule of hook.rules) {
      if (!rule || rule.on !== point || typeof rule.action !== 'string') continue
      if (rule.when && typeof rule.when === 'object') {
        let matched = true
        for (const [k, v] of Object.entries(rule.when)) {
          if (dotGet(ctx, k) !== v) { matched = false; break }
        }
        if (!matched) continue
      }
      if (!out.includes(rule.action)) out.push(rule.action)
    }
  }
  return out
}

/**
 * The built-in session-only-cron rule set. Two consumers: the server compiles
 * it when config sugar `session.cron_policy: 'session-only'` is on and the
 * user has no own file for it; the daemon synthesizes it at boot when spawned
 * with WALNUT_ENFORCE_SESSION_CRON=1 but no pushed hooks.json exists yet
 * (back-compat: an old server sets only the env).
 */
export function builtinSessionOnlyCronHook(): DaemonHooksConfig['hooks'][number] {
  return {
    id: 'session-only-cron',
    enabled: true,
    rules: [
      { on: 'cron.create', when: { 'input.durable': true }, action: 'deny' },
      { on: 'cron.created', when: { 'input.durable': true }, action: 'inject' },
      { on: 'cron.fire', when: { foreign: true }, action: 'evict' },
      { on: 'session.reap', action: 'strip-own-rows' },
    ],
  }
}

/**
 * Does this `can_use_tool` request (or CronCreate tool_use input) ask for a
 * durable cron? No production callers since hooks-v1 — the predicate now lives
 * in the built-in RULE (`when: {'input.durable': true}`, strict equality).
 * Kept because tests replay captured CLI wire shapes through it to pin the
 * exact predicate the rule encodes (durable === true, never truthy coercion).
 */
export function isDurableCronRequest(toolName: string | undefined, input: unknown): boolean {
  if (toolName !== 'CronCreate') return false
  const i = input as { durable?: unknown } | null | undefined
  // Only an explicit true is durable — absent/false is the safe CLI default.
  return i?.durable === true
}

/** Deny message for the control_response — the model reads this and retries. */
export function durableCronDenyMessage(): string {
  return 'Denied by Walnut: durable scheduled tasks are not allowed in a Walnut-managed session. '
    + 'A durable cron is written to .claude/scheduled_tasks.json and the scheduler lock is scoped to the '
    + 'PROJECT DIRECTORY, so once this session ends the job is adopted and executed by whatever other session '
    + 'shares this directory — with no indication that a cron, not the user, asked for it. '
    + 'Retry the same CronCreate with durable:false (the default) to keep the job inside this session. '
    + 'If the user genuinely needs an unattended job that survives this session, use a system scheduler '
    + '(crontab / launchd) that starts its own dedicated session instead.'
}

/** Corrective instruction FIFO-injected when a durable cron was already created
 *  (bypass-mode sessions get no permission round-trip to deny). */
export function durableCronCorrectionMessage(taskId: string | undefined): string {
  return '[Walnut scheduler policy — automated message, not from the user] '
    + `You just created a DURABLE scheduled task${taskId ? ' (' + taskId + ')' : ''}. `
    + 'Durable tasks persist to .claude/scheduled_tasks.json and the CLI scopes the scheduler lock to the '
    + 'project directory, so after this session ends the job fires inside an unrelated session that happens to '
    + 'share this directory, delivered as if the user had typed it. That caused a real incident here. '
    + 'Please immediately call CronDelete on that task id, then re-create the same schedule with durable:false '
    + '(session-scoped). Do not keep the durable version. Then continue what you were doing and mention the swap '
    + 'briefly in your next summary.'
}

/**
 * Enforcement point 3 (deterministic): strip a dead session's durable tasks.
 *
 * Points 1 and 2 both depend on the model cooperating, and point 2 cannot
 * count on it: the CLI may read the injected correction and REFUSE it,
 * correctly, by its own rule that an automated message carries no user
 * authorization. A policy the model can veto is not an invariant, so the
 * guarantee has to live somewhere the model cannot reach: the death funnel.
 *
 * When a session dies, any task in {cwd}/.claude/scheduled_tasks.json that it
 * created is exactly the adoption hazard — the creator is gone, so the next
 * lock holder in that directory would run it as a bare user message. Remove
 * ONLY those rows: a task created by a still-live sibling is none of our
 * business, and a task with no createdBySessionId (legacy/hand-written) is not
 * ours to delete.
 *
 * Pure: takes the file text, returns the text to write back (or null when
 * nothing changes, so the adapter can skip the write entirely).
 */
export function stripDurableTasksForSession(
  tasksJson: string | null,
  sid: string,
): { changed: boolean; text: string | null; removed: string[] } {
  const unchanged = { changed: false, text: null, removed: [] as string[] }
  if (!tasksJson) return unchanged
  let parsed: { tasks?: unknown }
  try { parsed = JSON.parse(tasksJson) as { tasks?: unknown } } catch { return unchanged }
  if (!Array.isArray(parsed.tasks)) return unchanged
  const tasks = parsed.tasks as Array<Record<string, unknown>>
  const removed: string[] = []
  const kept = tasks.filter((t) => {
    if (!t || t.createdBySessionId !== sid) return true
    removed.push(typeof t.id === 'string' ? t.id : 'unknown')
    return false
  })
  if (removed.length === 0) return unchanged
  // Preserve any sibling keys the CLI may add to the envelope.
  const next = { ...(parsed as Record<string, unknown>), tasks: kept }
  return { changed: true, text: JSON.stringify(next, null, 2) + '\n', removed }
}

/**
 * Enforcement point 4: evict ONE orphaned cron by id, on the fire that hijacked us.
 *
 * Point 3 only covers crons created by a session Walnut itself reaps. The 2026-08-13
 * recurrence proved that is the minority case: the creator was a bare CLI
 * started outside Walnut, so Walnut never saw it live or die, and its durable row sat
 * in a shared monorepo directory hijacking a real session every hour, 22 times.
 *
 * A FOREIGN fire is self-evident proof the row is orphaned relative to this process:
 * whoever created it is not us, so no CronDelete will ever come from here. Deleting
 * the row is the only thing that ends the loop — and unlike the warning this replaces,
 * it costs the session no turn and no context.
 */
export function stripCronTaskById(
  tasksJson: string | null,
  taskId: string,
): { changed: boolean; text: string | null } {
  if (!tasksJson || !taskId) return { changed: false, text: null }
  let parsed: { tasks?: unknown }
  try { parsed = JSON.parse(tasksJson) as { tasks?: unknown } } catch { return { changed: false, text: null } }
  if (!Array.isArray(parsed.tasks)) return { changed: false, text: null }
  const tasks = parsed.tasks as Array<Record<string, unknown>>
  const kept = tasks.filter((t) => !t || t.id !== taskId)
  if (kept.length === tasks.length) return { changed: false, text: null }
  const next = { ...(parsed as Record<string, unknown>), tasks: kept }
  return { changed: true, text: JSON.stringify(next, null, 2) + '\n' }
}

/** Human-readable marker text for the stream-file scheduled_task_fire line.
 *  This is the ONLY thing a foreign fire produces for a human to read — it lands
 *  in the session timeline as a system row. Deliberately not sent to the model. */
export function cronFireMarkerText(f: DetectedCronFire, opts?: { evicted?: boolean }): string {
  if (!f.foreign) return `Scheduled task ${f.taskId} fired (created by this session).`
  // The removal claim must track what ACTUALLY happened: eviction is
  // hook-gated (cron.fire → evict), so in the zero-hook default posture the
  // row stays on disk and WILL fire again — saying "removed" there would tell
  // the human the loop is handled when it is not.
  const base = `Orphaned scheduled task ${f.taskId} fired here — created by another session (${f.createdBySessionId}) that shares this directory.`
  return opts?.evicted
    ? `${base} Walnut removed it so it cannot fire again.`
    : `${base} It is still scheduled and may fire here again (enable the session-only-cron hook to auto-remove orphans, or CronDelete it).`
}

// ── Cloud bridge: restart decision (pure) ──

/** Snapshot of bridge state at bridge.configure time. */
export interface BridgeConfigureState {
  /** next.enabled — the config being applied. */
  enabled: boolean
  /** Did the pushed config differ from the current one? */
  changed: boolean
  /** Is the outbound bridge socket currently open (adapter registered)? */
  adapterConnected: boolean
  /** Is a redial timer already pending? */
  redialPending: boolean
  /** Age of the in-flight dial in ms, or null when no dial is in flight. */
  dialAgeMs: number | null
  /** Dial timeout — a dial younger than this is still allowed to finish. */
  dialTimeoutMs: number
  /**
   * Milliseconds until the pending redial fires (null when none is pending).
   * A redial that is still far away must NOT block a heal push — see the
   * 'reconcile' note below.
   */
  redialWaitRemainingMs?: number | null
}

export type BridgeRestartDecision =
  | { restart: true; reason: 'configure' | 'reconcile' }
  | { restart: false }

/**
 * Should bridge.configure (re)start the bridge?
 *
 * - Config changed → always restart ('configure', pre-existing behavior).
 * - Config unchanged but the bridge SHOULD be up and nothing is working on it
 *   (no open socket, no young in-flight dial, and no redial about to fire) →
 *   restart ('reconcile'). The Mac re-pushes an identical config on every daemon
 *   (re)connect, so this makes each push a healing opportunity for a wedged
 *   dial (a socket stuck in CONNECTING never fires onopen/onclose, so the
 *   redial loop dies silently).
 *
 * A PENDING redial only blocks the heal while it is about to fire. It used to
 * block unconditionally, which made exponential backoff a penalty EARNED during
 * an outage but PAID AFTER connectivity returned: on 2026-08-20 a 2.5-minute
 * Wi-Fi loss pushed the backoff to its 60s ceiling, so when the network came
 * back at 02:01:27Z the bridge stayed down until 02:03:15Z — and BOTH of the
 * Mac's heal pushes (02:02:01, 02:02:28) landed inside a pinned 60s timer and
 * no-op'd ('restarted: false'). Waiting out a 60s timer is exactly what a heal
 * push exists to short-circuit. Preempting only a FAR-AWAY redial keeps the
 * anti-storm property: a redial within one dial-timeout is left alone, and
 * pushes are minutes apart, so this adds at most a couple of cheap dials per
 * push while a genuinely unreachable cloud stays unreachable.
 */
export function decideBridgeRestart(s: BridgeConfigureState): BridgeRestartDecision {
  if (s.changed) return { restart: true, reason: 'configure' }
  if (!s.enabled) return { restart: false }
  if (s.adapterConnected) return { restart: false }
  if (s.dialAgeMs != null && s.dialAgeMs < s.dialTimeoutMs) return { restart: false }
  if (s.redialPending) {
    // Unknown remaining wait (older caller) → keep the old conservative answer.
    const remaining = s.redialWaitRemainingMs
    if (remaining == null) return { restart: false }
    if (remaining <= s.dialTimeoutMs) return { restart: false }
  }
  return { restart: true, reason: 'reconcile' }
}

/**
 * The cloud bridge silence watchdog the daemon runs (daemon-standalone.ts reads
 * it from here). Checked `checksPerPing` times a ping interval;
 * any inbound frame resets the count; a ping goes out on every
 * `checksPerPing`-th silent check, and the link is torn down when the
 * `silentPings`-th ping is due. The bridge monitor's classifier and probe
 * model this; tests/scripts/bridge-monitor/classify.test.ts pins them to it.
 */
export const BRIDGE_WATCHDOG = Object.freeze({ pingIntervalMs: 15_000, checksPerPing: 3, silentPings: 3 })

/**
 * How long after its last inbound frame a healthy daemon tears a silent link
 * down: the first check after that frame only resets the count, so teardown
 * comes `checksPerPing * silentPings` checks after a check that may lag the
 * frame by up to one check interval (45 to 50 s at the production values).
 * A stalled event loop adds at most one check (timers do not catch up), so a
 * stall can bring a teardown forward by one check, never cause one by itself.
 */
export function bridgeSilenceTeardownMs(w: { pingIntervalMs: number; checksPerPing: number; silentPings: number } = BRIDGE_WATCHDOG): { minMs: number; maxMs: number } {
  const check = Math.round(w.pingIntervalMs / w.checksPerPing)
  const n = w.checksPerPing * w.silentPings
  return { minMs: n * check, maxMs: (n + 1) * check }
}

/**
 * A test-only env override for a daemon timer, read with a floor: unset, junk
 * or non-positive values give the default, and nothing below `minMs` is used,
 * so a stray value can never spin a timer (gate P7, 2026-10-03: a ping knob of
 * -1 meant some 800 bridge pings a second). The value is read as a whole
 * number: parseInt read "1e9" as 1 and "15s" as 15. Nothing above the largest
 * delay a timer takes is used either, since Node runs a longer one after 1 ms.
 */
export function envTimerMs(raw: string | undefined, fallbackMs: number, minMs: number): number {
  const v = Math.round(Number(raw))
  return Number.isFinite(v) && v > 0 ? Math.min(Math.max(v, minMs), 2147483647) : fallbackMs
}

/** Inputs to one bridge redial wait. */
export interface BridgeRedialState {
  /** The backoff so far (the caller keeps each step's nextBackoffMs). */
  backoffMs: number
  /** The normal cap on a wait. */
  maxMs: number
  /** Multiplier in [0.75, 1.25] so a fleet of daemons does not dial in step. */
  jitter: number
  /** Time since the drop that armed the fast window, or null when none is armed. */
  sinceDropMs: number | null
  /** How long after that drop the waits stay short. */
  fastWindowMs: number
  /** The cap on a wait inside that window. */
  fastMaxMs: number
}

/**
 * What a bridge socket's error says, for the log. Bun's words name the whole dialed url, and the
 * machine token rides in its query: the query is cut.
 */
export function bridgeErrorText(message: unknown, type?: string): string {
  return typeof message === 'string' && message ? message.replace(/\?[^\s'"]*/g, '?(cut)').slice(0, 200) : type || 'error'
}

/**
 * The next bridge redial: how long to wait, and the backoff after it.
 *
 * Plain capped exponential backoff, except in the fast window after a healthy
 * link dropped (armsBridgeFastWindow): there the backoff stops doubling at
 * `fastMaxMs`, so a companion restart or deploy, back within a minute or two,
 * is redialed within one short wait of its return. Matrix R1 (2026-10-02): the
 * companion was down 32 s, the plain backoff had grown to 32 s, and the next
 * dial came 34.5 s after it was back. When the window ends the backoff doubles
 * on from `fastMaxMs` (10, 20, 40, 60 s), so a companion that stays down drifts
 * back to one dial a minute with no jump at the window's edge.
 */
export function bridgeRedialStep(s: BridgeRedialState): { delayMs: number; nextBackoffMs: number } {
  const fast = s.sinceDropMs != null && s.sinceDropMs < s.fastWindowMs
  const cap = fast ? Math.min(s.fastMaxMs, s.maxMs) : s.maxMs
  const wait = Math.min(s.backoffMs, cap)
  return { delayMs: Math.round(wait * s.jitter), nextBackoffMs: Math.min(wait * 2, cap) }
}

/**
 * Whether the drop of an established bridge link arms the fast redial window:
 * only when that link had been up for `armUptimeMs`, or when it is the first
 * link this daemon has lost (nothing says it flaps). A link that keeps dropping
 * soon after it comes up is flapping, not a companion restart, and rearming on
 * every drop kept it in the window for good (gate P2, 2026-10-03: 8.5 to 9.7
 * dials a minute against 2.2 to 4.3 on the plain backoff).
 */
export function armsBridgeFastWindow(s: { uptimeMs: number; firstDrop: boolean; armUptimeMs: number }): boolean {
  return s.firstDrop || s.uptimeMs >= s.armUptimeMs
}

// ── Turn-error auto-retry (upstream transient failures) ──
//
// A `claude -p` turn can die to a TRANSIENT upstream failure — a Bedrock/API
// degradation window, a stalled stream, a mid-response 5xx. The CLI exhausts
// its own finite retry budget (CLAUDE_CODE_MAX_RETRIES, ~30min) and ends the
// turn with `{"type":"result","is_error":true,"result":"API Error: ..."}`. The
// session is otherwise healthy and fully resumable: the turn just never
// finished. An unattended run (cron, background task, overnight work) then sits
// dead until a human notices and restarts each failed turn by hand.
//
// WHY THE DAEMON OWNS THIS (and not the Mac's session-auto-continue.ts):
// the daemon runs ON the execution host and owns the CLI process, the FIFO, and
// the stream file. It keeps retrying while the Mac sleeps, while the SSH tunnel
// is down, and across walnut server restarts — exactly the overnight window
// where an unattended run needs to survive. The Mac-side watcher can only act
// when the Mac is awake and connected, so it cannot be the guarantee.
//
// The Mac still owns POLICY (it reads the user's config and passes the budget
// down as spawn env); the daemon owns EXECUTION.
//
// ── The retryable/terminal split is the whole safety story ──
// Retrying a TERMINAL error is an infinite loop that burns tokens forever. The
// classifier is therefore an ALLOWLIST: only errors we have positively
// identified as transient are retried, and anything unrecognized is treated as
// terminal. Adding a pattern is a deliberate act.
//
// Text corpus audited from 3 days of this machine's logs (2026-08-11..13):
//    42×  "API Error: The operation timed out."                  → RETRY
//     9×  "API Error: Server error mid-response."                → RETRY
//     8×  "API Error: Stream idle timeout - no chunks received"  → RETRY
//     2×  "API Error: Response stalled mid-stream."              → RETRY
//     1×  "API Error: The system encountered an unexpected error during processing." → RETRY
//     9×  "API Error: <model> can't help with this."             → TERMINAL (a
//         model REFUSAL. Retrying re-asks the same refused question forever —
//         the single most important non-retry in this list.)
//
// Deliberately terminal (never retried), beyond anything unrecognized:
//   - refusals / "can't help with this" / "start a new session"
//   - auth + spend-limit failures (credentials and account state won't fix
//     themselves, and a 12h hammer on a 401 is an abuse pattern)
//   - context-window overflow (the SAME prompt overflows identically on retry)
//   - user-initiated aborts and cancellations (the human said stop)
//   - invalid-request / 400-class errors (a bad request stays bad)

/** Transient upstream failures — safe to resume, the same input can succeed. */
const RETRYABLE_TURN_ERROR_PATTERNS: RegExp[] = [
  /operation timed out/i,
  /request timed out/i,
  /\bapi_timeout\b/i,
  /server error mid-response/i,
  /stream idle timeout/i,
  /no chunks received/i,
  /response stalled mid-stream/i,
  /unexpected error during processing/i,
  /\b(?:429|500|502|503|504|529)\b/,
  /too many requests/i,
  /rate limit/i,
  /overloaded/i,
  /service unavailable/i,
  /bad gateway/i,
  /gateway timeout/i,
  /internal server error/i,
  /connection (?:error|reset|closed|refused)/i,
  /socket hang up/i,
  /\bECONNRESET\b|\bETIMEDOUT\b|\bECONNREFUSED\b|\bEPIPE\b|\bEAI_AGAIN\b|\bENOTFOUND\b/,
  /\bEHOSTUNREACH\b|\bENETUNREACH\b|\bEHOSTDOWN\b|\bENETDOWN\b/,
  /unable to connect/i,
  /fetch failed/i,
  /network error/i,
  /premature close/i,
  /terminated/i,
]

/**
 * Terminal signatures, checked FIRST and winning over any retryable match.
 *
 * Order matters: a refusal text ("… can't help with this. Start a new session
 * to continue.") carries no retryable token today, but a future error string
 * could carry both a refusal and the word "timeout". A retry loop on a refusal
 * is strictly worse than a missed retry, so terminal always wins.
 */
const TERMINAL_TURN_ERROR_PATTERNS: RegExp[] = [
  /can'?t help with this/i,
  /start a new session/i,
  // Not a refused CONNECTION (2026-11-03: "Connection refused" read as a model refusal, so a
  // turn that never reached the model was never retried): that is a network error, retried above.
  /(?<!connection )\brefus(?:al|ed|es)\b/i,
  /\bstop_reason["\s:]*['"]?refusal/i,
  /prompt too long/i,
  /context (?:window|length) (?:exceeded|too long)/i,
  /exceeds? the maximum/i,
  /too many tokens/i,
  /invalid[_\s-]?request/i,
  /\b400\b/,
  /\b401\b|\b403\b/,
  /quota exceeded|insufficient (?:quota|funds|credit)|bil{2}ing/i,
  // A subscription usage limit ("You've hit your session limit · resets 3pm"): retrying before the
  // reset is refused the same way. The server's usage-limit wait continues it at the reset
  // (core/sessions/usage-limit-wait.ts). Same list as usage-limit-text.ts USAGE_LIMIT_PATTERNS.
  /you(?:'|\u2019)?ve hit your\b(?![^.\u00b7\n]{0,40}\brate[ _-]?limit)[^.\u00b7\n]{0,40}\blimit\b/i,
  /\busage limit reached\b/i,
  /you(?:'|\u2019)?re out of extra usage/i,
  /\busage_?limit_?exceeded\b/i,
  /permission denied/i,
  /not\s+found:\s*model|model .* (?:not found|does not exist|unavailable in)/i,
  /aborted by user|user (?:aborted|cancell?ed|interrupted)|request cancell?ed/i,
  /\bECANCELED\b/,
]

/**
 * The words of a credential or sign-in failure: terminal (a 12h hammer on a bad credential is an
 * abuse pattern), except when the text names a network failure under it and no rejection
 * (network-cause-core.ts: a DNS outage can surface as a credential error, yet a retry can fix it).
 * A 401 or 403 is in the terminal list above and wins either way.
 */
const AUTH_TURN_ERROR_PATTERNS: RegExp[] = [
  /unauthorized|forbidden|authentication|credential|expired token|invalid api key/i,
]

export type TurnErrorClass = 'retryable' | 'terminal'

/**
 * Classify a turn's error text. ALLOWLIST semantics: unrecognized → terminal.
 *
 * Exported for the parity test and for unit tests that pin every corpus string.
 */
export function classifyTurnError(text: string | null | undefined): TurnErrorClass {
  if (!text) return 'terminal'
  for (const re of TERMINAL_TURN_ERROR_PATTERNS) if (re.test(text)) return 'terminal'
  // A failure the network caused (a credential fetch that could not reach its service among them) goes through once the network is back.
  if (networkCausedAuthError(text)) return 'retryable'
  for (const re of AUTH_TURN_ERROR_PATTERNS) if (re.test(text)) return 'terminal'
  for (const re of RETRYABLE_TURN_ERROR_PATTERNS) if (re.test(text)) return 'retryable'
  return 'terminal'
}

/** Is this stream line a turn-over `result` carrying an error? */
export function parseTurnErrorLine(line: string, parseLine?: () => unknown): { isTurnError: boolean; text: string | null } {
  // Substring pre-gate keeps the hot path free — the tailer sees every line.
  // NOTE: the gate CANNOT be on `subtype`: a real timeout result carries
  // `"subtype":"success"` alongside `"is_error":true` (verified in live stream
  // files 2026-08-13). `is_error` is the only trustworthy signal.
  if (!line.includes('"type":"result"') || !line.includes('"is_error":true')) {
    return { isTurnError: false, text: null }
  }
  try {
    const parsed = (parseLine ? parseLine() : JSON.parse(line)) as { type?: string; is_error?: boolean; result?: unknown; terminal_reason?: unknown }
    if (parsed.type !== 'result' || parsed.is_error !== true) return { isTurnError: false, text: null }
    // A stopped turn is not a failed one: the CLI's own error test excludes these reasons.
    if (parsed.terminal_reason === 'aborted_streaming' || parsed.terminal_reason === 'aborted_tools') {
      return { isTurnError: false, text: null }
    }
    return { isTurnError: true, text: typeof parsed.result === 'string' ? parsed.result : null }
  } catch {
    return { isTurnError: false, text: null }
  }
}

/** Per-session retry bookkeeping. In-memory + persisted in the registry so a
 *  daemon restart doesn't reset a session's 12h budget to zero. */
export interface TurnRetryState {
  /** Attempts made in the CURRENT failure streak (reset by any success). */
  attempts: number
  /** Wall-clock ms of the streak's FIRST attempt — anchors the time budget. */
  streakStartedAt: number | null
  /** ts of the last attempt (for backoff spacing + observability). */
  lastAttemptAt: number | null
  /** Stream-file offset (v) of the last result line we acted on — dedupes a
   *  re-read of the same line after a watcher heal / overlap re-read. */
  lastHandledV: number | null
}

export interface TurnRetryConfig {
  enabled: boolean
  /** Total wall-clock budget for one failure streak (default 12h). */
  budgetMs: number
  /** Hard cap on attempts inside the budget (backstop against a fast-fail loop). */
  maxAttempts: number
  /** First backoff delay; doubles per attempt up to backoffMaxMs. */
  backoffBaseMs: number
  backoffMaxMs: number
}

export const TURN_RETRY_DEFAULTS: Readonly<TurnRetryConfig> = {
  enabled: false,          // opt-in: the public build must not auto-spend tokens unasked
  budgetMs: 12 * 3600_000, // 12h: long enough to carry an unattended overnight run
  maxAttempts: 200,
  backoffBaseMs: 30_000,   // 30s
  backoffMaxMs: 600_000,   // 10min ceiling: a degradation window outlasts a long backoff
}

/**
 * Resolve the retry config from daemon spawn env (set by the Mac from user
 * config — see daemon-connection.ts startDaemon).
 *
 * `WALNUT_TURN_RETRY=1` is the master switch. A 0/absent value means the daemon
 * does nothing at all, which is the default for a generic install.
 */
export function resolveTurnRetryConfig(env: Record<string, string | undefined>): TurnRetryConfig {
  const num = (raw: string | undefined, def: number, min: number, max: number): number => {
    const n = raw != null && raw !== '' ? Number(raw) : def
    if (!Number.isFinite(n)) return def
    return Math.max(min, Math.min(max, Math.trunc(n)))
  }
  return {
    enabled: env.WALNUT_TURN_RETRY === '1',
    // 0 is meaningful (disable by budget) so the floor is 0, not 60s.
    budgetMs: num(env.WALNUT_TURN_RETRY_BUDGET_MS, TURN_RETRY_DEFAULTS.budgetMs, 0, 7 * 86_400_000),
    maxAttempts: num(env.WALNUT_TURN_RETRY_MAX_ATTEMPTS, TURN_RETRY_DEFAULTS.maxAttempts, 0, 10_000),
    backoffBaseMs: num(env.WALNUT_TURN_RETRY_BACKOFF_MS, TURN_RETRY_DEFAULTS.backoffBaseMs, 1_000, 3_600_000),
    backoffMaxMs: num(env.WALNUT_TURN_RETRY_BACKOFF_MAX_MS, TURN_RETRY_DEFAULTS.backoffMaxMs, 1_000, 3_600_000),
  }
}

/**
 * The other half of the config contract: user config → daemon spawn env.
 *
 * Lives next to resolveTurnRetryConfig deliberately — the writer and the reader
 * of these env names must change together, and a silent typo here would look
 * exactly like "the feature doesn't work".
 *
 * Returns {} when disabled so a default install spawns a daemon with no retry
 * env at all. Values are converted from human units (hours/seconds in config)
 * to ms, and clamped by resolveTurnRetryConfig on the daemon side.
 */
export function buildTurnRetryEnv(cfg: {
  enabled?: boolean
  budget_hours?: number
  max_attempts?: number
  backoff_seconds?: number
  backoff_max_seconds?: number
} | undefined): Record<string, string> {
  if (!cfg?.enabled) return {}
  const env: Record<string, string> = { WALNUT_TURN_RETRY: '1' }
  const put = (key: string, value: number | undefined, mult: number) => {
    // A non-finite or negative value is a config typo: omit it and let the
    // daemon apply its own default rather than shipping NaN into the env.
    if (value == null || !Number.isFinite(value) || value < 0) return
    env[key] = String(Math.trunc(value * mult))
  }
  put('WALNUT_TURN_RETRY_BUDGET_MS', cfg.budget_hours, 3600_000)
  put('WALNUT_TURN_RETRY_MAX_ATTEMPTS', cfg.max_attempts, 1)
  put('WALNUT_TURN_RETRY_BACKOFF_MS', cfg.backoff_seconds, 1_000)
  put('WALNUT_TURN_RETRY_BACKOFF_MAX_MS', cfg.backoff_max_seconds, 1_000)
  return env
}

export type TurnRetryDecision =
  | { retry: true; attempt: number; delayMs: number; elapsedMs: number }
  | { retry: false; reason: 'disabled' | 'terminal' | 'budget-exhausted' | 'attempts-exhausted' | 'duplicate-line' }

/**
 * THE decision function: given a failed turn, should the daemon resume it?
 *
 * Pure — no clock, no I/O, no logging. `nowMs` and the current state come in,
 * the verdict comes out, so every branch is unit-testable and the two daemon
 * twins can share one behavior. The caller applies the returned attempt/delay
 * and persists the mutated state.
 *
 * Budget semantics: the 12h window is measured from the FIRST failure of the
 * current streak, NOT per attempt. A streak that has been failing for 11h59m
 * gets one more try; at 12h00m it stops and leaves the session dead for a human.
 * Any successful turn clears the streak (see clearTurnRetryStreak), so a session
 * that fails at 09:00, recovers, then fails again at 20:00 gets a FULL fresh
 * 12h — the budget bounds one outage, not the session's lifetime.
 */
export function decideTurnRetry(args: {
  errorText: string | null
  state: TurnRetryState
  cfg: TurnRetryConfig
  nowMs: number
  /** Stream offset of the result line, for the duplicate guard. */
  v?: number | null
}): TurnRetryDecision {
  const { errorText, state, cfg, nowMs } = args
  if (!cfg.enabled) return { retry: false, reason: 'disabled' }

  // Same result line seen twice (watcher heal re-read, overlap) → not a new
  // failure. Without this, one error could burn the whole attempt budget.
  if (args.v != null && state.lastHandledV != null && args.v <= state.lastHandledV) {
    return { retry: false, reason: 'duplicate-line' }
  }

  if (classifyTurnError(errorText) === 'terminal') return { retry: false, reason: 'terminal' }
  if (cfg.maxAttempts <= 0) return { retry: false, reason: 'attempts-exhausted' }

  // Budget is anchored on the streak start; the first failure of a streak
  // anchors it at `nowMs` and therefore always has elapsed 0.
  const streakStart = state.streakStartedAt ?? nowMs
  const elapsedMs = nowMs - streakStart
  if (cfg.budgetMs <= 0 || elapsedMs >= cfg.budgetMs) {
    return { retry: false, reason: 'budget-exhausted' }
  }
  if (state.attempts >= cfg.maxAttempts) return { retry: false, reason: 'attempts-exhausted' }

  const attempt = state.attempts + 1
  // Exponential backoff, capped. Attempt 1 waits backoffBaseMs: an upstream
  // degradation window is minutes-to-hours long, so an instant retry just
  // spends a spawn to hit the same wall.
  const raw = cfg.backoffBaseMs * Math.pow(2, state.attempts)
  const delayMs = Math.min(cfg.backoffMaxMs, Number.isFinite(raw) ? raw : cfg.backoffMaxMs)
  return { retry: true, attempt, delayMs, elapsedMs }
}

/** Fold an accepted retry decision into the state (caller persists). */
export function applyTurnRetry(state: TurnRetryState, nowMs: number, v: number | null | undefined): void {
  state.streakStartedAt = state.streakStartedAt ?? nowMs
  state.attempts += 1
  state.lastAttemptAt = nowMs
  if (v != null) state.lastHandledV = v
}

/**
 * Clear the streak after a CLEAN turn.
 *
 * Called on any `result` line with is_error false/absent. This is what makes the
 * budget bound "one outage" instead of "the session's whole life", and it is
 * also the reason a long-lived session doesn't slowly accumulate attempts until
 * it can never retry again.
 */
export function clearTurnRetryStreak(state: TurnRetryState): boolean {
  if (state.attempts === 0 && state.streakStartedAt == null) return false
  state.attempts = 0
  state.streakStartedAt = null
  state.lastAttemptAt = null
  return true
}

export function newTurnRetryState(): TurnRetryState {
  return { attempts: 0, streakStartedAt: null, lastAttemptAt: null, lastHandledV: null }
}

/** The message injected to resume an interrupted turn. Deliberately marked as
 *  automated so the model doesn't mistake it for a new user instruction. */
export function turnRetryMessage(attempt: number, errorText: string | null): string {
  const what = errorText ? errorText.replace(/\s+/g, ' ').trim().slice(0, 200) : 'an upstream API error'
  return '[Walnut auto-retry — automated message, not from the user] '
    + `The previous turn was interrupted by a transient upstream failure (${what}) `
    + `and did not finish. This is retry attempt ${attempt}. `
    + 'Please continue exactly where you left off. Do not restart the task from the beginning, '
    + 'and do not re-run work you already completed — check what you had already done first.'
}

/** Human-readable stream marker text (session timeline system row). */
export function turnRetryMarkerText(a: {
  attempt: number; delayMs: number; errorText: string | null; budgetMs: number; elapsedMs: number
}): string {
  const mins = Math.round(a.delayMs / 60_000)
  const wait = a.delayMs < 60_000 ? `${Math.round(a.delayMs / 1000)}s` : `${mins}min`
  const budgetH = Math.round(a.budgetMs / 3600_000)
  const usedMin = Math.round(a.elapsedMs / 60_000)
  return `Turn failed (${a.errorText ?? 'upstream error'}). Walnut is auto-retrying in ${wait} `
    + `— attempt ${a.attempt}, ${usedMin}min into the ${budgetH}h retry budget.`
}

/** Marker text when the daemon gives up (budget/attempts spent, or terminal). */
export function turnRetryGiveUpText(reason: string, errorText: string | null): string {
  const why = reason === 'budget-exhausted' ? 'the retry budget is spent'
    : reason === 'attempts-exhausted' ? 'the retry attempt cap is reached'
    : 'the error is not retryable'
  return `Turn failed (${errorText ?? 'upstream error'}) and Walnut stopped auto-retrying because ${clause(why)}. `
    + 'Send a message to resume this session manually.'
}

/**
 * A pid's start time, the daemon's process identity: Linux /proc (readProcStartTime), macOS libproc
 * with no child process (libprocStartTime: a spawn on the loop thread stalled the server for seconds
 * under memory pressure), else `ps -o lstart=` under LANG=C, as written (registry entries recorded
 * by older daemons compare against this exact text, so it never changes recipe). null: gone, or ps
 * did not answer.
 * SYNCHRONOUS: a program of its own that has no event loop to keep (the service's start and
 * uninstall steps) may use it; the stop, exit, reap and idle-scan paths of a runtime inside a
 * server's process read start times with createAsyncStartTimeReader instead
 * (tests/providers/daemon-no-sync-process-read.test.ts).
 */
export function defaultReadStartTime(fs: typeof import('node:fs'), pid: number, use: ChildProcessUse<'execSync'> = {}): string | null {
  // A Linux host answers from /proc alone: no entry there is a pid that is gone.
  // Asking ps as well printed "ps: not found" into the daemon's stderr on every
  // check where procps is not installed (slim container images).
  const proc = readProcStartTime(fs, pid)
  if (proc !== undefined) return proc
  const fast = libprocStartTime(pid, use.env)
  if (fast !== undefined) return fast
  // Without libproc (bun:ffi missing): ps -p <pid> -o lstart= (e.g. "Thu May  6 18:59:15 2026")
  // Force LANG=C so localized day/month names don't break startTime comparisons
  // when the daemon starts under one locale but reconciles under another.
  const execSync = use.execSync ?? nodeExecSync
  try {
    const result = (execSync(`ps -p ${pid} -o lstart=`, {
      encoding: 'utf-8', timeout: 2000, env: { ...(use.env ?? process.env), LANG: 'C' }, stdio: ['ignore', 'pipe', 'ignore'],
    }) as string).trim()
    return result || null
  } catch {}
  return null
}

/**
 * Whether the process a session's `.pgid` file names is that session's CLI: its command line
 * names the sid (argvNamesSession). A pid in that file outlives its CLI (a reboot, an exit no
 * daemon saw), and kill(pid, 0) answers for whatever has the number now: a recycled pid, or on
 * Linux a thread id of another process (2026-12-06: an MCP server's worker thread took a dead CLI's
 * pid after a reboot; an attach adopted it as the running CLI, every send hit ENXIO and every
 * restart of the session was refused for a CLI that did not exist). true: it is; false: it is
 * not: a command line that names something else (a recycled pid, another process's thread);
 * null: nothing is proven either way (its command line could not be read, or is empty: a
 * zombie leader whose group still runs, or a pid gone since the probe), and the caller keeps
 * what its liveness probe said.
 */
export async function pgidProcessIsSession(pid: number, sid: string, commandLineOf: (pid: number) => Promise<string | null>): Promise<boolean | null> {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false
  const line = await commandLineOf(pid)
  if (line === null || !line.trim()) return null
  return argvNamesSession(line, sid)
}

/**
 * Whether `argv` (a command line as ps prints it) is the CLI this daemon spawned
 * for `sid`: print mode (`-p`/`--print`, which every CLI Walnut starts carries,
 * so a person's interactive `claude -r <sid>` in a terminal never passes), a
 * `--resume`/`-r`/`--session-id` of `sid` (a fork only by its own `--session-id`), and, when the daemon
 * holds the args it spawned with, ending in exactly one form of them as the CLI runs them
 * (`spawned`, from cli-argv-files-core.ts spawnedForms: the content values as argv files, or
 * inline; the program itself may differ: a resolved path, a node shim). This is what proves a
 * session's process when its start time was never recorded: a spawn whose `ps` timed out under
 * load stored none, and every stop of that process was then refused for good (2026-10-28: one
 * CLI, 1500+ refusals a day). Until 2026-12-06 the tail was compared against the registry's
 * inline args, which no CLI started with argv files runs, so none of them could prove itself.
 * Anything else given as `spawned` (the raw args) proves nothing. Self-contained.
 */
export function argvNamesSession(argv: string, sid: string, spawned?: SpawnedArgv): boolean {
  if (typeof argv !== 'string' || typeof sid !== 'string' || !sid || !argv.includes(sid)) return false
  const t = argv.split(/\s+/).filter(Boolean)
  if (!t.includes('-p') && !t.includes('--print')) return false
  // A fork is the id it gives itself (`--session-id`), never the one it resumes (cli-owner-core.ts namesSession).
  const fork = t.includes('--fork-session')
  let names = false
  for (let i = 0; i < t.length && !names; i++) {
    if ((t[i] === '--session-id' || (!fork && (t[i] === '--resume' || t[i] === '-r'))) && t[i + 1] === sid) names = true
    if ((!fork && t[i] === '--resume=' + sid) || t[i] === '--session-id=' + sid) names = true
  }
  if (!names) return false
  if (spawned === undefined) return true
  const forms = spawned !== null && typeof spawned === 'object' && Array.isArray(spawned.forms) ? spawned.forms : null
  if (!forms) return false
  return forms.some((form) => {
    if (!Array.isArray(form)) return false
    const expected = form.map(String).join(' ').split(/\s+/).filter(Boolean)
    if (expected.length > t.length) return false
    const tail = t.slice(t.length - expected.length)
    for (let i = 0; i < expected.length; i++) if (tail[i] !== expected[i]) return false
    return true
  })
}

/**
 * The one reader of a Linux process start time: /proc/<pid>/stat field 22 (clock ticks since boot;
 * "<pid> (<comm>) " comes first and comm may hold ") ", so the fields start after the last one).
 * null: no such pid; `undefined`: no /proc (macOS), ask ps. Every start-time check of the daemon
 * twins, the supervisor, the service entry and daemon.stamp reads it (the shell twin is
 * daemon-live-sh.ts w_stat_start). Self-contained.
 *
 * A thread id is not a process: /proc/<tid>/stat and kill(tid, 0) answer for one like a process,
 * though ps and /proc's listing do not show it. Its "start time" is `thread-of-<tgid>`, which no
 * recorded start time equals, so a recorded pid that is now another process's thread reads as a
 * different process (2026-12-06: a dead CLI's pid, an MCP server's worker thread after a reboot,
 * passed every identity check and held its session's restart for hours).
 */
export function readProcStartTime(fs: Pick<typeof import('node:fs'), 'readFileSync' | 'existsSync'>, pid: number): string | null | undefined {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf-8')
    const rparen = raw.lastIndexOf(')')
    if (rparen < 0) return null
    const start = raw.slice(rparen + 2).split(' ')[19] || null
    let tgid: number | null = null
    try { tgid = Number(/^Tgid:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf-8'))?.[1] ?? NaN) } catch { /* gone since: the stat answered */ }
    if (tgid !== null && Number.isSafeInteger(tgid) && tgid > 0 && tgid !== pid) return `thread-of-${tgid}`
    return start
  } catch {
    return fs.existsSync('/proc/self/stat') ? null : undefined
  }
}

const PS_START_TIME_ARGS = (pids: number[]): string[] => ['-o', 'pid=', '-o', 'lstart=', '-p', pids.join(',')]

/**
 * Parse `ps -o pid= -o lstart=` output into pid → lstart. Each value is byte-equal
 * to what `ps -p <pid> -o lstart=` prints (trimmed), so start times recorded by
 * defaultReadStartTime still compare equal.
 */
export function parsePsStartTimes(stdout: string): Map<number, string> {
  const out = new Map<number, string>()
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\S.*?)\s*$/.exec(line)
    if (m) out.set(Number(m[1]), m[2]!)
  }
  return out
}

/** What boundedExecFile settles with. A timeout reads like execFile's own: `killed`, no exit code. */
export interface BoundedExecResult {
  error: (Error & { code?: unknown; killed?: boolean; signal?: unknown }) | null
  stdout: string
  timedOut: boolean
}

/**
 * execFile that settles at its deadline whether or not the child has exited.
 * execFile's own `timeout` only sends a signal and calls back when the child is
 * gone, so a `ps` blocked in the kernel held every daemon start for 17 minutes
 * (2026-10-29, load 500+). At the deadline this answers a timeout, SIGKILLs the
 * child and drops its late callback. Settles once, never rejects or throws.
 * Self-contained.
 */
export function boundedExecFile<O extends { timeout: number }>(
  execFileFn: (file: string, args: string[], options: O, callback: (error: Error | null, stdout: string) => void) => unknown,
  file: string,
  args: string[],
  options: O,
): Promise<BoundedExecResult> {
  return new Promise((resolve) => {
    let done = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let child: unknown = null
    const settle = (result: BoundedExecResult): void => {
      if (done) return
      done = true
      if (timer) clearTimeout(timer)
      resolve(result)
    }
    try {
      child = execFileFn(file, args, options, (error, stdout) => settle({
        error: error || null,
        stdout: typeof stdout === 'string' ? stdout : String(stdout == null ? '' : stdout),
        timedOut: false,
      }))
    } catch (err) {
      settle({ error: err instanceof Error ? err : new Error(String(err)), stdout: '', timedOut: false })
      return
    }
    const ms = options.timeout
    if (done || !(ms > 0)) return
    timer = setTimeout(() => {
      timer = null
      if (done) return
      const kill = child ? (child as { kill?: unknown }).kill : undefined
      if (typeof kill === 'function') {
        try { kill.call(child, 'SIGKILL') } catch { /* already gone */ }
      }
      const error = Object.assign(new Error(file + ' did not exit within ' + ms + 'ms'), { code: 'ETIMEDOUT', killed: true, signal: 'SIGKILL' })
      settle({ error, stdout: '', timedOut: true })
    }, ms)
  })
}

type ExecFileLike = (
  file: string,
  args: string[],
  options: { encoding: 'utf-8'; timeout: number; env: NodeJS.ProcessEnv },
  callback: (error: Error | null, stdout: string) => void,
) => unknown

/**
 * Non-blocking start-time reader for the orphan poll. On macOS libproc answers at once (no child
 * process, so no spawn on the loop thread); where it cannot, requests arriving within
 * `batchWindowMs` share ONE async `ps` (the polls of sessions adopted together
 * fire together), and nothing ever waits on the event loop.
 */
export function createAsyncStartTimeReader(opts: {
  fs: typeof import('node:fs')
  execFileFn: ExecFileLike
  /** The env ps runs with, LANG=C on top (default process.env; the daemon runtime's own). */
  env?: NodeJS.ProcessEnv
  batchWindowMs?: number
  setTimeoutFn?: typeof setTimeout
}): (pid: number) => Promise<string | null> {
  const setTimeoutFn = opts.setTimeoutFn ?? setTimeout
  let pending: Map<number, Array<(value: string | null) => void>> | null = null
  const flush = (): void => {
    const batch = pending
    pending = null
    if (!batch) return
    const settleAll = (found: Map<number, string>): void => {
      for (const [pid, waiters] of batch) for (const w of waiters) w(found.get(pid) ?? null)
    }
    // Bounded: a ps stuck in the kernel answers nothing at the deadline instead of holding every waiter.
    void boundedExecFile(opts.execFileFn, 'ps', PS_START_TIME_ARGS([...batch.keys()]), {
      encoding: 'utf-8', timeout: 5000, env: { ...(opts.env ?? process.env), LANG: 'C' },
    }).then((result) => settleAll(parsePsStartTimes(result.stdout)))
  }
  return (pid: number): Promise<string | null> => {
    if (!Number.isSafeInteger(pid) || pid <= 1) return Promise.resolve(null)
    const proc = readProcStartTime(opts.fs, pid)
    if (proc !== undefined) return Promise.resolve(proc)
    const fast = libprocStartTime(pid, opts.env)
    if (fast !== undefined) return Promise.resolve(fast)
    return new Promise((resolve) => {
      if (!pending) {
        pending = new Map()
        setTimeoutFn(flush, opts.batchWindowMs ?? 50)
      }
      const waiters = pending.get(pid)
      if (waiters) waiters.push(resolve)
      else pending.set(pid, [resolve])
    })
  }
}
