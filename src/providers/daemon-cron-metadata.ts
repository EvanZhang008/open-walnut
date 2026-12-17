import fs from 'node:fs'
import type { SessionCronMetadata } from '../core/types.js'
import { sameStreamEpoch, streamEpochOf } from './stream-epoch-core.js'

/** Every cron tool name shares this prefix, so one byte scan covers all three. */
const CRON_LINE_MARKER = Buffer.from('"Cron')
/** The init line carries the CLI version the parser gates on. */
const INIT_LINE_MARKER = Buffer.from('"init"')

/** The least time one replay read gets, however few bytes it has. */
export const CRON_REPLAY_MIN_MS = 10_000
/** The least a by-time adopt's read gets: it reads the stream from byte 0 (4.1 s measured for 1 GB). */
export const CRON_REPLAY_BY_TIME_MIN_MS = 120_000
/**
 * The slowest scan rate a replay read's budget allows for. In the daemon, its event loop shared
 * with every adopt's fold, 64 KB reads were seen not to finish 20 MB in 10 s (2026-12, 133 cuts
 * across 21 sessions of 20 to 574 MB): each chunk waits a loop turn. Measured on that host at a
 * load of 85 to 107 on 48 cores, in a process of its own: 26 to 42 MB/s in 64 KB reads, 189 to
 * 247 MB/s in 1 MB reads. The floor leaves room for a loop turn of about 250 ms per 1 MB read.
 */
export const CRON_REPLAY_FLOOR_BYTES_PER_S = 4 * 1024 * 1024
/** Bytes one read of the replay takes at a time: a loop turn per 1 MB instead of per 64 KB. */
export const CRON_REPLAY_CHUNK_BYTES = 1024 * 1024
/** How many bytes of lines the reader scans between two asks of its loop budget. */
const CRON_REPLAY_BUDGET_ASK_BYTES = 16 * 1024

/**
 * How long one replay read of `bytes` may take: it fits the bytes, never a fixed per-spawn number
 * (a fixed 10 s cut every stream over a few MB on a loaded host and dropped its jobs). A read past
 * it is cut, not failed: the caller keeps what it observed and resumes from where it stopped.
 */
export function cronReplayBudgetMs(bytes: number, byTime = false): number {
  const scan = Math.ceil((Math.max(0, bytes) / CRON_REPLAY_FLOOR_BYTES_PER_S) * 1000)
  return Math.max(byTime ? CRON_REPLAY_BY_TIME_MIN_MS : CRON_REPLAY_MIN_MS, scan)
}

/**
 * `pendingIds` is what makes the byte prefilter safe: a cron tool_result line
 * names no tool, only the `tool_use_id` it answers, so the reader has to ask the
 * tracker which calls are still open before it may skip a line. Omit it and
 * every line is decoded, as before.
 *
 * `cursor.offset` follows the reader: after each whole line it is the next line's offset, so when
 * the read is cut (its signal aborts) every line before it was observed and none after, and a
 * later read from there loses and repeats nothing. `stopAfterBytes` ends the read at the first
 * line boundary that many bytes past `start` (one turn of a shared replay); the cursor says where.
 *
 * `budget` is the loop's (loop-budget.ts): asked before each 1 MB read's lines and every 16 KB of
 * them, so the lines are scanned until the turn's budget is spent and the rest in later turns.
 * While the reader waits, the cursor is on the first line it has not handed over (of which it may
 * hold the beginning).
 *
 * `onMidLine`: a `start` inside a line is no error but told here, and the rest of that line is
 * skipped. A cursor kept while the tailer dropped an oversized line stands inside that line.
 */
export async function readCronMetadataStream(file: string, start: number, end: number, signal: AbortSignal, observe: (line: string, offset: number, parsed?: unknown) => void, options: { processBoundary?: boolean; expectedEpoch?: string; onGap?: () => void; pendingIds?: () => readonly string[]; cursor?: { offset: number }; stopAfterBytes?: number; budget?: { over(): boolean; yieldTurn(): Promise<void> }; onMidLine?: () => void } = {}): Promise<void> {
  if (options.cursor) options.cursor.offset = start
  signal.throwIfAborted()
  if (end < start) throw new Error('Cron metadata stream was truncated')
  const handle = await fs.promises.open(file, 'r')
  let stream: fs.ReadStream | undefined
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size < end) throw new Error('Cron metadata stream was truncated')
    if (options.expectedEpoch && !sameStreamEpoch(streamEpochOf(before), options.expectedEpoch)) {
      throw new Error('Cron metadata stream changed')
    }
    if (end === start) return
    let skipped = false
    if (start > 0 && !options.processBoundary) {
      const boundary = Buffer.alloc(1)
      await handle.read(boundary, 0, 1, start - 1)
      if (boundary[0] !== 10) {
        if (!options.onMidLine) throw new Error('Cron metadata cursor is not a line boundary')
        options.onMidLine()
        skipped = true
      }
    }
    stream = handle.createReadStream({ start, end: end - 1, signal, autoClose: false, highWaterMark: CRON_REPLAY_CHUNK_BYTES })
    let parts: Buffer[] = []
    let size = 0
    let lineOffset = start
    let stopped = false
    let askedAt = start
    for await (const chunk of stream) {
      signal.throwIfAborted()
      // A turn others already spent takes none of this read's lines.
      if (options.budget?.over()) {
        await options.budget.yieldTurn()
        signal.throwIfAborted()
      }
      const bytes = chunk as Buffer
      let offset = 0
      while (offset < bytes.length) {
        const newline = bytes.indexOf(10, offset)
        const part = bytes.subarray(offset, newline === -1 ? bytes.length : newline)
        size += part.length
        if (!skipped && size > 32 * 1024 * 1024) {
          if (!options.onGap) throw new Error('Cron metadata stream line exceeds the tailer limit')
          options.onGap()
          parts = []
          skipped = true
        }
        if (!skipped) parts.push(part)
        if (newline === -1) break
        // Only a line that could carry cron evidence is decoded and parsed: a
        // whale stream is gigabytes of tool output, and stringifying every line
        // to JSON.parse it burned the whole replay budget before reaching the end
        // (a 1GB stream aborted at 10s and the session lost its jobs entirely).
        // One part is the common case (a line inside a single chunk); concat
        // would copy every byte of a whole-stream replay for nothing.
        const raw = skipped ? null : parts.length === 1 ? parts[0] : Buffer.concat(parts, size)
        const relevant = raw !== null && (!options.pendingIds
          || raw.includes(CRON_LINE_MARKER) || raw.includes(INIT_LINE_MARKER)
          || options.pendingIds().some((id) => raw.includes(id)))
        const nextOffset = lineOffset + size + 1
        parts = []
        size = 0
        skipped = false
        if (raw !== null && raw.length > 0) {
          let valid = false
          if (relevant) {
            const line = raw.toString('utf8')
            let parsed: unknown
            try {
              parsed = JSON.parse(line)
              valid = !!parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            } catch {}
            // The line's JSON goes with it: the tracker does not parse it a second time.
            if (valid) observe(line, lineOffset, parsed)
          } else {
            // Cheap structural check for the lines we skip, so a torn or corrupt
            // stream is still reported instead of silently passed over.
            let head = 0
            let tail = raw.length - 1
            while (head < raw.length && raw[head] <= 32) head++
            while (tail > head && raw[tail] <= 32) tail--
            valid = head > tail || (raw[head] === 123 && raw[tail] === 125)
          }
          if (!valid) {
            if (options.onGap) options.onGap()
            else throw new Error('Invalid cron metadata stream line')
          }
        }
        lineOffset = nextOffset
        if (options.cursor) options.cursor.offset = lineOffset
        offset = newline + 1
        if (options.stopAfterBytes !== undefined && lineOffset - start >= options.stopAfterBytes && lineOffset < end) { stopped = true; break }
        if (options.budget && lineOffset - askedAt >= CRON_REPLAY_BUDGET_ASK_BYTES) {
          askedAt = lineOffset
          if (options.budget.over()) {
            await options.budget.yieldTurn()
            signal.throwIfAborted()
          }
        }
      }
      if (stopped) break
    }
    signal.throwIfAborted()
    if (size) throw new Error('Cron metadata stream ended inside a line')
    const after = await fs.promises.stat(file)
    if (before.dev !== after.dev || before.ino !== after.ino || after.size < end
      || (before.size === after.size && before.mtimeMs !== after.mtimeMs)) throw new Error('Cron metadata stream changed')
  } finally {
    stream?.destroy()
    await handle.close()
  }
}

export interface CronMetadataProcess {
  identity: string
  alive: boolean
  version?: string
  startedAt?: number
  startOffset?: number
  /** Decide a replayed line's owner by its own timestamp against `startedAt`
   *  instead of by `startOffset`. Set for a session this daemon adopted rather
   *  than spawned: there is no recorded spawn offset, but the OS knows when the
   *  live process started and every cron tool line carries a CLI timestamp. */
  attributeByTime?: boolean
}

export interface CronMetadataOrigin {
  identity: string
  offset: number
  startedAt: number
  fresh?: boolean
  /** See CronMetadataProcess.attributeByTime. `offset` stays the adopt boundary
   *  so a daemon rolled back to a build without this field keeps its old,
   *  strictly narrower reading of the same record. */
  byTime?: boolean
  /** This record was DERIVED at adopt, not recorded at spawn, so it is a guess
   *  about a process this daemon never started. Every later generation re-derives
   *  it instead of inheriting it: the first guess must not outlive the evidence it
   *  was made from (an inherited boundary guess is what kept a live session's
   *  badge off even after the daemon learned how to attribute by time). Only a
   *  spawn-time origin, which owns an exact offset, is authoritative. */
  derived?: boolean
}

export interface CronMetadataConfig {
  enabled: boolean
  recurringMaxAgeMs: number
}

/**
 * A tracker entry's evidence as JSON (createCronMetadataTracker's snapshot and restore): what the
 * tracker read out of a process's cron lines so far, without its clock, its config or what it sent.
 */
export interface CronMetadataSnapshot {
  /** The CLI version an init line of the process named. */
  version?: string
  jobs: Array<[string, {
    until: number | null; cron: string | null; schedule: string | null; prompt: string | null
    promptTruncated: boolean; recurring: boolean; durable: boolean; createdAt: number | null
  }]>
  pending: Array<[string, { name: string; input: Record<string, unknown>; at: number; historical: boolean; replay: boolean; mutation: number; listSerial: number }]>
  mutation: number
  listSerial: number
  lastListApplied: number
  known: boolean
  complete: boolean
  foreignFormat: boolean
}

/** Mirrors SESSION_CRON_PROMPT_LIMIT in core/types.ts; the daemon bundle cannot
 *  import core/, so tests/providers/daemon-cron-metadata pins the two equal. */
export const CRON_PROMPT_LIMIT = 2000

// The JS daemon twin embeds this function by `toString()`, so its body must
// stay self-contained: no module-scope helpers or imports may be referenced.
export function createCronMetadataTracker(options: {
  epoch: string
  clock?: () => number
  changed(value: SessionCronMetadata): void
  oneShotTime?(cron: string, createdAt: number, id: string): number | null
  /** The CLI's next scheduled minute for `cron` after `after` (host-local calendar). */
  nextRun?(cron: string, after: number): number | null
  /** Callers pass SESSION_CRON_PROMPT_LIMIT; the literal below only guards a bare tracker. */
  promptLimit?: number
}) {
  type Job = {
    until: number | null
    cron: string | null
    schedule: string | null
    prompt: string | null
    promptTruncated: boolean
    recurring: boolean
    durable: boolean
    createdAt: number | null
    /** Cached nextRun result; undefined = not computed yet, null = not computable. */
    next?: number | null
  }
  type Entry = {
    process: CronMetadataProcess
    jobs: Map<string, Job>
    pending: Map<string, { name: string; input: Record<string, unknown>; at: number; historical: boolean; replay: boolean; mutation: number; listSerial: number }>
    mutation: number
    listSerial: number
    lastListApplied: number
    known: boolean
    complete: boolean
    config: CronMetadataConfig | null
    value: SessionCronMetadata | null
    jobsKey: string
    replaying?: boolean
    /** A cron result arrived in a shape this parser does not know. */
    foreignFormat?: boolean
    /** The keys of `pending` as a list, made on first ask and dropped when `pending` changes. */
    pendingIds?: string[]
  }
  const entries = new Map<string, Entry>()
  const now = options.clock ?? Date.now
  const promptLimit = options.promptLimit ?? 2000
  let revision = 0
  /**
   * The CLI's cron tool contract, verified unchanged from 2.1.224 through
   * 2.1.265 on real transcripts: CronCreate input {cron, prompt, recurring},
   * result {id, humanSchedule, recurring, durable}; CronDelete input {id};
   * CronList result {jobs:[{id, cron, humanSchedule, prompt, ...}]}.
   * Anything outside 2.1.x stays unknown (no badge) until someone re-checks the
   * shapes on that build and widens this. `foreignFormat` is the second guard:
   * a result that does not match, on any version, drops the session to unknown.
   */
  const versionOk = (version: string | undefined): boolean => {
    const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version ?? '')
    if (!parts) return false
    return parts[1] === '2' && parts[2] === '1' && Number(parts[3]) >= 224
  }
  const object = (value: unknown): Record<string, unknown> | null =>
    value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  // A code-unit cut can split a surrogate pair; the orphaned half is dropped.
  const text = (value: unknown, limit: number): string | null =>
    typeof value === 'string' && value.length > 0 ? value.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') : null
  const details = (input: Record<string, unknown> | null, result: Record<string, unknown> | null, previous: Job | undefined): Omit<Job, 'until' | 'createdAt'> => {
    const rawPrompt = typeof result?.prompt === 'string' ? result.prompt : typeof input?.prompt === 'string' ? input.prompt : null
    const prompt = rawPrompt === null ? previous?.prompt ?? null : text(rawPrompt, promptLimit)
    return {
      cron: text(result?.cron, 128) ?? text(input?.cron, 128) ?? previous?.cron ?? null,
      schedule: text(result?.humanSchedule, 200) ?? previous?.schedule ?? null,
      prompt,
      promptTruncated: rawPrompt === null ? previous?.promptTruncated ?? false : rawPrompt.length > promptLimit,
      recurring: typeof result?.recurring === 'boolean' ? result.recurring : previous?.recurring ?? true,
      durable: result?.durable === true,
    }
  }
  // A CLI line's own stamp is the creation time; a replayed line without one
  // only tells us the job existed when the process started.
  const stampOf = (parsed: Record<string, unknown>): number | null => {
    if (typeof parsed.timestamp !== 'string') return null
    const stamp = Date.parse(parsed.timestamp)
    return Number.isFinite(stamp) && stamp > 0 && stamp <= now() + 60_000 ? stamp : null
  }
  // While a replay reads, what it saw so far is not published (`force` is the replay's own start,
  // end or clear): the value stays the one it began with, so no half state (a job its later delete
  // has not been read yet) and no push per step of the catch-up reaches the clients.
  const emit = (sid: string, entry: Entry, force = false) => {
    if (entry.replaying && entry.value && !force) return entry.value
    const time = now()
    const supported = versionOk(entry.process.version) && !entry.foreignFormat
    const jobs = [...entry.jobs]
    const active = !entry.replaying && supported && entry.process.alive
      ? jobs.filter(([, job]) => job.until === null || job.until > time) : []
    const presence = active.length ? 'active'
      : entry.replaying || jobs.length || !supported || !entry.complete ? 'unknown' : 'inactive'
    const source = jobs.length ? 'cron' : null
    const validUntil = active.some(([, job]) => job.until === null) ? null
      : active.length ? Math.max(...active.map(([, job]) => job.until!)) : null
    // Ids outside the wire contract (normalizeSessionCronJobs: 1..64 chars) still
    // count for presence but are not reported, so one odd row cannot drop the
    // details of every other job. The cap keeps the 32 soonest runs.
    const reported = active.filter(([id]) => id.length > 0 && id.length <= 64).map(([id, job]) => {
      // Recomputed only once the cached minute has passed: the CLI rule walks
      // the calendar minute by minute, and emit runs on every observation.
      if (job.cron && options.nextRun && (job.next === undefined || (job.next !== null && job.next <= time))) {
        job.next = options.nextRun(job.cron, time)
      }
      return {
        id, cron: job.cron, schedule: job.schedule, prompt: job.prompt, promptTruncated: job.promptTruncated,
        recurring: job.recurring, durable: job.durable, createdAt: job.createdAt,
        nextRunAt: job.next ?? null,
        expiresAt: job.until !== null && job.until > 0 ? job.until : null,
      }
    }).sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, 32)
    const jobsKey = JSON.stringify(reported)
    const old = entry.value
    if (old && old.presence === presence && old.source === source && old.known === entry.known
      && old.validUntil === validUntil && old.stale === !entry.process.alive && entry.jobsKey === jobsKey) return old
    entry.jobsKey = jobsKey
    entry.value = {
      sessionId: sid, epoch: options.epoch, revision: ++revision, presence, source,
      known: entry.known, stale: !entry.process.alive, observedAt: time, validUntil, jobs: reported,
    }
    options.changed(entry.value)
    return entry.value
  }
  const ensure = (sid: string, process: CronMetadataProcess) => {
    let entry = entries.get(sid)
    if (!entry || entry.process.identity !== process.identity) {
      const known = entry?.known ?? false
      entry = { process, jobs: new Map(), pending: new Map(), mutation: 0, listSerial: 0, lastListApplied: 0, known, complete: false, config: null, value: null, jobsKey: '' }
      entries.set(sid, entry)
    }
    entry.process = { ...process, version: process.version ?? entry.process.version }
    return entry
  }
  return {
    replay(sid: string, process: CronMetadataProcess, loading: boolean, failed = false) {
      const entry = ensure(sid, process)
      entry.replaying = loading
      if (failed) {
        entry.jobs.clear()
        entry.pending.clear()
        entry.pendingIds = undefined
        entry.complete = false
      }
      return emit(sid, entry, true)
    },
    configure(sid: string, process: CronMetadataProcess, config: CronMetadataConfig | null) {
      const entry = ensure(sid, process)
      if (entry.config === config && entry.value && entry.value.stale === !process.alive) return entry.value
      entry.config = config
      return emit(sid, entry)
    },
    /** `parseLine`: the line's JSON as its tailer parsed it once (session-tailer.ts), instead of a parse here. */
    observe(sid: string, process: CronMetadataProcess, raw: string, replay = false, offset?: number, parseLine?: () => unknown) {
      const entry = ensure(sid, process)
      const relatedResult = entry.pending.size > 0 && raw.includes('tool_result')
        && [...entry.pending.keys()].some((id) => raw.includes(JSON.stringify(id)))
      if (!relatedResult && !/CronCreate|CronDelete|CronList|"init"/.test(raw)) return
      let parsed: Record<string, unknown> | null
      try { parsed = object(parseLine ? parseLine() : JSON.parse(raw)) } catch {
        entry.jobs.clear()
        entry.pending.clear()
        entry.pendingIds = undefined
        entry.complete = false
        return emit(sid, entry)
      }
      if (!parsed || parsed.parent_tool_use_id || parsed.isSidechain === true) return
      const stamp = stampOf(parsed)
      // Two ways to tell whether a REPLAYED line is the live process's own work.
      // A session this daemon spawned recorded the stream size at spawn, so the
      // byte offset decides. A session it merely adopted has no such offset, so
      // the CLI's own stamp decides against the OS process start: a line written
      // before the process existed cannot be its work, and an unstamped line
      // (every `init`) stays history rather than guessing.
      const currentProcess = !replay || (process.attributeByTime
        ? stamp !== null && process.startedAt !== undefined && stamp >= process.startedAt
        : process.startOffset !== undefined && offset !== undefined && offset >= process.startOffset)
      if (currentProcess && parsed.type === 'system' && parsed.subtype === 'init' && typeof parsed.claude_code_version === 'string') {
        entry.process = { ...process, version: parsed.claude_code_version }
        return emit(sid, entry)
      }
      const message = object(parsed.message)
      const blocks = Array.isArray(message?.content) ? message.content : []
      for (const rawBlock of blocks) {
        const block = object(rawBlock)
        if (!block) continue
        if (parsed.type === 'assistant' && block.type === 'tool_use' && typeof block.id === 'string'
          && ['CronCreate', 'CronDelete', 'CronList'].includes(String(block.name))) {
          const input = object(block.input)
          if (input) {
            entry.pendingIds = undefined
            entry.pending.set(block.id, {
              name: String(block.name), input: { id: input.id, cron: input.cron, prompt: input.prompt },
              at: replay ? process.startedAt ?? 0 : now(),
              historical: !currentProcess, replay, mutation: entry.mutation,
              listSerial: block.name === 'CronList' ? ++entry.listSerial : 0,
            })
          }
        }
        if (parsed.type !== 'user' || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue
        const call = entry.pending.get(block.tool_use_id)
        if (!call) continue
        entry.pending.delete(block.tool_use_id)
        entry.pendingIds = undefined
        if (block.is_error) continue
        const result = object(parsed.tool_use_result)
        const historical = call.historical || !currentProcess
        // A result this parser cannot read means the CLI's cron contract may have
        // moved, so the session answers `unknown` (no badge) rather than guess.
        // The next readable result clears it: a genuinely changed contract never
        // produces one, while a single odd line must not disable the session for
        // good. A delete carries no shape to judge, so it leaves this alone.
        if (result && (call.name === 'CronCreate' || call.name === 'CronList')) {
          entry.foreignFormat = call.name === 'CronCreate'
            ? typeof result.id !== 'string' : !Array.isArray(result.jobs)
        }
        if (call.name === 'CronCreate' && typeof result?.id === 'string') {
          entry.known = true
          const recurring = result.recurring !== false
          const maxAge = entry.config?.recurringMaxAgeMs
          const at = stamp ?? call.at
          const oneShot = (stamp !== null || !call.replay) && !recurring && typeof call.input.cron === 'string'
            ? options.oneShotTime?.(call.input.cron, at, result.id) : null
          // A process start is only a lower bound for an unstamped creation time.
          const until = historical || result.durable === true || at <= 0 ? 0 : recurring && maxAge === 0 ? null
            : recurring && typeof maxAge === 'number' ? at + maxAge : oneShot ?? 0
          const createdAt = historical || at <= 0 || (call.replay && stamp === null) ? null : at
          // The flag that aged the job is the flag that gets reported.
          entry.jobs.set(result.id, { until, createdAt, ...details(call.input, result, entry.jobs.get(result.id)), recurring })
          entry.mutation++
        } else if (call.name === 'CronDelete' && typeof call.input.id === 'string') {
          entry.jobs.delete(call.input.id)
          entry.mutation++
        } else if (call.name === 'CronList' && Array.isArray(result?.jobs)) {
          if (call.mutation !== entry.mutation || call.listSerial <= entry.lastListApplied) continue
          const listed = result.jobs.map(object)
          if (listed.some((job) => typeof job?.id !== 'string')) continue
          const next = new Map<string, Job>()
          for (const job of listed) {
            const id = job!.id as string
            const previous = entry.jobs.get(id)
            next.set(id, {
              until: historical || job!.durable === true ? 0 : previous ? previous.until : call.at,
              createdAt: previous?.createdAt ?? null,
              ...details(null, job, previous),
            })
          }
          entry.jobs = next
          entry.lastListApplied = call.listSerial
          entry.complete = !historical
          if (listed.length) entry.known = true
        }
      }
      return emit(sid, entry)
    },
    state(sid: string, process: CronMetadataProcess, known = false, fresh = false) {
      const entry = ensure(sid, process)
      entry.known ||= known
      if (fresh) entry.complete = true
      return emit(sid, entry)
    },
    list() {
      return [...entries].map(([sid, entry]) => emit(sid, entry))
    },
    /** Cron calls still awaiting their result; the stream reader needs these to
     *  know a result line matters before it decides to skip it. The same list
     *  until a call opens or closes (the reader asks once a line): not the caller's to change. */
    pendingIds(sid: string): readonly string[] {
      const entry = entries.get(sid)
      if (!entry) return []
      return entry.pendingIds ??= [...entry.pending.keys()]
    },
    /**
     * The entry's evidence so far, as JSON a later tracker can take back (restore). Null with no
     * entry, or when the entry is not `identity`'s (another process took the session since). An
     * open call's prompt is cut one past the limit: all a later result needs to say it was cut.
     */
    snapshot(sid: string, identity?: string) {
      const entry = entries.get(sid)
      if (!entry || (identity !== undefined && entry.process.identity !== identity)) return null
      const capped = (value: unknown): unknown => typeof value === 'string' ? value.slice(0, promptLimit + 1) : value
      return {
        ...(typeof entry.process.version === 'string' ? { version: entry.process.version } : {}),
        jobs: [...entry.jobs].map(([id, job]): [string, Omit<Job, 'next'>] => [id, {
          until: job.until, cron: job.cron, schedule: job.schedule, prompt: job.prompt, promptTruncated: job.promptTruncated,
          recurring: job.recurring, durable: job.durable, createdAt: job.createdAt,
        }]),
        pending: [...entry.pending].map(([id, call]): [string, typeof call] => [id, { ...call, input: { ...call.input, prompt: capped(call.input.prompt) } }]),
        mutation: entry.mutation, listSerial: entry.listSerial, lastListApplied: entry.lastListApplied,
        known: entry.known, complete: entry.complete, foreignFormat: entry.foreignFormat === true,
      }
    },
    /**
     * Makes `snapshot` the evidence of `sid`'s entry for `process`, as if this tracker had read the
     * lines behind it. False, with nothing changed, when it is not a snapshot in every field. The
     * caller says what comes next (replay, state): nothing is sent here.
     */
    restore(sid: string, process: CronMetadataProcess, snapshot: unknown): boolean {
      const from = object(snapshot)
      if (!from || !Array.isArray(from.jobs) || !Array.isArray(from.pending)) return false
      const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      const time = (value: unknown): value is number | null => value === null || (typeof value === 'number' && Number.isFinite(value))
      const words = (value: unknown): value is string | null => value === null || typeof value === 'string'
      const { mutation, listSerial, lastListApplied, known, complete, foreignFormat } = from
      if (!count(mutation) || !count(listSerial) || !count(lastListApplied)
        || typeof known !== 'boolean' || typeof complete !== 'boolean' || typeof foreignFormat !== 'boolean') return false
      const jobs = new Map<string, Job>()
      for (const pair of from.jobs) {
        const job = Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' ? object(pair[1]) : null
        if (!job) return false
        const { until, cron, schedule, prompt, createdAt, promptTruncated, recurring, durable } = job
        if (!time(until) || !words(cron) || !words(schedule) || !words(prompt) || !time(createdAt)
          || typeof promptTruncated !== 'boolean' || typeof recurring !== 'boolean' || typeof durable !== 'boolean') return false
        jobs.set(pair[0], { until, cron, schedule, prompt, promptTruncated, recurring, durable, createdAt })
      }
      const pending: Entry['pending'] = new Map()
      for (const pair of from.pending) {
        const call = Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' ? object(pair[1]) : null
        const input = object(call?.input)
        if (!call || !input) return false
        const { name, at, historical, replay } = call
        if (typeof name !== 'string' || !['CronCreate', 'CronDelete', 'CronList'].includes(name)
          || typeof at !== 'number' || !Number.isFinite(at) || typeof historical !== 'boolean'
          || typeof replay !== 'boolean' || !count(call.mutation) || !count(call.listSerial)) return false
        pending.set(pair[0], {
          name, input: { id: input.id, cron: input.cron, prompt: input.prompt }, at,
          historical, replay, mutation: call.mutation, listSerial: call.listSerial,
        })
      }
      const entry = ensure(sid, process)
      entry.jobs = jobs
      entry.pending = pending
      entry.pendingIds = undefined
      entry.mutation = mutation
      entry.listSerial = listSerial
      entry.lastListApplied = lastListApplied
      entry.known = known
      entry.complete = complete
      entry.foreignFormat = foreignFormat
      if (entry.process.version === undefined && typeof from.version === 'string') entry.process = { ...entry.process, version: from.version }
      return true
    },
    /** Re-evaluates every entry against the clock so a passed run or expiry
     *  is published without waiting for the next CLI line. */
    refresh() {
      for (const [sid, entry] of entries) emit(sid, entry)
    },
    rename(oldSid: string, newSid: string, process: CronMetadataProcess) {
      const previous = entries.get(oldSid)
      if (!previous) return false
      entries.delete(oldSid)
      options.changed({ sessionId: oldSid, epoch: options.epoch, revision: ++revision,
        presence: 'inactive', source: null, known: false, stale: false, observedAt: now(), validUntil: null, jobs: [] })
      const reusable = previous.process.identity === process.identity && !previous.replaying
      if (reusable) {
        previous.value = null
        previous.process = process
        entries.set(newSid, previous)
      }
      const entry = ensure(newSid, process)
      entry.known ||= previous.known
      emit(newSid, entry)
      return reusable
    },
    remove(sid: string) { entries.delete(sid) },
  }
}
