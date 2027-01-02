/** A host asked about, and told to stop, its own sessions with the primary away and nobody leading (tests/helpers/away-own-sessions-scene.ts): the primary runs the host's sessions. */
import { startReplicaCluster } from '../helpers/replica-cluster.js'
import { awayOwnSessionsScene, OWN_SESSIONS_PLUGIN } from '../helpers/away-own-sessions-scene.js'

awayOwnSessionsScene({
  label: 'primary', judged: false,
  start: async () => { const c = await startReplicaCluster({ plugin: OWN_SESSIONS_PLUGIN }); return { c, stop: () => c.stop() } },
})
