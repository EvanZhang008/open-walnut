/**
 * Progress per READ, counted per command (remote-read-bound.ts).
 *
 * A read on a remote host is judged by the bytes reaching it. Counted per host,
 * one slow read kept every other read on the host looking busy: a Files list
 * behind a 600KB file at 8KB/s never asked the link anything and sat until its
 * command's own 30s timeout (gate review, 2026-10-02). So each read runs in a
 * context of its own, and every daemon command sent inside it (DaemonConnection
 * .send) adds how many bytes have reached that command so far: those of the
 * socket its reply rides. A command on the main socket also counts what the
 * link brings ahead of its reply (on one ssh stream the reply waits behind the
 * bulk socket's bytes). A read with no command yet has no count of its own and
 * the caller falls back to the host's.
 *
 * A read's context outlives it: a timer or a loop started inside it (a dial the
 * read set off, that connection's own re-pushes) keeps the context for good. So
 * a settled read is CLOSED (close()): it takes no more commands and lets go of
 * the ones it had, or every background command of that connection would be
 * added to it forever.
 *
 * Zero imports beyond node: the pool and the bound both use it.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

/** One read's commands, each able to say how many bytes have reached it. */
export class ReadProgress {
  private credits: Array<() => number> = []
  private closed = false

  /** `parent`: the read this one runs inside (a bound read within a bound read); it counts these commands too. */
  constructor(private readonly parent?: ReadProgress) {}

  /** A command sent inside this read: `credit()` is its bytes so far (frozen once it settles). */
  add(credit: () => number): void {
    if (this.closed) return
    this.credits.push(credit)
    this.parent?.add(credit)
  }

  /** The read settled: no command counts for it any more. */
  close(): void {
    this.closed = true
    this.credits = []
  }

  /** Test seam: does it still take commands? */
  get open(): boolean {
    return !this.closed
  }

  /** Commands sent inside this read so far. */
  get commands(): number {
    return this.credits.length
  }

  /** Bytes that reached this read's commands so far; -1 before its first command. */
  bytes(): number {
    if (this.credits.length === 0) return -1
    let n = 0
    for (const credit of this.credits) n += Math.max(0, credit())
    return n
  }
}

const store = new AsyncLocalStorage<ReadProgress>()

/** Run `fn` as the read `progress` counts for (every await inside it included). */
export function runWithReadProgress<T>(progress: ReadProgress, fn: () => T): T {
  return store.run(progress, fn)
}

/** The read the caller runs inside, if any. */
export function currentReadProgress(): ReadProgress | undefined {
  return store.getStore()
}

/** A command was sent: count its bytes for the read it was sent inside, if any. */
export function creditCurrentRead(credit: () => number): void {
  store.getStore()?.add(credit)
}

/**
 * The request a read runs for (remote-read-bound.ts acrossHandover): when it must answer by
 * (Infinity: no ceiling), and whether a copy kept on this side answers it at once while its host
 * is away (a page that takes a stale answer and reads again). A wait inside the read (a host that
 * is back in seconds, host-history-reads.ts) takes no more than the request has left.
 */
export interface ReadAsk {
  answerByAt: number
  preferCopy: boolean
  /** A host that is out is not waited for at all, copy or not: the page is told so and asks again by itself. */
  noHostWait?: boolean
}

const askStore = new AsyncLocalStorage<ReadAsk>()

export function runWithReadAsk<T>(ask: ReadAsk, fn: () => T): T {
  return askStore.run(ask, fn)
}

export function currentReadAsk(): ReadAsk | undefined {
  return askStore.getStore()
}

/**
 * Run `fn`, and every socket, timer and process it makes, as no caller's read. AsyncLocalStorage
 * hands a read's ReadAsk and ReadProgress to everything made inside it, so a host link dialed by a
 * request's read carried that request's ask in all its events for the life of the process: a
 * session's turn end, arriving on it, armed its reads with a ceiling long past. 2026-12-11 on the Mac:
 * the stream check 15 s after each turn of two sessions on clouddev read their whole history with no
 * version (8.2 and 11.1 MB crossed), its copy on disk skipped for want of time (host-history-kept.ts).
 * A link that serves later callers is made outside (session-channel/person-call.ts outsidePersonCall).
 */
export function outsideCallerReads<T>(fn: () => T): T {
  return askStore.exit(() => store.exit(() => tallyStore.exit(() => heldStore.exit(() => pageProbeStore.exit(fn)))))
}

/** Whether the work running now is inside a caller's read (its ask or its progress). */
export function inCallerRead(): boolean {
  return askStore.getStore() !== undefined || store.getStore() !== undefined || tallyStore.getStore() !== undefined
    || pageProbeStore.getStore() !== undefined || heldStore.getStore() !== undefined
}

/**
 * What one older page cost (web/routes/sessions.ts logs it): each host read it asked and how long
 * those took, the ranges it took from copies kept here instead, and the image checks its rows
 * started. 2026-12-11: what a page spent its second on could only be inferred, as no host read of
 * it reached the 2 s slow line.
 */
export interface PageTally {
  /** Host reads asked (each may be more than one call: pages of a long answer). */
  asks: number
  /** Their time, summed (they run one after another). */
  askMs: number
  /** Host reads already in flight for another caller (a poll, a read ahead) that this page waited on. */
  joins: number
  /** That wait, summed. */
  joinMs: number
  /** How the host answered them, by kind (same, full, delta, ...; `here`: read on this side as the
   *  host said, `failed`: no answer). */
  answers: Record<string, number>
  /** Ranges answered from a copy the host marked final (sessions/host-history-final-range.ts). */
  finalCopies: number
  /** The held row's window taken from a copy the host answered moments ago. */
  recentCopies: number
  /** The held row's window, still being written, taken from a copy answered longer ago (in memory,
   *  or on disk with its side record) under a probe the host answered now. */
  heldCopies: number
  /** The page planned from a size probe asked moments ago, not one of its own. */
  probeReused: boolean
  /** Of `asks`, the size probes (the file's size and incarnation, which a final copy is served by). */
  probeAsks: number
  /** Ranges of the page not answered from a final copy, by why (host-history-final-range.ts
   *  FinalCopyMiss). Each then went on as any read does: asked of the host, joined to that read in
   *  flight, read here as the host said, or a kept copy while it is away; so their sum is about the
   *  asks that are not probes, plus the joins. (The held row's window answered moments ago is taken
   *  before this question, and counted as a recent copy.) */
  copyMissed: Record<string, number>
  /** Pictures the rows name, first seen by this read: each a check for its file on this side. */
  imageChecks: number
  /** Of those, the ones asked of the host behind the read (started, or joined when a fetch of the
   *  same picture runs). No read waits for them. */
  imageAsks: number
  /** The transcript's size, as the side that read it saw it (none: the read never looked). */
  fileBytes?: number
  /** The steps of the reader that ran, here or on its host: ms from its entry (history-read-marks.ts). */
  readMarks?: () => Record<string, number>
  /** What the host said it spent on the reads asked or joined: reading, and writing the answer (none: it said nothing). */
  hostReadMs?: number
  hostEncodeMs?: number
  /** An open's whole read of a host's chat: `used` when it was answered from what this side holds with
   *  no ask of the host, else why not (sessions/history-held-proof.ts HeldOutcome). */
  held?: string
}

const tallyStore = new AsyncLocalStorage<PageTally>()

export function newPageTally(): PageTally {
  return {
    asks: 0, askMs: 0, joins: 0, joinMs: 0, answers: {}, finalCopies: 0, recentCopies: 0, heldCopies: 0, probeReused: false,
    probeAsks: 0, copyMissed: {}, imageChecks: 0, imageAsks: 0,
  }
}

/** Run `fn` as the page `tally` counts for (every await inside it included). */
export function runWithPageTally<T>(tally: PageTally, fn: () => T): T {
  return tallyStore.run(tally, fn)
}

/** The older page the work running now counts for, if any. */
export function currentPageTally(): PageTally | undefined {
  return tallyStore.getStore()
}

/** Count `add` for the older page the work running now is part of (none: nothing to count). */
export function countForPage(add: (tally: PageTally) => void): void {
  const tally = tallyStore.getStore()
  if (tally) add(tally)
}

/**
 * Whether the reads running now are an open's, which a page fetched before the click may answer; the
 * fetch of such a page, which notes each host read it makes by key (`reads`); or the page's question of
 * what is new after one, which its host itself answers (`ask`) (sessions/history-held-proof.ts).
 */
export interface HeldScope { sid: string; startedAt: number; reads?: Map<string, { member: string; version: string }>; ask?: true }
const heldStore = new AsyncLocalStorage<HeldScope>()
export function runWithHeldScope<T>(scope: HeldScope, fn: () => T): T {
  return heldStore.run(scope, fn)
}
/** The scope the work running now is in, when it is of `sid`. */
export function currentHeldScope(sid: string): HeldScope | undefined {
  const scope = heldStore.getStore()
  return scope?.sid === sid ? scope : undefined
}

/** The size probe an older page planned from (the file's size and incarnation, as its host said),
 *  and when the page started (`at`). */
export interface PageProbe { sid: string; fileSize: number; epoch?: string; at: number }

const pageProbeStore = new AsyncLocalStorage<PageProbe>()

/**
 * Run an older page's reads under the size probe it planned from (session-history-pages.ts): its
 * freshness is decided once, when the page starts, and holds for every range of that page. A probe
 * judged again at each range ran out halfway through a page (2026-12-12 on the Mac: a page started
 * with a probe 59 s old, and its last window, final and kept, was asked of the host again).
 */
export function runWithPageProbe<T>(probe: PageProbe, fn: () => T): T {
  return pageProbeStore.run(probe, fn)
}

/** The probe the older page running now planned from, when it is of `sid`. */
export function currentPageProbe(sid: string): PageProbe | undefined {
  const probe = pageProbeStore.getStore()
  return probe?.sid === sid ? probe : undefined
}
