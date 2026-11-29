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
 * The replica loads only those plugins (replica/plugin-backends.ts), reading their settings,
 * credentials and own state from this machine's handed-over home with plain file reads, and only
 * from a home whose own marker says it handed the leader over (any failure: no home). What a plugin
 * writes for itself goes to the replica's own data dir; nothing is written into the handed-over
 * home. What it writes to Walnut goes to the leader, and each send to the person's accounts asks
 * the leader's write permission with an op id (both over the follower link with the plugin-backend
 * purpose: core/plugins/backend-leader-door.ts, which takes a call only from the host the plugin is
 * held on). Until that path is up the replica's account doors stay shut (leader/switch/doors.ts).
 * Each plugin's state goes back in the replica's report (`pluginBackends`); the leader runs a plugin
 * itself until that report says it is live there, then forwards its routes and agent tools here
 * (core/plugins/backend-forward.ts, over the leader's own stream to this replica's leader door:
 * replica/backend-door.ts, whose credential is the door's, never a new one).
 *
 * One boot row: `plugin-sync-polling`, so the placed plugins sync where they run (the leader holds
 * them, so it polls none of them). Not the `plugins` row: it is the companion's until stage 5b and
 * loads every plugin from the server's own config, which a replica must never do; `plugin-jobs`
 * stays the leader's. No socket door and no route of its own on the public app.
 */
export const pluginBackends = defineCapability({
  name: 'plugin-backends',
  summary: 'A host replica on the machine that led before a switch runs the built-in plugin backends its leader placed there.',
  companionDefault: false,
  hostReplica: true,
  jobs: ['plugin-sync-polling'],
  doors: [],
  routes: [],
  reads: [
    'src/core/integration-loader.ts',
    'src/core/plugins/plugin-write-forward.ts',
    'src/web/server.ts',
  ],
})
