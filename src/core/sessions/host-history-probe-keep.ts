/**
 * A host session's size probe, kept fresh while its reader pages back (2026-12-12). An older page
 * serves the windows it holds `final` from this side's copy only while a size probe of the file is
 * at most RANGE_PROBE_FRESH_MS (60 s) old (host-history-final-range.ts), so a reader who read one
 * page for a minute and clicked the next paid one host round trip for the probe (200 to 400 ms on the
 * user's relay) on a page whose every window was already here.
 *
 * An older page of a host session answered with more before it starts or restarts its keep (the
 * history route): the probe is asked again once it is PROBE_KEEP_EVERY_MS old (a probe a click asked
 * meanwhile counts), until PROBE_KEEP_FOR_MS after the last such page, then the keep ends: at most
 * PROBE_KEEP_ASKS (6) asks after the last page, and a round the host did not confirm (away, failed)
 * waits a whole PROBE_KEEP_EVERY_MS for the next. The newest page of a windowed session (whose first
 * older page the route reads ahead) starts a short keep (PROBE_KEEP_NEWEST_FOR_MS, two rounds) when
 * none runs, never in a reader's place. Each round also asks again the window the newest held row is
 * in while that window is still being written (keepWindowFresh): its copy is used only "moments
 * ago", and is never final. At most PROBE_KEEPS sessions at once (a newest read's keep goes first,
 * then the one paged longest ago); no ask while the host does not answer reads; a probe that answers
 * null (no file) ends the keep; nothing outlives the process. A probe asked here is the one a click
 * would ask: a file replaced or cut short since is found as a click finds it. Each ask runs outside
 * any caller's read (hosts/read-progress.ts outsideCallerReads) under a deadline of its own, as the
 * read ahead of the next page does, and logs one line.
 */
import { outsideCallerReads } from '../hosts/read-progress.js'
import { rangeProbeConfirmedAt } from './host-history-final-range.js'

/** How old a kept probe gets before it is asked again: inside the 60 s a probe stands for. */
export const PROBE_KEEP_EVERY_MS = 50_000
/** How long after a session's last older page its probe is kept. */
export const PROBE_KEEP_FOR_MS = 5 * 60_000
/** Most sessions whose probes are kept at once. */
export const PROBE_KEEPS = 8
/** One kept probe's own deadline. */
export const PROBE_KEEP_ASK_MS = 15_000

/** Most asks of one keep after its last older page: one every PROBE_KEEP_EVERY_MS of PROBE_KEEP_FOR_MS. */
export const PROBE_KEEP_ASKS = Math.floor(PROBE_KEEP_FOR_MS / PROBE_KEEP_EVERY_MS)
/**
 * How long a keep started by a newest read lasts (no older page yet): two rounds, the first older
 * page of a reader who read the newest one for up to a minute or two. A click on it keeps it as any page.
 */
export const PROBE_KEEP_NEWEST_FOR_MS = Math.round(2.5 * PROBE_KEEP_EVERY_MS)

interface Keep {
  host: string
  cwd: string | undefined
  until: number
  /** Asks since the last older page. */
  asks: number
  timer: ReturnType<typeof setTimeout> | undefined
  /** A round is under way: it schedules the next itself. */
  running: boolean
  /** Started by a newest read, no older page since: it never pushes out a reader's keep. */
  newest: boolean
}
const keeps = new Map<string, Keep>()
/**
 * The window each session's newest held row is in while that window is still being written (it
 * reaches the file's end, so it is never final): a round asks it again after the probe, so the
 * first older page after a pause finds it "moments ago" (session-history-pages.ts) instead of
 * asking for it over the link (2026-12-12). Forgotten once it is inside the file (final), or with its keep.
 */
const heldWindows = new Map<string, { start: number; end: number }>()

/** A page found the held row in [start, end) of `sid`, a window still being written. */
export function keepWindowFresh(sid: string, start: number, end: number): void {
  heldWindows.delete(sid)
  heldWindows.set(sid, { start, end })
  if (heldWindows.size > PROBE_KEEPS * 4) heldWindows.delete(heldWindows.keys().next().value!)
}

type Answer = 'confirmed' | 'none' | 'failed' | 'host-away'

/** A page of `sid` on `host` with more before it was answered: keep its probe fresh for PROBE_KEEP_FOR_MS from now. */
export function keepProbeFresh(sid: string, cwd: string | undefined, host: string, o: { newest?: boolean } = {}): void {
  const had = keeps.get(sid)
  if (o.newest) {
    // A newest read starts a short keep once; it leaves one running as it is, and takes no reader's place.
    if (had || keeps.size >= PROBE_KEEPS) return
    const keep: Keep = { host, cwd, until: Date.now() + PROBE_KEEP_NEWEST_FOR_MS, asks: 0, timer: undefined, running: false, newest: true }
    keeps.set(sid, keep)
    schedule(sid, keep)
    return
  }
  // The same keep, moved to the newest: its timer (or the round under way) runs on.
  const keep: Keep = had ?? { host, cwd, until: 0, asks: 0, timer: undefined, running: false, newest: false }
  keep.host = host
  keep.cwd = cwd
  keep.until = Date.now() + PROBE_KEEP_FOR_MS
  keep.asks = 0
  keep.newest = false
  keeps.delete(sid)
  keeps.set(sid, keep)
  if (!keep.timer && !keep.running) schedule(sid, keep)
  // Past the cap, a keep no older page asked for goes first, then the one paged longest ago.
  while (keeps.size > PROBE_KEEPS) drop([...keeps].find(([, k]) => k.newest)?.[0] ?? keeps.keys().next().value!)
}

function drop(sid: string): void {
  const keep = keeps.get(sid)
  if (keep?.timer) clearTimeout(keep.timer)
  keeps.delete(sid)
  heldWindows.delete(sid)
}

/** How long until `sid`'s probe is PROBE_KEEP_EVERY_MS old (none yet: a whole PROBE_KEEP_EVERY_MS). */
function dueIn(sid: string): number {
  const at = rangeProbeConfirmedAt(sid)
  return at === undefined ? PROBE_KEEP_EVERY_MS : Math.min(PROBE_KEEP_EVERY_MS, Math.max(0, at + PROBE_KEEP_EVERY_MS - Date.now()))
}

/** The next round, when the probe is due; at least `minMs` from now (a round that found nothing new waits a whole period). */
function schedule(sid: string, keep: Keep, minMs = 0): void {
  // Made outside any caller's read: the timer and what it starts carry no request's ask or tally.
  keep.timer = outsideCallerReads(() => setTimeout(() => {
    keep.timer = undefined
    void round(sid, keep).catch(() => {})
  }, Math.max(minMs, dueIn(sid))))
  keep.timer.unref?.()
}

/**
 * One round of `sid`'s keep: ended past its time or its PROBE_KEEP_ASKS, put off while the probe is
 * younger than due, else asked again. A round the host did not confirm (away, failed) waits a whole
 * PROBE_KEEP_EVERY_MS before the next: asks are never closer than that.
 */
async function round(sid: string, keep: Keep): Promise<void> {
  if (keeps.get(sid) !== keep || keep.running) return
  if (Date.now() > keep.until || keep.asks >= PROBE_KEEP_ASKS) { drop(sid); return }
  keep.running = true
  let minMs = 0
  try {
    // Not yet due (a probe the host confirmed less than PROBE_KEEP_EVERY_MS ago); none confirmed: due.
    if (rangeProbeConfirmedAt(sid) !== undefined && dueIn(sid) > 0) return
    const answer = await askProbe(sid, keep)
    if (answer === 'none') { if (keeps.get(sid) === keep) drop(sid); return }
    if (answer !== 'confirmed') minMs = PROBE_KEEP_EVERY_MS
  } finally {
    keep.running = false
    if (keeps.get(sid) === keep && !keep.timer) schedule(sid, keep, minMs)
  }
}

/** Asks `sid`'s size probe again ('none': it answered null, no file to page: the keep ends). */
async function askProbe(sid: string, keep: Keep): Promise<Answer> {
  const [{ hostReadsHistory }, { boundHostRead }, { readSessionHistoryRange }, { log }] = await Promise.all([
    import('./host-history-reads.js'), import('../hosts/remote-read-bound.js'), import('../session-history.js'), import('../../logging/index.js'),
  ])
  if (!hostReadsHistory(keep.host)) return 'host-away'
  keep.asks++
  const startedAt = Date.now()
  const before = rangeProbeConfirmedAt(sid)
  let answer: Answer = 'failed'
  try {
    answer = await outsideCallerReads(async () => {
      const probe = await boundHostRead(keep.host, () => readSessionHistoryRange(sid, keep.cwd, keep.host, 0, 0), { answerByMs: PROBE_KEEP_ASK_MS })
      const at = rangeProbeConfirmedAt(sid)
      return probe === null ? 'none' : at !== undefined && at !== before ? 'confirmed' : 'failed'
    })
  } catch { /* the next round, or the next click, asks again */ }
  // The held row's window still being written, asked again under the probe just confirmed.
  const held = answer === 'confirmed' ? heldWindows.get(sid) : undefined
  let window: 'asked' | 'final' | 'failed' | undefined
  if (held) {
    try {
      const got = await outsideCallerReads(() => boundHostRead(keep.host, () => readSessionHistoryRange(sid, keep.cwd, keep.host, held.start, held.end), { answerByMs: PROBE_KEEP_ASK_MS }))
      // Inside the file now (final): its copy serves with no ask, as any whole window's does.
      window = !got || got.fileSize > held.end ? 'final' : 'asked'
      if (window === 'final' && heldWindows.get(sid) === held) heldWindows.delete(sid)
    } catch { window = 'failed' }
  }
  log.session.info('older pages: size probe kept fresh', {
    sessionId: sid, host: keep.host, answer, ms: Date.now() - startedAt, leftMs: Math.max(0, keep.until - Date.now()),
    ...(window ? { window } : {}),
  })
  return answer
}

/** Tests: the sessions whose probes are kept, oldest first. */
export function _probeKeepsForTesting(): string[] {
  return [...keeps.keys()]
}

/** Tests: run every kept session's round now (instead of its timer), and wait for them. */
export async function _runProbeKeepsForTesting(): Promise<void> {
  const due = [...keeps.entries()]
  for (const [, keep] of due) if (keep.timer) { clearTimeout(keep.timer); keep.timer = undefined }
  await Promise.all(due.map(([sid, keep]) => round(sid, keep)))
}

/** Tests: no keeps. */
export function _resetProbeKeepsForTesting(): void {
  for (const sid of [...keeps.keys()]) drop(sid)
  heldWindows.clear()
}
