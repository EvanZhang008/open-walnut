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
 * carries an op id, the same on its one automatic resend, and the leader answers a repeated op id from
 * what it did, so a lost answer never writes twice (a create also carries a durable idempotency key).
 * A leader that cannot be reached throws an error that says the write did not go through: the write is
 * never queued into this machine's copy and never reported as done.
 *
 * Not sent to the leader yet, so each fails with "needs the leader" here instead of writing a copy:
 * `notes.writeFile` (bytes of up to 50 MB do not fit one request), notifications, letters and
 * `router.intake` (wired in server-api.ts).
 */
import { randomUUID } from 'node:crypto'
import { hasCapability } from '../capabilities.js'
import { NoteConflictError } from './notes-service.js'
import {
  PLUGIN_WRITES, emitPluginEvent,
  type PluginWriteArgs, type PluginWriteName, type PluginWriteResult, type PluginWriteScope,
} from './plugin-walnut-writes.js'

/** Whether this server's plugin writes go to the leader: a host replica running a placed plugin backend. */
export function writesGoToLeader(): boolean {
  return hasCapability('plugin-backends')
}

/** Knobs of the resend; tests make the wait short. */
export const writeForwardTuning = { attempts: 2, retryDelayMs: 300 }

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
export async function leaderWrite(scope: PluginWriteScope, call: string, args: unknown[]): Promise<unknown> {
  const { backendLeaderClient, LeaderAway } = await import('../../replica/backend-leader-client.js')
  const client = backendLeaderClient()
  const didNot = (why: string) => Object.assign(new Error(`${call} did not go through: ${why}; nothing was written on this machine`), { code: 'leader_away' })
  if (!client) throw didNot('the leader is away (this machine has no link to it yet)')
  const opId = randomUUID()
  // A create the plugin gave no key for gets one from the op id: the leader's task id follows from it,
  // so even a leader that restarted between the two sends makes the task once.
  if (call === 'tasks.create' && args[0] && typeof args[0] === 'object' && (args[0] as { idempotency_key?: unknown }).idempotency_key === undefined) {
    args = [{ ...(args[0] as object), idempotency_key: `plugin-backend:${scope.pluginId}:${opId}` }, ...args.slice(1)]
  }
  const body = { pluginId: scope.pluginId, call, args, opId, scope: { keepsTasks: scope.keepsTasks, syncs: await scope.syncs() } }
  let away: unknown = null
  for (let attempt = 0; attempt < writeForwardTuning.attempts; attempt++) {
    if (attempt > 0) await sleep(writeForwardTuning.retryDelayMs)
    let answer
    try {
      answer = await client.call('write', body)
    } catch (err) {
      if (!(err instanceof LeaderAway)) throw err
      away = err
      continue
    }
    const { status, json } = answer
    if (status === 200) return json.result
    if (status === 422) throw rebuildError(json, call)
    const why = typeof json.error === 'string' ? json.error : `status ${status}`
    if (status === 403) throw Object.assign(new Error(`${call} was refused by the leader: ${why}`), { code: typeof json.code === 'string' ? json.code : 'refused' })
    if (status === 404) throw Object.assign(new Error(`${call} needs the leader: it does not take plugin writes yet (${why})`), { code: 'needs_leader' })
    throw Object.assign(new Error(`${call} failed on the leader: ${why}`), { code: 'leader_error' })
  }
  throw didNot(away instanceof Error ? away.message : 'the leader is away')
}

/** A call this server's placed plugin cannot make yet: it needs the leader, and writes no copy. */
export function needsLeader(call: string): void {
  if (!writesGoToLeader()) return
  throw Object.assign(new Error(`${call} needs the leader: this plugin runs on another machine than the one that holds Walnut's data, and this call is not sent there yet.`), { code: 'needs_leader' })
}

/** Methods of `target` that need the leader on a placed backend: each refuses there, and runs as before elsewhere. */
export function refuseOnPlacedBackend<T extends object>(label: string, target: T, names: ReadonlyArray<keyof T & string>): T {
  const bag = target as Record<string, unknown>
  for (const name of names) {
    const original = bag[name] as (...a: unknown[]) => unknown
    bag[name] = async (...a: unknown[]) => { needsLeader(`${label}.${name}`); return original.apply(target, a) }
  }
  return target
}

/**
 * `walnut.notes` for a placed backend: reads stay on this machine's copy of the vault; the writes the
 * leader takes (write, mkdir, move, remove) go there; `writeFile` needs the leader. Another server
 * gets the notes service back as it was made (its own writes, through the same implementation).
 */
export function leaderNotes<N extends { writeFile(...a: never[]): Promise<unknown> }>(notes: N, writer: PluginWriter): N {
  const own = Object.create(notes) as Record<string, unknown>
  own.write = (...a: PluginWriteArgs<'notes.write'>) => writer.run('notes.write', ...a)
  own.mkdir = (...a: PluginWriteArgs<'notes.mkdir'>) => writer.run('notes.mkdir', ...a)
  own.move = (...a: PluginWriteArgs<'notes.move'>) => writer.run('notes.move', ...a)
  own.remove = (...a: PluginWriteArgs<'notes.remove'>) => writer.run('notes.remove', ...a)
  own.writeFile = async (...a: unknown[]) => { needsLeader('notes.writeFile'); return (notes.writeFile as (...x: unknown[]) => Promise<unknown>)(...a) }
  return own as N
}

export interface PluginWriter {
  /** One write: the leader's, on a placed backend; this server's own implementation everywhere else. */
  run<K extends PluginWriteName>(call: K, ...args: PluginWriteArgs<K>): Promise<PluginWriteResult<K>>
  /** `events.emit`: synchronous as before; on a placed backend the leader hears it too (best effort). */
  emitEvent(name: string, data: unknown): void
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
  }
}
