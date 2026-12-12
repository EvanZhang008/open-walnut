/**
 * A host replica's outward sends for the plugins placed on it (the experiment plugin_backend_on_host,
 * capabilities/plugin-backends.ts): each send of a plugin asks its leader's write permission first,
 * under an op id of its own, so one send goes once across a retry, a handover and a restart.
 *
 *   plugin ── beginOutwardSend('plugin-fetch', <plugin-backend:id:sendId>) ──► this sender
 *             ──► leader 'send/begin' (backend-leader-sends.ts): counted once, or refused
 *   plugin sends, then reportOutwardSend ──► leader 'send/report': sent, not-sent or unknown
 *
 * Every step is in a write-ahead journal in this machine's own data dir first (send-journal.ts), so
 * no answer that is lost leaves a send stuck or doubled:
 *   - a begin whose answer was lost ('asking': this machine never sent it) is settled before that
 *     send id is tried again, and on every start and reconnect: the leader's state of the op is read
 *     ('send/status'), and one the leader counted is reported not sent, so the next try goes under
 *     the next attempt number (outward-send.ts) and the leader's in-flight entry is cleared;
 *   - a send this machine may have made when it stopped ('sending') is reported unknown: never sent
 *     again, listed for a person by `walnut leader status`;
 *   - a report that did not reach the leader ('reporting') is sent again until it does.
 * The leader away (no link, a stream cut, no answer) refuses the begin: nothing was sent, and the
 * words say the leader is away.
 *
 * Installing the sender (installReplicaLeaderSends) is the only thing that lifts the hold
 * holdAccountDoorsUntilLeader put on every account door of this process, and it turns on the
 * network guard (plugins/copy-network-guard.ts) for the plugins' own writes.
 */
import { doorRefusal, installReplicaOutwardSender, notifyOutwardDoorsOpened, rememberSendGate, type KnownOpState, type OutwardDoorKind, type OutwardSender } from '../core/leader/switch/doors.js'
import { currentPluginId } from '../core/plugins/outward-send.js'
import { guardPluginNetworkOnCopy } from '../core/plugins/copy-network-guard.js'
import { parsePluginSendOpId } from '../lib/plugin-backend-names.js'
import { LeaderAway, type BackendLeaderClient } from './backend-leader-client.js'
import { openSendJournal, type SendJournal } from './send-journal.js'
import { trackInFlight } from '../utils/in-flight.js'

type Outcome = 'sent' | 'not-sent' | 'unknown'

/** How long a report waits before each of its later tries. */
const REPORT_RETRY_MS = [1_000, 5_000, 30_000]
/** How often leftovers of the journal are looked at again while the leader cannot be reached. */
const LEFTOVER_RETRY_MS = 30_000

const AWAY = (err: LeaderAway) => doorRefusal(`The leader is away (${err.detail}): this plugin send was not counted, so nothing was sent.`)
const isKnown = (v: unknown): v is KnownOpState => v === 'sent' || v === 'not-sent' || v === 'unknown' || v === 'sending'

export interface ReplicaLeaderSends {
  /** The reports and leftovers still on their way to the leader (tests wait for them). */
  settled(): Promise<void>
  /** Tests: take the sender out again. */
  uninstall(): void
}

export interface ReplicaLeaderSendsOptions {
  retryMs?: readonly number[]
  /** The journal (tests: one of their own); default the one in this server's data dir. */
  journal?: SendJournal
  /** How often leftovers are looked at again while the leader is away. */
  leftoverRetryMs?: number
  /** Whether the leader answers now (server-role.ts leaderPresence): the doors are open only then. Absent: always. */
  leaderAnswers?: () => boolean
  /** Subscribe to the leader answering again, returning the unsubscribe: what a closed door held back is carried out then. */
  onLeaderBack?: (back: () => void) => () => void
}

export function installReplicaLeaderSends(
  client: BackendLeaderClient | (() => BackendLeaderClient | null),
  o: ReplicaLeaderSendsOptions = {},
): ReplicaLeaderSends {
  const clientNow = typeof client === 'function' ? client : () => client
  const retryMs = o.retryMs ?? REPORT_RETRY_MS
  const journal = o.journal ?? openSendJournal()
  /** Sends this process began and has not reported yet. */
  const begun = new Map<string, { pluginId: string; sendId: string }>()
  const pending = new Set<Promise<void>>()
  let removed = false
  let leftoverTimer: ReturnType<typeof setTimeout> | null = null

  const track = (p: Promise<void>): void => { trackInFlight(pending, p) }
  /** One step at a time per op id: a begin and the leftover looks never interleave on one entry. */
  const opLocks = new Map<string, Promise<unknown>>()
  function underOp<T>(opId: string, fn: () => Promise<T>): Promise<T> {
    const prev = opLocks.get(opId) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => {})
    opLocks.set(opId, tail)
    void tail.then(() => { if (opLocks.get(opId) === tail) opLocks.delete(opId) })
    return run
  }

  /** The plugin an op id is for: named in the id (withOutwardSend), else the running plugin scope; unknown fails closed. */
  function whose(opId: string): { pluginId: string; sendId: string } {
    const named = parsePluginSendOpId(opId)
    if (named) return named
    const pluginId = currentPluginId()
    if (!pluginId) throw doorRefusal(`This machine runs plugins for Walnut's leader and counts a send only for a plugin: this one (${opId}) names none, so it did not act.`)
    return { pluginId, sendId: opId }
  }

  async function call(route: string, body: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> }> {
    const c = clientNow()
    if (!c) throw new LeaderAway('this machine has no link to it')
    return c.call(route, body)
  }

  /** One report, answered by the leader (true), or not reached (LeaderAway is thrown). */
  async function reportOnce(who: { pluginId: string; sendId: string }, outcome: Outcome): Promise<{ status: number; json: Record<string, unknown> }> {
    const a = await call('send/report', { pluginId: who.pluginId, opId: who.sendId, outcome })
    if (a.status >= 500) throw new LeaderAway(`the leader answered ${a.status}`)
    return a
  }

  /**
   * A leftover of `opId` in the journal, settled with the leader. Returns the state that ends this
   * try (the caller refuses with it) or null when the send may be asked for as usual. LeaderAway
   * passes through: the leftover stays for the next look.
   */
  async function settleLeftover(opId: string): Promise<KnownOpState | null> {
    const left = journal.get(opId)
    if (!left) return null
    const who = { pluginId: left.pluginId, sendId: left.sendId }
    if (left.state === 'asking') {
      const st = await call('send/status', { pluginId: who.pluginId, opId: who.sendId })
      if (st.status >= 500) throw new LeaderAway(`the leader answered ${st.status}`)
      const state = st.json.state
      // Counted or registered for a begin whose yes never arrived: this machine never sent it.
      if (state === 'sending' || state === 'registered' || state === 'unknown') {
        const a = await reportOnce(who, 'not-sent')
        await journal.drop(opId)
        // The leader takes it only for a begin of this machine's: one it began itself is its own send.
        return a.status === 200 ? 'not-sent' : (isKnown(a.json.known) ? a.json.known : 'sending')
      }
      await journal.drop(opId)
      return null
    }
    if (left.state === 'sending') {
      // It may have left before this machine stopped: never sent again, listed for a person.
      await reportOnce(who, 'unknown')
      await journal.drop(opId)
      return 'unknown'
    }
    await reportOnce(who, left.outcome ?? 'unknown')
    await journal.drop(opId)
    return left.outcome === 'not-sent' ? 'not-sent' : left.outcome === 'sent' ? 'sent' : 'unknown'
  }

  /** Every leftover of the journal, settled where the leader answers; looked at again later while it does not. */
  function settleLeftovers(): Promise<void> {
    const run = (async () => {
      let away = false
      for (const [opId] of journal.entries()) {
        if (begun.has(opId) || removed) continue
        try { await underOp(opId, () => settleLeftover(opId)) } catch (err) { if (err instanceof LeaderAway) away = true }
      }
      if (away && !removed && !leftoverTimer) {
        leftoverTimer = setTimeout(() => { leftoverTimer = null; track(settleLeftovers()) }, o.leftoverRetryMs ?? LEFTOVER_RETRY_MS)
        leftoverTimer.unref?.()
      }
    })()
    return run
  }

  const sender: OutwardSender = {
    open: () => o.leaderAnswers?.() ?? true,
    begin(kind: OutwardDoorKind, opId: string): Promise<void> {
      const who = whose(opId)
      return underOp(opId, () => beginOne(kind, opId, who))
    },

    report(opId: string, outcome: Outcome): void {
      const who = begun.get(opId)
      if (!who) return
      begun.delete(opId)
      // The first try goes at once; the journal's 'reporting' is written beside it for a report that is lost.
      const noted = journal.put(opId, { ...who, state: 'reporting', outcome }).catch(() => {})
      track(noted)
      track((async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            await reportOnce(who, outcome)
            // The leader answered: whatever it said, asking again changes nothing.
            await noted
            await journal.drop(opId)
            return
          } catch (err) {
            if (!(err instanceof LeaderAway)) return
          }
          const wait = retryMs[attempt]
          // Still not reached: the journal keeps it, and the leftover looks send it again.
          if (wait === undefined) { track(settleLeftovers()); return }
          await new Promise<void>((r) => { const t = setTimeout(r, wait); t.unref?.() })
        }
      })())
    },
  }

  async function beginOne(kind: OutwardDoorKind, opId: string, who: { pluginId: string; sendId: string }): Promise<void> {
    if (begun.has(opId)) throw doorRefusal(`This plugin send (${who.sendId}) is being sent now: it is not sent a second time.`, 'sending')
    let ended: KnownOpState | null
    try {
      ended = await settleLeftover(opId)
    } catch (err) {
      if (err instanceof LeaderAway) throw AWAY(err)
      throw err
    }
    if (ended) throw doorRefusal(`An earlier try of this plugin send (${who.sendId}) ended as ${ended}: it is not sent again under this id.`, ended)
    // No link at all: nothing is asked, so nothing is left to settle.
    if (!clientNow()) throw AWAY(new LeaderAway('this machine has no link to it'))
    await journal.put(opId, { ...who, state: 'asking' })
    let answer: { status: number; json: Record<string, unknown> }
    try {
      answer = await call('send/begin', { pluginId: who.pluginId, kind, opId: who.sendId })
    } catch (err) {
      // The answer may be lost after the leader counted it: the 'asking' entry settles it later.
      if (err instanceof LeaderAway) throw AWAY(err)
      throw err
    }
    if (answer.status === 200 && answer.json.ok === true) {
      rememberSendGate(null)
      await journal.put(opId, { ...who, state: 'sending' })
      begun.set(opId, who)
      return
    }
    // Refused: the leader began nothing for this ask. Why it cannot count now is kept for the words of what waits (doors.ts).
    if (typeof answer.json.gate === 'string') rememberSendGate(answer.json.gate)
    await journal.drop(opId)
    const message = typeof answer.json.message === 'string' && answer.json.message
      ? answer.json.message
      : `The leader refused to count this plugin send (${answer.status}), so nothing was sent.`
    throw doorRefusal(message, isKnown(answer.json.known) ? answer.json.known : undefined)
  }

  installReplicaOutwardSender(sender)
  // The leader answering again opens the doors: sends, moves and unsubscribes a closed door held go now (doors.ts).
  const stopBack = o.onLeaderBack?.(() => notifyOutwardDoorsOpened())
  // The plugins' own fetch and node:http(s) writes pass no door of their own: the guard sees them.
  guardPluginNetworkOnCopy()
  // What an earlier process of this machine left (a lost answer, a crash mid-send, a report not delivered).
  track(settleLeftovers())

  return {
    async settled() { while (pending.size) await Promise.all([...pending]) },
    uninstall() {
      removed = true
      if (leftoverTimer) { clearTimeout(leftoverTimer); leftoverTimer = null }
      stopBack?.()
      installReplicaOutwardSender(null)
    },
  }
}
