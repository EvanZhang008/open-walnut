/**
 * The leader's side of a placed plugin's writes (the experiment plugin_backend_on_host): route
 * `write` of the backend door (backend-leader-door.ts). The host a plugin's backend runs on sends
 * `{pluginId, call, args, opId, scope}` (plugin-write-forward.ts); this runs the same implementation
 * the plugin API runs for a plugin on this server (plugin-walnut-writes.ts, plugin-sync-writes.ts) as
 * that plugin, into this leader's stores. The door has already checked that the caller is the host the
 * plugin is held on now; nothing else about the request is trusted except the plugin's own claims
 * about itself (whether it keeps its tasks, whether it syncs), which only make its own writes stricter
 * or are checked here too.
 *
 * A repeated op id (the replica's resend after a lost answer) is answered from what was done, never
 * run twice. The answer is kept in memory for a while; a create is also idempotent on its own key.
 */
import { registerBackendLeaderRoute, type BackendLeaderAnswer, type BackendLeaderRoute } from './backend-leader-door.js'
import { PLUGIN_WRITES, isPluginWriteName, type PluginWriteScope } from './plugin-walnut-writes.js'
import { SYNC_WRITES } from './plugin-sync-writes.js'

type Impl = (scope: PluginWriteScope, ...args: unknown[]) => Promise<unknown>

const IMPLS: Record<string, Impl> = { ...PLUGIN_WRITES, ...SYNC_WRITES } as unknown as Record<string, Impl>

/** How long a finished call's answer is kept for a resend, and how many are kept. */
const KEEP_MS = 15 * 60_000
const KEEP_MAX = 2000

const done = new Map<string, { at: number; answer: Promise<BackendLeaderAnswer> }>()

function remember(key: string, answer: Promise<BackendLeaderAnswer>): void {
  const now = Date.now()
  for (const [k, v] of done) {
    if (done.size < KEEP_MAX && now - v.at < KEEP_MS) break
    done.delete(k)
  }
  done.set(key, { at: now, answer })
}

/** The error as the plugin's own call would have thrown it: message, name, code and its plain fields. */
function failure(err: unknown): BackendLeaderAnswer {
  const e = err instanceof Error ? err : new Error(String(err))
  const fields: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(e)) {
    if (k !== 'code' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) fields[k] = v
  }
  const code = (e as { code?: unknown }).code
  return { status: 422, json: { error: e.message, name: e.name, ...(typeof code === 'string' ? { code } : {}), fields } }
}

/** Whether the plugin's manifest on this leader keeps its tasks (it is held here, discovered, not run). */
async function leaderKeepsTasks(pluginId: string): Promise<boolean> {
  try {
    const [{ registry }, { pluginsKeepingTasks }] = await Promise.all([import('../integration-registry.js'), import('../integration-loader.js')])
    return pluginsKeepingTasks(registry).has(pluginId)
  } catch {
    return false
  }
}

async function execute(pluginId: string, call: string, args: unknown[], claim: { keepsTasks?: unknown; syncs?: unknown }): Promise<BackendLeaderAnswer> {
  const impl = IMPLS[call]!
  const needsKeeps = call === 'tasks.create' || call === 'tasks.keepInPlugin'
  const scope: PluginWriteScope = {
    pluginId,
    keepsTasks: claim.keepsTasks === true || (needsKeeps && await leaderKeepsTasks(pluginId)),
    syncs: async () => {
      if (claim.syncs === true) return true
      const { pluginSyncs } = await import('../private-tasks/visibility.js')
      return pluginSyncs(pluginId)
    },
  }
  try {
    return { status: 200, json: { result: await impl(scope, ...args) } }
  } catch (err) {
    return failure(err)
  }
}

export const backendWriteRoute: BackendLeaderRoute = async ({ pluginId, body }) => {
  const call = body.call
  if (typeof call !== 'string' || !(isPluginWriteName(call) || Object.prototype.hasOwnProperty.call(SYNC_WRITES, call))) {
    return { status: 404, json: { error: `no such plugin write: ${String(call).slice(0, 80)}` } }
  }
  if (!Array.isArray(body.args)) return { status: 400, json: { error: 'args must be a list' } }
  const claim = body.scope && typeof body.scope === 'object' ? body.scope as { keepsTasks?: unknown; syncs?: unknown } : {}
  const opId = typeof body.opId === 'string' && body.opId.length > 0 && body.opId.length <= 200 ? body.opId : null
  const key = opId ? `${pluginId}\u0000${call}\u0000${opId}` : null
  const seen = key ? done.get(key) : undefined
  if (seen) return seen.answer
  const answer = execute(pluginId, call, body.args, claim)
  if (key) {
    remember(key, answer)
    // A failure is not kept: the same call again, after what failed is fixed, runs again.
    void answer.then((a) => { if (a.status !== 200) done.delete(key) })
  }
  return answer
}

/** Serve the plugins' writes on the leader's backend door. Returns its removal. */
export function installBackendLeaderWrites(): () => void {
  return registerBackendLeaderRoute('write', backendWriteRoute)
}

export function _resetBackendWritesForTesting(): void {
  done.clear()
}
