/**
 * Whether this server counts the sends of plugins placed on other machines with the solo send ledger (leader/switch/local-sends.ts),
 * now: it is the leader (never a companion or a host replica: ask `role()`), no leader permit runs or stops here, and it is not a
 * copy of the person's data (its account doors are closed). The one answer for the counter that is mounted (leader/switch/boot.ts
 * currentSendCounter) and for how a plugin's handover goes (integration-loader.ts pluginBackendHandoverStrict). It lives outside
 * the switch's folder and reads only doors.ts, so a Walnut with the switch off loads none of the permit.
 */
import { role } from '../server-role.js'
import { accountDoorsClosedWhy, leaderPermitActive, permitMountedNow } from '../leader/switch/doors.js'

export function soloCounting(): boolean {
  return role() === 'leader' && !permitMountedNow() && !leaderPermitActive() && accountDoorsClosedWhy() === null
}
