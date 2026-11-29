/**
 * A placed plugin's agent tools on the leader (the experiment plugin_backend_on_host): while the
 * plugin runs on the machine that led before and is held here (backend-runner.ts), its ops are
 * registered here once more under the plugin's own name, each one a forward to that machine
 * (backend-forward.ts callBackendOp). So `walnut tools list`, the MCP servers and `tools.call` see
 * and call them as before, with no change of their own. Their input schemas are the replica's
 * (ops/registry.ts opInputJsonSchema, read back with jsonSchemaToZodShape, as a plugin's own are);
 * they go before the plugin runs here again, whose own ops then come back with its load.
 */
import type { Disposable } from './disposable.js'
import { ambientCallerOrigin } from '../../lib/caller-origin.js'
import { jsonSchemaToZodShape } from '../../ops/schema-to-zod.js'
import { definePluginOp, opNamesOwnedBy, type WalnutOp } from '../../ops/registry.js'
import { backendOpCatalogue, callBackendOp, type BackendForwardDeps, type BackendOpEntry } from './backend-forward.js'

const forwarded = new Map<string, Disposable[]>()

/** One forward op: the replica's entry, run there. */
export function forwardOpOf(deps: BackendForwardDeps, pluginId: string, e: BackendOpEntry): WalnutOp {
  return {
    name: e.name,
    title: e.title,
    description: e.description,
    input: jsonSchemaToZodShape(e.inputSchema),
    // The replica frames an outside answer for a model as the plugin's own op does there, and runs
    // it under the origin in effect here (the executor sets it for this call): never a higher one.
    handler: async (args, _call, caller) => {
      const origin = ambientCallerOrigin()
      return callBackendOp(deps, pluginId, e.name, args, {
        readonly: e.readonly,
        ...(caller ? { caller: { kind: caller.kind, ...(caller.sid ? { sid: caller.sid } : {}) } } : {}),
        ...(origin ? { origin } : {}),
        // The op call's own id (a write's): a copy of this call forwarded again is the same send there.
        ...(caller?.callId ? { callId: caller.callId } : {}),
      })
    },
    ...(e.timeoutMs !== undefined ? { timeoutMs: e.timeoutMs } : {}),
    tags: {
      readonly: e.readonly,
      remote: e.remote ?? (e.readonly ? 'allow' : 'deny'),
      ...(e.destructive !== undefined ? { destructive: e.destructive } : {}),
    },
  }
}

/**
 * Register `pluginId`'s ops as forwards to the machine it runs on. Only names it owns there, and
 * none a plugin of this server registered meanwhile: a name already taken here is left alone.
 */
export async function forwardPluginOps(deps: BackendForwardDeps, pluginId: string): Promise<string[]> {
  dropForwardedOps(pluginId)
  const entries = await backendOpCatalogue(deps, pluginId)
  const taken = new Set(opNamesOwnedBy(pluginId))
  const own: Disposable[] = []
  const names: string[] = []
  for (const e of entries) {
    // Only names of its own prefix (ids.ts pluginOpName): never a core op's or another plugin's.
    if (taken.has(e.name) || !e.name.startsWith(`${pluginId.replace(/[^a-z0-9_]/g, '_')}_`)) continue
    try {
      own.push(definePluginOp(pluginId, forwardOpOf(deps, pluginId, e)))
      names.push(e.name)
    } catch { /* a name another owner holds stays theirs */ }
  }
  forwarded.set(pluginId, own)
  return names
}

/** Its forward ops go (before it runs here again). */
export function dropForwardedOps(pluginId: string): void {
  const own = forwarded.get(pluginId)
  forwarded.delete(pluginId)
  for (const d of own ?? []) { try { d.dispose() } catch { /* already gone */ } }
}

/** The names forwarded now, for a status line and the tests. */
export function forwardedOpNames(pluginId: string): string[] {
  return (forwarded.get(pluginId) ?? []).length ? opNamesOwnedBy(pluginId) : []
}
