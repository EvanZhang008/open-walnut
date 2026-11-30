/**
 * A request for a plugin that is not active because of a restart is answered "coming back"
 * (503 `plugin_starting`, which the page reads as such: web/src/api/coming-back-codes.ts), never
 * "not found". Every deploy restarts the server: the stopping one disposes its plugins while HTTP
 * still answers, and the next one loads them for a few seconds after it listens. 2026-11-30: 12 of
 * the day's 13 page errors were walnut-drawing's App saving its state, answered 404 "Active Plugin
 * was not found" by a server shutting down for a deploy.
 *
 * Coming back means the server is closing (the registry's beginClosing), or its plugin set is
 * changing (a boot's walk, a reload: tracked changes). A registry that never began a walk (a trial
 * start, a test, a host service after unload) is not starting: its 404 stays at once. A plugin on
 * its way up is waited for (at most PLUGIN_BOOT_WAIT_MS, less where a caller has a deadline of its
 * own) and the request then served; a server closing answers at once, nothing comes back in this
 * process. Every place that answers a missing active plugin asks here first (ratchet:
 * tests/core/plugins/plugin-boot-wait.test.ts): the plugin-runtime routes, the control relay and a
 * session's control channel.
 */
import type { IntegrationRegistry } from '../integration-registry.js'

/** The longest a request waits for a plugin on its way up. */
export const PLUGIN_BOOT_WAIT_MS = 15_000
/**
 * A relayed request (the companion's 15 s per call around the Mac's 12 s loopback,
 * plugin-control-relay.ts) waits at most this, so its wait and its call end inside the companion's
 * time: a plugin that came up after the companion gave up would run the call it then retries twice.
 */
export const PLUGIN_RELAY_WAIT_MS = 2_000

export const PLUGIN_STARTING_RETRY_SECS = 2
export function pluginStartingMessage(name: string): string {
  return `${name} is starting after a restart. Try again in a moment.`
}

export interface PluginBootWaitDeps {
  /** The plugin set is changing (a boot's walk, a reload), or the server is going down. */
  starting(): boolean
  /** The server is stopping: nothing comes back in this process, so nothing waits. */
  closing(): boolean
  /** Resolves when the change under way settles, or after `ms`. */
  settle(ms: number): Promise<unknown>
  now?: () => number
}

/** The deps for one plugin of a registry. */
export function pluginBootWaitDeps(registry: IntegrationRegistry): PluginBootWaitDeps {
  return {
    starting: () => registry.isClosing() || registry.isChanging(),
    closing: () => registry.isClosing(),
    settle: async (ms) => {
      if (await registry.waitForPlugins(ms)) return
      // Only the catalogue is unsettled (no change promise to wait on): a short pause.
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, Math.min(ms, 250)); t.unref?.() })
    },
  }
}

/**
 * `find()` once, or again once a plugin on its way up is up. Returns what it found (undefined: not
 * found) and whether the plugin is still coming back (answer 503 plugin_starting, not 404).
 */
export async function findAfterBoot<T>(find: () => T | undefined, deps: PluginBootWaitDeps, waitMs = PLUGIN_BOOT_WAIT_MS): Promise<{ found: T | undefined; starting: boolean }> {
  const first = find()
  if (first) return { found: first, starting: false }
  if (!deps.starting()) return { found: undefined, starting: false }
  if (deps.closing()) return { found: undefined, starting: true }
  const now = deps.now ?? Date.now
  const end = now() + waitMs
  while (deps.starting() && !deps.closing() && now() < end) {
    await deps.settle(Math.min(1_000, Math.max(0, end - now())))
    const found = find()
    if (found) return { found, starting: false }
  }
  const found = find()
  return { found, starting: !found && deps.starting() }
}
