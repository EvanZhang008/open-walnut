/**
 * Which plugins' backends this leader leaves to another machine now (the experiment
 * `plugin_backend_on_host`): the leader's runner (backend-runner.ts) answers it. The plugin loader
 * asks it before it activates a plugin (plugins/backend-load.ts), so a plugin that runs on the
 * machine that led before is not run here a second time; the leader's doors for that machine ask on
 * which host it runs (backend-leader-door.ts, the route and op forwards). With no runner (the
 * experiment off, any other server) every answer is null and everything loads and runs as before,
 * except a plugin the leader's record holds (backend-record.ts: it wrote a credential elsewhere).
 */
import { backendWroteSecretOn, recordHold } from './backend-record.js'

export interface PluginBackendAnswers {
  /** Why `pluginId`'s backend runs on another machine now, or null to run it here. */
  elsewhere(pluginId: string): string | null
  /** The host `pluginId`'s backend runs on now (held here), or null. */
  heldOn(pluginId: string): string | null
}

let answers: PluginBackendAnswers | null = null

/** The runner's answers; null: none (every plugin runs here). */
export function setPluginBackendAnswers(a: PluginBackendAnswers | null): void {
  answers = a
}

/** A runner that fails must never keep a plugin from loading here, nor send a call elsewhere. */
function ask<T>(fn: (a: PluginBackendAnswers) => T | null): T | null {
  if (!answers) return null
  try {
    return fn(answers)
  } catch {
    return null
  }
}

/**
 * Why `pluginId`'s backend is not run here now, or null when this server runs it. With no runner
 * (the experiment off) the leader's record still holds a plugin that wrote a credential of its own
 * on another machine (backend-record.ts): it never runs here again by itself.
 */
export function pluginBackendElsewhere(pluginId: string): string | null {
  return ask((a) => a.elsewhere(pluginId)) ?? safeRecordHold(pluginId)
}

function safeRecordHold(pluginId: string): string | null {
  try { return recordHold(pluginId)?.why ?? null } catch { return null }
}

/** The host `pluginId`'s backend runs on now, or null when this server runs it. */
export function pluginBackendHeldOn(pluginId: string): string | null {
  return ask((a) => a.heldOn(pluginId))
}

/**
 * The host where `pluginId` wrote a credential of its own while it ran there (its replica's report
 * said so once; the leader's record keeps it), or null: then this machine's copy is the older one.
 */
export function pluginBackendWroteSecretOn(pluginId: string): string | null {
  try { return backendWroteSecretOn(pluginId) } catch { return null }
}
