/**
 * Whether a window may turn the automatic takeover on (Settings > Remote Hosts > More settings > Main Walnut,
 * docs/reference/leader-switch-hosts.md "Main Walnut").
 *
 * A takeover moves the main Walnut to its standby with nobody at the old machine. While a main Walnut moved that way
 * could not move back (the readiness check's way back: this machine would not reach a majority of the witnesses on its
 * own, the same rule that keeps a switch from the window), the standby would keep it for good. So no window turns it
 * on then: PUT /api/config refuses a write that does, and the page shows the switch unavailable with the reason. The
 * way back is read from the last readiness check of the standby's row, finished within WAY_BACK_FRESH_MS; with none it
 * is not known, and refused the same. The command line and config.yaml are unchanged. This is the coordinator's rule,
 * not yet the user's decision.
 */
import { experimentalEnabled, type ExperimentalFlags } from '../../experimental.js'
import { clause } from '../../../utils/format.js'
import type { ReadinessCheckState } from './readiness.js'

/**
 * Why a window may not turn the takeover on: `no-standby` (nothing to take over with), `unchecked` (no recent readiness
 * check of the standby says whether the way back is there), `one-way` (one says it is not).
 */
export type TakeoverWindowRefusal = 'no-standby' | 'unchecked' | 'one-way'

/** How recent a readiness check must be for its way back to count. */
export const WAY_BACK_FRESH_MS = 60 * 60_000

export function takeoverWindowRefusal(o: { standbyHost: string | null; check: ReadinessCheckState | null; now?: number }): TakeoverWindowRefusal | null {
  if (!o.standbyHost) return 'no-standby'
  const c = o.check
  const now = o.now ?? Date.now()
  if (!c || c.host !== o.standbyHost || !c.finishedAt || now - c.finishedAt > WAY_BACK_FRESH_MS) return 'unchecked'
  return c.rows.find((r) => r.key === 'way-back')?.state === 'ready' ? null : 'one-way'
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** `leader_switch.takeover.enabled` as settings.ts reads it. */
function takeoverEnabledIn(section: unknown): boolean {
  return isObject(section) && isObject(section.takeover) && section.takeover.enabled === true
}

/** The automatic takeover in effect for a config: the experiment on and `leader_switch.takeover.enabled` (settings.ts). */
export function takeoverOnIn(c: { experimental?: unknown; leader_switch?: unknown }): boolean {
  const flags = isObject(c.experimental) ? c.experimental as ExperimentalFlags : undefined
  return experimentalEnabled(flags, 'switchable_leader') && takeoverEnabledIn(c.leader_switch)
}

const REFUSAL_WHY: Record<TakeoverWindowRefusal, string> = {
  'no-standby': 'there is no standby copy to take over with',
  unchecked: 'no readiness check of the standby in the last hour says your main Walnut could move back to this machine (run Check readiness first)',
  'one-way': 'a standby that took over would keep your main Walnut for good, because it could not move back to this machine yet',
}

/**
 * A config write from a window that turns the takeover on (off before, on after, by either section) while `refusal`
 * holds: why it is refused, or null. One that keeps it as it was (a page saving back what it read) is never refused.
 */
export function takeoverWriteRefusal(
  before: { experimental?: unknown; leader_switch?: unknown },
  after: { experimental?: unknown; leader_switch?: unknown },
  refusal: TakeoverWindowRefusal | null,
): string | null {
  if (refusal === null || takeoverOnIn(before) || !takeoverOnIn(after)) return null
  const why = REFUSAL_WHY[refusal]
  // The experiment turned on over a takeover config.yaml already holds: the person is told where it is.
  if (takeoverEnabledIn(before.leader_switch) && takeoverEnabledIn(after.leader_switch)) {
    return `config.yaml turns the automatic takeover on (leader_switch.takeover), and a window does not turn it on now: ${clause(why)}. Turn it off there first, then turn the experiment on.`
  }
  return `Automatic takeover is not turned on from a window now: ${clause(why)}. config.yaml and the command line are unchanged.`
}
