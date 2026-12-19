/**
 * Session stream files of a busy dev host's size, and the daemon's session tailer over them, for
 * what the cron metadata replay (src/providers/daemon-cron-replay.ts and the reader of
 * daemon-cron-metadata.ts, started from daemon-session-tailer.ts ensureWatcher) does when a
 * process manager restarts.
 *
 * The size is one host's own, read on 2026-12-15: its registry held 48 live sessions, 7 of them
 * started on a new stream file (their process's output begins at byte 0), and from each process's
 * first byte to its file's end there were 858 MB in all. A restart read every one of those bytes
 * again. The split of the 858 MB over the sessions is not known and is made up here (a few long
 * lived processes hold most of it); so is every line, from a seeded generator, in the shapes a
 * CLI writes with partial messages on: token deltas and thinking counters by the million, messages,
 * tool results from a few hundred bytes to megabytes, one init line a turn (it lists the cron tools
 * by name). The bytes before a process's first byte are never read, so they are not written: a
 * resumed session's file starts with a short cut line, as a dead CLI leaves one.
 *
 * writeSmallStreams gives six sessions with the same parts at a few hundred KB, for the reader's
 * rules where size does not matter (tests/providers/daemon-cron-replay-restart.test.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { rng, text } from './real-size-home.js'
import { threadCpuMs } from './thread-cpu.js'
import { createDaemonSessionTailer } from '../../src/providers/daemon-session-tailer.js'
import { createCronMetadataTracker, CRON_PROMPT_LIMIT, type CronMetadataOrigin } from '../../src/providers/daemon-cron-metadata.js'
import { cliOneShotTime, nextCliCronMinute } from '../../src/providers/daemon-cron-schedule.js'
import { DEFAULT_CRON_RESTORE_CONFIG } from '../../src/providers/daemon-cron-transcript.js'
import { createRegistryWriter } from '../../src/providers/registry-writer-core.js'
import { armFilePoolDeadline } from '../../src/providers/file-pool-deadline.js'
import { initialFoldState } from '../../src/providers/daemon-fold.js'
import { Subscribers } from '../../src/providers/daemon-session-types.js'
import type { LoopBudget } from '../../src/providers/loop-budget.js'
import type { SessionCronMetadata } from '../../src/core/types.js'

const MB = 1024 * 1024

/**
 * The bytes of its own that each live process's stream holds (MB), largest first: 48 sessions,
 * 858 MB. Each stream written stops on the last line end short of its share: 844 MB in all.
 */
export const REPLAY_RANGES_MB: readonly number[] = [
  150, 96, 80, 64, 56, 48, 40, 36, 32, 28, 24, 22, 20, 18, 16, 14, 12, 10, 9, 8, 8, 7, 6, 6,
  5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 0.5, 0.5, 0.4, 0.3, 0.3,
]
/** The sessions whose process started its stream file (origin 0): seven of the smaller ones. */
const FRESH = new Set([20, 27, 33, 38, 41, 44, 46])
/** Sessions that armed a job (a create and its result, then a list), and one whose create never got its result. */
const ARMED = new Set([1, 6, 13, 27, 38])
const OPEN_CALL = new Set([3])

export interface ReplayStream {
  sid: string
  file: string
  /** Where this process's own output begins. */
  origin: number
  /** The file's size: a whole number of lines. */
  size: number
  /** The job ids its process armed and still holds. */
  armed: string[]
}

const uuid = (r: () => number): string => {
  const h = (n: number) => Array.from({ length: n }, () => Math.floor(r() * 16).toString(16)).join('')
  return `${h(8)}-${h(4)}-4${h(3)}-8${h(3)}-${h(12)}`
}

/** One block of mixed lines (about `bytes` long), the same for a seed: what a turn or two of a busy session writes. */
function block(seed: number, bytes: number, sid: string): Buffer {
  const r = rng(seed)
  const out: string[] = []
  let len = 0
  const push = (o: unknown) => { const s = JSON.stringify(o) + '\n'; out.push(s); len += s.length }
  const tools = ['Task', 'Bash', 'Glob', 'Grep', 'Read', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'TodoWrite', 'WebSearch', 'BashOutput', 'KillShell',
    'CronCreate', 'CronDelete', 'CronList', 'Skill', 'SlashCommand', ...Array.from({ length: 110 }, (_, i) => `mcp__tools__call_${i}`)]
  const init = () => push({
    type: 'system', subtype: 'init', cwd: '/work/project', session_id: sid, tools,
    mcp_servers: Array.from({ length: 8 }, (_, i) => ({ name: `server-${i}`, status: 'connected' })), model: 'model-x',
    permissionMode: 'default', slash_commands: Array.from({ length: 60 }, (_, i) => `command-${i}`), apiKeySource: 'none',
    claude_code_version: '2.1.265', output_style: 'default', agents: Array.from({ length: 20 }, (_, i) => `agent-${i}`),
    skills: Array.from({ length: 80 }, (_, i) => `skill-${i}`), plugins: [], uuid: uuid(r),
  })
  const delta = () => push({
    type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text(r, 20 + Math.floor(r() * 90)) } },
    session_id: sid, parent_tool_use_id: null, uuid: uuid(r),
  })
  const counter = () => push({ type: 'system', subtype: 'thinking_tokens', tokens: Math.floor(r() * 4000), session_id: sid, uuid: uuid(r) })
  const assistant = () => push({
    type: 'assistant', message: { id: `msg_${uuid(r)}`, type: 'message', role: 'assistant', model: 'model-x', content: [{ type: 'text', text: text(r, 800 + Math.floor(r() * 4000)) }],
      usage: { input_tokens: 12, output_tokens: 345, cache_read_input_tokens: 120_000 } },
    parent_tool_use_id: null, session_id: sid, uuid: uuid(r), timestamp: new Date(1_797_000_000_000 + len).toISOString(),
  })
  // A tool result of `chars`: one in five carries a word the reader looks for (a structured result
  // whose phase is "init", a cron tool's name in a search hit), so the reader decodes it.
  const toolResult = (chars: number) => {
    const quoted = r() < 0.2
    const init = quoted && r() < 0.5
    const body = text(r, chars) + (quoted && !init ? ' name: "CronCreate" ' : '')
    push({
      type: 'user', message: { role: 'user', content: [{ tool_use_id: `toolu_${uuid(r)}`, type: 'tool_result', content: body }] },
      parent_tool_use_id: null, session_id: sid, uuid: uuid(r), timestamp: new Date(1_797_000_000_000 + len).toISOString(),
      tool_use_result: { stdout: body.slice(0, Math.min(body.length, 2000)), stderr: '', interrupted: false, ...(init ? { phase: 'init' } : {}) },
    })
  }
  const result = () => push({ type: 'result', subtype: 'success', is_error: false, duration_ms: 61_000, num_turns: 14, result: text(r, 600), session_id: sid, total_cost_usd: 1.2, uuid: uuid(r) })
  while (len < bytes) {
    // A turn: its init, then a run of calls, each a stretch of deltas and counters, a message, a result of some size.
    init()
    const calls = 6 + Math.floor(r() * 10)
    for (let c = 0; c < calls && len < bytes; c++) {
      const deltas = 150 + Math.floor(r() * 500)
      for (let d = 0; d < deltas; d++) { delta(); if (d % 6 === 0) counter() }
      assistant()
      const kind = r()
      toolResult(kind < 0.6 ? 300 + Math.floor(r() * 6000) : kind < 0.9 ? 20_000 + Math.floor(r() * 120_000) : 300_000 + Math.floor(r() * 1_500_000))
    }
    result()
  }
  return Buffer.from(out.join(''))
}

const madeBlocks = new Map<string, Buffer>()

/** A cron tool call as the CLI writes it, and (cronAnswer) the result that answers it. */
export const cronCall = (name: string, id: string, input: Record<string, unknown>, at: number) => JSON.stringify({
  type: 'assistant', timestamp: new Date(at).toISOString(), message: { content: [{ type: 'tool_use', id, name, input }] },
}) + '\n'
export const cronAnswer = (id: string, value: unknown, at: number) => JSON.stringify({
  type: 'user', timestamp: new Date(at).toISOString(), tool_use_result: value, message: { content: [{ type: 'tool_result', tool_use_id: id }] },
}) + '\n'

/** One session's stream: whether its process started the file, what it armed, and how many bytes of other lines it wrote. */
interface StreamSpec { bytes: number; fresh: boolean; armed: boolean; openCall: boolean }

/**
 * Writes session `i`'s stream file: a cut line of the process before (unless this one started the
 * file), a job armed first and listed last, a create never answered, and `fill`'s lines between.
 */
function writeStream(dir: string, i: number, spec: StreamSpec, startedAt: number, fill: (want: number, write: (b: Buffer | string) => void) => void): ReplayStream {
  const sid = `20000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
  const file = path.join(dir, `${sid}.jsonl`)
  const fd = fs.openSync(file, 'w')
  let size = 0
  const write = (b: Buffer | string) => { size += fs.writeSync(fd, b) }
  // A resumed session's file: what the process before left ends in a cut line.
  if (!spec.fresh) write('{"type":"system","subtype":"thinking_tokens","tokens":12}\n{"type":"stream_event","event":{"type":"content_block_del')
  const origin = size
  const armed: string[] = []
  if (spec.armed) {
    write(cronCall('CronCreate', `toolu_create_${i}`, { cron: '*/7 * * * *', prompt: 'Check the build' }, startedAt + 1000))
    write(cronAnswer(`toolu_create_${i}`, { id: `job${i}`, humanSchedule: 'Every 7 minutes', recurring: true, durable: false }, startedAt + 1001))
    armed.push(`job${i}`)
  }
  if (spec.openCall) write(cronCall('CronCreate', `toolu_open_${i}`, { cron: '0 9 * * *', prompt: 'Never answered' }, startedAt + 1000))
  fill(spec.bytes, write)
  if (spec.armed) {
    write(cronCall('CronList', `toolu_list_${i}`, {}, startedAt + 5000))
    write(cronAnswer(`toolu_list_${i}`, { jobs: [{ id: `job${i}`, cron: '*/7 * * * *', humanSchedule: 'Every 7 minutes', prompt: 'Check the build', recurring: true, durable: false }] }, startedAt + 5001))
  }
  fs.closeSync(fd)
  return { sid, file, origin, size, armed }
}

/**
 * Writes the streams into `dir` (about `scale` of the host's size) and returns them. `startedAt`: the
 * moment every process started (its cron lines are stamped just after it).
 */
export function writeReplayStreams(dir: string, startedAt: number, scale = 1): ReplayStream[] {
  fs.mkdirSync(dir, { recursive: true })
  // Four blocks of 8 MB (2 MB at a small scale), shared by every stream: the same mix everywhere,
  // never the same file twice in a row. Made once per size for a test file's many fixtures.
  const blockBytes = scale >= 1 ? 8 * MB : 2 * MB
  const blocks = [11, 23, 37, 51].map((seed) => {
    const key = `${seed}:${blockBytes}`
    let made = madeBlocks.get(key)
    if (!made) { made = block(seed, blockBytes, '10000000-0000-4000-8000-000000000001'); madeBlocks.set(key, made) }
    return made
  })
  // Where each block's lines end, so a stream can stop on one.
  const ends = blocks.map((b) => { const at: number[] = []; for (let i = b.indexOf(10); i !== -1; i = b.indexOf(10, i + 1)) at.push(i + 1); return at })
  return REPLAY_RANGES_MB.map((mb, i) => {
    const spec = { bytes: Math.max(64 * 1024, Math.round(mb * MB * scale)), fresh: FRESH.has(i), armed: ARMED.has(i), openCall: OPEN_CALL.has(i) }
    return writeStream(dir, i, spec, startedAt, (want, write) => {
      let k = i
      for (let left = want; left > 0; k++) {
        const b = blocks[k % blocks.length]!
        if (left >= b.length) { write(b); left -= b.length; continue }
        // The last piece: up to the last line end that fits (at least one line).
        const at = ends[k % blocks.length]!
        let lo = 0
        while (lo + 1 < at.length && at[lo + 1]! <= left) lo++
        write(b.subarray(0, at[lo]))
        break
      }
    })
  })
}

/**
 * Six small sessions with every part the host's have. 0: resumed, 600 KB, no cron line. 1: resumed,
 * a job armed and listed. 2: started its file, a job armed and listed. 3: resumed, a create never
 * answered. 4: started its file, no cron line. 5: as 4, with a line that is no JSON (a gap).
 * Their other lines are deltas, a 4 KB tool result every 40th, an init line every 150th.
 */
export function writeSmallStreams(dir: string, startedAt: number): ReplayStream[] {
  fs.mkdirSync(dir, { recursive: true })
  const specs: Array<StreamSpec & { gap?: boolean }> = [
    { bytes: 600 * 1024, fresh: false, armed: false, openCall: false },
    { bytes: 300 * 1024, fresh: false, armed: true, openCall: false },
    { bytes: 120 * 1024, fresh: true, armed: true, openCall: false },
    { bytes: 120 * 1024, fresh: false, armed: false, openCall: true },
    { bytes: 64 * 1024, fresh: true, armed: false, openCall: false },
    { bytes: 64 * 1024, fresh: true, armed: false, openCall: false, gap: true },
  ]
  return specs.map((spec, i) => writeStream(dir, i, spec, startedAt, (want, write) => {
    let out = ''
    for (let n = 0; out.length < want; n++) {
      if (n % 150 === 0) out += JSON.stringify({ type: 'system', subtype: 'init', session_id: `s${i}`, tools: ['Bash', 'CronCreate', 'CronDelete', 'CronList'], claude_code_version: '2.1.265', uuid: `init-${i}-${n}` }) + '\n'
      else if (n % 40 === 0) out += JSON.stringify({ type: 'user', message: { role: 'user', content: [{ tool_use_id: `toolu_${i}_${n}`, type: 'tool_result', content: 'output '.repeat(580) }] }, uuid: `result-${i}-${n}` }) + '\n'
      else out += JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `delta ${n} of session ${i} `.repeat(6) } }, uuid: `delta-${i}-${n}` }) + '\n'
      // The gap, a third of the way in: a cron tool's name on a line cut before its end.
      if (spec.gap && n === 100) out += '{"type":"user","tool_use_result":"CronDelete"\n'
    }
    write(out)
  }))
}

/** Lines a live process appends after a restart's read: a turn's worth of deltas, and a job deleted when it had one. */
export function appendTail(stream: ReplayStream, startedAt: number): number {
  const r = rng(stream.size)
  let tail = ''
  for (let i = 0; i < 200; i++) tail += JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: text(r, 60) } }, session_id: stream.sid, uuid: uuid(r) }) + '\n'
  if (stream.armed.length) {
    tail += cronCall('CronDelete', `toolu_delete_${stream.sid.slice(-4)}`, { id: stream.armed[0] }, startedAt + 9000)
    tail += cronAnswer(`toolu_delete_${stream.sid.slice(-4)}`, {}, startedAt + 9001)
  }
  fs.appendFileSync(stream.file, tail)
  stream.size += Buffer.byteLength(tail)
  return Buffer.byteLength(tail)
}

/** This process's read counters (Linux): bytes asked of read calls, and bytes fetched from storage. */
export function processReads(): { calls: number; storage: number } {
  try {
    const io = fs.readFileSync('/proc/self/io', 'utf8')
    return { calls: Number(/\nrchar:\s*(\d+)/.exec('\n' + io)?.[1] ?? NaN), storage: Number(/\nread_bytes:\s*(\d+)/.exec('\n' + io)?.[1] ?? NaN) }
  } catch { return { calls: NaN, storage: NaN } }
}

/** The stream file's identity as the daemon names it (daemon-session-snapshot.ts streamEpochOf). */
export function streamEpoch(file: string): string {
  const st = fs.statSync(file)
  return `${st.dev}:${st.ino}:${Math.floor(st.birthtimeMs)}`
}

// ── A process manager's start over those streams ──

/** What a registry entry holds of a session, as far as the cron reader goes. */
export interface RegistryCronEntry { cronMetadataOrigin?: CronMetadataOrigin; cronMetadataCursor?: unknown }

export interface ReplayDaemonOptions {
  streams: readonly ReplayStream[]
  /** When every session's process started. */
  startedAt: number
  /**
   * The registry the process manager before left, as read back from its file: each session is
   * adopted with its entry's origin and cursor. `'spawn'`: this is the process manager that started
   * the processes' first reader (the origin each spawn recorded, no cursor). `'lost'`: no registry
   * could be read, so each session is adopted with no entry of its own (found by an attach or the
   * pgid sweep): its origin is derived at the adopt, by time when its fold saw a job armed.
   */
  registry: Record<string, RegistryCronEntry> | 'spawn' | 'lost'
  /** The start hold of the cron replays (absent: the tailer's own; 0: none). */
  holdMs?: number
  /** The loop budget the replays' reads share (absent: the process's own). */
  budget?: LoopBudget
  /**
   * The runtime's one-shot timer, which the start hold ends on. Absent: one that fires only when
   * the test says so (`releaseHold`), so no start here waits out, or leaves behind, a real minute.
   */
  setTimeout?: typeof globalThis.setTimeout
  /** The CLI's cron config as the runtime read it (absent: a config; null: it could not be read). */
  cronConfig?: () => unknown
  /** Whether the runtime began its exit cleanup (daemon-standalone.ts daemonStopping; absent: never). */
  stopping?: () => boolean
  now?: () => number
}

type ReplaySession = Record<string, unknown> & {
  jsonlPath: string; offset: number; state: string; watcher: { offset: number } | null
  cronMetadataLoading?: boolean; cronMetadataOrigin?: CronMetadataOrigin; cronMetadataCursor?: unknown
  pid: number; startTime: string; bootId: string; cliVersion: string
}

/** The process identity the daemon keys cron bookkeeping on (daemon-standalone.ts cronProcess). */
const identityOf = (s: ReplaySession): string => `${s.bootId}:${s.pid}:${s.startTime}:${streamEpoch(s.jsonlPath)}`

/** daemon-standalone.ts cronProcess, on this helper's sessions. */
function cronProcessOf(session: ReplaySession) {
  const identity = identityOf(session)
  const origin = session.cronMetadataOrigin
  const valid = !!origin && origin.identity === identity && Number.isSafeInteger(origin.offset) && origin.offset >= 0
    && Number.isFinite(origin.startedAt) && origin.startedAt > 0
  const byTime = valid && origin!.byTime === true
  return {
    identity, alive: session.state === 'running', version: session.cliVersion,
    startedAt: valid ? origin!.startedAt : undefined,
    startOffset: valid && !byTime ? origin!.offset : undefined,
    attributeByTime: byTime,
    fresh: valid && origin!.fresh === true,
  }
}

/**
 * What a process manager's start builds over the streams: the sessions as it adopts them, the real
 * cron tracker and the real session tailer (its poll timers never fire here: the streams do not
 * grow unless the test appends). `start()` is the start's `for (const [sid] of sessions)
 * ensureWatcher(sid)`; `loaded()` says every session's replay ended.
 */
export function replayDaemon(opts: ReplayDaemonOptions) {
  const now = opts.now ?? Date.now
  const sessions = new Map<string, ReplaySession>()
  opts.streams.forEach((stream, i) => {
    const session: ReplaySession = {
      proc: null, pipePath: stream.file + '.pipe', jsonlPath: stream.file, pgidPath: stream.file + '.pgid', pid: 40_000 + i,
      offset: stream.size, taskState: { tasks: {}, updatedAt: 0, recentTransitions: [] },
      // The fold a start rebuilds: it knows the jobs the stream armed.
      foldState: { ...initialFoldState(stream.size), cronIds: Object.fromEntries(stream.armed.map((id) => [id, 0])) },
      watcher: null, subscribers: new Subscribers(), exitCode: null, state: 'running', exitReason: null, exitedAt: null,
      parented: false, startTime: `start-${i}`, bootId: 'boot-1', cliVersion: '2.1.265', cwd: '/work/project', args: ['claude', '-p'],
      orphanPollTimer: null, mode: 'default', pendingCtrl: null,
    }
    if (opts.registry === 'spawn') {
      session.cronMetadataOrigin = { identity: identityOf(session), offset: stream.origin, startedAt: opts.startedAt, fresh: stream.origin === 0 }
    } else {
      // daemon-standalone.ts createAdoptedSession: the entry's origin and cursor go on the session;
      // with no origin, or one that was itself derived at an adopt, the origin is derived anew (the
      // adopt's boundary, and by time when the fold saw a job armed). The process's start is the
      // same at every adopt, as the OS says it (daemon-cron-host.ts processStartedAtMs).
      const entry = opts.registry === 'lost' ? undefined : opts.registry[stream.sid]
      session.cronMetadataOrigin = entry?.cronMetadataOrigin
      session.cronMetadataCursor = entry?.cronMetadataCursor
      if (!session.cronMetadataOrigin || session.cronMetadataOrigin.derived === true) {
        session.cronMetadataOrigin = {
          identity: identityOf(session), offset: stream.size, startedAt: opts.startedAt, fresh: false, derived: true,
          ...(stream.armed.length ? { byTime: true as const } : {}),
        }
      }
    }
    sessions.set(stream.sid, session)
  })
  const values = new Map<string, SessionCronMetadata>()
  const tracker = createCronMetadataTracker({
    epoch: 'daemon', clock: now, changed: (value) => { values.set(value.sessionId, value) },
    nextRun: nextCliCronMinute, promptLimit: CRON_PROMPT_LIMIT,
    oneShotTime: (cron, createdAt, id) => cliOneShotTime(cron, createdAt, id, DEFAULT_CRON_RESTORE_CONFIG),
  })
  const logs: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = []
  let persists = 0
  const noTimer = { unref() {} } as unknown as ReturnType<typeof setInterval>
  const waits: Array<() => void> = []
  const manualTimer = ((fn: () => void) => { waits.push(fn); return noTimer }) as unknown as typeof globalThis.setTimeout
  const tailer = createDaemonSessionTailer({
    SERVICE_MODE: false, TAILER_CARRY_MAX: 32 * MB, TAILER_TICK_READ_MAX: 8 * MB, sessions,
    cronMetadata: tracker, cronMetadataConfig: opts.cronConfig ?? (() => ({ enabled: true, recurringMaxAgeMs: 7 * 86_400_000 })),
    cronProcess: cronProcessOf, streamEpochOf: (s: ReplaySession) => streamEpoch(s.jsonlPath),
    persistRegistry: () => { persists++ },
    // A cursor kept is a mark (it rides the next registry write): counted as an ask all the same.
    persistRegistryLater: () => { persists++ },
    setInterval: () => noTimer, clearInterval: () => {},
    setTimeout: opts.setTimeout ?? manualTimer,
    ...(opts.stopping ? { stopping: opts.stopping } : {}),
    // No turn here is cut by its time budget: what a start reads is the same bytes on any machine.
    cronReplay: { armBudget: () => () => {}, ...(opts.budget ? { budget: opts.budget } : {}), ...(opts.holdMs !== undefined ? { startHoldMs: opts.holdMs } : {}) },
    logMsg: (level: string, msg: string, data?: Record<string, unknown>) => { logs.push({ level, msg, data }) },
    sendEvent: () => {}, socketBuffered: () => 0, closeClient: () => {}, wsId: () => 1, parsedFor: () => undefined,
  } as never) as ReturnType<typeof createDaemonSessionTailer> & { saveCronCursors?: (minBytes?: number) => boolean }
  /** The daemon's own registry writer over these sessions (registry-writer-core.ts), writing `file`. */
  const registryWriter = (file: string) => createRegistryWriter({
    fs, dirname: path.dirname, file, sessions: sessions as never, now, strict: () => false,
    log: () => {}, armDeadline: armFilePoolDeadline,
  })
  return {
    sessions, tracker, tailer, logs, values, registryWriter,
    get persists() { return persists },
    start: () => { for (const sid of sessions.keys()) tailer.ensureWatcher(sid) },
    /** The start hold's timer fires (with `setTimeout` absent): the replays that waited begin. */
    releaseHold: () => { for (const fn of waits.splice(0)) fn() },
    loaded: () => [...sessions.values()].every((s) => !s.cronMetadataLoading),
    /** The sessions whose replay has not ended. */
    loading: () => [...sessions.values()].filter((s) => s.cronMetadataLoading).length,
    /** What the tracker says of each session now, as its clients read it (nextRunAt aside: it moves with the clock). */
    said: () => Object.fromEntries(tracker.list().map((v) => [v.sessionId, {
      presence: v.presence, source: v.source, known: v.known, stale: v.stale, validUntil: v.validUntil,
      jobs: (v.jobs ?? []).map((job) => ({ ...job, nextRunAt: null })),
    }])),
    /**
     * A stop of this process manager: its cursors kept (where the build has them), the registry
     * written by the daemon's own writer, and what the file holds of each session's cron
     * bookkeeping, as the next start's adopt reads it.
     */
    stop(registryFile: string): Record<string, RegistryCronEntry> {
      tailer.saveCronCursors?.()
      registryWriter(registryFile).writeSync()
      const written = (JSON.parse(fs.readFileSync(registryFile, 'utf8')) as { sessions: Record<string, RegistryCronEntry> }).sessions
      return Object.fromEntries(Object.entries(written).map(([sid, entry]) => [sid, {
        ...(entry.cronMetadataOrigin ? { cronMetadataOrigin: entry.cronMetadataOrigin } : {}),
        ...(entry.cronMetadataCursor !== undefined ? { cronMetadataCursor: entry.cronMetadataCursor } : {}),
      }]))
    },
  }
}

/**
 * Runs `run` and says what the loop thread did meanwhile: its CPU, and the longest stretch of CPU
 * between two turns of a 1 ms timer (how long anything else on the loop waited behind one piece of
 * work), as tests/core/session-channel/host-start-loop.test.ts measures a turn. `until`: when the
 * work is over (asked at each tick), for work that does not end with `run`'s promise.
 */
export async function loopDuring(run: () => void | Promise<void>, until: () => boolean): Promise<{ cpuMs: number; longestTurnMs: number; turns: number; wallMs: number }> {
  const t0 = performance.now()
  const cpu0 = threadCpuMs()!
  let last = cpu0
  let longestTurnMs = 0
  let turns = 0
  let done!: () => void
  const ended = new Promise<void>((resolve) => { done = resolve })
  const tick = () => { const at = threadCpuMs()!; longestTurnMs = Math.max(longestTurnMs, at - last); last = at; turns++; if (until()) done() }
  const probe = setInterval(tick, 1)
  try {
    await run()
    await ended
    return { cpuMs: threadCpuMs()! - cpu0, longestTurnMs, turns, wallMs: performance.now() - t0 }
  } finally {
    clearInterval(probe)
  }
}

/**
 * Counts what the cron reader takes of the files under `dir` through a file handle of
 * fs.promises.open, which is how it reads a stream: the chunks its read stream hands it (`bytes`,
 * `reads`: a stream that stops early is counted for what it handed over, not for its range) and a
 * read call of its own on the handle (the byte before a cursor). `open`: the handles it holds now
 * (a reader still at work has one). `asked`: the opens asked for so far, counted as the call is
 * made, so synchronous code that began a read is seen in the same turn, before a byte came.
 * `undo` puts fs.promises.open back.
 */
export function countReads(dir: string): { bytes: number; reads: number; open: number; asked: number; undo(): void } {
  const open = fs.promises.open
  const counter = { bytes: 0, reads: 0, open: 0, asked: 0, undo: () => { fs.promises.open = open } }
  fs.promises.open = (async (file: fs.PathLike, ...rest: unknown[]) => {
    const ours = typeof file === 'string' && file.startsWith(dir) && file.endsWith('.jsonl')
    if (ours) counter.asked++
    const handle = await (open as (...a: unknown[]) => Promise<fs.promises.FileHandle>).call(fs.promises, file, ...rest)
    if (!ours) return handle
    // Once the handle has a read stream, the stream's own reads go through the handle too (Node):
    // they are counted as the chunks the stream hands over, not twice.
    let streaming = false
    counter.open++
    const close = handle.close.bind(handle)
    let closed = false
    ;(handle as { close: unknown }).close = () => { if (!closed) { closed = true; counter.open-- } return close() }
    const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<{ bytesRead: number }>
    ;(handle as { read: unknown }).read = async (...args: unknown[]) => {
      const out = await read(...args)
      if (!streaming) { counter.bytes += out.bytesRead; counter.reads++ }
      return out
    }
    const createReadStream = handle.createReadStream.bind(handle)
    ;(handle as { createReadStream: unknown }).createReadStream = (options: unknown) => {
      streaming = true
      const stream = createReadStream(options as never)
      const iterate = stream[Symbol.asyncIterator].bind(stream)
      ;(stream as { [Symbol.asyncIterator]: unknown })[Symbol.asyncIterator] = () => {
        const it = iterate()
        const next = it.next.bind(it)
        it.next = async (...args: [] | [unknown]) => {
          const step = await next(...args)
          if (!step.done) { counter.bytes += (step.value as Buffer).length; counter.reads++ }
          return step
        }
        return it
      }
      return stream
    }
    return handle
  }) as typeof fs.promises.open
  return counter
}
