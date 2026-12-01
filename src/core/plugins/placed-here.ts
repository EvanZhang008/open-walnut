/**
 * Whether a plugin runs on this server as a placed backend (the experiment plugin_backend_on_host): this server is a
 * host replica that runs it for its leader, as the plugin's one runner. Core code that serves such a plugin and would
 * otherwise treat a replica as "no local machine" (macOS calendars, the mail topic transport) asks this instead of
 * `isFollower()`, so the plugin works on the machine that runs it.
 */
import { registry } from '../integration-registry.js'
import { loadSourceOf } from './backend-load.js'

export function runsAsPlacedBackend(pluginId: string): boolean {
  return !!loadSourceOf(registry)?.only.has(pluginId)
}
