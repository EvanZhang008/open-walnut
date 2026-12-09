/**
 * Before a switch starts: will this machine's own daemon take the follower its handover sets up
 * (host-follow.ts configureOldMachineHostService)? The switch's preflight asks it (the old leader's begin,
 * web/routes/leader-switch.ts, through handover-host-steps.ts beforeHandoverRefusal), so a daemon that would
 * refuse that follower at the handover's configure, halfway through the switch, refuses the switch before
 * anything changes (docs/reference/leader-switch.md, "Every later switch finds that daemon ready too").
 *
 * A daemon with OTHER_HOME_CAPABILITY but not SWITCH_BACK_CAPABILITY reads the new leader's data dir as the
 * home the socket speaks as: on a switch back it is a home this Walnut left there, on every later switch an
 * alias of where it is now, and both are refused (`walnut_home_busy`). Known when either holds:
 *   - this home was made by a switch (its promotion record, records.ts promotedFile): the declared move of
 *     that switch made the homes before it this Walnut's on every host its new leader reached, this
 *     machine's daemon included;
 *   - the daemon's own read of that home says so now (`server.status`, which such a daemon refuses the
 *     same way and which changes nothing): a home it knows from a switch this home took no part in.
 * A daemon older than OTHER_HOME_CAPABILITY (or a link that cannot say) gets the follower under this
 * home, which it takes; one with SWITCH_BACK_CAPABILITY takes either.
 */
import fs from 'node:fs'
import path from 'node:path'
import { OTHER_HOME_CAPABILITY, ownDaemon, type OwnDaemon } from './host-follow.js'

/** A daemon that takes the new leader's follower under any home of the Walnut (daemon-capabilities.ts). */
export const SWITCH_BACK_CAPABILITY = 'host-server-switch-back-v1'

/** The answers of a daemon that reads `home` as one its Walnut left, or another Walnut's that left it. */
const LEFT_HOME = new Set(['walnut_home_busy', 'walnut_home_taken'])

/** Why this machine's daemon would refuse the follower of `leaderHome` that the handover of `home` sets up, or null. */
export async function oldMachineDaemonRefusal(o: { home: string; leaderHome: string; daemon?: OwnDaemon }): Promise<string | null> {
  const d = await ownDaemon(o.daemon)
  const can = (name: string) => typeof d.hasCapability === 'function' && d.hasCapability(name)
  if (!can(OTHER_HOME_CAPABILITY) || can(SWITCH_BACK_CAPABILITY)) return null
  const { promotedFile } = await import('./records.js')
  if (!fs.existsSync(promotedFile(path.resolve(o.home)))) {
    // A read it cannot give is no answer: the handover's configure decides, as before.
    const st = await d.send('server.status', { home: o.leaderHome }, 10_000).catch(() => null)
    if (!st || !LEFT_HOME.has(String(st.errorKind))) return null
  }
  const [{ daemonUpdateHowSentence }, { thisMachine }] = await Promise.all([import('../../../providers/daemon-update-paths.js'), import('../../own-machine.js')])
  return `this machine's Walnut server is older than ${SWITCH_BACK_CAPABILITY}, and the new leader's data dir (${o.leaderHome}) is a home this Walnut used before on it: `
    + `it would refuse the new leader's follower at the handover, halfway through the switch. Update this machine's Walnut server first (host_daemon_update): ${daemonUpdateHowSentence('local', thisMachine())}`
}
