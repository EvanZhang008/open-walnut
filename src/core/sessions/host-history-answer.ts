/**
 * The host's side of the transcript reads its leader asks of the sessions it runs and judges
 * (sessions/host-history-reads.ts is the leader's side; the `history` call target of
 * session-channel/host-calls.ts, dispatched by session-channel/host-routes.ts after its ownership
 * check). The host runs the reader on its OWN row (its cwd, host and output file; no path the leader
 * names) with the same code the leader runs for its own sessions, so there is one parser.
 *
 *   version   each answer carries a version: a hash of the answer as JSON, row by row. The leader
 *             sends back the version it holds (`read.known`); when the answer is unchanged the host
 *             answers `same` with no body, so a poll of an idle session moves a few bytes. The
 *             host's own caches make the read cheap, and the version (with each row's size) is
 *             memoized by the rows array the reader handed back, so a cache hit is not written as
 *             JSON again. Only the version is kept, never the JSON. The memo's premise: a cached
 *             rows array is not changed in place once a reader handed it out (the readers build a
 *             fresh array for every change: an append, a rewind, a marks change); a consumer that
 *             edited one in place would be answered `same` with the old rows.
 *   pages     an answer is never sent in one piece larger than PAGE_CHARS: a larger one is parked
 *             (a reference to its rows, no copy) under the read's id and the leader takes it page
 *             by page (`readNextPage`, whole rows a page), so one big history never fills or stalls
 *             the channel socket every session of this host shares (the door takes 64 MiB a frame
 *             and closes the socket past it). A parked answer being taken is never dropped: each
 *             page renews it, and only one left untaken for PARK_TTL_MS goes. With PARK_MAX_ANSWERS
 *             parked, or PARK_MAX_TOTAL_CHARS (two answers at the cap), a new large read is refused
 *             (`busy`): it fails as that reader's failed read, and its next try is served.
 *   size      MAX_CHARS is the legacy whole read's ceiling (DaemonFileReader 32 MiB): a whole read
 *             or a tail whose answer is larger answers the same last-4-MiB window the legacy path
 *             falls back to past its ceiling (marked windowed), never a failure the legacy path
 *             did not have.
 *   deltas    a leader that holds an older answer of the same read and says it takes deltas
 *             (`read.deltas`) gets only what changed: the run of rows its held answer already has
 *             (`from`, `keep`: a slice of the rows it holds) and the rows around it that it does not
 *             (`lead` before, `rows` after). The host keeps each answered version's row hashes
 *             (host-history-bases.ts, on its disk too, so a restart of this server still answers
 *             a held version as a delta), never the rows, to find that run. A live
 *             session's poll used to move its whole answer again for each new or growing row: 5 MB
 *             for a 44 MB transcript, several MB for each 4 MiB tail window, and on a busy link one
 *             such read took past the leader's 4.5 s request ceiling (2026-12-08). A delta larger
 *             than a page, or a version the host no longer knows, answers whole as before.
 *   timing    every answer says what the host spent on it (`t`: its read and its encoding), so the
 *             leader's slow-read line names the step; a slow answer is logged here too
 *             ('host history answer slow': the session's row, the read, the encoding, the link's wait before it began).
 *   cancel    a leader that gave up sends `cancelRead`: an answer still being made is dropped (the
 *             reply is `cancelled`, a few bytes), and its parked pages go.
 *   tail      the tail read answers its kept window, not a parse this host's cache holds in its
 *             place (session-history.ts readSessionHistoryTail `windowOnly`; a session with in-place
 *             rewinds, or a window that cannot be read, is still read whole). That shortcut costs
 *             nothing on the machine that holds the parse; here it put the whole history on the link,
 *             and as a delta of the window the leader held it could not go (the whole's first rows
 *             are not in a window): 2026-12-11, each read of a session's whole history warmed this
 *             host's parse and the leader's tail poll 18 to 50 s later pulled the same 7 to 10.6 MB
 *             again, 2.6 to 4.4 s on the link each, every other read behind it.
 *   asides    a row's `asides` (the transcript's lines no chat draws: lib/raw-reply.ts) cross only
 *             when the read asks for them (`read.asides`: the leader draws hidden parts). A leader
 *             that does not ask, an older one included, gets rows without them: it has no filter
 *             that would take a note for the model alone off its answers, and the engine's state
 *             lines (several a turn) would change the version of an answer whose rows stand still.
 */
import crypto from 'node:crypto'
import type { HistoryRowsMeta, SessionHistoryMessage } from '../session-history.js'
import type { SessionRecord } from '../types.js'
import type { HostHistoryRead } from '../session-channel/host-calls.js'
import { registerMemoryHolder } from '../observability/memory-ledger.js'
import { getSessionByClaudeId } from '../session-tracker.js'
import { withoutRowAsides } from '../../lib/raw-reply.js'
import { newPageTally, runWithPageTally } from '../hosts/read-progress.js'
import { log } from '../../logging/index.js'
import { HOST_ANSWER_MAX_CHARS, ONE_OFF_READS, ROW_HASH_WORDS, findRowDelta, putRowHash, slowLineDue, versionHash, versionOf, versionOfValueJson } from './host-history-delta.js'
import { _forgetAnswerBasesForTesting, answeredRowsOf, baseOwnerOf, noteAnswered } from './host-history-bases.js'
import { ledgerCursorArg } from '../../providers/session-ledger-core.js'
import { isLeanRowsArg, leanHistoryRows } from './history-lean-rows.js'


/** The wire of a read's result: rows carry their parse's marks; anything else crosses as it is. */
export type HistoryWire =
  | { k: 'rows'; rows: SessionHistoryMessage[]; meta?: HistoryRowsMeta }
  | { k: 'with'; value: Record<string, unknown>; rows: SessionHistoryMessage[]; meta?: HistoryRowsMeta }
  | { k: 'v'; value: unknown }

/** A parked answer's wire without its rows (they come page by page). */
export type HistoryWireHead = { k: 'rows'; meta?: HistoryRowsMeta } | { k: 'with'; value: Record<string, unknown>; meta?: HistoryRowsMeta } | { k: 'v' }

/**
 * One read's answer. `chars`: the length of the answer as JSON (what the leader keeps, by its
 * budget). A `paged` answer of rows carries its first page's rows; one of a value (`k: 'v'`)
 * carries the first piece of the value's JSON as `text`.
 */
export type HistoryAnswer =
  | { k: 'same'; version: string; t?: HostAnswerTiming }
  | { k: 'full'; version: string; chars: number; wire: HistoryWire; t?: HostAnswerTiming }
  | { k: 'paged'; version: string; chars: number; id: string; pages: number; head: HistoryWireHead; rows?: SessionHistoryMessage[]; text?: string; t?: HostAnswerTiming }
  /**
   * The answer of version `version` as a change of `base` (the version the leader holds): its rows
   * are `lead`, then the leader's rows `from` to `from + keep`, then `rows`. `chars`: the whole
   * answer's (what the leader keeps); `sent`: the rows this answer carries.
   */
  | { k: 'delta'; version: string; chars: number; base: string; baseRows: number; head: HistoryWireHead; lead: SessionHistoryMessage[]; from: number; keep: number; rows: SessionHistoryMessage[]; sent: number; t?: HostAnswerTiming }
  | { k: 'page'; rows?: SessionHistoryMessage[]; text?: string }
  | { k: 'gone' }
  | { k: 'busy'; t?: HostAnswerTiming }
  | { k: 'cancelled' }
  | { k: 'too_large'; chars: number; t?: HostAnswerTiming }

/**
 * What the host spent on one answer, in ms: its read (the reader, its caches and the file) and its
 * encoding (version, hashes, pages); and by the host's clock when the call reached this answer
 * (`inAt`) and when its answer left it (`outAt`), so the leader's slow-read line can split the
 * link's time into the way here and the way back (a host before them sends neither). An answer
 * with rows says the transcript's size and the reader's own steps too (hosts/read-progress.ts PageTally);
 * a `same` does not, so it stays a few bytes.
 */
export interface HostAnswerTiming { readMs: number; encodeMs: number; inAt?: number; outAt?: number; fileBytes?: number; readMarks?: Record<string, number> }

/**
 * What a leader sends beside the arguments of one read: its id (for a cancel and its pages), the
 * version it holds, whether it wants each row's asides, whether it takes a delta of the version it
 * holds, and when it asked (its clock: the host's log says how long the ask took to begin here).
 */
export interface HistoryReadTag { id: string; known?: string; asides?: boolean; deltas?: boolean; at?: number }

/** The rows a leader that asked for no asides gets, by the array the reader handed out: the same array each time, so the version's memo holds. */
const plainRows = new WeakMap<object, SessionHistoryMessage[]>()
/** `marks` puts what a parse says of itself (a tail window, say) on the copy: without it the end of a long transcript read as all of it. */
function withoutAsidesIn(value: unknown, marks: (from: object, to: object) => void): unknown {
  const plain = (rows: SessionHistoryMessage[]): SessionHistoryMessage[] => {
    let out = plainRows.get(rows)
    if (!out) {
      out = withoutRowAsides(rows)
      if (out !== rows) marks(rows, out)
      plainRows.set(rows, out)
    }
    return out
  }
  if (Array.isArray(value)) return plain(value as SessionHistoryMessage[])
  if (value && typeof value === 'object' && Array.isArray((value as { messages?: unknown }).messages)) {
    const messages = (value as { messages: SessionHistoryMessage[] }).messages
    const out = plain(messages)
    return out === messages ? value : { ...(value as object), messages: out }
  }
  return value
}

const DEFAULTS = { pageChars: 4 * 1024 * 1024, maxChars: HOST_ANSWER_MAX_CHARS, maxAnswers: 8 }
let PAGE_CHARS = DEFAULTS.pageChars
let MAX_CHARS = DEFAULTS.maxChars
let PARK_MAX_ANSWERS = DEFAULTS.maxAnswers
/** The tail window past the ceiling (undefined: the reader's own, the legacy 4 MiB). */
let TAIL_BYTES: number | undefined
/** A parked answer untaken this long is dropped. */
const PARK_TTL_MS = 2 * 60_000
/** The JSON text parked for values (rows are parked by reference): past it a new park is refused. */
const PARK_MAX_TEXT_CHARS = 16 * 1024 * 1024
/** All parked answers together, two at the cap: past it a new park is refused (what parked rows keep alive). */
const PARK_MAX_TOTAL_CHARS = 2 * DEFAULTS.maxChars

interface Parked { until: number; rows?: SessionHistoryMessage[]; bounds?: number[]; text?: string[]; chars: number; textChars: number }
const parked = new Map<string, Parked>()
let parkedText = 0
let parkedTotal = 0
/** Reads the leader gave up on (id -> until). */
const cancelled = new Map<string, number>()
// Parked rows are references to arrays the reader's own caches hold; only parked value text is a copy.
registerMemoryHolder({ name: 'host-history.parked', budgetBytes: PARK_MAX_TEXT_CHARS * 2, read: () => ({ entries: parked.size, chars: parkedText }) })

/** An agent id as Claude Code names its subagent files (agent-<id>.jsonl): no path in it. */
const AGENT_ID = /^[A-Za-z0-9_@.-]{1,200}$/

const sh = () => import('../session-history.js')
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
/** Each read as the host runs it: on its own row, with the leader's extra arguments. */
const READS: Record<HostHistoryRead, (row: SessionRecord, extra: unknown[]) => Promise<unknown>> = {
  readSessionHistory: async (r, [options]) => (await sh()).readSessionHistory(r.claudeSessionId, r.cwd, r.host, r.outputFile, options as never),
  // Always the window, never this host's whole parse in its place (header: tail).
  readSessionHistoryTail: async (r, [maxTailBytes, opts]) =>
    (await sh()).readSessionHistoryTail(r.claudeSessionId, r.cwd, r.host, r.outputFile, num(maxTailBytes), { ...(opts && typeof opts === 'object' ? opts : {}), windowOnly: true }),
  readSessionHistoryTailWindow: async (r, [maxTailBytes, parseOpts]) =>
    (await sh()).readSessionHistoryTailWindow(r.claudeSessionId, r.cwd, r.host, num(maxTailBytes), parseOpts as never),
  // A reader of the chat's words asks for lean rows (history-lean-rows.ts): its window's rows without what only a card draws.
  readSessionHistoryRange: async (r, [start, end, rows]) => {
    const s = await sh()
    const v = await s.readSessionHistoryRange(r.claudeSessionId, r.cwd, r.host, Number(start) || 0, Number(end) || 0)
    if (!v || !isLeanRowsArg(rows)) return v
    const messages = leanHistoryRows(v.messages)
    s.markHistoryRows(messages, s.historyRowsMeta(v.messages))
    return { ...v, messages }
  },
  readSessionRowToolResult: async (r, [toolUseId, maxChars]) =>
    (await sh()).readSessionRowToolResult(r.claudeSessionId, str(toolUseId), Number(maxChars) || 0, r.cwd, r.host),
  extractPlanContent: async (r) => (await sh()).extractPlanContent(r.claudeSessionId, r.cwd, r.host),
  readSingleSubagentHistory: async (r, [agentId, workflow]) => {
    if (!AGENT_ID.test(str(agentId))) throw Object.assign(new Error('agentId is not an agent id'), { code: 'bad_request' })
    return (await sh()).readSingleSubagentHistory(r.claudeSessionId, str(agentId), r.cwd, r.host, workflow === true)
  },
  reconstructWorkflowProgress: async (r) => (await sh()).reconstructWorkflowProgress(r.claudeSessionId, r.cwd, r.host),
  readHistoryReachingAnchor: async (r, [anchorMsgId]) =>
    (await import('../history-anchor-reach.js')).readHistoryReachingAnchor(r.claudeSessionId, r.cwd, r.host, str(anchorMsgId)),
  readAcpSessionHistoryState: async (r, [options]) =>
    (await import('../../providers/acp-session-history.js')).readAcpSessionHistoryState(r, { ...((options as object | undefined) ?? {}), reader: undefined }),
  readSessionBody: async (r, [tailBytes]) => (await import('../search/build.js')).readSessionBody(r, num(tailBytes)),
  readSessionLedger: async (r, [from]) => (await import('../search/session-ledger.js')).readSessionLedger(r, ledgerCursorArg(from)),
  readPlanFromSession: async (r) => (await import('../../utils/plan-message.js')).readPlanFromSession(r.claudeSessionId),
  readActiveContext: async (r) => (await import('./engine-switch-context.js')).readActiveContext(r),
}

/** The reads a host answers (the ratchet holds them equal to the readers of HOST_CALL_ALLOWLIST.history). */
export const HOST_HISTORY_ANSWERED: readonly string[] = Object.keys(READS)

/** The version and size of an answer, memoized by its rows array (see the header's premise): each row's hash and length too. */
interface Encoded { key: string; version: string; chars: number; head: HistoryWireHead; rows?: SessionHistoryMessage[]; bounds?: number[]; json?: string; rowHashes?: Uint32Array; rowChars?: Uint32Array }
const versions = new WeakMap<object, Omit<Encoded, 'rows' | 'head' | 'json'> & { page: number }>()
/**
 * What the memo holds beside the rows arrays it is keyed by: 12 bytes a row (two hash words and its
 * length) and 8 a page bound, counted as each entry is made and given back when its rows array is
 * collected. Its budget follows the rows it can be held for: the parsed rows this host keeps (the
 * parse cache's 64 M chars and the parsed windows' 96 MB, about 1.5 KB a row, so near 110,000 rows),
 * 1.3 MB at most.
 */
let memoBytes = 0
const memoGone = new FinalizationRegistry<number>((bytes) => { memoBytes -= bytes })
registerMemoryHolder({ name: 'host-history.version-memo', budgetBytes: 2 * 1024 * 1024, read: () => ({ entries: 0, chars: memoBytes }) })

async function encode(value: unknown): Promise<Encoded> {
  const { historyRowsMeta } = await sh()
  let head: HistoryWireHead
  let rows: SessionHistoryMessage[] | undefined
  if (Array.isArray(value)) {
    rows = value as SessionHistoryMessage[]
    head = { k: 'rows', meta: historyRowsMeta(value) }
  } else if (value && typeof value === 'object' && Array.isArray((value as { messages?: unknown }).messages)) {
    const { messages, ...rest } = value as Record<string, unknown> & { messages: SessionHistoryMessage[] }
    rows = messages
    head = { k: 'with', value: rest, meta: historyRowsMeta(messages) }
  } else {
    const json = JSON.stringify(value ?? null)
    return { key: '', head: { k: 'v' }, json, chars: json.length, version: versionOfValueJson(json) }
  }
  // The marks and the rest of a `with` answer can change while the rows array stays: they are the memo's key.
  const key = JSON.stringify(head)
  const memo = versions.get(rows)
  if (memo && memo.key === key && memo.page === PAGE_CHARS) return { ...memo, head, rows }
  const hash = versionHash(key)
  const bounds = [0]
  const rowHashes = new Uint32Array(rows.length * ROW_HASH_WORDS)
  const rowChars = new Uint32Array(rows.length)
  let chars = key.length + 2
  let pageChars = 0
  rows.forEach((row, i) => {
    const one = JSON.stringify(row)
    hash.update('\n').update(one)
    putRowHash(rowHashes, i, one)
    rowChars[i] = one.length + 1
    chars += one.length + 1
    if (pageChars > 0 && pageChars + one.length > PAGE_CHARS) { bounds.push(i); pageChars = 0 }
    pageChars += one.length + 1
  })
  bounds.push(rows.length)
  const out = { key, version: versionOf(hash), chars, bounds, rowHashes, rowChars, page: PAGE_CHARS }
  const was = versions.get(rows)
  versions.set(rows, out)
  if (!was) {
    const bytes = rowHashes.byteLength + rowChars.byteLength + bounds.length * 8
    memoBytes += bytes
    memoGone.register(rows, bytes)
  }
  return { ...out, head, rows }
}

/** Tests: forget the answered versions' row hashes (a host that never kept them). */
export function _forgetAnsweredRowsForTesting(): void {
  _forgetAnswerBasesForTesting()
}

/** An answer this slow is logged here, its steps named. */
export const HOST_ANSWER_SLOW_MS = 1_000

function sweep(now: number): void {
  for (const [id, p] of parked) if (p.until <= now) dropParked(id)
  for (const [id, until] of cancelled) if (until <= now) cancelled.delete(id)
}

function dropParked(id: string): void {
  const p = parked.get(id)
  if (!p) return
  parked.delete(id)
  parkedText -= p.textChars
  parkedTotal -= p.chars
}

/** Park a large answer under the read's id, or null when the parking is full (the read is refused `busy`). */
function park(id: string, e: Encoded, now: number): Parked | null {
  dropParked(id)
  if (parked.size >= PARK_MAX_ANSWERS || parkedTotal + e.chars > PARK_MAX_TOTAL_CHARS) return null
  let p: Parked
  if (e.rows) {
    p = { until: now + PARK_TTL_MS, rows: e.rows, bounds: e.bounds, chars: e.chars, textChars: 0 }
  } else {
    if (parkedText + e.chars > PARK_MAX_TEXT_CHARS) return null
    const text: string[] = []
    for (let at = 0; at < e.json!.length; at += PAGE_CHARS) text.push(e.json!.slice(at, at + PAGE_CHARS))
    p = { until: now + PARK_TTL_MS, text, chars: e.chars, textChars: e.chars }
  }
  parked.set(id, p)
  parkedText += p.textChars
  parkedTotal += p.chars
  return p
}

const pagesOf = (p: Parked): number => (p.text ? p.text.length : p.bounds!.length - 1)
const pageOf = (p: Parked, n: number): { rows?: SessionHistoryMessage[]; text?: string } =>
  p.text ? { text: p.text[n] } : { rows: p.rows!.slice(p.bounds![n], p.bounds![n + 1]) }

/** Members whose answer past MAX_CHARS is the legacy path's over-ceiling tail window. */
const TAIL_PAST_CEILING = new Set<string>(['readSessionHistory', 'readSessionHistoryTail'])

/**
 * The host's answer to one `history` call for a session this host owns (the route checked):
 * a read, a page of a parked one, or a cancel.
 */
export async function answerHistoryRead(sid: string, member: string, args: readonly unknown[], tag?: HistoryReadTag): Promise<{ ok: true; value: HistoryAnswer } | { ok: false; error: string }> {
  const now = Date.now()
  sweep(now)
  if (member === 'readNextPage') {
    const id = str(args[0])
    const p = parked.get(id)
    const n = Number(args[1])
    if (!p || !Number.isInteger(n) || n < 1 || n >= pagesOf(p)) return { ok: true, value: { k: 'gone' } }
    p.until = now + PARK_TTL_MS
    const page = pageOf(p, n)
    if (n === pagesOf(p) - 1) dropParked(id)
    return { ok: true, value: { k: 'page', ...page } }
  }
  if (member === 'cancelRead') {
    const id = str(args[0])
    if (id) cancelled.set(id, now + PARK_TTL_MS)
    dropParked(id)
    return { ok: true, value: { k: 'cancelled' } }
  }
  if (!Object.hasOwn(READS, member)) return { ok: false, error: 'no_such_member' }
  const row = await getSessionByClaudeId(sid)
  if (!row) return { ok: false, error: 'no_row' }
  // JSON writes an absent argument as null: each reader takes it as absent again.
  const readAt = Date.now()
  // The session's row, before the read: after a restart it can wait on the store's load.
  const rowMs = readAt - now
  let value: unknown
  const tally = newPageTally()
  try {
    value = await runWithPageTally(tally, () => READS[member as HostHistoryRead](row, args.map((a) => (a === null ? undefined : a))))
  } catch (err) {
    if ((err as { code?: unknown })?.code === 'bad_request') return { ok: false, error: 'bad_request' }
    throw err
  }
  const { historyRowsMeta, markHistoryRows } = await sh()
  const asked = (v: unknown): unknown => (tag?.asides === true ? v : withoutAsidesIn(v, (from, to) => markHistoryRows(to, historyRowsMeta(from))))
  let readMs = Date.now() - readAt
  let encodeAt = Date.now()
  let e = await encode(asked(value))
  if (e.chars > MAX_CHARS && TAIL_PAST_CEILING.has(member)) {
    // Past the legacy whole read's ceiling: the legacy path's own fallback, its last 4 MiB, marked windowed.
    const tailAt = Date.now()
    const tail = await (await sh()).readSessionHistoryTailWindow(row.claudeSessionId, row.cwd, row.host, TAIL_BYTES)
    readMs += Date.now() - tailAt
    encodeAt += Date.now() - tailAt
    e = await encode(asked(tail ?? []))
  }
  const t: HostAnswerTiming = { readMs, encodeMs: Date.now() - encodeAt, inAt: now }
  // The leader's version as a delta base: this run's, or the one before this server's restart
  // (host-history-bases.ts; the first miss waits for the one load of its file, not counted as encoding).
  // Only for an answer that can be a delta: not one cancelled meanwhile, nor one past the ceiling.
  const deltaAsked = tag?.deltas === true && tag.known && tag.known !== e.version && e.rows && !ONE_OFF_READS.has(member)
    && !(tag.id && cancelled.has(tag.id)) && e.chars <= MAX_CHARS
  const base = deltaAsked ? await answeredRowsOf(tag!.known!) : undefined
  const answer = answerOf(e, value, tag, now, t, base)
  if (answer.k !== 'same' && tally.readMarks) Object.assign(t, { fileBytes: tally.fileBytes, readMarks: tally.readMarks() })
  // Only the readers a page polls keep their rows' hashes (a one-off page is never asked again), and a `same` keeps its own fresh.
  // Each base belongs to its read (session, reader, arguments): a read keeps its newest few (host-history-bases.ts).
  if ((answer.k === 'full' || answer.k === 'paged' || answer.k === 'delta' || answer.k === 'same') && !ONE_OFF_READS.has(member)) noteAnswered(answer.version, e.rowHashes, baseOwnerOf(sid, member, args))
  // How long ago the leader asked, by its clock (so only a hint: the clocks of two machines differ):
  // the link's way here and this host's queue before the read began. Logged, never the trigger.
  const askedMsAgo = typeof tag?.at === 'number' ? readAt - tag.at : undefined
  // The leader held a version and takes deltas, but this host no longer knows that version's rows:
  // the whole answer crosses. Said (throttled), so a burst of whole answers names its cause
  // (2026-12-10: after the Mac woke at 19:57Z, clouddev answered 15 tail reads whole, 0.5 to 1 MB
  // each, for sessions that had written 0.04 to 2 MB since, and the link heard nothing for 11 s).
  if (deltaAsked && base === undefined && (answer.k === 'full' || answer.k === 'paged')) {
    const n = slowLineDue(`nobase\u0000${sid}\u0000${member}`)
    if (n) log.session.info('host history answered whole: the held version is not among this host\'s bases', { sessionId: sid, member, chars: e.chars, ...(n > 1 ? { lines: n } : {}) })
  }
  const lines = rowMs + readMs + t.encodeMs >= HOST_ANSWER_SLOW_MS ? slowLineDue(`answer\u0000${sid}\u0000${member}`) : 0
  if (lines) {
    // Which step a slow answer spent its time on (2026-12-08: reads past the leader's 4.5 s ceiling, nothing logged here).
    const os = await import('node:os')
    log.session.info('host history answer slow', {
      sessionId: sid, member, rowMs, readMs, encodeMs: t.encodeMs, answer: answer.k,
      ...(askedMsAgo !== undefined ? { askedMsAgo } : {}),
      chars: e.chars, ...(answer.k === 'delta' ? { sent: answer.sent } : {}), ...(answer.k === 'paged' ? { pages: answer.pages } : {}),
      rows: e.rows?.length ?? 0, load1: Math.round(os.loadavg()[0]! * 10) / 10, ...(lines > 1 ? { slowLines: lines } : {}),
      ...(tag?.known ? { known: true, base: base !== undefined || tag.known === e.version } : {}),
    })
  }
  // When the answer leaves this host's code (the answer holds `t`): what follows is the link's way back.
  t.outAt = Date.now()
  return { ok: true, value: answer }
}

/** The answer for encoded `e`: cancelled, same, too large, a delta of the leader's version, whole, or parked in pages. */
function answerOf(e: Encoded, value: unknown, tag: HistoryReadTag | undefined, now: number, t: HostAnswerTiming, held: Uint32Array | undefined): HistoryAnswer {
  if (tag?.id && cancelled.delete(tag.id)) return { k: 'cancelled' }
  if (tag?.known && tag.known === e.version) return { k: 'same', version: e.version, t }
  // Past the ceiling with no window to fall back to (a value is parked as text, so its own smaller cap).
  if (e.chars > (e.rows ? MAX_CHARS : PARK_MAX_TEXT_CHARS)) return { k: 'too_large', chars: e.chars, t }
  if (held && e.rows && e.rowHashes && e.rowChars) {
    const d = findRowDelta(held, e.rowHashes, e.rowChars, PAGE_CHARS)
    if (d && d.sent < e.chars) {
      return {
        k: 'delta', version: e.version, chars: e.chars, base: tag!.known!, baseRows: held.length / ROW_HASH_WORDS, head: e.head,
        lead: e.rows.slice(0, d.lead), from: d.from, keep: d.keep, rows: e.rows.slice(d.lead + d.keep), sent: d.sent, t,
      }
    }
  }
  if (e.chars <= PAGE_CHARS) {
    const wire = (e.rows ? { ...e.head, rows: e.rows } : { k: 'v', value: value ?? null }) as HistoryWire
    return { k: 'full', version: e.version, chars: e.chars, wire, t }
  }
  const id = tag?.id || crypto.randomBytes(12).toString('hex')
  const p = park(id, e, now)
  if (!p) return { k: 'busy', t }
  return { k: 'paged', version: e.version, chars: e.chars, id, pages: pagesOf(p), head: e.head, ...pageOf(p, 0), t }
}

/** Tests: smaller pages, cap, parking and tail window (null: the defaults). */
export function _setHistoryPagingForTesting(o: { pageChars?: number; maxChars?: number; maxAnswers?: number; tailBytes?: number } | null): void {
  TAIL_BYTES = o?.tailBytes
  PAGE_CHARS = o?.pageChars ?? DEFAULTS.pageChars
  MAX_CHARS = o?.maxChars ?? DEFAULTS.maxChars
  PARK_MAX_ANSWERS = o?.maxAnswers ?? DEFAULTS.maxAnswers
  if (!o) { parked.clear(); parkedText = 0; parkedTotal = 0; cancelled.clear(); _forgetAnsweredRowsForTesting() }
}

/** Tests: what is parked now. */
export function _parkedHistoryForTesting(): { answers: number; chars: number } {
  return { answers: parked.size, chars: parkedText }
}
