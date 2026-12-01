/**
 * Whether this server counts the sends of plugins placed on other machines with the solo send ledger (local-sends.ts), now:
 * it is the leader (never a companion or a host replica: ask `role()`), no leader permit runs or stops here, and it is not a
 * copy of the person's data (its account doors are closed). The one answer for the counter that is mounted
 * (boot.ts currentSendCounter) and for how a plugin's handover goes (integration-loader.ts pluginBackendHandoverStrict).
 */
import { role } from '../../server-role.js'
import { accountDoorsClosedWhy, leaderPermitActive } from './doors.js'
import { currentLeaderPermit } from './boot.js'

export function soloCounting(): boolean {
  return role() === 'leader' && currentLeaderPermit() === null && !leaderPermitActive() && accountDoorsClosedWhy() === null
}
