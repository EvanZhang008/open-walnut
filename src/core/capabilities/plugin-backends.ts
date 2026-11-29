import { defineCapability } from './manifest.js'

/**
 * A host replica on the machine that led before a leader switch runs the backends of the built-in
 * plugins its leader placed there (the experiment `plugin_backend_on_host`,
 * core/plugins/backend-placement.ts). The leader names the capability in the replica's spec env,
 * merged into WALNUT_CAPABILITIES beside `host-local-calls` (host-server/replica-run.ts
 * withPluginBackends), and the plugin ids in the spec's `settings.pluginBackends`, which the replica
 * reads live from its daemon's follower.status (a change of the list restarts nothing). Without a
 * placed plugin, or with the experiment off, the spec is what it was before.
 *
 * The replica loads only those plugins (replica/plugin-backends.ts), reading their settings and
 * credentials from this machine's handed-over home with plain file reads, and only from a home
 * whose own marker says it handed the leader over (records.ts readMarker; any failure: no home).
 * What a plugin writes for itself goes to the replica's own data dir; nothing is written into the
 * handed-over home. Until the leader's write permission reaches it, it sends nothing to the
 * person's accounts: the replica closes its account doors (leader/switch/doors.ts). Each plugin's
 * state goes back in the replica's report (`pluginBackends`), and the leader runs a plugin itself
 * until that report says it is live there (plugins/backend-runner.ts).
 *
 * No boot row: the `plugins` row is the companion's until stage 5b and loads every plugin from the
 * server's own config, which a replica must never do; `plugin-jobs` stays the leader's. No door and
 * no route of its own: the list comes over the replica's follower link, which only the process its
 * daemon started (the follower token) holds.
 */
export const pluginBackends = defineCapability({
  name: 'plugin-backends',
  summary: 'A host replica on the machine that led before a switch runs the built-in plugin backends its leader placed there.',
  companionDefault: false,
  hostReplica: true,
  jobs: [],
  doors: [],
  routes: [],
  reads: [
    'src/web/server.ts',
  ],
})
