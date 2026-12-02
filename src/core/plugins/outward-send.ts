/**
 * A placed plugin's outward sends (the experiment plugin_backend_on_host): on a host replica that
 * runs a plugin for its leader (replica/leader-sends.ts), a plugin's write to an account (its
 * `walnut.http.fetch`, or a request its own code makes, the built-in tracker's included) goes out
 * only inside `withOutwardSend`: the leader counts the send under a stable send id the plugin names,
 * so one send goes once across a retry, a handover and a restart, and the plugin sends nothing while
 * the leader is away. On the leader, a plugin it ever held for another machine (backend-record.ts)
 * counts its sends in the counter that counts that machine's sends, under the same op ids: the
 * leader's own write permission when the leader switch is set up, else its solo send ledger
 * (leader/switch/local-sends.ts). So a send counted on one machine is never made on the other, after
 * the placement ended too, and also when that machine made a send and its report was lost (a cut, a
 * crash) before the leader took the plugin over. Anywhere else (a plugin never placed, a companion,
 * a copy, the experiment off) this is `send()` itself and nothing else changes.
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
import { createHash, randomBytes } from 'node:crypto'
import { pluginSendIdProblem, pluginSendOpId } from '../../lib/plugin-backend-names.js'
import { beginOutwardSend, doorRefusal, knownOpState, permitCountsSends, replicaSendPathInstalled, reportOutwardSend, type OutwardDoorKind } from '../leader/switch/doors.js'
import type { SendCounter } from '../leader/switch/local-sends.js'
import { backendPlacedEver } from './backend-record.js'
import { soloCounting } from './solo-counting.js'

type Outcome = 'sent' | 'not-sent' | 'unknown'

interface PluginScope {
  pluginId: string
  /** Walnut's own call made while a plugin's code awaits it (asWalnut): no write of the plugin's. */
  walnut?: true
  /** A read its service takes as a request that may write (asAccountRead): this one request goes, uncounted. */
  read?: AccountRead
  /** A connection to this host may be opened (asAccountConnection): what is sent on it is the plugin's to count. */
  connect?: string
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

/** The one request a read names: its method and its host (a hostname, no port). */
export interface AccountRead {
  method: string
  host: string
}

/**
 * `fn`, a read of a placed built-in plugin that its service takes as a request that may write: a
 * token refresh (an OAuth POST, MSAL's silent renewal), a CalDAV PROPFIND or REPORT. On a host
 * replica that runs the plugin for its leader the network guard lets exactly the request `read` names
 * (its method to its host) go outside a counted send, and counts it as no write of a send around it;
 * any other write in `fn`, or in a timer or promise it starts, is refused as the plugin's own write
 * with no send id. It is still the plugin's code, so a child process and a write into the
 * handed-over home stay refused. A refreshed credential it brings back is noticed as before
 * (credential-places.ts). Outside a plugin's scope (the leader, every other server) it is `fn()`.
 */
export function asAccountRead<T>(read: AccountRead, fn: () => T): T {
  const scope = scopes.getStore()
  if (!scope || scope.walnut) return fn()
  return scopes.run({ pluginId: scope.pluginId, read: { method: read.method.toUpperCase(), host: read.host.toLowerCase() }, approved: false, writes: 0 }, fn)
}

/**
 * `fn`, which opens the connection a placed built-in plugin reads its account over (an IMAP session): on a
 * host replica that runs the plugin for its leader the socket guard lets exactly a connection to `host`
 * go outside a counted send. Nothing is judged of what is said on it: every command that changes the
 * account (a flag, a move, a folder, an append) is made inside a counted send, which the ratchet
 * (tests/core/plugins/placed-sends-ratchet.test.ts) pins. Inside a counted send, or outside a plugin's
 * scope (the leader, every other server), it is `fn()`.
 */
export function asAccountConnection<T>(host: string, fn: () => T): T {
  const scope = scopes.getStore()
  if (!scope || scope.walnut || scope.approved) return fn()
  return scopes.run({ pluginId: scope.pluginId, connect: host.toLowerCase(), approved: false, writes: 0 }, fn)
}

/**
 * `fn` as a send the caller counted itself under its own stable op id (a mail's idempotency key,
 * mail/sends.ts, begun with beginOutwardSend): the plugin's writes inside it go, as in withOutwardSend's
 * approved scope. The caller reports the op's outcome. It always opens that scope; the network guard
 * (copy-network-guard.ts) is installed only on a copy or a replica that runs placed plugins, and reads it there; on the leader it does nothing.
 */
export function runApprovedSend<T>(pluginId: string, fn: () => T): T {
  return scopes.run({ pluginId, approved: true, writes: 0 }, fn)
}

/** The host of `url` for asAccountRead (no port), or '' for one that does not parse (it matches nothing). */
export function hostOfUrl(url: string | URL): string {
  try { return new URL(url).hostname.toLowerCase() } catch { return '' }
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
 * machine's or Walnut's own; `request`: its method and host, when the guard knows them, never for a
 * raw socket): undefined when it is no business of this door (not a plugin's code, or a write to a
 * local host outside a counted send), null when it is a plugin's inside a counted send (noted,
 * whatever its host: a tracker on a private network is counted too) or the very request an
 * asAccountRead named, else the sentence that refuses it.
 */
export function placedPluginWriteRefusal(toAccount: boolean, request?: { method: string; host: string | null }): string | null | undefined {
  const scope = scopes.getStore()
  if (!scope) return undefined
  if (scope.walnut) return null
  if (scope.connect && request && request.method === 'CONNECT' && (request.host ?? '').toLowerCase() === scope.connect) return null
  if (scope.read) {
    if (request && request.method.toUpperCase() === scope.read.method && (request.host ?? '').toLowerCase() === scope.read.host) return null
    if (!toAccount) return undefined
    notePlacedAccountHost(request?.host)
    return `${scope.pluginId} wrote to ${request?.host || 'an account'} inside a read of ${scope.read.method} ${scope.read.host}: only that request goes as a read on this machine, which runs it for Walnut's leader, so nothing was sent.`
  }
  if (toAccount) notePlacedAccountHost(request?.host)
  if (scope.approved) { scope.writes += 1; return null }
  if (!toAccount) return undefined
  return `${scope.pluginId} wrote to an account with no send id: this machine runs it for Walnut's leader, which counts each send once under an id the plugin names (withOutwardSend), so nothing was sent.`
}

/**
 * The hosts a placed plugin's accounts use (review round 3, R1): the fixed services of the built-in
 * plugins' own writes (To-Do's and the calendar's Microsoft Graph, the calendar's Google API), and
 * every host a placed plugin's own code wrote to on this machine (a tracker's server, a CalDAV
 * server), learned in its scope. On a replica that runs placed plugins, a write outside every
 * plugin's scope is refused only to one of these (copy-network-guard.ts): Walnut's own posts (a model
 * service at a base URL of the person's) go as before.
 */
const BUILTIN_ACCOUNT_HOSTS: readonly string[] = ['graph.microsoft.com', 'www.googleapis.com']
const learnedAccountHosts = new Set<string>()

function notePlacedAccountHost(host: string | null | undefined): void {
  const h = (host ?? '').toLowerCase()
  if (h && learnedAccountHosts.size < 1000) learnedAccountHosts.add(h)
}

/** Whether `host` is one a placed plugin's accounts use (above); a request whose host is not known counts as one. */
export function isPlacedAccountHost(host: string | null | undefined): boolean {
  const h = (host ?? '').toLowerCase()
  return !h || BUILTIN_ACCOUNT_HOSTS.includes(h) || learnedAccountHosts.has(h)
}

/** Tests: forget the hosts learned. */
export function _forgetPlacedAccountHostsForTesting(): void {
  learnedAccountHosts.clear()
}

/** How a failed send ended, when the error says it: a service that answered 4xx took nothing, a refused connection never left. */
function errorOutcome(err: unknown): Outcome {
  const e = err as { statusCode?: unknown; status?: unknown; code?: unknown } | null
  const status = typeof e?.statusCode === 'number' ? e.statusCode : typeof e?.status === 'number' ? e.status : 0
  if (status >= 400 && status < 500) return 'not-sent'
  if (e?.code === 'ECONNREFUSED' || e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN') return 'not-sent'
  return 'unknown'
}

/**
 * A send id named by the object it writes: `name` and a short hash of `parts` (the same parts give
 * the same id, so a retry of it is the same send; a personal text never sits in a ledger in the
 * clear). Only for an object written once (a remote item's delete): the parts must never name two
 * actions, or the second is refused as the first (actionSendId for an action asked for again).
 */
export function stableSendId(name: string, ...parts: unknown[]): string {
  return `${name}:${createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)}`
}

/**
 * The send id of one action a person or an agent asks for (an event made, moved or removed, a list
 * renamed or deleted, a list made because a task needs one): `name` and a new random part, made once
 * per call. That call's own retries keep it (withOutwardSend's attempts, the replica's journal
 * resending after a lost answer), and the same change asked for again later is a new action, never
 * refused as one counted before (2026-11-29, review round 2: an event moved 2pm to 3pm, back, and to
 * 3pm again was refused for good, since an id of its fields named the third move as the first). A
 * write a background loop repeats until it lands (a task's push) is keyed by the object and its
 * revision instead; an id of an object that is never made again (a remote item's delete) by that
 * object. Every send id site is listed in tests/core/plugins/send-ids-ratchet.test.ts.
 *
 * Inside withActionId (the leader forwarded the action under its own id: an op call's call id, a
 * client write's op id) the part is derived from that id, the name and how many sends of that name
 * the action made before: a copy of the action the leader forwards again (an agent's retry after a
 * 504 "may have gone through") is the same send, which the leader's permit counts once.
 */
export function actionSendId(name: string): string {
  const action = actionIds.getStore()
  if (!action) return `${name}:${randomBytes(12).toString('hex')}`
  const n = action.sends.get(name) ?? 0
  action.sends.set(name, n + 1)
  return `${name}:${createHash('sha256').update(`${action.id}\0${name}\0${n}`).digest('hex').slice(0, 24)}`
}

const actionIds = new AsyncLocalStorage<{ id: string; sends: Map<string, number> }>()

/**
 * Run `fn` as the one action `id` names, as the leader forwarded it (replica/backend-door.ts): an op
 * call's call id (`call:<id>`) or a client write's op id (`op:<id>`). No id: `fn` as it is, and each
 * actionSendId inside is new.
 */
export function withActionId<T>(id: string | undefined, fn: () => T): T {
  return id ? actionIds.run({ id, sends: new Map() }, fn) : fn()
}

/**
 * `fn` as the action `id` names unless the running code is in one already (the replica's door set it), on every machine
 * the same: the leader running a plugin's op or route write itself derives the same send ids as the machine it forwards
 * that action to, so a copy of it asked again after the leader took the plugin over (an agent's retry of a call whose answer
 * the cut lost) is the send that machine may have made, counted once.
 */
export function inActionUnlessOne<T>(id: string | undefined, fn: () => T): T {
  return actionIds.getStore() ? fn() : withActionId(id, fn)
}

/** A client write's op id as the web client sends it (web/middleware/op-id.ts OP_ID_RE). */
const CLIENT_OP_ID = /^[A-Za-z0-9_-]{1,80}$/
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

/** The action a plugin route write is: its client op id (`op:<id>`), or none (a read, an older client). */
export function routeWriteActionId(method: string | undefined, opId: unknown): string | undefined {
  return WRITE_METHODS.has((method ?? '').toUpperCase()) && typeof opId === 'string' && CLIENT_OP_ID.test(opId) ? `op:${opId}` : undefined
}

/**
 * `id` for a plugin the leader once held for another machine (or on that machine itself), else none: only such a plugin's
 * sends can meet a send the other machine made, and an action id numbers its sends by order, so a re-run of one call that
 * skips a row it sees done could take an earlier row's id and be refused as it (review round 2: one write lost, never two).
 * Every other plugin keeps a new random id per send, as before.
 */
export function placedActionId(pluginId: string, id: string | undefined): string | undefined {
  return id && (replicaSendPathInstalled() || backendPlacedEver(pluginId)) ? id : undefined
}

/** The action a plugin op call is: its call id (`call:<id>`, a write's: ops/executor.ts), or none. */
export function opCallActionId(callId: string | undefined): string | undefined {
  return callId ? `call:${callId}` : undefined
}

/** The most attempts under one send id (each after a 'not-sent' one). */
const MAX_ATTEMPTS = 5

export interface OutwardSendOptions<T> {
  /** The plugin the send is for: its own id, or the running scope's. Unknown: refused. */
  pluginId?: string
  /** The door the send passes (an account-reach kind of doors.ts): default a plugin's own request. */
  kind?: OutwardDoorKind
  /**
   * What tells how the send ended: 'writes' (the default on a host replica), the writes the network
   * guard let through in its scope, none meaning nothing left; 'result', the send's own result or error
   * (a write the guard cannot see, a local program's: the calendar; and every send on the leader,
   * where no guard counts).
   */
  outcomeBy?: 'writes' | 'result'
  /** How the send ended, from its result (a service's answer): default 'sent', or 'not-sent' when no write left. */
  settle?: (result: T, writes: number) => Outcome
  /** How a send that threw ended, when its error says more than a status code (undefined: the usual reading). */
  failed?: (err: unknown) => Outcome | undefined
}

/**
 * Whether a write a plugin's own code makes on the leader with `walnut.http.fetch` (a plugin the person installed) goes
 * through withOutwardSend here: once the leader held that plugin for another machine, and only under a send id the plugin
 * names. With none, that machine refused the write (it counts only a named one), so nothing here can repeat one made there.
 */
export function leaderCountsOwnWrite(pluginId: string, sendId: string | undefined): boolean {
  return !!sendId && !replicaSendPathInstalled() && backendPlacedEver(pluginId)
}

/**
 * Run one outward send of a placed plugin: the leader counts it under `sendId` first (a refusal
 * throws with nothing sent), `send` runs, and its outcome is reported. A send already counted in
 * the running scope (a nested call) runs as it is.
 */
export async function withOutwardSend<T>(sendId: string, send: () => Promise<T>, o: OutwardSendOptions<T> = {}): Promise<T> {
  const outer = scopes.getStore()?.walnut ? undefined : scopes.getStore()
  const pluginId = o.pluginId ?? outer?.pluginId
  const onReplica = replicaSendPathInstalled()
  // The leader counts a plugin's sends itself only once it held that plugin for another machine: under its permit, or, with
  // no leader switch, in the solo send ledger that counts that machine's sends (its door counts none of its own otherwise).
  const placedEver = !onReplica && !!pluginId && backendPlacedEver(pluginId)
  const solo = placedEver && !permitCountsSends() && soloCounting()
  if (!onReplica && !(placedEver && (permitCountsSends() || solo))) return send()
  if (!pluginId) throw doorRefusal('A plugin write has no plugin named: Walnut cannot tell which plugin it is for, so it did not act.')
  if (outer?.approved && outer.pluginId === pluginId) return send()
  const problem = pluginSendIdProblem(sendId)
  if (problem) throw doorRefusal(`${pluginId} wrote to an account but ${problem}: it did not act.`)
  const byResult = (o.outcomeBy ?? (onReplica ? 'writes' : 'result')) === 'result'
  const counter = solo ? await soloCounter(pluginId) : null
  // This machine's own send: the Health words for one left unclear name it (leader/switch/local-sends-notices.ts).
  const begin = (opId: string) => counter ? counter.beginSend(o.kind ?? 'plugin-fetch', opId, { pluginId, host: '__local__' }) : beginOutwardSend(o.kind ?? 'plugin-fetch', opId)
  const report = (opId: string, outcome: Outcome) => { if (counter) counter.reportSend(opId, outcome); else reportOutwardSend(opId, outcome) }

  for (let attempt = 1; ; attempt++) {
    const opId = pluginSendOpId(pluginId, attempt === 1 ? sendId : `${sendId}#${attempt}`)
    try {
      await begin(opId)
    } catch (err) {
      if (knownOpState(err) === 'not-sent' && attempt < MAX_ATTEMPTS) continue
      throw err
    }
    const scope: PluginScope = { pluginId, approved: true, writes: 0 }
    let result: T
    try {
      result = await scopes.run(scope, send)
    } catch (err) {
      let failedAs: Outcome | undefined
      try { failedAs = o.failed?.(err) } catch { failedAs = 'unknown' }
      report(opId, !byResult && scope.writes === 0 ? 'not-sent' : failedAs ?? errorOutcome(err))
      throw err
    }
    const left = byResult || scope.writes > 0
    let outcome: Outcome = left ? 'sent' : 'not-sent'
    // A settle that throws is the plugin's bug: the send is left as it is, never counted twice.
    if (left && o.settle) { try { outcome = o.settle(result, scope.writes) } catch { outcome = 'unknown' } }
    report(opId, outcome)
    return result
  }
}

/**
 * The solo send ledger a leader with no leader switch counts a plugin's sends in (backend-leader-sends.ts leaderSendCounter):
 * none, or one that cannot count now, refuses the send (it is never made uncounted, as the other machine's would not be).
 */
async function soloCounter(pluginId: string): Promise<SendCounter> {
  const counter = await (await import('./backend-leader-sends.js')).leaderSendCounter()
  if (!counter || counter.trial) throw doorRefusal(`${pluginId} wrote to an account, but this Walnut cannot count its send just now, so it did not act; it is tried again later.`)
  return counter.runtime
}
