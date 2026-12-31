/** Task pods on the leader's clock: once a minute each pod's record, wake, sleep and open are looked after (manager.ts). */
import { log } from '../../logging/index.js'
import { IS_EPHEMERAL } from '../../constants.js'
import { homeWritesStopped } from '../../lib/leader-clocks.js'
import { bootPolicy } from '../boot-policy.js'
import { runPeriodic } from '../periodic-task.js'

const TICK_MS = 60_000
const BUDGET_MS = 45_000
let sweep: ReturnType<typeof runPeriodic> | null = null
let first: ReturnType<typeof setTimeout> | null = null

export function startPodWatch(): void {
  // A test server runs over copied tasks: it must never put the user's pods to sleep. WALNUT_PODS=1: its own.
  if (sweep || !bootPolicy('task-pods') || (IS_EPHEMERAL && process.env.WALNUT_PODS !== '1')) return
  sweep = runPeriodic('task-pods', TICK_MS, BUDGET_MS, async () => {
    if (homeWritesStopped()) return
    const { podsConfig } = await import('./kept-backends.js')
    const { podBackends } = await import('./config.js')
    // Turned off, or its cluster taken out, with pods still there: they are looked after (they cost money), and none opens (start.ts).
    if (!podBackends(await podsConfig()).length) return
    const { sweepPods } = await import('./manager.js')
    await sweepPods()
  })
  first = setTimeout(() => sweep?.kick(), 20_000)
  void import('./bucket-watch.js').then((m) => m.startCopyWatch())
  first.unref?.()
  log.session.debug('pods: watch started')
}

export function stopPodWatch(): void {
  sweep?.stop()
  sweep = null
  void import('./bucket-watch.js').then((m) => m.stopCopyWatch())
  if (first) clearTimeout(first)
  first = null
}
