/**
 * A host replica's outward sends for the plugins placed on it (the experiment plugin_backend_on_host,
 * capabilities/plugin-backends.ts): each send of a plugin asks its leader's write permission first,
 * under an op id of its own, so one send goes once across a retry, a handover and a restart.
 *
 *   plugin ── beginOutwardSend('plugin-fetch', <plugin-backend:id:sendId>) ──► this sender
 *             ──► leader 'send/begin' (backend-leader-sends.ts): counted once, or refused
 *   plugin sends, then reportOutwardSend ──► leader 'send/report': sent, not-sent or unknown
 *
 * The leader away (no link, a stream cut, no answer) refuses the begin: nothing was sent, and the
 * words say the leader is away. A report that cannot reach the leader is tried again a few times;
 * if it never arrives the op stays registered with no outcome, which the leader treats as unknown:
 * never sent again, listed for a person. That is the safe side of once.
 *
 * Installing the sender (installReplicaLeaderSends) is the only thing that lifts the hold
 * holdAccountDoorsUntilLeader put on every account door of this process, and it turns on the
 * network guard (plugins/copy-network-guard.ts) for the plugins' own writes.
 */
import { doorRefusal, installReplicaOutwardSender, type OutwardDoorKind, type OutwardSender } from '../core/leader/switch/doors.js'
import { currentPluginId } from '../core/plugins/outward-send.js'
import { guardPluginNetworkOnCopy } from '../core/plugins/copy-network-guard.js'
import { parsePluginSendOpId } from '../lib/plugin-backend-names.js'
import { LeaderAway, type BackendLeaderClient } from './backend-leader-client.js'

type Outcome = 'sent' | 'not-sent' | 'unknown'
type KnownState = 'sent' | 'not-sent' | 'unknown' | 'sending'

/** How long a report waits before each of its later tries. */
const REPORT_RETRY_MS = [1_000, 5_000, 30_000]

const AWAY = (err: LeaderAway) => doorRefusal(`The leader is away (${err.detail}): this plugin send was not counted, so nothing was sent.`)

export interface ReplicaLeaderSends {
  /** The reports still on their way to the leader (tests wait for them). */
  settled(): Promise<void>
  /** Tests: take the sender out again. */
  uninstall(): void
}

export function installReplicaLeaderSends(
  client: BackendLeaderClient | (() => BackendLeaderClient | null),
  o: { retryMs?: readonly number[] } = {},
): ReplicaLeaderSends {
  const clientNow = typeof client === 'function' ? client : () => client
  const retryMs = o.retryMs ?? REPORT_RETRY_MS
  /** Sends begun here and not yet reported: the plugin and send id each op id stands for. */
  const begun = new Map<string, { pluginId: string; sendId: string }>()
  const reporting = new Set<Promise<void>>()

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

  const sender: OutwardSender = {
    async begin(kind: OutwardDoorKind, opId: string): Promise<void> {
      const who = whose(opId)
      let answer: { status: number; json: Record<string, unknown> }
      try {
        answer = await call('send/begin', { pluginId: who.pluginId, kind, opId: who.sendId })
      } catch (err) {
        if (err instanceof LeaderAway) throw AWAY(err)
        throw err
      }
      if (answer.status === 200 && answer.json.ok === true) { begun.set(opId, who); return }
      const state = answer.json.known
      const message = typeof answer.json.message === 'string' && answer.json.message
        ? answer.json.message
        : `The leader refused to count this plugin send (${answer.status}), so nothing was sent.`
      const known: KnownState | undefined = state === 'sent' || state === 'not-sent' || state === 'unknown' || state === 'sending' ? state : undefined
      throw doorRefusal(message, known)
    },

    report(opId: string, outcome: Outcome): void {
      const who = begun.get(opId)
      if (!who) return
      begun.delete(opId)
      const done: Promise<void> = (async () => {
        for (let attempt = 0; ; attempt++) {
          try {
            const a = await call('send/report', { pluginId: who.pluginId, opId: who.sendId, outcome })
            // The leader answered: whatever it said, asking again changes nothing.
            if (a.status < 500) return
          } catch (err) {
            if (!(err instanceof LeaderAway)) return
          }
          const wait = retryMs[attempt]
          if (wait === undefined) return
          await new Promise<void>((r) => { const t = setTimeout(r, wait); t.unref?.() })
        }
      })().finally(() => { reporting.delete(done) })
      reporting.add(done)
    },
  }

  installReplicaOutwardSender(sender)
  // The plugins' own fetch and node:http(s) writes pass no door of their own: the guard sees them.
  guardPluginNetworkOnCopy()

  return {
    async settled() { while (reporting.size) await Promise.all([...reporting]) },
    uninstall() { installReplicaOutwardSender(null) },
  }
}
