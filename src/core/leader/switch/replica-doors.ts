/**
 * The account doors of a host replica that runs plugin backends for its leader (the experiment
 * plugin_backend_on_host, capabilities/plugin-backends.ts). doors.ts asks this module two things,
 * whether the account doors are held shut and which sender counts a send, and otherwise works as it
 * does everywhere else; the permit's own checker and sender (setOutwardDoorChecker, setOutwardSender)
 * stay the leader's, so `leaderPermitActive()` and every timer that asks it answer as before here.
 *
 *   - The hold (holdAccountDoorsUntilLeader): before the leader's write permission reaches the
 *     replica, EVERY account-reach door of the whole process is shut (all the 'account' kinds in
 *     doors.ts DOOR_REACH: mail, calendar, push, trackers, plugins, MCP writes, the data repo, the
 *     companion), not only the placed plugin's own sends. It is no copy of the person's data, so
 *     nothing that asks accountDoorsClosedWhy changes: it must keep answering null under the hold,
 *     because the session and model launchers read it to pick CLI arguments (`--strict-mcp-config`,
 *     which would take the person's own MCP servers from a machine that is no copy;
 *     tests/core/leader/switch/account-hold-launch-args.test.ts).
 *   - The sender (installReplicaOutwardSender, replica/leader-sends.ts): installing it lifts the hold
 *     in the same step; from then on the process sends to an account only through beginOutwardSend,
 *     which asks the leader to count the send under its op id first (and refuses, with nothing sent,
 *     while the leader is away). The sync door (assertOutwardDoor) cannot ask the leader, so it
 *     refuses every account-reach kind on such a replica: a send there needs an op id. Removing the
 *     sender fails closed: the hold comes back (a hold set meanwhile keeps its reason), so a replica
 *     whose path is gone never sends without its leader. A test that wants the doors open after it
 *     calls holdAccountDoorsUntilLeader(null) itself.
 *
 * Only types come from doors.ts: no import cycle at run time.
 */
import type { OutwardDoorKind, OutwardSender } from './doors.js'

let accountHold: string | null = null
let replicaSend: OutwardSender | null = null

/** The hold's reason once a replica's path to its leader is removed (installReplicaOutwardSender(null)). */
const SENDER_REMOVED = "its path to the leader's write permission was removed"

/** Hold every account door of this process shut until the leader's sender is installed (`why` is said in each refusal); null opens them. */
export function holdAccountDoorsUntilLeader(why: string | null): void {
  accountHold = why
}

/** Install (or with null remove, failing closed) this replica's path to its leader's write permission. */
export function installReplicaOutwardSender(s: OutwardSender | null): void {
  const had = replicaSend !== null
  replicaSend = s
  if (s) accountHold = null
  else if (had && accountHold === null) accountHold = SENDER_REMOVED
}

/** Whether this process sends to accounts only through its leader's write permission (installReplicaOutwardSender). */
export function replicaSendPathInstalled(): boolean {
  return replicaSend !== null
}

/** doors.ts: whether the hold or the sender guards this process's account doors. */
export function replicaGuardsAccounts(): boolean {
  return accountHold !== null || replicaSend !== null
}

/** doors.ts: the words of the hold's refusal of an account door now, or null when it holds nothing. */
export function heldDoorWords(kind: OutwardDoorKind, opId: string): string | null {
  return accountHold === null ? null : `This Walnut server does not change your accounts yet (${accountHold}): it did not act (${kind} ${opId}).`
}

/** doors.ts: the words of the sync door's refusal of an account door on such a replica, or null when it is none. */
export function needsOpIdWords(kind: OutwardDoorKind, opId: string): string | null {
  return replicaSend === null ? null
    : `This machine runs a plugin for Walnut's leader and sends to your accounts only through the leader's write permission,`
      + ` which counts each send under a send id: this one has none, so it did not act (${kind} ${opId}).`
}

/** doors.ts: the sender that counts an account send with the leader, or null. */
export function replicaSender(): OutwardSender | null {
  return replicaSend
}
