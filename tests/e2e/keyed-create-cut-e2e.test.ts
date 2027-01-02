/** A plugin job's keyed create the primary was cut in, asked again of the host (tests/helpers/keyed-create-cut-scene.ts): the primary runs the host's sessions. */
import { startReplicaCluster } from '../helpers/replica-cluster.js'
import { CUT_BOOT, CUT_PLUGIN, keyedCreateCutScene } from '../helpers/keyed-create-cut-scene.js'

keyedCreateCutScene({
  label: 'primary', cuts: ['create', 'start', 'spawn', 'send', 'sent'],
  // Room for every session here at once, whatever the size of the machine this runs on.
  start: async () => { const c = await startReplicaCluster({ plugin: CUT_PLUGIN, macConfigExtra: ['session_limits:', '  devbox: 20'], macBootExtra: CUT_BOOT }); return { c, stop: () => c.stop() } },
})
