/** A plugin job's keyed create the primary was cut in, asked again of the host (tests/helpers/keyed-create-cut-scene.ts): the host's own server runs its sessions. */
import { startHostJudgeCluster } from '../helpers/host-judge-cluster.js'
import { CUT_BOOT, CUT_PLUGIN, keyedCreateCutScene } from '../helpers/keyed-create-cut-scene.js'

keyedCreateCutScene({
  label: 'host', cuts: ['create', 'start', 'spawn', 'handed'],
  start: async () => { const h = await startHostJudgeCluster({ plugin: CUT_PLUGIN, macConfigExtra: ['session_limits:', '  devbox: 20'], macBootExtra: CUT_BOOT }); return { c: h.c, stop: () => h.stop() } },
})
