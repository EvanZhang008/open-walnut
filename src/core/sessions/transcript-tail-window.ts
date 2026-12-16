/**
 * A transcript page built from the tail of a session's stream file, read in a window that grows
 * until it answers the page asked for. The reader of a server that cannot build pages from the
 * session's own records (the cloud companion while the Mac is away or slow: web/routes/api-v1.ts)
 * reads the host's file over its daemon bridge (`read-history {sid, tailBytes, lean}`). It is the
 * fallback there: a session a linked host runs and judges gets its pages from that host, built
 * as the Mac builds them (web/routes/session-stream-v1.ts buildTranscriptViaBridge).
 *
 * The windows are asked `lean` (2026-12-11, the same day's second finding): the stream file holds
 * every token delta of a turn, so megabytes of them sit after the person's last message in a busy
 * turn and even the largest raw window held no row before it. A lean window is filled with the
 * lines the parser reads, the process manager scanning back over the deltas between them
 * (providers/stream-lean-tail-core.ts). One that predates `lean` answers the raw tail, and the
 * page is what those bytes hold.
 *
 * Why it grows (2026-12-11, the phone on a 355 MB session on a dev host, the Mac away): one 512 KB
 * tail held 12 rows, 45 minutes of a busy session. It did not reach the rows the phone held from
 * the synced copy, so the phone showed those 12 and nothing above them, and the answer said no
 * older page existed. A page is answered once it holds what was asked:
 *
 *   newest    `visible` text rows and back to `since` (the newest row the phone holds, so the
 *             answer overlaps it), or the file's start
 *   before    `visible` text rows strictly older than `before`, or the file's start
 *
 * Each step reads a larger tail (TAIL_WINDOW_STEPS), never past the last one: a page that is still
 * short there is answered as far as it got (newest) or not at all (before: `null`, the caller says
 * the older page is not here). `truncated` says rows exist above the page: the window was cut, or
 * the page starts past the window's first row.
 *
 * A row's time comes from the window's own lines, never from the clock (transcript-from-jsonl.ts
 * RowTimes), so `since` and `before` compare the same times on every read. A cut window begins at
 * its first stamped line: the lines before it give no row here (they are older rows not reached,
 * and the window says `cut`), so a page that needs them is not full and the next window is read.
 */
import { transcriptRowsFromJsonl, TRANSCRIPT_TAIL_ROWS, type TranscriptRow } from './transcript-from-jsonl.js'

/**
 * The window sizes a read tries, smallest first. The largest bounds one bridge frame: 2 MB, the
 * most any other bridge read asks (core/send-direct-gate.ts MARKER_TAIL_BYTES), as bulk on a bridge
 * is what has ended one in the field (web/routes/bridge-ingest.ts). On the 2026-12-11 session that
 * reaches about an hour back; older pages need the Mac.
 */
export const TAIL_WINDOW_STEPS = [512 * 1024, 1024 * 1024, 2 * 1024 * 1024] as const
/** Text rows a page holds at most however many were asked (the primary's TRANSCRIPT_VISIBLE_MAX). */
export const TAIL_VISIBLE_MAX = 200
/** Rows a page holds at most (the primary's TRANSCRIPT_PAGE_MAX). */
export const TAIL_PAGE_MAX = 600
/** How far a page start moves back so it does not split a run of rows sharing a timestamp. */
const TIMESTAMP_RUN_MAX = 50

export interface TailWant {
  /** The newest row the reader holds: a newest page reaches back to it. */
  since?: string
  /** Text rows the page should hold. */
  visible?: number
  /** An older page: rows strictly older than this. */
  before?: string
}

/** One read of the file's tail, parsed: its rows, and whether the window started past the file's start. */
export interface TailRead {
  rows: TranscriptRow[]
  cut: boolean
}

/**
 * The rows of one tail window as the daemon sent it, parsed off the event loop's critical path: the
 * text is split and parsed after a yield, so a 2 MB window (about 6 ms) never runs in the same
 * tick as the request that asked for it. `cut` absent: a daemon from before the field (windowCut).
 * `listHidden`: experiment threads_list_hidden as the caller read it (thread-list-switch.ts).
 */
export async function parseTailRead(main: string, cut: boolean | undefined, tailBytes: number, listHidden = false): Promise<TailRead> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  const isCut = windowCut(main, cut, tailBytes)
  return { rows: transcriptRowsFromJsonl(main, { cut: isCut, ...(listHidden ? { listHidden: true } : {}) }), cut: isCut }
}

/**
 * How long the size of a session's stream file may take (`status` of the session, asked only of a
 * process manager that does not say whether its window cut the file, and only for a short window).
 */
export const TAIL_STATUS_MS = 5_000

/** What a tail read answered (`read-history {sid, tailBytes}`), as its link handed it over. */
export interface TailReply { main?: unknown; cut?: unknown }

/**
 * One tail read as the growing read takes it: the window's rows and whether it was cut, or null
 * when the file has no line (no stream under this id, or none yet). Every reader hands its reply
 * here (the companion, a host replica alone, a host server's own page), so they agree on three edges:
 *
 *   empty and cut     the newest line is larger than the window, a lean scan met only token
 *                     deltas within its bound, or a cut window holds no stamped line (its rows
 *                     have no time of their own to take): no rows, cut, and a larger window is read
 *   no word on `cut`  a process manager from before the field. A window close to the size asked is
 *                     cut (windowCut). A short one may still be cut: the line its window began in
 *                     was dropped whole, and one image or file read is most of a 512 KB window. So
 *                     the file's size decides, from `status` of the session (`readStatus`), asked
 *                     after the window so a file that grew past it meanwhile reads as cut; and with
 *                     no word from `status` either (a session it no longer holds, a refusal, no
 *                     answer in time) the window is cut: a page never says it is whole on a guess,
 *                     since a phone that reads it as whole drops the rows it holds (2026-12-11)
 *   nobody to ask     (`readStatus` absent) the size of what was sent decides alone
 *
 * `readStatus` reads the process manager's `status` of the session (a file's size); it asks the
 * session nothing (the name `askStatus` is a side question's: status-ask-echo-guard.test.ts).
 */
export async function tailReadOf(reply: TailReply, tailBytes: number, readStatus?: () => Promise<Record<string, unknown>>, listHidden = false): Promise<TailRead | null> {
  const main = typeof reply.main === 'string' ? reply.main : ''
  const said = typeof reply.cut === 'boolean' ? reply.cut : undefined
  if (main === '') return said === true ? { rows: [], cut: true } : null
  if (said !== undefined || !readStatus || windowCut(main, undefined, tailBytes)) return parseTailRead(main, said, tailBytes, listHidden)
  let status: Record<string, unknown> | null = null
  try { status = await readStatus() } catch { /* no word */ }
  // `mtime` is there only when the file could be read (its size is 0 otherwise).
  const sized = status?.ok === true && status.exists === true && typeof status.mtime === 'string' && typeof status.size === 'number'
  return parseTailRead(main, sized ? (status!.size as number) > tailBytes : true, tailBytes, listHidden)
}

export interface TailPage {
  version: 1
  sessionId: string
  exportedAt: string
  truncated: boolean
  /**
   * Only on a page asked with `since`: whether it reaches back to it (the primary's field of the
   * same name). 2026-12-16: with the Mac away a phone's catch-up read was answered with the rows a
   * window held within the read's budget, 11 rows that all came after the phone's newest one, and
   * nothing in the answer said it stopped short: the phone took it for the whole page.
   */
  sinceReached?: boolean
  messages: TranscriptRow[]
}

/** A row a reader sees as text, the unit `visible` counts (tool rows are not). */
function isTextRow(r: TranscriptRow): boolean {
  return (r.role === 'user' || r.role === 'assistant') && r.kind === undefined && r.text.trim() !== ''
}

/**
 * Whether the window was cut. A daemon that predates `cut` sends the window alone: a window close
 * to the size asked is taken as cut (the first line was dropped whole, so it reads a little short),
 * and an older page that then comes back empty tells the phone there is none.
 */
export function windowCut(main: string, cut: boolean | undefined, tailBytes: number): boolean {
  if (typeof cut === 'boolean') return cut
  return Buffer.byteLength(main, 'utf8') >= tailBytes / 2
}

/** The [start, end) of `rows` that answers `want`, and whether it holds all that was asked. */
export function tailPageBounds(rows: readonly TranscriptRow[], want: TailWant): { start: number; end: number; full: boolean; reachedSince: boolean } {
  let end = rows.length
  if (want.before !== undefined) while (end > 0 && rows[end - 1].timestamp >= want.before) end--
  const floor = Math.max(0, end - TAIL_PAGE_MAX)
  let start = want.before !== undefined ? end : Math.max(0, end - TRANSCRIPT_TAIL_ROWS)
  const visible = Math.min(want.visible ?? 0, TAIL_VISIBLE_MAX)
  let seen = 0
  let i = end - 1
  if (visible > 0) {
    for (; i >= floor; i--) {
      if (isTextRow(rows[i])) seen++
      if (seen >= visible) break
    }
    start = Math.min(start, Math.max(i, floor))
  } else if (want.before !== undefined) {
    start = Math.max(floor, end - TRANSCRIPT_TAIL_ROWS)
  }
  let reachedSince = want.since === undefined
  if (want.since !== undefined) {
    while (start > floor && rows[start - 1].timestamp >= want.since) start--
    // Reached once the page holds, or starts right after, a row older than `since`: the rows from
    // `since` on are then all in it, and so is the newest row the reader holds.
    reachedSince = start > 0 ? rows[start - 1].timestamp < want.since : rows.length > 0 && rows[0].timestamp < want.since
  }
  // A page bounded by TAIL_PAGE_MAX holds all a page may: reading further back adds nothing to it.
  const capped = start === floor && floor > 0
  for (let back = 0; start > 0 && start < end && back < TIMESTAMP_RUN_MAX
    && rows[start - 1].timestamp === rows[start].timestamp; back++) start--
  // A window that holds no row answers no page: cut, a larger one is read (a newest page asked without `visible` too).
  const enoughText = visible === 0 ? end > 0 : seen >= visible
  return { start, end, full: capped || (enoughText && reachedSince), reachedSince }
}

/** How long the whole growing read may take: past it, the page is answered from the windows read. */
export const TAIL_READ_BUDGET_MS = 8_000

/**
 * The page `want` asks for, read from the tail through `read` (one call per window size, smallest
 * first; null: the file has no lines. A window whose newest line is larger than it reads as no rows,
 * cut, and the next window is read). A larger
 * window that fails, or one asked past TAIL_READ_BUDGET_MS, leaves the page to the windows already
 * read. Null for an older page none of them reaches; a newest page none could read throws the
 * first window's error, or is null when no window held a line.
 */
export async function readTailWindowPage(
  sessionId: string,
  want: TailWant,
  read: (tailBytes: number) => Promise<TailRead | null>,
  steps: readonly number[] = TAIL_WINDOW_STEPS,
  now: () => number = Date.now,
): Promise<TailPage | null> {
  const started = now()
  let last: TailRead | null = null
  // An older page starts at the window the session's last older page needed: the cursor only moves
  // back, so the smaller windows would be read (and cross the bridge) for nothing.
  const from = want.before !== undefined ? Math.min(olderPageStep.get(sessionId) ?? 0, steps.length - 1) : 0
  for (let step = from; step < steps.length; step++) {
    const tailBytes = steps[step]
    if (last && now() - started > TAIL_READ_BUDGET_MS) break
    let got: TailRead | null
    try {
      got = await read(tailBytes)
    } catch (err) {
      if (!last) throw err
      break
    }
    // No lines at all (no stream under this id, or none yet): a larger window holds none either.
    if (!got) break
    last = got
    const b = tailPageBounds(got.rows, want)
    if (b.full || !got.cut) {
      if (want.before !== undefined) noteOlderPageStep(sessionId, step)
      return page(sessionId, got.rows, b, got.cut, want)
    }
  }
  if (want.before !== undefined) noteOlderPageStep(sessionId, steps.length - 1)
  if (!last) return null
  const b = tailPageBounds(last.rows, want)
  // An older page short of what was asked still answers when it holds rows: the next page reads on.
  if (want.before !== undefined && b.end - b.start === 0) return null
  return page(sessionId, last.rows, b, last.cut, want)
}

/** The window step each session's last older page needed (bounded: the newest sessions asked). */
const olderPageStep = new Map<string, number>()
const OLDER_PAGE_STEP_SESSIONS = 200
function noteOlderPageStep(sessionId: string, step: number): void {
  olderPageStep.delete(sessionId)
  olderPageStep.set(sessionId, step)
  while (olderPageStep.size > OLDER_PAGE_STEP_SESSIONS) olderPageStep.delete(olderPageStep.keys().next().value as string)
}
/** Test seam. */
export function _resetTailWindowForTesting(): void { olderPageStep.clear() }

function page(sessionId: string, rows: TranscriptRow[], b: { start: number; end: number; reachedSince: boolean }, cut: boolean, want: TailWant): TailPage {
  // A window that is the whole file, read from its first row, holds every row after `since` too.
  const sinceReached = want.since === undefined ? undefined : b.reachedSince || (!cut && b.start === 0)
  return {
    version: 1,
    sessionId,
    exportedAt: new Date().toISOString(),
    truncated: cut || b.start > 0,
    ...(sinceReached !== undefined ? { sinceReached } : {}),
    messages: rows.slice(b.start, b.end),
  }
}
