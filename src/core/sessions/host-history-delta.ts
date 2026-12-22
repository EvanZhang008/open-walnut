/**
 * A changed answer of a host-judged transcript read as a delta of the answer the leader keeps, both
 * ends (sessions/host-history-answer.ts finds it, sessions/host-history-reads.ts asks for it here),
 * the version both ends compute from an answer's rows, and the leader's lines for a slow read on its
 * host. See host-history-answer.ts `deltas` and `timing`.
 *
 * The leader checks every rebuilt answer end to end: it computes the version of the rows it rebuilt
 * the way the host did and takes them only when that is the host's version. Kept rows that changed
 * since the host hashed them (a consumer that edited them in place) fail it: the kept copy is dropped
 * and the read asked once more whole, so a wrong rebuild never becomes a kept answer that later
 * `same` answers and deltas would carry forward.
 */
import crypto from 'node:crypto'
import type { SessionHistoryMessage } from '../session-history.js'
import type { HistoryAnswer, HistoryReadTag, HistoryWire, HistoryWireHead, HostAnswerTiming } from './host-history-answer.js'
import { log } from '../../logging/index.js'

/**
 * Readers asked once per exact arguments (a byte range, a tool result, a subagent, an anchor, a search
 * body): never polled, so their answers are kept only briefly (host-history-reads.ts) and are never a
 * delta's base (host-history-answer.ts).
 */
export const ONE_OFF_READS: ReadonlySet<string> = new Set([
  'readSessionHistoryRange', 'readSessionRowToolResult', 'readSingleSubagentHistory', 'readHistoryReachingAnchor', 'readSessionBody',
  'readSessionLedger',
])

/**
 * The largest answer of rows a host sends (the legacy whole read's ceiling, DaemonFileReader 32 MiB):
 * past it the host answers a tail window (host-history-answer.ts `size`), and up to it the leader
 * keeps a copy on its disk (host-history-kept-disk.ts KEPT_DISK_MAX_CHARS).
 */
export const HOST_ANSWER_MAX_CHARS = 32 * 1024 * 1024

// ── The version of an answer ─────────────────────────────────────────────────

/** Each row's hash: the first 64 bits of the sha1 of its JSON, as two 32-bit words (no string kept per row). */
export const ROW_HASH_WORDS = 2

/** Write the hash of one row's JSON at row `i` of `into`. */
export function putRowHash(into: Uint32Array, i: number, json: string): void {
  const d = crypto.createHash('sha1').update(json).digest()
  into[i * ROW_HASH_WORDS] = d.readUInt32BE(0)
  into[i * ROW_HASH_WORDS + 1] = d.readUInt32BE(4)
}

/** The running version of an answer: the sha1 of its head's JSON, then each row's JSON after a newline. */
export function versionHash(key: string): crypto.Hash { return crypto.createHash('sha1').update(key) }
export function versionOf(hash: crypto.Hash): string { return hash.digest('base64url').slice(0, 22) }
/** The version of an answer that is not rows: the sha1 of its JSON (both ends, and the leader's disk copies). */
export function versionOfValueJson(json: string): string { return versionOf(crypto.createHash('sha1').update(json)) }

/** How much JSON the leader hashes between two turns of its event loop when it checks a rebuilt answer. */
const CHECK_SLICE_CHARS = 1024 * 1024

/** The version of `head` and `rows`, as the host computes it (host-history-answer.ts encode), yielding the loop every slice. */
export async function versionOfRows(head: HistoryWireHead, rows: readonly SessionHistoryMessage[]): Promise<string> {
  const hash = versionHash(JSON.stringify(head))
  let slice = 0
  for (const row of rows) {
    const one = JSON.stringify(row)
    hash.update('\n').update(one)
    slice += one.length
    if (slice >= CHECK_SLICE_CHARS) { slice = 0; await new Promise<void>((r) => setImmediate(r)) }
  }
  return versionOf(hash)
}

// ── Finding a delta (host) ───────────────────────────────────────────────────

/** How many of the answer's first rows a delta looks for in the held rows (a sliding window's first row may be cut differently). */
const DELTA_LEAD_SEARCH = 8

const rowsIn = (h: Uint32Array): number => h.length / ROW_HASH_WORDS
const sameRow = (a: Uint32Array, i: number, b: Uint32Array, j: number): boolean =>
  a[i * ROW_HASH_WORDS] === b[j * ROW_HASH_WORDS] && a[i * ROW_HASH_WORDS + 1] === b[j * ROW_HASH_WORDS + 1]
/** A row's hash as one exact number (53 of its bits) for a lookup; a hit is then compared whole. */
const lookupKey = (h: Uint32Array, i: number): number => (h[i * ROW_HASH_WORDS]! & 0x1fffff) * 0x1_0000_0000 + h[i * ROW_HASH_WORDS + 1]!

/**
 * The answer `now` as a change of the held rows: the longest run of the held rows that starts at one
 * of its first DELTA_LEAD_SEARCH rows (each place a starting row occurs in the held rows is tried, so
 * a short row repeated early never hides the real run), or null when nothing is shared or the rows it
 * must carry are more than `maxChars`.
 */
export function findRowDelta(held: Uint32Array, now: Uint32Array, rowChars: ArrayLike<number>, maxChars: number):
  { lead: number; from: number; keep: number; sent: number } | null {
  const heldRows = rowsIn(held)
  const nowRows = rowsIn(now)
  if (heldRows === 0 || nowRows === 0) return null
  const leads = Math.min(DELTA_LEAD_SEARCH, nowRows)
  const starts = new Set<number>()
  for (let j = 0; j < leads; j++) starts.add(lookupKey(now, j))
  const at = new Map<number, number[]>()
  for (let i = 0; i < heldRows; i++) {
    const k = lookupKey(held, i)
    if (!starts.has(k)) continue
    const list = at.get(k)
    if (list) list.push(i)
    else at.set(k, [i])
  }
  let best: { lead: number; from: number; keep: number } | null = null
  for (let lead = 0; lead < leads; lead++) {
    // No later start can keep more than the rows after it.
    if (best && best.keep >= nowRows - lead) break
    for (const from of at.get(lookupKey(now, lead)) ?? []) {
      let keep = 0
      while (from + keep < heldRows && lead + keep < nowRows && sameRow(held, from + keep, now, lead + keep)) keep++
      if (keep > 0 && (!best || keep > best.keep)) best = { lead, from, keep }
    }
  }
  if (!best) return null
  let sent = 0
  for (let i = 0; i < best.lead; i++) sent += rowChars[i]!
  for (let i = best.lead + best.keep; i < nowRows; i++) sent += rowChars[i]!
  return sent <= maxChars ? { ...best, sent } : null
}

// ── Asking for a read (leader) ───────────────────────────────────────────────

/** A read on its host this slow logs its steps: the host's read and encoding, the link's part, the pages. */
export const HOST_READ_SLOW_MS = 2_000
/**
 * A read on its host this long says where its time went too ('host history read steps'), though it
 * is not slow: it is past what a click may take. 2026-12-20: of 205 history requests a day outside a
 * server's start, 30 took 0.3 to 2 s, and no line on either end said on which step. Its time counts
 * this leader's part before the ask (`beforeAskMs`); what follows the answer here (taking a delta
 * into the kept copy, keeping it) is in neither line. One line per host each SLOW_LOG_EVERY_MS,
 * counting those it stands for: on a link whose every round trip is past this, a line per session
 * and reader would be thousands a day.
 */
export const HOST_READ_STEPS_MS = 300

/** The steps of one read on its host (logSlowRead): its calls and their time, what the host spent, what kind of answer, its pages. */
/** `known`: the read asked with a version it holds (a `full` answer to one is a base the host lacked, or a changed one-off read). */
export interface ReadSteps { calls: number; callsMs: number; lastMs: number; host?: HostAnswerTiming; kind?: string; delta?: number; pages: number; pagesMs: number; again?: string; known?: boolean
  /** Before the host was asked: this leader's own part (the kept copy looked up or loaded from disk, its settings read). */
  beforeAskMs?: number
  /** The last call: when it was sent and when its answer came, by this leader's clock. */
  lastAt?: number; lastDoneAt?: number }
export const newReadSteps = (): ReadSteps => ({ calls: 0, callsMs: 0, lastMs: 0, pages: 0, pagesMs: 0 })

/** The rows of a kept answer (a reader's rows, or a value with `messages`), or null for a value that has none. */
function keptRows(value: unknown): SessionHistoryMessage[] | null {
  if (Array.isArray(value)) return value as SessionHistoryMessage[]
  const messages = value && typeof value === 'object' ? (value as { messages?: unknown }).messages : undefined
  return Array.isArray(messages) ? messages as SessionHistoryMessage[] : null
}

/** A delta of the kept answer `held` as the whole answer it stands for, or null when `held` is not the version it changes. */
export function applyDelta(d: Extract<HistoryAnswer, { k: 'delta' }>, held: { version: string; value: unknown } | undefined): Extract<HistoryAnswer, { k: 'full' }> | null {
  const head = d.head
  const base = held && held.version === d.base && head.k !== 'v' ? keptRows(held.value) : null
  // The kept rows must be the ones the host hashed for that version: as many as it had.
  if (!base || head.k === 'v' || base.length !== d.baseRows || d.from < 0 || d.keep < 1 || d.from + d.keep > base.length) return null
  const rows = [...(d.lead ?? []), ...base.slice(d.from, d.from + d.keep), ...(d.rows ?? [])]
  const wire: HistoryWire = head.k === 'with' ? { ...head, rows } : { k: 'rows', ...(head.meta ? { meta: head.meta } : {}), rows }
  return { k: 'full', version: d.version, chars: d.chars, wire }
}

/** What askHostRead needs of its reader: the call, the kept answer it holds, and its kept store. */
export interface HostAsk {
  host: string
  sid: string
  member: string
  extra: unknown[]
  id: string
  /** The kept answer this read holds now (a delta is asked only of it). */
  held: { version: string; value: unknown } | undefined
  asides: { asides?: true }
  call: (m: string, args: unknown[], read?: HistoryReadTag) => Promise<HistoryAnswer>
  /** Whether the kept answer is still kept, as the version asked about. */
  stillKept: () => boolean
  /**
   * Keep `held` again after the host's `same` found it evicted (the budget dropped it while the ask
   * was out): true only when it is kept now, else false and the read is asked again whole.
   */
  keepHeld?: () => boolean
  /** Drop the kept answer (a rebuild that is not the host's version). */
  dropKept: () => void
}

/**
 * One read on its host: the ask (with the version held and `deltas`), a `same` of an evicted copy
 * asked again, a delta rebuilt from the kept rows and checked against the host's version (else asked
 * again whole once), and a parked answer's pages. Each call's time and the host's own go in `steps`,
 * on failure too.
 */
export async function askHostRead(o: HostAsk, steps: ReadSteps): Promise<HistoryAnswer> {
  const ask = async (read: HistoryReadTag): Promise<HistoryAnswer> => {
    const at = Date.now()
    steps.lastAt = at
    steps.calls++
    // A failed call says nothing of the host's work: the previous call's numbers are not this one's.
    steps.kind = undefined
    steps.host = undefined
    try {
      const a = await o.call(o.member, o.extra, { ...read, at })
      steps.kind = a.k
      steps.host = 't' in a && a.t ? a.t : undefined
      return a
    } finally {
      // Counted when the call fails too (a timed-out ask is what the slow line is for).
      steps.lastDoneAt = Date.now()
      steps.lastMs = steps.lastDoneAt - at
      steps.callsMs += steps.lastMs
    }
  }
  const whole = () => ask({ id: o.id, ...o.asides })
  steps.known = o.held !== undefined
  let answer = await ask({ id: o.id, ...(o.held ? { known: o.held.version, deltas: true } : {}), ...o.asides })
  // The host's `same` is about `held`, which this read still has in hand even when the budget dropped it
  // meanwhile: kept again, never pulled whole over the link (2026-12-10: a 646 KB range read whole
  // again on clouddev's busy link just after its server restarted, `again: same-not-kept`).
  if (answer.k === 'same' && !o.stillKept()) {
    if (o.keepHeld?.()) steps.again = 'same-kept-again'
    else { steps.again = 'same-not-kept'; answer = await whole() }
  }
  if (answer.k === 'delta') {
    steps.delta = answer.sent
    const rebuilt = applyDelta(answer, o.held)
    if (!rebuilt) { steps.again = 'delta-base-gone'; answer = await whole() }
    else if (await versionOfRows(answer.head, (rebuilt.wire as { rows: SessionHistoryMessage[] }).rows) !== answer.version) {
      // The kept rows are not the ones the host hashed: never keep this rebuild, read it whole.
      log.session.warn('host history delta did not rebuild the host\'s version: kept copy dropped, read again whole', {
        host: o.host, sessionId: o.sid, member: o.member, rows: answer.baseRows, from: answer.from, keep: answer.keep,
      })
      o.dropKept()
      steps.again = 'delta-version-mismatch'
      answer = await whole()
    } else answer = rebuilt
  }
  if (answer.k === 'paged') {
    const pagesAt = Date.now()
    steps.pages = answer.pages - 1
    try {
      answer = await takePages(answer, o.call)
    } finally {
      steps.pagesMs = Date.now() - pagesAt
    }
  }
  return answer
}

/** The pages of a parked answer, joined: one `full` answer (rows page by page, or a value's JSON in pieces). */
async function takePages(first: Extract<HistoryAnswer, { k: 'paged' }>, call: (m: string, args: unknown[]) => Promise<HistoryAnswer>): Promise<HistoryAnswer> {
  const rows: SessionHistoryMessage[] = [...(first.rows ?? [])]
  const text = [first.text ?? '']
  for (let n = 1; n < first.pages; n++) {
    const page = await call('readNextPage', [first.id, n])
    if (page.k !== 'page') throw new Error(`page ${n} of ${first.pages}: ${page.k}`)
    if (page.rows) for (const row of page.rows) rows.push(row)
    text.push(page.text ?? '')
  }
  const wire = (first.head.k === 'v' ? { k: 'v', value: JSON.parse(text.join('')) } : { ...first.head, rows }) as HistoryWire
  return { k: 'full', version: first.version, chars: first.chars, wire }
}

// ── Slow lines ───────────────────────────────────────────────────────────────

/**
 * A read that waited for a host that did not answer reads yet (a restart's or a reconnect's window):
 * the load of the copy kept on disk and the wait for the host, which no other line times (the steps of
 * logSlowRead begin once the host is asked). 2026-12-20: after each of a server's 32 starts in a day
 * the open sessions' reads took 2.1 to 3.5 s, and only the route's total said so. One line per host
 * each SLOW_LOG_EVERY_MS: every read of the window waits for the same host and ends with it.
 */
export function logHostWait(host: string, sid: string, member: string, diskMs: number, waitMs: number, back: boolean): void {
  if (diskMs + waitMs < HOST_READ_STEPS_MS) return
  const lines = slowLineDue(`wait\u0000${host}`)
  if (!lines) return
  log.session.info('host history read waited for its host', { host, sessionId: sid, member, diskMs, waitMs, back, ...(lines > 1 ? { slowLines: lines } : {}) })
}

/** Slow lines are throttled per kind, session and reader: one each SLOW_LOG_EVERY_MS, with how many it stands for. */
export const SLOW_LOG_EVERY_MS = 30_000
/** Past this many throttled keys, the ones whose window ended with nothing skipped are forgotten (a skipped count is never lost). */
const SLOW_LOG_KEYS = 1_000
const slowLogged = new Map<string, { at: number; skipped: number }>()
/** Whether a slow line for `key` is written now: the count of lines it stands for (1 + those skipped since), or 0. */
export function slowLineDue(key: string, now = Date.now()): number {
  const was = slowLogged.get(key)
  if (was && now - was.at < SLOW_LOG_EVERY_MS) { was.skipped++; return 0 }
  if (!was && slowLogged.size >= SLOW_LOG_KEYS) {
    for (const [k, v] of slowLogged) if (v.skipped === 0 && now - v.at >= SLOW_LOG_EVERY_MS) slowLogged.delete(k)
    // Every key still counts lines it will report: the oldest goes, its count with it (bounded, and rare).
    if (slowLogged.size >= SLOW_LOG_KEYS * 4) slowLogged.delete(slowLogged.keys().next().value!)
  }
  slowLogged.delete(key)
  slowLogged.set(key, { at: now, skipped: 0 })
  return 1 + (was?.skipped ?? 0)
}
/** Tests: forget the throttle. */
export function _resetSlowLinesForTesting(): void { slowLogged.clear() }

/**
 * The link's time of the last call split into its legs, by the two machines' clocks (each leg is off by
 * their difference, in opposite directions; their sum is exact): `outMs` the ask's way to the host's
 * answer code, `backMs` the answer's way back, `hostWaitMs` the host's own time in that code besides
 * its read and encoding (its row lookup, a delta's search, parking, its bases). The host's route on
 * either side of that code (its request parse before, the answer's JSON, its gzip and send after,
 * and any wait for its event loop) counts in outMs and backMs, and so does this leader's unpacking
 * of a gzipped answer (backMs). Absent for a host that does not stamp its answers.
 */
function linkLegs(steps: ReadSteps): { outMs?: number; backMs?: number; hostWaitMs?: number } {
  const h = steps.host
  if (!h || typeof h.inAt !== 'number' || typeof h.outAt !== 'number' || steps.lastAt === undefined || steps.lastDoneAt === undefined) return {}
  return {
    outMs: h.inAt - steps.lastAt,
    backMs: steps.lastDoneAt - h.outAt,
    hostWaitMs: Math.max(0, h.outAt - h.inAt - h.readMs - h.encodeMs),
  }
}

/**
 * Which step a slow read on its host waited on (2026-12-08: 22 reads at the 4.5 s request ceiling, no
 * line on either end saying where): the host's read and encoding (`hostReadMs`, `hostEncodeMs`), the rest
 * of the last call (`linkMs`: the ask's way there, the host's queue before it began, the answer's
 * way back), all calls (`callsMs`), the pages after them, and what moved (`chars` of the whole
 * answer, `sent` of a delta). A failed read has its own throttle, so a slow success never hides it.
 */
export function logSlowRead(host: string, sid: string, member: string, ms: number, steps: ReadSteps, answer: HistoryAnswer | null, error?: string): void {
  // Under HOST_READ_SLOW_MS it is a line of its own name and throttle: the slow line's count stays what it was.
  const kind = error ? 'failed' : ms >= HOST_READ_SLOW_MS ? 'read' : 'steps'
  const lines = slowLineDue(kind === 'steps' ? `steps\u0000${host}` : `${kind}\u0000${host}\u0000${sid}\u0000${member}`)
  if (!lines) return
  const hostMs = steps.host ? steps.host.readMs + steps.host.encodeMs : undefined
  log.session.info(kind === 'failed' ? 'host history read failed slowly' : kind === 'read' ? 'host history read slow' : 'host history read steps', {
    host, sessionId: sid, member, ms, ...(kind === 'steps' && steps.beforeAskMs !== undefined ? { beforeAskMs: steps.beforeAskMs } : {}), calls: steps.calls, callsMs: steps.callsMs, ...(steps.kind ? { answer: steps.kind } : {}), ...(steps.known !== undefined ? { known: steps.known } : {}),
    ...(steps.host ? { hostReadMs: steps.host.readMs, hostEncodeMs: steps.host.encodeMs, linkMs: Math.max(0, steps.lastMs - hostMs!) } : {}),
    ...linkLegs(steps),
    ...(lines > 1 ? { slowLines: lines } : {}),
    ...(steps.pages ? { pages: steps.pages, pagesMs: steps.pagesMs } : {}),
    ...(answer && 'chars' in answer ? { chars: answer.chars } : {}), ...(steps.delta !== undefined ? { sent: steps.delta } : {}),
    ...(steps.again ? { again: steps.again } : {}), ...(error ? { failed: error, during: steps.pages ? 'pages' : 'ask' } : {}),
  })
}
