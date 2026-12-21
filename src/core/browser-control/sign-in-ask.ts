/**
 * `browser request_sign_in`: an agent that meets a sign-in page (or a page that refuses it, such as
 * Google's "This browser or app may not be secure") asks the person to sign in themselves, in place
 * (2026-11-08, the user, on another agent's browser: "let our browser task learn from this"). The
 * task's Browser view shows the ask on its card with Take over, and one approval rings them
 * wherever Walnut is open (sign-in-ring.ts, the one place an ask is made); the person takes the tab, signs in
 * with their own hands, and presses Done (Hand back), and the agent's waiting call answers `done`.
 * The sign-in stays in the person's own browser profile, so later runs of the task are signed in.
 *
 * One ask per tab at a time. The agent holds its call up to `wait_ms` at a time and calls again
 * with the ask's id, as for an approval; the shell command waits by itself, through a Walnut
 * restart too (src/lib/wait-through-restart.ts). The asks are kept across a restart
 * (core/kept-asks.ts; 2026-11-20: a deploy during the wait made a second card): the same id is the
 * same ask after boot, and the person's Done after the restart ends it. The tab's holding is the
 * hub's, in memory: the extension reports its tabs again when it reconnects, and an ask whose tab
 * that report does not give to its owner ends as gone (onTabsReported), as it would have had the
 * hub seen the tab go.
 *
 * `kind: 'passkey'`: the ask Walnut makes by itself when the page asks for a passkey in a tab the
 * person is not looking at (passkey-ask.ts); the same ask, the same ring, Take over and Done.
 */
import crypto from 'node:crypto'
import { keptMap } from '../kept-asks.js'
import { onHoldingEnded, onTabsReported, personHasTab, tabOwner } from './hub.js'

/**
 * How an ask ends. `ready`: the person said yes after the page had stopped waiting for them
 * (sign-in-late.ts): the agent does the step again, and the tab goes to them as the page asks.
 */
export type SignInEnd = 'done' | 'stopped' | 'gone' | 'ready'

export interface SignInAsk {
  id: string
  owner: string
  device: string
  tab: number
  /** The site to sign in to, as the agent named it or the tab's address gave it. */
  site?: string
  /** One line from the agent: what to sign in to, why. */
  note?: string
  /** The page asked for a passkey, which the browser shows only in a tab in front of the person (passkey-ask.ts). */
  kind?: 'passkey'
  /** The site (registrable domain) the tab was on when a passkey ask was made: gone to another, the ask is over. */
  page?: string
  /** The person was rung for it (sign-in-ring.ts); absent, only the task's Browser view asks, and the agent is told so. */
  rung?: true
  /** Rung with the card in Walnut only: quiet mode (their Focus) held the notification outside it. */
  quiet?: true
  /** When the page last asked for the passkey: its request is held from then, a few minutes (sign-in-late.ts). */
  heldAt?: number
  /** When that request ran out with the person not there: their yes can no longer bring the prompt up by itself. */
  lapsed?: number
  /** When the tab last went to the person for this ask (their Take over, their yes on a card): from then they are expected to finish and press Done. */
  takenAt?: number
  /** When they were reminded that the tab still waits for them (sign-in-late.ts); gone once the tab goes to them anew or the card is gone. */
  still?: number
  /** They were reminded for this ask: once, however often the tab goes to them again (2026-12-13: a second card for one sign-in read as "why u keep asking"). */
  reminded?: true
  /** They said they are finished (their yes on the reminder) and the browser did not take the tab back yet: handed back as soon as it answers (sign-in-ring.ts doneDue). */
  doneSaid?: number
  /** When a passkey Walnut keeps was given in the tab while it was theirs for this ask (sign-in-given.ts): left alone after it, the tab goes back to the agent by itself. */
  givenAt?: number
  /** They used the tab after that passkey was given: it stays theirs until their Done. */
  kept?: true
  /** The tab went back to the agent by itself after their passkey was given, with no Done of theirs: the ask's end says so (sign-in-end-words.ts). */
  auto?: true
  at: number
  end?: { why: SignInEnd; at: number }
  /** The agent read that end in an answer of its own call; absent a moment after the end, Walnut tells its task (sign-in-late.ts). */
  heard?: true
}

/** An ask is kept this long at most, answered or not. */
export const ASK_MS = 60 * 60_000
/**
 * Unless the person took the tab for it: then it is kept this long from that moment, so their
 * Done still ends it, and reaches the task, when they come back to that computer hours or days
 * later (the tab closed, Stop and Done end it sooner).
 */
export const TAKEN_KEEP_MS = 7 * 24 * 60 * 60_000
/** A browser's report made as the tab went to them can still say it is the agent's: only a later one counts. */
const TAKEN_SETTLE_MS = 60_000
/** An answered ask stays readable this long, for the agent's next call. */
const ENDED_KEEP_MS = 10 * 60_000

const asks = keptMap<SignInAsk>('browser-sign-in')

/** Until when an open ask is kept. */
export function askUntil(a: Pick<SignInAsk, 'at' | 'takenAt'>): number {
  return a.takenAt ? Math.max(a.at + ASK_MS, a.takenAt + TAKEN_KEEP_MS) : a.at + ASK_MS
}
const waiters = new Map<string, Set<() => void>>()

function sweep(now = Date.now()): void {
  for (const [id, a] of asks) {
    if (now > askUntil(a) || (a.end && now - a.end.at > ENDED_KEEP_MS)) {
      asks.delete(id)
      for (const fn of waiters.get(id) ?? []) fn()
      waiters.delete(id)
    }
  }
}

/** The open ask on the tab, if any (`owner`: only that holder's). */
export function openAsk(device: string, tab: number, owner?: string): SignInAsk | undefined {
  sweep()
  for (const a of asks.values()) if (a.device === device && a.tab === tab && !a.end && (owner === undefined || a.owner === owner)) return a
  return undefined
}

/** A new ask on the tab (an open one there is the same ask, its words updated). */
export function askSignIn(o: { owner: string; device: string; tab: number; site?: string; note?: string; kind?: 'passkey'; page?: string }): SignInAsk {
  const had = openAsk(o.device, o.tab)
  if (had && had.owner === o.owner) {
    if (o.note) had.note = o.note
    if (o.site) had.site = o.site
    // The agent's own ask on a tab whose page then asked for a passkey is that passkey's ask.
    if (o.kind) had.kind = o.kind
    if (o.page) had.page = o.page
    // The page asked (again): a request is held from now, whatever ran out before.
    if (o.kind === 'passkey') { had.heldAt = Date.now(); delete had.lapsed }
    if (o.note || o.site || o.kind || o.page) asks.changed()
    return had
  }
  // Another owner's ask on a tab that changed hands is over.
  if (had) endSignIn(o.device, o.tab, 'gone')
  const a: SignInAsk = {
    id: `si-${crypto.randomUUID()}`, owner: o.owner, device: o.device, tab: o.tab, at: Date.now(),
    ...(o.site ? { site: o.site } : {}), ...(o.note ? { note: o.note } : {}), ...(o.kind ? { kind: o.kind } : {}), ...(o.page ? { page: o.page } : {}),
    ...(o.kind === 'passkey' ? { heldAt: Date.now() } : {}),
  }
  asks.set(a.id, a)
  return a
}

/** The person was rung for this ask (sign-in-ring.ts): what the agent is told says so from now on. `quiet`: with the card in Walnut only. */
export function markRung(id: string, quiet?: boolean): void {
  const a = asks.get(id)
  if (!a || (a.rung && (quiet === undefined || !!a.quiet === quiet))) return
  a.rung = true
  if (quiet) a.quiet = true; else if (quiet === false) delete a.quiet
  asks.changed()
}

/** No card asks for it after all (the ring was not made, or its card went and none replaced it): the agent is told so. */
export function markUnrung(id: string): void {
  const a = asks.get(id)
  if (!a || !a.rung) return
  delete a.rung
  delete a.quiet
  asks.changed()
}

/** The page's held request ran out (sign-in-late.ts). */
export function markLapsed(id: string): void {
  const a = asks.get(id)
  if (!a || a.end || a.lapsed) return
  a.lapsed = Date.now()
  asks.changed()
}

/**
 * The tab went to the person (every way it does: routes/browser-view-v1.ts takeOver): its open ask
 * waits on them at that computer from now. A reminder they got for an earlier time is behind them.
 */
export function markTaken(device: string, tab: number, owner: string, now = Date.now()): SignInAsk | undefined {
  const a = openAsk(device, tab, owner)
  if (!a) return undefined
  a.takenAt = now
  delete a.still
  // They took the tab anew: a Done they said before that is not for this time, nor a passkey given then.
  delete a.doneSaid
  delete a.givenAt
  delete a.kept
  asks.changed()
  return a
}

/**
 * A passkey Walnut keeps was given in the tab (the extension saw its answer go to the page): noted
 * on the tab's open passkey ask while the tab is with the person for it. Undefined: no such ask.
 */
export function markGiven(device: string, tab: number, owner: string, now = Date.now()): SignInAsk | undefined {
  const a = openAsk(device, tab, owner)
  if (!a || a.kind !== 'passkey' || a.takenAt === undefined) return undefined
  a.givenAt = now
  delete a.kept
  asks.changed()
  return a
}

/** They used the tab after their passkey was given: it is never taken back by itself for this time. */
export function markKept(id: string): void {
  const a = asks.get(id)
  if (!a || a.end || a.kept) return
  a.kept = true
  asks.changed()
}

/** The tab went back to the agent by itself (sign-in-given.ts), right before the ask ends as done. */
export function markAuto(id: string): void {
  const a = asks.get(id)
  if (!a || a.end) return
  a.auto = true
  asks.changed()
}

/** They said they are finished, and the tab could not be given back to the agent yet. */
export function markDoneSaid(id: string): void {
  const a = asks.get(id)
  if (!a || a.end || a.doneSaid) return
  a.doneSaid = Date.now()
  asks.changed()
}

/** The person was reminded that the tab still waits for them: for the time it went to them at `takenAt` (false: it went to them anew meanwhile). */
export function markStill(id: string, takenAt: number | undefined): boolean {
  const a = asks.get(id)
  if (!a || a.end || a.takenAt !== takenAt) return false
  if (!a.still || !a.reminded) { a.still ??= Date.now(); a.reminded = true; asks.changed() }
  return true
}

/** The reminder is not there any more (its card ran out unanswered): the agent is not told of a card that is gone. */
export function markNotStill(id: string): void {
  const a = asks.get(id)
  if (!a || !a.still) return
  delete a.still
  asks.changed()
}

/** Every ask still open. */
export function openAsks(): SignInAsk[] {
  sweep()
  return [...asks.values()].filter((a) => !a.end)
}

/** The agent read the ask's end (the answer of its own call): nothing more to tell its task. */
export function markHeard(id: string): void {
  const a = asks.get(id)
  if (!a || !a.end || a.heard) return
  a.heard = true
  asks.changed()
}

/** The asks that ended and are still kept (ten minutes each). */
export function endedAsks(): SignInAsk[] {
  sweep()
  return [...asks.values()].filter((a) => a.end)
}

export function getAsk(id: string): SignInAsk | undefined {
  sweep()
  return asks.get(id)
}

/** The person handed the tab back (done), stopped the agent there, or the tab went: the ask ends. */
export function endSignIn(device: string, tab: number, why: SignInEnd, owner?: string): SignInAsk | undefined {
  const a = openAsk(device, tab, owner)
  if (!a) return undefined
  a.end = { why, at: Date.now() }
  asks.changed()
  for (const fn of waiters.get(a.id) ?? []) fn()
  waiters.delete(a.id)
  for (const fn of enders) { try { fn(a) } catch { /* a listener's trouble never keeps an ask open */ } }
  return a
}

/**
 * The ask of `owner` on the tab that ended `gone` at or after `since`: what a step of the owner's
 * own took with it (it closed the tab, or took it off the site that asked), read after the step.
 */
export function askGoneSince(device: string, tab: number, owner: string, since: number): SignInAsk | undefined {
  let found: SignInAsk | undefined
  for (const a of asks.values()) {
    if (a.device !== device || a.tab !== tab || a.owner !== owner || a.end?.why !== 'gone' || a.end.at < since) continue
    if (!found || a.end.at > found.end!.at) found = a
  }
  return found
}

const enders = new Set<(a: SignInAsk) => void>()
/** Hears every ask as it ends: what was asked elsewhere for it is withdrawn (sign-in-ring.ts). */
export function onSignInEnded(fn: (a: SignInAsk) => void): () => void {
  enders.add(fn)
  return () => { enders.delete(fn) }
}

/** Wait up to `ms` for the ask to end; the ask as it is then. */
export async function waitSignIn(id: string, ms: number): Promise<SignInAsk | undefined> {
  const a = getAsk(id)
  if (!a || a.end || ms <= 0) return a
  await new Promise<void>((resolve) => {
    const done = () => { clearTimeout(t); resolve() }
    const t = setTimeout(() => {
      const set = waiters.get(id)
      set?.delete(done)
      if (set && !set.size) waiters.delete(id)
      resolve()
    }, ms)
    t.unref?.()
    let set = waiters.get(id)
    if (!set) { set = new Set(); waiters.set(id, set) }
    set.add(done)
  })
  return getAsk(id)
}

// The tab's holding ended (closed, Stop on the page, given to another task): its ask is over.
onHoldingEnded((device, tab) => { endSignIn(device, tab, 'gone') })
// The browser reported its tabs (after a restart, the first report rebuilds the holdings): an
// open ask on a tab it no longer gives to the ask's owner is over (closed, or handed on, meanwhile).
onTabsReported((device) => {
  for (const a of [...asks.values()]) {
    if (a.device !== device || a.end) continue
    if (tabOwner(device, a.tab) !== a.owner) { endSignIn(device, a.tab, 'gone', a.owner); continue }
    // The person no longer has the tab, with no Done (the extension started again, say): no hand-back
    // will come, so the ask is not kept for it (a report from the moment of the take-over itself aside).
    if (a.takenAt && Date.now() - a.takenAt > TAKEN_SETTLE_MS && !personHasTab(device, a.tab)) {
      delete a.takenAt
      delete a.still
      asks.changed()
    }
  }
})

/** How many calls wait on this ask now (a test waits for one before it ends the ask). */
export function _waitersForTesting(id: string): number {
  return waiters.get(id)?.size ?? 0
}

export function _resetSignInAsksForTesting(): void {
  asks.clear()
  waiters.clear()
}
