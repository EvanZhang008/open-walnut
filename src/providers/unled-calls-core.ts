/**
 * The calls of a session on the companion's own machine while the primary does not answer: how long one
 * waits, and that the companion is asked before it leads.
 *
 * On every other host a call that needs a leader waits for one within its own time (waitForPrimary): until
 * the companion leads, about a minute after the primary was last heard, or to the end of the call. On its own
 * machine the companion is that machine's Walnut server, lead or no lead: it holds the copy the reads are
 * answered from and the journal a kept write goes to. So there
 *   - the companion is asked once the primary has said nothing for UNLED_AFTER_MS (a link that blips is back
 *     before that), with `unled` in the frame: it answers what it may without a lead, and says "not leading"
 *     to the rest (core/leader/backup-gateway.ts);
 *   - every wait of a call ends OWN_SERVER_WAIT_MS after it came, whatever it waits for, and it is then held
 *     where such a call is held, or refused with "ask again in a moment". A call that is a wait itself (an
 *     approval's) keeps its own time.
 * A restart that was announced (a deploy: leader-restart-hold.ts) is no silence: its calls wait as on any host for
 * the time it named, and the two rules above count from its end.
 *
 * The companion says that it is that server in each `leader.witness` (backup-leader.ts sayOwnServer) and in its
 * claim; it says no more with its switch off, and everything here is then as on any host.
 *
 * With the same switch on it says to every other machine it is linked to that the calls there wait no longer than
 * that either (`boundedWaits`). Only the second rule holds there: no companion is asked before it leads. The time is
 * the same for a session's call and a plugin job's, and for one that is at the primary already when that goes silent:
 * a write there may have run and is answered so, a read is answered without it.
 */
import type { GatewayResponse } from './gateway-core.js'

/** A call waits at most this long in all on such a machine. With the last answer's own time it stays under 15 s. */
export const OWN_SERVER_WAIT_MS = 10_000
/** The companion has at most this long from the call's start to answer it: the wait, and the time of one answer. */
export const OWN_SERVER_ANSWER_MS = 14_000
/** The least time one ask of the companion gets, however late in the call; the most for a read this machine's own copy answers too. */
export const LEAST_ASK_MS = 3_000
/** The primary is unheard this long before the companion is asked with no lead. */
export const UNLED_AFTER_MS = 5_000
/** A relay is looked at again no sooner than this: a living primary answers the ping of one look before the next. */
const LEAST_LOOK_MS = 2_000
/** A companion that is not linked this moment (its server starting) is looked for again this often. */
const LOOK_AGAIN_MS = 1_000

/** The calls that are a wait themselves: each keeps the time its caller gave it. */
const WAIT_OPS: readonly string[] = ['approval_wait', 'password_wait', 'locked_note_wait']
export function isWaitCall(capability: string, payload: Record<string, unknown>): boolean {
  return capability === 'tools.call' && WAIT_OPS.includes(String(payload.name))
}

export interface UnledCallsDeps {
  /** This machine is the companion's own, by the primary's copy (offline-host-core.ts onCompanionMachine). */
  onCompanionMachine(home: string): boolean
  recordOf(home: string): { walnutId: string; epoch: number } | undefined
  backupLead(home: string): { walnutId: string; epoch: number; ownServer?: true } | null
  primaryAgeMs(home: string): number
  /** Until when a restart of the primary that was announced is waited for; undefined: none is. */
  announcedUntil(home: string): number | undefined
  /** The companion's own link is up. */
  linked(home: string): boolean
  now(): number
}

export function createUnledCalls(deps: UnledCallsDeps) {
  /** What the companion of each Walnut last said, by Walnut id: that it is this machine's server, and that the waits here are bounded. */
  const said = new Map<string, boolean>()
  const bounded = new Map<string, boolean>()

  /** The companion of this Walnut answers this machine as its own Walnut server. */
  function ownMachine(home: string | undefined): boolean {
    if (!home || !deps.onCompanionMachine(home)) return false
    if (deps.backupLead(home)?.ownServer === true) return true
    const id = deps.recordOf(home)?.walnutId
    return id !== undefined && said.get(id) === true
  }

  /** Every wait of this Walnut's calls here has an end of its own: waitBy, and silentAgainMs for one at the primary. */
  function boundsWaits(home: string | undefined): boolean {
    if (!home) return false
    const id = deps.recordOf(home)?.walnutId
    return ownMachine(home) || (id !== undefined && bounded.get(id) === true)
  }

  return {
    ownMachine, boundsWaits,
    /** The companion's word. True when it is news: a call that waits already goes by it from then on. */
    say(walnutId: unknown, ownServer: unknown, boundedWaits?: unknown): boolean {
      if (typeof walnutId !== 'string') return false
      let news = false
      for (const [book, word] of [[said, ownServer], [bounded, boundedWaits]] as const) {
        if (typeof word !== 'boolean') continue
        news ||= (book.get(walnutId) ?? false) !== word
        book.set(walnutId, word)
      }
      return news
    },
    /** The companion to ask with no lead now, with the epoch this machine's book is at; null: it is not asked. */
    companion(home: string | undefined): { walnutId: string; epoch: number } | null {
      if (!home || !ownMachine(home) || deps.backupLead(home) || deps.primaryAgeMs(home) < UNLED_AFTER_MS || deps.announcedUntil(home) !== undefined) return null
      const rec = deps.recordOf(home)
      return rec ? { walnutId: rec.walnutId, epoch: rec.epoch } : null
    },
    /** When a waiting call looks again by itself: the companion may be asked then, and nothing else wakes the call. */
    lookAgainMs(home: string | undefined): number | undefined {
      if (!home || !ownMachine(home)) return undefined
      const unheard = deps.primaryAgeMs(home)
      const announced = deps.announcedUntil(home)
      if (!deps.backupLead(home) && announced !== undefined) return Math.max(announced - deps.now(), UNLED_AFTER_MS - unheard, 0) + 1
      if (!deps.backupLead(home) && unheard < UNLED_AFTER_MS) return UNLED_AFTER_MS - unheard + 1
      return deps.linked(home) ? undefined : LOOK_AGAIN_MS
    },
    /**
     * When every wait of a call that came now ends; undefined: its own deadline is the only end. `was`: what this
     * said of the call before; only a restart announced since moves it, to after that restart's time.
     */
    waitBy(home: string | undefined, isWait: boolean, was?: number): number | undefined {
      if (isWait || !home || !boundsWaits(home)) return was
      const announced = deps.announcedUntil(home)
      if (announced !== undefined) return Math.max(was ?? 0, announced + OWN_SERVER_WAIT_MS)
      return was ?? deps.now() + OWN_SERVER_WAIT_MS
    },
    /**
     * A relay to the primary that has no answer yet, sent at `sentAt`: in how many ms to look at it again, or 0,
     * the primary is silent and the relay leaves it. The count starts again whenever the primary is heard, on any
     * link, and after a restart it announced: one just back is at work on it, or sends it again. `linkGone`: the
     * link it went out on closed and it went on no other, so a primary that is back gets one more count, no more.
     */
    silentAgainMs(home: string | undefined, sentAt: number, linkGone: { looked: boolean } | null): number {
      if (!home) return 0
      const now = deps.now()
      const announced = deps.announcedUntil(home)
      const since = Math.max(sentAt, now - deps.primaryAgeMs(home), announced ?? 0)
      const left = since + OWN_SERVER_WAIT_MS - now
      if (left <= 0 || (linkGone?.looked && announced === undefined)) return 0
      // Not before the answer of the ping sent with this look is there.
      return Math.max(left, LEAST_LOOK_MS)
    },
    /**
     * In how many ms the answer stands, when it is the last word while the primary is away (`passes`, or its own
     * `final`): no wait changes it once the moment a blip takes is over, so it is said then (0: now), and a call that
     * came later hears it at once. Undefined: it is not one, or the primary announced its restart and is waited for.
     */
    settledInMs(home: string | undefined, why: { passes: 'no' | 'soon' | 'leader'; final: boolean }): number | undefined {
      if (!home || !(why.final || why.passes === 'no') || !ownMachine(home) || deps.announcedUntil(home) !== undefined) return undefined
      return Math.max(0, UNLED_AFTER_MS - deps.primaryAgeMs(home))
    },
    /** How long the companion has for a call whose waits end at `waitBy`. */
    askMs(waitBy: number | undefined, given: number | undefined): number | undefined {
      if (waitBy === undefined) return given
      const left = Math.max(LEAST_ASK_MS, waitBy + OWN_SERVER_ANSWER_MS - OWN_SERVER_WAIT_MS - deps.now())
      return given === undefined ? left : Math.min(given, left)
    },
  }
}

/** An announced restart that took longer than it said: the companion gives the primary minutes before it takes over. */
const OVERDUE_AGAIN_MS = 60_000

export const ASK_AGAIN_WORDS = 'The Walnut server does not answer and the cloud companion is taking over; it comes back in a moment. Nothing was run or written. Ask again in a moment.'

/** In the time of a restart the primary announced (`leftMs`: what is left of it), and after it, while nobody leads: no one takes over yet. */
export function restartWords(leftMs: number): { message: string; retryAfterMs: number } {
  if (leftMs <= 0) return { message: 'The Walnut server said that it restarts and is not back yet, and nobody leads in its place yet. Nothing was run or written. Ask again in a minute.', retryAfterMs: OVERDUE_AGAIN_MS }
  const retryAfterMs = Math.max(leftMs, UNLED_AFTER_MS)
  return { message: `The Walnut server is restarting. Nothing was run or written. Ask again in ${Math.ceil(retryAfterMs / 1_000)} seconds.`, retryAfterMs }
}

/**
 * The end of a wait here: a call nothing could take or keep is told to ask again, and when. Any other answer
 * is as it is: a reason that does not pass while the primary is away, what is said while the companion
 * leads (`led`), unless it had not found its lead again yet (`notLeading`), and what is said while the primary
 * is here (`primaryHere`: back, and taking this machine's journal over), of which these words are not true.
 * `restartLeftMs`: what is left of a restart the primary announced (0: its time is over and it is not back);
 * undefined: none was announced.
 */
export function askAgainSoon(r: GatewayResponse, why: { passes: 'no' | 'soon' | 'leader'; notLeading: boolean; led: boolean; primaryHere: boolean; restartLeftMs?: number }): GatewayResponse {
  if (r.ok || r.error.code !== 'hub_unreachable' || why.passes === 'no' || why.primaryHere || (why.led && !why.notLeading)) return r
  if (!why.led && why.restartLeftMs !== undefined) return { ok: false, error: { ...r.error, ...restartWords(why.restartLeftMs) } }
  return { ok: false, error: { ...r.error, message: ASK_AGAIN_WORDS, retryAfterMs: UNLED_AFTER_MS } }
}
