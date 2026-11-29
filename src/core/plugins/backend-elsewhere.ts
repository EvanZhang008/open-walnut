/**
 * Which plugins' backends this leader leaves to another machine now (the experiment
 * `plugin_backend_on_host`): the leader's runner (backend-runner.ts) answers it. The plugin loader
 * asks it before it activates a plugin (plugins/backend-load.ts), so a plugin that runs on the
 * machine that led before is not run here a second time; the leader's doors for that machine ask on
 * which host it runs (backend-leader-door.ts, the route and op forwards). With no runner (the
 * experiment off, any other server) every answer is null: everything loads and runs as before.
 */

export interface PluginBackendAnswers {
  /** Why `pluginId`'s backend runs on another machine now, or null to run it here. */
  elsewhere(pluginId: string): string | null
  /** The host `pluginId`'s backend runs on now (held here), or null. */
  heldOn(pluginId: string): string | null
  /** The host where `pluginId` wrote a credential of its own while it ran there, or null. */
  wroteSecretOn(pluginId: string): string | null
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

/** Why `pluginId`'s backend runs on another machine now, or null when this server runs it. */
export function pluginBackendElsewhere(pluginId: string): string | null {
  return ask((a) => a.elsewhere(pluginId))
}

/** The host `pluginId`'s backend runs on now, or null when this server runs it. */
export function pluginBackendHeldOn(pluginId: string): string | null {
  return ask((a) => a.heldOn(pluginId))
}

/**
 * The host where `pluginId` wrote a credential of its own while it ran there (its replica's report
 * said so once), or null: then this machine's copy of its credentials is the older one.
 */
export function pluginBackendWroteSecretOn(pluginId: string): string | null {
  return ask((a) => a.wroteSecretOn(pluginId))
}
