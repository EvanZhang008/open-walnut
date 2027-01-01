/**
 * The messages the sessions of the companion's own machine sent while nobody led: this process holds them in its
 * journal for the primary (offline-host-core.ts holdWrite), and once the companion leads as that machine's own
 * Walnut server they go on through it.
 *
 * One message reaches its target once, whoever brings it, and the messages to one target in the order they
 * were sent:
 *   - each is offered as the call its session would make now, under the message id it was held with, one at a time
 *     for one target. Other targets do not wait for it;
 *   - while an offer is on its way, a primary that is back is not handed that record, nor a later one to the same
 *     target (`onTheWay`, the drain leaves them): they come with its next drain, which it is told of (`ended`);
 *   - `offeredAt` is on the record's line on disk BEFORE it goes, and comes off only when the companion says that it
 *     took nothing. So a record offered once with no clear answer says so to the primary, through a restart of this
 *     process too, and the primary asks the target's host before its first write (core/offline-handover.ts,
 *     providers/taken-on-host.ts);
 *   - a later message to a target that a held one is still waiting for goes behind it (`behind`): after it went, or
 *     held here with it. One that stays for the primary holds nobody: what only the primary can bring (`mayGo`), and
 *     what the companion clearly refused. The order is kept among those the companion can take;
 *   - a message on its way is known by its place in the journal. Its target's name can change meanwhile: a task named
 *     by its title reads as its id once this host's copy has it.
 * What the companion delivered leaves the journal; what it says it cannot while the primary is away stays; a target
 * whose host it does not reach yet is tried again at its later rounds (leader.witness), each time after twice the wait.
 */
import { PASSING_REFUSAL_AGAIN_MS, refusalPasses, takenNotOf, tookNothing, type FollowerGatewayResponse } from './follower-gateway-core.js'
import type { GatewayResponse } from './gateway-core.js'

/** A held message as the call it was (offline-host-core.ts heldSends). */
export interface HeldSend {
  /** Its place in the journal. */
  seq: number
  callerSid: string
  payload: { name: string; args: Record<string, unknown>; callId?: string }
  /** Who it goes to, as this host names it. */
  to: string
  /** False: only the primary sends it. */
  mayGo: boolean
  /** When it was offered with no clear answer. */
  offeredAt?: number
}

/** How long the companion has for one offer: a delivery there ends within 15 s (backup-gateway.ts), and a primary that is back waits for this. */
export const OFFER_ANSWER_MS = 20_000
const AGAIN_MAX_MS = 5 * 60_000

export interface HeldSendsDeps {
  /** What the journal holds, in its order. */
  held(home: string): HeldSend[]
  /** The target of a call that is a message; null: it is none. */
  target(home: string, payload: Record<string, unknown>): string | null
  /** Write down when it was offered, or take that off (null). False: nothing could be written. */
  offered(home: string, seq: number, at: number | null): boolean
  /** The companion delivered it: it leaves the journal. False: it is still there. */
  went(home: string, seq: number): boolean
  /** The companion leads `home` as this machine's own Walnut server, and this process still takes work. */
  leads(home: string): boolean
  /** One call to the companion. False: it did not go out. */
  ask(home: string, send: HeldSend, answerMs: number, done: (r: GatewayResponse) => void): boolean
  /** An offer a drain of the primary was kept from has its end. */
  ended(home: string): void
  now(): number
  log(level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void
}

interface Walnut {
  /** When each may be offered again, by its place in the journal; Infinity: it stays for the primary. */
  next: Map<number, { at: number; waited: number }>
  /** The offers on their way, by place. */
  out: Set<number>
  /** The targets whose messages go out now, each with its end. */
  chains: Map<string, Promise<void>>
  /** A drain left one that is on its way. */
  drainLeft: boolean
}

/** Two names of one target: the same, or one an id cut short. */
function sameTarget(a: string, b: string): boolean {
  return a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)))
}

export function createHeldSends(deps: HeldSendsDeps) {
  const walnuts = new Map<string, Walnut>()
  const of = (home: string): Walnut => {
    const w = walnuts.get(home) ?? { next: new Map(), out: new Set(), chains: new Map(), drainLeft: false }
    walnuts.set(home, w)
    return w
  }
  /** It stays for the primary, and what comes after it does not wait for it. */
  const stays = (w: Walnut, s: HeldSend): boolean => !w.out.has(s.seq) && (!s.mayGo || w.next.get(s.seq)?.at === Infinity)
  /** The first one to a target that what follows waits for. */
  const first = (home: string, to: string): HeldSend | undefined => { const w = of(home); return deps.held(home).find((s) => sameTarget(s.to, to) && !stays(w, s)) }
  const chainTo = (w: Walnut, to: string): Promise<void> | undefined => [...w.chains].find(([t]) => sameTarget(t, to))?.[1]

  /** Offers one. True: it went, and the next one to its target may go. */
  async function offer(home: string, w: Walnut, s: HeldSend): Promise<boolean> {
    const again = (sure: boolean) => {
      const waited = Math.min(AGAIN_MAX_MS, Math.max(PASSING_REFUSAL_AGAIN_MS, 2 * (w.next.get(s.seq)?.waited ?? 0)))
      w.next.set(s.seq, { at: sure ? deps.now() + waited : Infinity, waited })
      return false
    }
    // Not written down, it does not go: a primary that is back could not know of it.
    if (!deps.offered(home, s.seq, deps.now())) return again(true)
    w.out.add(s.seq)
    const r = await new Promise<GatewayResponse | null>((done) => { if (!deps.ask(home, s, OFFER_ANSWER_MS, done)) done(null) })
    // The Walnut's records moved to its other name meanwhile (forget): this place is not its own any more.
    if (walnuts.get(home) !== w) return false
    const said = r as FollowerGatewayResponse | null
    const gone = r?.ok === true && deps.went(home, s.seq)
    // Nothing of it was taken: what an earlier offer left open stays open.
    if (!said || tookNothing(said)) deps.offered(home, s.seq, s.offeredAt ?? null)
    w.out.delete(s.seq)
    // A primary drained meanwhile: it is back, and the rest is its to send.
    const primaryBack = w.drainLeft
    if (primaryBack) { w.drainLeft = w.out.size > 0; deps.ended(home) }
    // The lead is over, or the companion had not found it yet: a later round asks.
    if (!r || (!r.ok && r.error.code === 'hub_unreachable' && refusalPasses(said!) === 'leader')) return false
    // No answer, or its host not reached now: again, under the same message id.
    const passes = !r.ok && (r.error.code === 'hub_timeout' || (r.error.code === 'hub_unreachable' && refusalPasses(said!) === 'soon'))
    deps.log('info', r.ok ? 'gateway: a message held here went on through the companion' : passes ? 'gateway: a message held here could not go on yet' : 'gateway: a message held here stays for the Walnut server', {
      callerSid: s.callerSid, seq: s.seq, ...(r.ok ? {} : { code: r.error.code, ...takenNotOf(said!) }),
    })
    // Refused for good, or not let go of by the journal: it stays for the primary, and the next one goes.
    if (!gone) again(passes)
    else w.next.delete(s.seq)
    return !passes && !primaryBack
  }

  /** The held messages to one target, in their order, until one has to wait or stays. */
  async function chain(home: string, w: Walnut, to: string): Promise<void> {
    for (;;) {
      const s = first(home, to)
      // On its way already, under the name its target had then.
      if (!s || w.out.has(s.seq) || (w.next.get(s.seq)?.at ?? 0) > deps.now() || !deps.leads(home) || walnuts.get(home) !== w) return
      if (!await offer(home, w, s)) return
    }
  }

  /** Offer what may go now: one chain for each target, and never a second beside one that runs. */
  function run(home: string): void {
    if (!deps.leads(home)) return
    const w = of(home)
    for (const s of deps.held(home)) {
      if (chainTo(w, s.to)) continue
      const to = s.to
      const going: Promise<void> = chain(home, w, to)
        .catch((err: unknown) => deps.log('error', 'gateway: the messages held here could not go on', { error: err instanceof Error ? err.message : String(err) }))
        .finally(() => { if (w.chains.get(to) === going) w.chains.delete(to) })
      w.chains.set(to, going)
    }
  }

  return {
    run,
    /**
     * A message of a session here, while the companion leads and an earlier one to its target is held: true once none
     * is ahead of it any more, false when one still is (it waits, or `ms` is over) and this one
     * has its place behind it, in the journal. Null: nothing is ahead of it.
     */
    behind(home: string, payload: Record<string, unknown>, ms: number): Promise<boolean> | null {
      const to = deps.leads(home) ? deps.target(home, payload) : null
      if (!to || !first(home, to)) return null
      const until = deps.now() + ms
      run(home)
      return (async () => {
        for (;;) {
          if (!first(home, to)) return true
          const going = chainTo(of(home), to)
          const left = until - deps.now()
          if (!going || left <= 0) return false
          let timer: ReturnType<typeof setTimeout> | undefined
          await Promise.race([going, new Promise<void>((r) => { timer = setTimeout(r, left) })])
          clearTimeout(timer)
        }
      })()
    },
    /** The places a drain of the primary leaves here now: what is on its way, and what follows it to the same target. */
    onTheWay(home: string): ReadonlySet<number> {
      const w = walnuts.get(home)
      if (!w?.out.size) return new Set()
      w.drainLeft = true
      const held = deps.held(home), out = held.filter((s) => w.out.has(s.seq))
      return new Set(held.filter((s) => w.out.has(s.seq) || out.some((o) => o.seq < s.seq && sameTarget(o.to, s.to))).map((s) => s.seq))
    },
    /** `home` became another name of its Walnut: its records have new places there, each with its `offeredAt`. */
    forget(home: string): void { walnuts.delete(home) },
  }
}
