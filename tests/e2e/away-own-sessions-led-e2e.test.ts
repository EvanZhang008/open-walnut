/** A host asked about, and told to stop, its own sessions with the primary away and the cloud companion leading (tests/helpers/away-own-sessions-scene.ts): the host's own server runs its sessions. */
import { startHostJudgeCluster } from '../helpers/host-judge-cluster.js'
import { waitFor } from '../helpers/replica-cluster.js'
import { awayOwnSessionsScene, OWN_SESSIONS_PLUGIN } from '../helpers/away-own-sessions-scene.js'

awayOwnSessionsScene({
  label: 'led', judged: true,
  start: async () => {
    const h = await startHostJudgeCluster({ companion: true, backupLeader: true, plugin: OWN_SESSIONS_PLUGIN })
    return { c: h.c, stop: () => h.stop(), person: (m, p, b = {}) => h.phone(m, p, b), ready: () => waitFor(async () => (await h.host('/companion')).linked, 180_000, 'the companion to be linked') }
  },
})
