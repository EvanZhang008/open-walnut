/**
 * A transcript page built from the tail of a session's stream file, read in a window that grows
 * until it answers the page asked for. The reader of a server that cannot build pages from the
 * session's own records (the cloud companion while the Mac is away or slow: web/routes/api-v1.ts)
 * reads the host's file over its daemon bridge (`read-history {sid, tailBytes}`).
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
 */
export async function parseTailRead(main: string, cut: boolean | undefined, tailBytes: number): Promise<TailRead> {
  await new Promise<void>((resolve) => setImmediate(resolve))
  return { rows: transcriptRowsFromJsonl(main), cut: windowCut(main, cut, tailBytes) }
}

export interface TailPage {
  version: 1
  sessionId: string
  exportedAt: string
  truncated: boolean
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
export function tailPageBounds(rows: readonly TranscriptRow[], want: TailWant): { start: number; end: number; full: boolean } {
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
  const enoughText = visible === 0 ? end > 0 || want.before === undefined : seen >= visible
  return { start, end, full: capped || (enoughText && reachedSince) }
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
      return page(sessionId, got.rows, b, got.cut)
    }
  }
  if (want.before !== undefined) noteOlderPageStep(sessionId, steps.length - 1)
  if (!last) return null
  const b = tailPageBounds(last.rows, want)
  // An older page short of what was asked still answers when it holds rows: the next page reads on.
  if (want.before !== undefined && b.end - b.start === 0) return null
  return page(sessionId, last.rows, b, last.cut)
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

function page(sessionId: string, rows: TranscriptRow[], b: { start: number; end: number }, cut: boolean): TailPage {
  return {
    version: 1,
    sessionId,
    exportedAt: new Date().toISOString(),
    truncated: cut || b.start > 0,
    messages: rows.slice(b.start, b.end),
  }
}
