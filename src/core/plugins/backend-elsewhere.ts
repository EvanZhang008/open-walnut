/**
 * Which plugins' backends this leader leaves to another machine now (the experiment
 * `plugin_backend_on_host`): the leader's runner (backend-runner.ts) answers it, and the plugin
 * loader asks it before it activates a plugin (integration-loader.ts loadPlugin), so a plugin that
 * runs on the machine that led before is not run here a second time. With no runner (the
 * experiment off, any other server) every answer is null: everything loads as before.
 */

let decide: ((pluginId: string) => string | null) | null = null

/** The runner's answer: why a plugin's backend runs elsewhere now, or null to run it here. Null: none. */
export function setPluginBackendElsewhere(fn: ((pluginId: string) => string | null) | null): void {
  decide = fn
}

/** Why `pluginId`'s backend runs on another machine now, or null when this server runs it. */
export function pluginBackendElsewhere(pluginId: string): string | null {
  if (!decide) return null
  try {
    return decide(pluginId)
  } catch {
    // A runner that fails must never keep a plugin from loading here.
    return null
  }
}
