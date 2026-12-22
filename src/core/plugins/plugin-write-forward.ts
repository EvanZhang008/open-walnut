/**
 * The replica's half of a placed plugin's writes (the experiment plugin_backend_on_host). On a host
 * replica that runs a plugin's backend (capability plugin-backends) Walnut's stores are read-only
 * copies of the leader's, so what the plugin writes goes to the leader, which runs it as that plugin
 * (backend-leader-writes.ts); this machine's copies change only when the leader replicates them back.
 * On every other server `writesGoToLeader()` is false and the local implementation
 * (plugin-walnut-writes.ts) runs exactly as before.
 *
 * The wire: POST `write` on the leader's backend door with `{pluginId, call, args, opId, scope}`; the
 * answer is `{result}` (200) or `{error, name, code, fields}` (422, the call itself failed). Every call
 * carries an op id, and the leader answers a repeated op id from what it did, so a lost answer never
 * writes twice (a create also carries a durable idempotency key made from the op id). One logical
 * write keeps one op id: across its automatic resend, and across the plugin's own retry of the same
 * call with the same arguments while the first one's outcome is not known (`unsettled`, 14 minutes,
 * inside the leader's 15). Before any resend the op's status is read (`write/status`): an op done there
 * returns what it did, one still running (a long fileIntoFolder or bulk) is waited for, and only an op
 * the leader does not know is sent again. A request that surely never left this machine says the write
 * did not go through (`leader_away`); one that may have reached the leader says its outcome is not
 * known (`outcome_unknown`). Neither is ever queued into this machine's copy or reported as done.
 *
 * A write too big for one request crosses in parts (plugin-write-wire.ts): a bulk pull in runs, any
 * other (a notes.writeFile of a few MB) as staged parts, at most what the leader takes without
 * stalling its event loop (MAX_WRITE_BYTES, MAX_STAGED_CHARS: refused here, nothing sent). Notifications and letters go to the leader too
 * (plugin-notice-writes.ts). Not carried, so it fails with "needs the leader" here instead of writing
 * a copy: `router.intake` (server-api.ts says why).
 */
import { createHash, randomUUID } from 'node:crypto'
import { hasCapability } from '../capabilities.js'
import { NoteConflictError } from './notes-service.js'
import { SEND_LIMIT, encodeArgs, jsonSize, partsOf, writeTooLarge } from './plugin-write-wire.js'
import type { NoticeWriteName } from './plugin-notice-writes.js'
import {
  PLUGIN_WRITES, emitPluginEvent,
  type PluginWriteArgs, type PluginWriteName, type PluginWriteResult, type PluginWriteScope,
} from './plugin-walnut-writes.js'
import { clause } from '../../utils/format.js'
import { timeOrderedUuid } from '../../lib/time-ordered-id.js'

/** Whether this server's plugin writes go to the leader: a host replica running a placed plugin backend. */
export function writesGoToLeader(): boolean {
  return hasCapability('plugin-backends')
}

/** Knobs of the resend and of the wait for a long write; tests make them short. */
export const writeForwardTuning = { attempts: 2, retryDelayMs: 300, pollMs: 1_000, runningMaxMs: 10 * 60_000, unsettledMs: 14 * 60_000 }

/** Writes whose outcome is not known, by plugin, call and arguments: a retry of the same one keeps its op id. */
const unsettled = new Map<string, { opId: string; at: number }>()

function writeKey(pluginId: string, call: string, args: unknown[]): string {
  return createHash('sha256').update(JSON.stringify([pluginId, call, args])).digest('hex')
}

function unsettledOpId(key: string): string | undefined {
  const now = Date.now()
  for (const [k, v] of unsettled) if (now - v.at >= writeForwardTuning.unsettledMs) unsettled.delete(k)
  return unsettled.get(key)?.opId
}

/** Tests: forget the writes whose outcome was not known. */
export function _forgetUnsettledWritesForTesting(): void {
  unsettled.clear()
}

/** An error carrying the leader's own code (`replica`, `note_conflict`, ...), as the local call would throw it. */
function rebuildError(json: Record<string, unknown>, call: string): Error {
  const message = typeof json.error === 'string' ? json.error : `${call} failed on the leader`
  const fields = json.fields && typeof json.fields === 'object' ? json.fields as Record<string, unknown> : {}
  const code = typeof json.code === 'string' ? json.code : undefined
  if (code === 'note_conflict' || code === 'note_exists' || code === 'note_deleted') {
    return new NoteConflictError(String(fields.path ?? ''), String(fields.currentHash ?? ''), code === 'note_exists' ? true : code === 'note_deleted' ? 'deleted' : false)
  }
  const err = Object.assign(new Error(message), fields, code ? { code } : {})
  if (typeof json.name === 'string' && /^[A-Za-z]{1,64}$/.test(json.name)) err.name = json.name
  return err
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Send one write to the leader and return its result. `call` is a name in PLUGIN_WRITES or SYNC_WRITES.
 * Throws what the local call would throw when the call itself fails there; an error saying the write
 * did not go through when the leader cannot be reached.
 */
/** The leader's answer to a write as the plugin's own call returns or throws it. */
function settle(call: string, answer: { status: number; json: Record<string, unknown> }): unknown {
  const { status, json } = answer
  if (status === 200) return json.result
  if (status === 422) throw rebuildError(json, call)
  const why = typeof json.error === 'string' ? json.error : `status ${status}`
  if (status === 403) throw Object.assign(new Error(`${call} was refused by the leader: ${why}`), { code: typeof json.code === 'string' ? json.code : 'refused' })
  if (status === 404) throw Object.assign(new Error(`${call} needs the leader: it does not take plugin writes yet (${why})`), { code: 'needs_leader' })
  throw Object.assign(new Error(`${call} failed on the leader: ${why}`), { code: 'leader_error' })
}

type Client = NonNullable<ReturnType<typeof import('../../replica/backend-leader-client.js').backendLeaderClient>>
type Status = { state: 'done'; answer: { status: number; json: Record<string, unknown> } } | { state: 'running' | 'unknown' }

/** What the leader knows of `opId`; a long write is waited for while it runs (bounded). Throws LeaderAway. */
async function statusOf(client: Client, pluginId: string, call: string, opId: string): Promise<Status> {
  const until = Date.now() + writeForwardTuning.runningMaxMs
  for (;;) {
    const { status, json } = await client.call('write/status', { pluginId, call, opId })
    // An older leader has no status route: it is not known there, as a leader that restarted.
    if (status !== 200) return { state: 'unknown' }
    const answer = json.answer as { status?: unknown; json?: unknown } | undefined
    if (json.state === 'done' && answer && typeof answer.status === 'number') {
      return { state: 'done', answer: { status: answer.status, json: answer.json && typeof answer.json === 'object' ? answer.json as Record<string, unknown> : {} } }
    }
    if (json.state !== 'running' || Date.now() >= until) return { state: json.state === 'running' ? 'running' : 'unknown' }
    await sleep(writeForwardTuning.pollMs)
  }
}

export async function leaderWrite(scope: PluginWriteScope, call: string, args: unknown[]): Promise<unknown> {
  const { backendLeaderClient, LeaderAway } = await import('../../replica/backend-leader-client.js')
  const client = backendLeaderClient()
  const didNot = (why: string) => Object.assign(new Error(`${call} did not go through: ${why}; nothing was written on this machine`), { code: 'leader_away' })
  if (!client) throw didNot('the leader is away (this machine has no link to it yet)')
  // Too big for the leader to take without stalling its event loop: refused here, nothing sent.
  const tooLarge = (why: string) => Object.assign(new Error(`${call} did not go through: ${why}; nothing was written`), { code: 'too_large' })
  const big = writeTooLarge(call, args)
  if (big) throw tooLarge(big)
  args = encodeArgs(call, args)
  const key = writeKey(scope.pluginId, call, args)
  const earlier = unsettledOpId(key)
  const opId = earlier ?? timeOrderedUuid(randomUUID())
  // A create the plugin gave no key for gets one from the op id: the leader's task id follows from it,
  // so even a leader that restarted between the two sends makes the task once.
  if (call === 'tasks.create' && args[0] && typeof args[0] === 'object' && (args[0] as { idempotency_key?: unknown }).idempotency_key === undefined) {
    args = [{ ...(args[0] as object), idempotency_key: `plugin-backend:${scope.pluginId}:${opId}` }, ...args.slice(1)]
  }
  const claim = { keepsTasks: scope.keepsTasks, syncs: await scope.syncs() }
  let body: Record<string, unknown> = { pluginId: scope.pluginId, call, args, opId, scope: claim }
  // Too big for one request: the arguments go first as staged parts, and the write names them.
  let parts: string[] | null = null
  if (jsonSize(body) > SEND_LIMIT) {
    const text = JSON.stringify(args)
    const over = writeTooLarge(call, args, text.length)
    if (over) throw tooLarge(over)
    parts = partsOf(text)
  }
  if (parts) body = { pluginId: scope.pluginId, call, parts: parts.length, opId, scope: claim }
  let staged = false
  const stage = async (): Promise<void> => {
    for (let i = 0; i < parts!.length; i++) {
      const part = { pluginId: scope.pluginId, opId, index: i, count: parts!.length, data: parts![i] }
      let answer: { status: number; json: Record<string, unknown> } | null = null
      for (let attempt = 0; attempt < writeForwardTuning.attempts && !answer; attempt++) {
        try { answer = await client.call('write/part', part) } catch (err) {
          if (!(err instanceof LeaderAway)) throw err
          if (attempt + 1 >= writeForwardTuning.attempts) throw didNot(err.message)
          await sleep(writeForwardTuning.retryDelayMs)
        }
      }
      // A part alone writes nothing: a refused one means the write was never sent.
      if (answer!.status !== 200) throw Object.assign(didNot(typeof answer!.json.error === 'string' ? answer!.json.error : `status ${answer!.status}`), { code: typeof answer!.json.code === 'string' ? answer!.json.code : 'leader_error' })
    }
    staged = true
  }
  const done = (answer: { status: number; json: Record<string, unknown> }) => { unsettled.delete(key); return settle(call, answer) }
  // Whether a send of this op may have reached the leader: then its status is read before the next one.
  let reached = earlier !== undefined
  let away: unknown = null
  for (let attempt = 0; attempt < writeForwardTuning.attempts + (earlier ? 1 : 0); attempt++) {
    if (attempt > 0 && !reached) await sleep(writeForwardTuning.retryDelayMs)
    if (reached) {
      let st: Status
      try { st = await statusOf(client, scope.pluginId, call, opId) } catch (err) {
        if (!(err instanceof LeaderAway)) throw err
        away = err
        await sleep(writeForwardTuning.retryDelayMs)
        continue
      }
      if (st.state === 'done') return done(st.answer)
      // Still running past the bound: never sent again; its outcome is not known yet.
      if (st.state === 'running') { away = new Error('it still runs there'); break }
    }
    try {
      if (parts && !staged) await stage()
      const answer = await client.call('write', body)
      // The leader lost the parts (they waited too long, or it restarted): staged again, once.
      if (parts && answer.status === 409 && answer.json.code === 'parts_missing' && attempt + 1 < writeForwardTuning.attempts) { staged = false; continue }
      return done(answer)
    } catch (err) {
      if (!(err instanceof LeaderAway)) throw err
      away = err
      if (err.reached) reached = true
    }
  }
  const why = away instanceof Error ? away.message : 'the leader is away'
  if (!reached) throw didNot(why)
  unsettled.set(key, { opId, at: Date.now() })
  throw Object.assign(new Error(
    `${call}: its outcome is not known (${why}): the leader may have written it. Nothing was written on this machine; `
    + 'the same call with the same arguments within 14 minutes asks the leader what became of it and never writes it twice.',
  ), { code: 'outcome_unknown' })
}

/** A call this server's placed plugin cannot make: it needs the leader, and writes no copy. `why` says why it is not carried. */
export function needsLeader(call: string, why = 'this call is not sent there'): void {
  if (!writesGoToLeader()) return
  throw Object.assign(new Error(`${call} needs the leader: this plugin runs on another machine than the one that holds Walnut's data, and ${clause(why)}.`), { code: 'needs_leader' })
}

/**
 * Methods of `target` that the leader runs on a placed backend (NOTICE_WRITES, `<label>.<name>`): each
 * goes there through the writer; everywhere else the method runs here exactly as before.
 */
export function forwardOnPlacedBackend<T extends object>(label: string, target: T, names: ReadonlyArray<keyof T & string>, writer: PluginWriter): T {
  const bag = target as Record<string, unknown>
  for (const name of names) {
    const original = bag[name] as (...a: unknown[]) => unknown
    bag[name] = async (...a: unknown[]) => (writesGoToLeader() ? writer.forward(`${label}.${name}` as NoticeWriteName, a) : original.apply(target, a))
  }
  return target
}

/**
 * `walnut.notes`: reads stay on this machine's vault (on a placed backend, its copy); every write goes
 * through the writer (the leader's, on a placed backend; a file's bytes go as staged parts there).
 * Another server writes its own vault through the same implementation.
 */
export function leaderNotes<N extends object>(notes: N, writer: PluginWriter): N {
  const own = Object.create(notes) as Record<string, unknown>
  own.write = (...a: PluginWriteArgs<'notes.write'>) => writer.run('notes.write', ...a)
  own.mkdir = (...a: PluginWriteArgs<'notes.mkdir'>) => writer.run('notes.mkdir', ...a)
  own.move = (...a: PluginWriteArgs<'notes.move'>) => writer.run('notes.move', ...a)
  own.remove = (...a: PluginWriteArgs<'notes.remove'>) => writer.run('notes.remove', ...a)
  own.writeFile = (...a: PluginWriteArgs<'notes.writeFile'>) => writer.run('notes.writeFile', ...a)
  return own as N
}

export interface PluginWriter {
  /** One write: the leader's, on a placed backend; this server's own implementation everywhere else. */
  run<K extends PluginWriteName>(call: K, ...args: PluginWriteArgs<K>): Promise<PluginWriteResult<K>>
  /** `events.emit`: synchronous as before; on a placed backend the leader hears it too (best effort). */
  emitEvent(name: string, data: unknown): void
  /** A notice call on a placed backend: the leader runs it as this plugin (forwardOnPlacedBackend). */
  forward(call: NoticeWriteName, args: unknown[]): Promise<unknown>
}

export function createPluginWriter(scope: PluginWriteScope, log: { warn(msg: string, data?: Record<string, unknown>): void }): PluginWriter {
  return {
    run(call, ...args) {
      if (writesGoToLeader()) return leaderWrite(scope, call, args as unknown[]) as Promise<PluginWriteResult<typeof call>>
      const impl = PLUGIN_WRITES[call] as (s: PluginWriteScope, ...a: unknown[]) => Promise<PluginWriteResult<typeof call>>
      return impl(scope, ...(args as unknown[]))
    },
    emitEvent(name, data) {
      // The plugin's own listeners here, and the name check, run as ever; a window or another plugin
      // on the leader hears it through the leader.
      emitPluginEvent(scope.pluginId, name, data)
      if (!writesGoToLeader()) return
      void leaderWrite(scope, 'events.emit', [name, data]).catch((err) => {
        log.warn('plugin event not delivered to the leader', { pluginId: scope.pluginId, error: err instanceof Error ? err.message : String(err) })
      })
    },
    forward(call, args) {
      return leaderWrite(scope, call, args)
    },
  }
}
