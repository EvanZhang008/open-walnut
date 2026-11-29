/**
 * A placed plugin's outward sends (the experiment plugin_backend_on_host): on a host replica that
 * runs a plugin for its leader (replica/leader-sends.ts), a plugin's write to an account (its
 * `walnut.http.fetch`, or a request its own code makes, the built-in tracker's included) goes out
 * only inside `withOutwardSend`: the leader counts the send under a stable send id the plugin names,
 * so one send goes once across a retry, a handover and a restart, and the plugin sends nothing while
 * the leader is away. Anywhere else (the leader, a companion, a copy, the experiment off) this is
 * `send()` itself and nothing else changes.
 *
 * Two pieces:
 *   - the plugin scope (an AsyncLocalStorage): which plugin the running code belongs to, and whether
 *     a send of it was counted already. The loader runs each function a placed plugin hands to Walnut
 *     inside one (runAsPlugin through markPluginFn), so the scope follows its awaits, timers and
 *     promise continuations, where a stack frame would not;
 *   - withOutwardSend: begin the send with the leader (the op-id door), run it in an `approved`
 *     scope, report how it ended. The network guard (copy-network-guard.ts) lets a plugin's own
 *     write through only in an approved scope.
 *
 * A send whose begin was refused because the op is known as 'not-sent' (it surely never left) is
 * tried again under the next attempt number: a refused request is no reason to block the key for
 * good. Any other known state ('sent', 'unknown', 'sending') ends it: never sent again.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { pluginSendIdProblem, pluginSendOpId } from '../../lib/plugin-backend-names.js'
import { beginOutwardSend, doorRefusal, knownOpState, replicaSendPathInstalled, reportOutwardSend } from '../leader/switch/doors.js'

type Outcome = 'sent' | 'not-sent' | 'unknown'

interface PluginScope {
  pluginId: string
  /** Walnut's own call made while a plugin's code awaits it (asWalnut): no write of the plugin's. */
  walnut?: true
  /** The leader counted a send for this scope (withOutwardSend): its writes may go. */
  approved: boolean
  /** Writes the network guard let through in this scope. */
  writes: number
}

const scopes = new AsyncLocalStorage<PluginScope>()

/** `fn`, run as plugin `pluginId`'s own code: what the loader runs each callback of a placed plugin in. */
export function runAsPlugin<T>(pluginId: string, fn: () => T): T {
  return scopes.run({ pluginId, approved: false, writes: 0 }, fn)
}

/**
 * `fn` as Walnut's own code, though a plugin's code awaits it: the replica's calls to its leader
 * (replica/backend-leader-client.ts) carry the plugin's writes and sends' counts, and are never a
 * write of the plugin to an account themselves (2026-11-29, the plugin backend rehearsal: the guard
 * refused the count of the very send it was asked for, and every task write).
 */
export function asWalnut<T>(fn: () => T): T {
  return scopes.run({ pluginId: '', walnut: true, approved: false, writes: 0 }, fn)
}

/** Whether the running code is Walnut's own call inside asWalnut. */
export function inWalnutCall(): boolean {
  return scopes.getStore()?.walnut === true
}

/** The plugin the running code belongs to, or null (Walnut's own code). */
export function currentPluginId(): string | null {
  const scope = scopes.getStore()
  return scope && !scope.walnut ? scope.pluginId : null
}

/**
 * The network guard's question for a write the running code makes (`toAccount`: its host is not this
 * machine's or Walnut's own): undefined when it is no business of this door (not a plugin's code, or
 * a write to a local host outside a counted send), null when it is a plugin's inside a counted send
 * (noted, whatever its host: a tracker on a private network is counted too), else the sentence that
 * refuses it.
 */
export function placedPluginWriteRefusal(toAccount: boolean): string | null | undefined {
  const scope = scopes.getStore()
  if (!scope) return undefined
  if (scope.walnut) return null
  if (scope.approved) { scope.writes += 1; return null }
  if (!toAccount) return undefined
  return `${scope.pluginId} wrote to an account with no send id: this machine runs it for Walnut's leader, which counts each send once under an id the plugin names (withOutwardSend), so nothing was sent.`
}

/** How a failed send ended, when the error says it: a service that answered 4xx took nothing, a refused connection never left. */
function errorOutcome(err: unknown): Outcome {
  const e = err as { statusCode?: unknown; status?: unknown; code?: unknown } | null
  const status = typeof e?.statusCode === 'number' ? e.statusCode : typeof e?.status === 'number' ? e.status : 0
  if (status >= 400 && status < 500) return 'not-sent'
  if (e?.code === 'ECONNREFUSED' || e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN') return 'not-sent'
  return 'unknown'
}

/** The most attempts under one send id (each after a 'not-sent' one). */
const MAX_ATTEMPTS = 5

export interface OutwardSendOptions<T> {
  /** The plugin the send is for: its own id, or the running scope's. Unknown: refused. */
  pluginId?: string
  /** How the send ended, from its result (a service's answer): default 'sent', or 'not-sent' when no write left. */
  settle?: (result: T, writes: number) => Outcome
}

/**
 * Run one outward send of a placed plugin: the leader counts it under `sendId` first (a refusal
 * throws with nothing sent), `send` runs, and its outcome is reported. A send already counted in
 * the running scope (a nested call) runs as it is.
 */
export async function withOutwardSend<T>(sendId: string, send: () => Promise<T>, o: OutwardSendOptions<T> = {}): Promise<T> {
  if (!replicaSendPathInstalled()) return send()
  const outer = scopes.getStore()?.walnut ? undefined : scopes.getStore()
  const pluginId = o.pluginId ?? outer?.pluginId
  if (!pluginId) throw doorRefusal('A plugin write has no plugin named: Walnut cannot tell which plugin it is for, so it did not act.')
  if (outer?.approved && outer.pluginId === pluginId) return send()
  const problem = pluginSendIdProblem(sendId)
  if (problem) throw doorRefusal(`${pluginId} wrote to an account but ${problem}: it did not act.`)

  for (let attempt = 1; ; attempt++) {
    const opId = pluginSendOpId(pluginId, attempt === 1 ? sendId : `${sendId}#${attempt}`)
    try {
      await beginOutwardSend('plugin-fetch', opId)
    } catch (err) {
      if (knownOpState(err) === 'not-sent' && attempt < MAX_ATTEMPTS) continue
      throw err
    }
    const scope: PluginScope = { pluginId, approved: true, writes: 0 }
    let result: T
    try {
      result = await scopes.run(scope, send)
    } catch (err) {
      reportOutwardSend(opId, scope.writes === 0 ? 'not-sent' : errorOutcome(err))
      throw err
    }
    let outcome: Outcome = scope.writes === 0 ? 'not-sent' : 'sent'
    // A settle that throws is the plugin's bug: the send is left as it is, never counted twice.
    if (scope.writes > 0 && o.settle) { try { outcome = o.settle(result, scope.writes) } catch { outcome = 'unknown' } }
    reportOutwardSend(opId, outcome)
    return result
  }
}
