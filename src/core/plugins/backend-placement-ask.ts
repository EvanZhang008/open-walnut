/**
 * The placement ask on the leader's backend door (lib/plugin-backend-names.ts BACKEND_PLACEMENT_ASK). A machine whose
 * lease stopped a plugin (it did not hear the leader for INSTALLED_PLUGIN_LEASE_MS, replica/plugin-backends.ts) asks,
 * once it hears the leader again, whether the leader still places that plugin on it now. Only a yes starts it there
 * again: the spec its daemon kept from before the cut may name a plugin the leader has run itself since, and the
 * leader's new spec goes out only once its link to that machine is set up again.
 *
 * The answer is the runner's last look (backend-runner.ts placedOn), and a yes counts as that machine heard, so the
 * leader never takes over what it just told that machine to run. Any host link may ask (the door's `asks` routes): it
 * learns only where the plugin is placed for itself, and nothing acts. Served for a leader's whole life, the
 * experiment on or off (off: nothing is placed, so the answer is no), so a machine tells an older leader by the door's
 * 404 alone.
 */
import { BACKEND_PLACEMENT_ASK } from '../../lib/plugin-backend-names.js'
import { registerBackendLeaderRoute } from './backend-leader-door.js'

/** Serve the ask with `placedOn` (whether the caller's spec names the plugin now); returns its removal. */
export function installPlacementAsk(placedOn: (pluginId: string, hostKey: string) => boolean): () => void {
  return registerBackendLeaderRoute(
    BACKEND_PLACEMENT_ASK,
    async ({ from, pluginId }) => ({ status: 200, json: { ok: true, placed: placedOn(pluginId, from.hostKey) } }),
    { asks: true },
  )
}
