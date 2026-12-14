/**
 * The outward doors: the few functions every send to the outside world and every timer or
 * trigger fire passes (docs/reference/leader-switch.md, "Outward doors"). Each one asks
 *
 *     if (leaderPermitActive()) assertOutwardDoor('<kind>', opId)
 *
 * before it acts; a send with a stable key of one logical send (a mail) registers its op id with
 * the witnesses instead (beginOutwardSend, OutwardDoor.opIds). This module imports nothing of
 * the permit: with the experiment `switchable_leader` off no checker is ever registered,
 * `leaderPermitActive()` is false and no permit code is reached. With it on, the server's permit runtime (runtime.ts) registers
 * one, and a door refuses (PermitNotHeld) whenever this machine may not act.
 *
 * tests/core/leader/switch/outward-doors-ratchet.test.ts fails when a new outward door
 * appears without the check.
 *
 * The same doors keep a copy of the person's data off his real accounts. A server on such a copy
 * (an ephemeral server, a snapshot the ephemeral launcher marked: accountIsolationReason in
 * core/remote-sync-isolation.ts) holds its mail accounts, calendars, trackers and plugins with their
 * live credentials, so
 * at boot it closes every door that reaches an account (DOOR_REACH 'account', closeAccountDoors),
 * whatever the permit says. Such a door asks `accountDoorsGuarded()` instead of
 * `leaderPermitActive()`; tests/core/leader/switch/account-doors-isolation.test.ts holds it
 * (2026-11-27: an ephemeral server's Mail page marked real Gmail messages read).
 */

import { heldDoorWords, needsOpIdWords, replicaGuardsAccounts, replicaSendPathInstalled, replicaSender } from './replica-doors.js'

// A host replica's hold and its path to the leader live in replica-doors.ts; these stay importable from here.
export { holdAccountDoorsUntilLeader, installReplicaOutwardSender, replicaSendPathInstalled } from './replica-doors.js'

/** Every kind of door, one per choke point (OUTWARD_DOORS below names their files). */
export type OutwardDoorKind =
  | 'mail-send'
  | 'mail-unsubscribe'
  | 'mail-write'
  | 'push'
  | 'apns'
  | 'cron-fire'
  | 'trigger-fire'
  | 'trigger-arm'
  | 'plugin-jobs'
  | 'calendar-write'
  | 'session-wake'
  | 'task-sync'
  | 'plugin-fetch'
  | 'git-push'
  | 'companion-upload'
  | 'host-credential'
  | 'mcp-write'

/** One function that checks a door, and what a refusal there does. */
export interface OutwardDoor {
  kind: OutwardDoorKind
  /** Relative to src/. */
  file: string
  /** The function (or method) whose body checks the door. */
  fn: string
  /** What happens to the work when the door refuses, so that it is done later, once. */
  onRefusal: string
  /**
   * The send registers its op id with the witnesses first (beginOutwardSend: registered once
   * ever, begun once, its outcome reported with reportOutwardSend), so no two holders ever send it.
   * Only for a stable key of one logical send whose duplicate would harm (a mail). Absent: the
   * door asks the permission only, because the act has no such key (a create, an upload, a
   * plugin request, a push to a phone, a timer or a fire whose own ledger dedups it).
   */
  opIds?: true
  /**
   * The act can cut a host's or a witness's link (a companion credential deleted or created over
   * an existing one, a machine taken off walnut-net's companion list, a host's door credential
   * rotated: a conservative hold, the old key stays good for 10 minutes). Its door also waits for a leader switch's
   * commit to be confirmed (assertLinkCutDoor, linkCutDoorRefusal): a new leader whose commit has
   * not stood may hold the permission, but a witness its commit needs may be reached over that
   * very link (the witness relay rides the host's bridge).
   */
  cutsLinks?: true
}

/**
 * Every door function. tests/core/leader/switch/outward-doors-ratchet.test.ts reads each body
 * for the check, and pins the primitives behind them (a provider send, a push URL, a daemon
 * configure) to their call sites, so a new way out fails there until it gets a door here.
 */
export const OUTWARD_DOORS: readonly OutwardDoor[] = [
  { kind: 'mail-send', file: 'integrations/mail/approvals.ts', fn: 'consoleSend', onRefusal: 'throws to the caller before the revision bump and the freeze: the draft is as it was (a route answers 503). Refused at mintAndSend (before the approval), the freeze is undone on the spot' },
  { kind: 'mail-send', file: 'integrations/mail/approvals.ts', fn: 'mintAndSend', onRefusal: 'throws before the approval is minted; an answered letter stays for the reconcile of the server that may send. Refused later at sends.execute, once the ledger row exists, the send is QUEUED for every caller (writeLedgerAndRun runQueued answers the approved row, never "did not act"): the reconcile of a server that may send runs it once' },
  { kind: 'mail-send', file: 'integrations/mail/sends.ts', fn: 'execute', opIds: true, onRefusal: 'begins op mail:<idempotency key> before the claim: a refusal for want of the permission leaves the row approved for the reconcile of a server that may send (within 24 h of the approval, else it settles failed). A known op settles the row by its state, never sent again under that id: sent as sent; not-sent as failed; unknown as failed while the row is still approved (never claimed, so never sent), else unknown' },
  { kind: 'mail-send', file: 'core/topics/topic-mail.ts', fn: 'passOnce', onRefusal: 'the pass is skipped silently, like a held server; a refusal inside a send clears its marker and is not a failure' },
  { kind: 'mail-unsubscribe', file: 'integrations/mail/unsubscribe.ts', fn: 'run', onRefusal: 'throws before the ledger claim, so no lock is held; an answered letter runs again once the doors open (held on disk, cache/leader-deferred-work.json: a restart keeps it); no op id: a click after a failure is a new attempt, the HTTP rungs are idempotent, and the mailto rung sends through sends.execute (op ids); a mailto row settles from its send (onSendSettled, and before any reclaim), so a queued mail is never minted twice' },
  { kind: 'mail-write', file: 'integrations/mail/service.ts', fn: 'markRead', onRefusal: 'throws to the caller before the provider is asked (a route answers 503)' },
  { kind: 'mail-write', file: 'integrations/mail/service.ts', fn: 'markReadMany', onRefusal: 'throws to the caller before the provider is asked (a route answers 503)' },
  { kind: 'mail-write', file: 'integrations/mail/invites.ts', fn: 'respond', onRefusal: 'throws to the caller before the answer is sent (a route answers 503)' },
  { kind: 'mail-write', file: 'integrations/mail/mail-filter-moves.ts', fn: 'move', onRefusal: 'throws before the provider is asked: no row settled, no attempt counted; the run waits for the doors to open' },
  { kind: 'apns', file: 'core/push/apns.ts', fn: 'sendApns', onRefusal: 'returns attempted: false, notPermitted, never throws' },
  { kind: 'push', file: 'core/push/deliver.ts', fn: 'sendExpo', onRefusal: 'returns attempted: false, notPermitted, never throws' },
  { kind: 'push', file: 'core/push/quiet-hold.ts', fn: 'holdPushForQuiet', onRefusal: 'a letter, thread, approval or general push is held (on disk), and one push says what waited once the doors open' },
  { kind: 'push', file: 'core/push/quiet-hold.ts', fn: 'releaseHeld', onRefusal: 'keeps the held items and releases them once the doors open' },
  { kind: 'cron-fire', file: 'core/cron/timer.ts', fn: 'findDueJobs', onRefusal: 'takes no slot: it stays due (never advanced) for the server holding the permission, whose catch-up runs it once' },
  { kind: 'cron-fire', file: 'core/cron/jobs.ts', fn: 'wakeAtMsOf', onRefusal: 'no refused slot wakes the timer' },
  { kind: 'cron-fire', file: 'core/cron/timer.ts', fn: 'armTimer', onRefusal: 'polls once a minute, and ticks the moment the doors open' },
  { kind: 'cron-fire', file: 'core/cron/ops.ts', fn: 'run', onRefusal: "returns { ok: true, ran: false, reason: 'not-permitted' } before the slot is marked running" },
  { kind: 'cron-fire', file: 'core/cron/timer.ts', fn: 'executeJob', opIds: true, onRefusal: "backstop: releases the running marker, the slot stays due; a Run answers ran: false, 'not-permitted'. With the automatic takeover on (registersOps) a scheduled slot begins op <job>:<slot> first, its one door (timer.ts slotRegisters: no check line before it): a known op (the old leader ran it, or may have) sets the slot aside, never run twice" },
  { kind: 'trigger-fire', file: 'core/cron/ops.ts', fn: 'relayCheckRun', onRefusal: "a Run of a check asks no host: { ok: true, ran: false, reason: 'not-permitted' }. With the automatic takeover on it asks the query (outwardDoorsOpen): the fire it brings back has its own door, its begin" },
  { kind: 'trigger-fire', file: 'core/routines/trigger-events.ts', fn: 'claimFire', onRefusal: "returns a 'wait' verdict: not claimed, not acked, the host replays it. With the automatic takeover on it asks the query (outwardDoorsOpen), no line that the fire passed: its begin is its door" },
  { kind: 'trigger-fire', file: 'core/routines/trigger-events.ts', fn: 'deliverFires', onRefusal: 'nothing runs and nothing is acked: the host replays it. With the automatic takeover on it asks the query (outwardDoorsOpen): its begin is its door' },
  { kind: 'trigger-fire', file: 'core/routines/trigger-events.ts', fn: 'sweepOwedFires', onRefusal: 'nothing runs: the fires stay kept on the trigger (owedFires) for the next lap of a server that may deliver. With the automatic takeover on it asks the query (outwardDoorsOpen): its begin is its door' },
  { kind: 'trigger-fire', file: 'core/cron/trigger-apply.ts', fn: 'applyTriggerFired', opIds: true, onRefusal: "only with the automatic takeover on (registersOps): each fire begins op <trigger>:<epoch>:<seq> (#<try> from the second try on) before it is delivered, its one door. No begin taken: the running marker goes, nothing is delivered or acked, the host replays it. A known op (another machine began it, or ended it) sets the fire aside: recorded and acked, never delivered twice; one that ended 'not-sent', or that an earlier process of this machine began and never reported, is tried under the next id. At most FIRE_OPS_PER_TRY fires a try" },
  { kind: 'trigger-arm', file: 'providers/daemon-connection.ts', fn: 'pushTriggersOnce', onRefusal: 'sends no set; every host is pushed again once the doors open' },
  { kind: 'trigger-arm', file: 'providers/service-set-move-checks.ts', fn: 'dropWalnutScope', onRefusal: 'throws before the shared Walnut server is told anything; the service set move gives up this try, releases its hold and looks again later' },
  { kind: 'plugin-jobs', file: 'providers/service-set-move-checks.ts', fn: 'dropWalnutScope', onRefusal: 'throws before the shared Walnut server is told anything; the service set move gives up this try, releases its hold and looks again later' },
  { kind: 'plugin-jobs', file: 'core/plugin-jobs/manager.ts', fn: 'reconcileOnce', onRefusal: 'throws before any upload; the host waits in checking (no error, no back-off) and the pass runs once the doors open' },
  { kind: 'calendar-write', file: 'integrations/calendar/service.ts', fn: 'updateEvent', onRefusal: 'throws to the caller (a route answers 503)' },
  { kind: 'calendar-write', file: 'integrations/calendar/service.ts', fn: 'createEvent', onRefusal: 'throws to the caller (a route answers 503); no op id: no caller hands a stable key for one create' },
  { kind: 'calendar-write', file: 'integrations/calendar/service.ts', fn: 'deleteEvent', onRefusal: 'throws to the caller (a route answers 503)' },
  { kind: 'session-wake', file: 'core/task-wait-until.ts', fn: 'sweepWaitUntil', onRefusal: 'drops no deadline and looks again a minute later' },
  { kind: 'session-wake', file: 'core/task-wait-until.ts', fn: 'arm', onRefusal: 'a passed deadline re-arms after a minute, not a second' },
  { kind: 'session-wake', file: 'core/sessions/promise-alarm.ts', fn: 'firePromiseAlarms', onRefusal: 'clears no alarm and looks again a minute later' },
  { kind: 'session-wake', file: 'core/sessions/promise-alarm.ts', fn: 'arm', onRefusal: 'a due alarm re-arms after a minute, not a second' },
  { kind: 'session-wake', file: 'core/boards/board-reminders.ts', fn: 'sweepBoardReminders', onRefusal: 'fires nothing and keeps every deadline (one log line per closed period); the sweep runs once the doors open' },
  { kind: 'session-wake', file: 'core/boards/board-reminders.ts', fn: 'fire', onRefusal: 'throws before the reminder is marked fired; the sweep holds it, as above' },
  { kind: 'session-wake', file: 'core/boards/board-reminders.ts', fn: 'arm', onRefusal: 'a due reminder re-arms after a minute, not a second' },
  { kind: 'session-wake', file: 'core/org/lead-waits.ts', fn: 'tellLead', onRefusal: 'wakes no lead session and leaves the note untold; the lead is told once the doors open' },
  { kind: 'task-sync', file: 'core/private-tasks/sync-guard.ts', fn: 'guardSync', onRefusal: 'every write method (SYNC_METHOD_DOORS) throws: a push stamps sync_error for the sync loop (no card), a create is not an attempt, a remote delete, a list rename and a moved copy run once the doors open (held on disk, cache/leader-deferred-work.json: a restart keeps them; a delete of a source with confirmRemoteDeleted is also retried by the sync loop from its tombstone)' },
  { kind: 'plugin-fetch', file: 'core/plugins/server-api.ts', fn: 'fetch', onRefusal: 'a write method throws to the plugin; reads still go' },
  { kind: 'plugin-fetch', file: 'core/plugins/copy-network-guard.ts', fn: 'pluginNetworkRefusal', onRefusal: "a plugin's own fetch or node:http(s) write (installed on a copy only, guardPluginNetworkOnCopy) rejects or throws before anything leaves; reads and local hosts still go" },
  { kind: 'plugin-fetch', file: 'core/plugins/outward-send.ts', fn: 'withOutwardSend', opIds: true, onRefusal: "throws to the plugin before its write leaves, under the plugin-fetch kind or the one the caller names (the calendar's calendar-write): on a host replica that runs the plugin for its leader (replica/leader-sends.ts) the leader counts each send under the plugin's send id, so one that is counted already, or reached while the leader is away, sends nothing; on a leader that once held the plugin for that machine (backend-record.ts) its own permission counts the same ids; everywhere else it runs the send as it is" },
  { kind: 'git-push', file: 'integrations/git-sync.ts', fn: 'syncInner', onRefusal: 'the push is skipped, the pull still runs' },
  { kind: 'git-push', file: 'integrations/git-compaction.ts', fn: 'compactionDoorRefusal', onRefusal: 'asked by the server before it forks the compaction worker (which ends in a force push): the run is skipped and the daily timer tries again' },
  { kind: 'companion-upload', file: 'core/cloud-ingest.ts', fn: 'postToCloudIngest', onRefusal: "answers 'failed' (never 'unsupported', which would take the bridge): the periodic sweep of a server that may send heals it" },
  { kind: 'companion-upload', file: 'core/cloud-ingest.ts', fn: 'postToCloudReplica', onRefusal: "answers { ok: false, outcome: 'failed' }: the next round of a server that may send carries it" },
  { kind: 'companion-upload', file: 'core/cloud-ingest.ts', fn: 'postToCloudJournal', onRefusal: 'throws: the handover keeps the records for its next run' },
  { kind: 'companion-upload', file: 'core/cloud-ingest.ts', fn: 'postToCloudApprovals', onRefusal: "answers { sent: false }: the relay tells the asker the ask's owner is not reachable and that nothing ran (approvals/led-relay.ts); its command reads again" },
  { kind: 'companion-upload', file: 'core/cloud-ingest.ts', fn: 'postToCloudHostReplica', onRefusal: "answers { ok: false, errorKind: 'not-permitted' }: the next round carries it" },
  { kind: 'companion-upload', file: 'core/projection-cache.ts', fn: 'pushViaBridge', onRefusal: "answers 'failed' and forgets the delivery: the periodic sweep heals it" },
  { kind: 'companion-upload', file: 'web/routes/events-v1.ts', fn: 'forwardMobileEventToBridge', onRefusal: 'answers false, as with no lane' },
  { kind: 'companion-upload', file: 'integrations/cloud-bridge-config.ts', fn: 'mintMachineToken', cutsLinks: true, onRefusal: 'creates and revokes no companion device: answers null like any failed mint (the bridge config is not changed), the re-mint window not spent; the next bridge push of a server that may send mints it. Held for the commit, the host is recorded and its bridge pushed again (so minted) once the commit is confirmed' },
  { kind: 'companion-upload', file: 'integrations/cloud-bridge-config.ts', fn: 'adoptOnce', onRefusal: 'offers nothing and keeps the offer for the next mint or start' },
  { kind: 'companion-upload', file: 'integrations/cloud-bridge-config.ts', fn: 'deleteMachineTokens', cutsLinks: true, onRefusal: 'deletes no companion device and answers every name as failed: a ban (revokeBridgeTokens) tries them again at its next ban read (session-channel/leader-issue.ts), a re-mint answers null, and a rotation (rotateBridgeToken) is refused before it with nothing deleted' },
  { kind: 'companion-upload', file: 'web/routes/devices.ts', fn: 'bridgeCredentialHeld', cutsLinks: true, onRefusal: 'a `bridge-*` name only: deleteOnCloud deletes nothing, the console\'s re-pair and removal answer 503 (switch_commit_pending, marked handled: it goes through in a moment; or not_permitted) before either record goes, and the person tries again. A phone\'s name never waits' },
  { kind: 'companion-upload', file: 'core/net/net-mac.ts', fn: 'finishRemovals', cutsLinks: true, onRefusal: 'the removal cut short stays pending (marked in config): the next sync finishes it' },
  { kind: 'companion-upload', file: 'core/net/net-mac.ts', fn: 'removeMachine', cutsLinks: true, onRefusal: 'throws NetError 503 before anything is marked: the machine stays on the list and the person tries again' },
  { kind: 'companion-upload', file: 'core/net/net-service-sets.ts', fn: 'unregisterSetEndpoint', cutsLinks: true, onRefusal: 'throws NetError 503 before the companion is asked: the set keeps its endpoint on the list, and the caller takes it as a companion that kept the endpoint (its own failure path)' },
  { kind: 'host-credential', file: 'core/session-channel/leader-issue.ts', fn: 'issueOnce', cutsLinks: true, onRefusal: 'throws before the credential is minted or sent: the host keeps what it holds, and the check runs again at its next link. Held for the commit (a conservative hold: a rotation leaves the old key good for 10 minutes), it runs again once the commit is confirmed' },
  { kind: 'host-credential', file: 'core/leader/switch/host-follow.ts', fn: 'prepareOldMachineAsHost', onRefusal: 'answers not ok before the credential is minted: the handover is refused with that reason and this server leads on' },
  { kind: 'mcp-write', file: 'core/hosts/host-mcp.ts', fn: 'hostMcpCall', onRefusal: "throws HostExecError 503 not_permitted before the host is dialed: no tool of that host's MCP servers runs, read-only ones included (the host lists no hints)" },
  { kind: 'mcp-write', file: 'core/mcp-servers/connection.ts', fn: 'call', onRefusal: "throws McpCallError 'refused' (stage before-call) before the server is asked: a plugin's post, reaction or mark through walnut.mcp (Slack) is not sent; tools the server marks readOnlyHint still go" },
]

/**
 * What each kind of door reaches. 'account': an account of the person's outside this Walnut (his
 * mailbox, calendar, phone, trackers, the data repo, his cloud companion, an MCP server's service):
 * a server on a copy of his data never opens it (closeAccountDoors). 'walnut': this Walnut's own
 * timers, sessions and daemons, which a copy runs on its own. What those run is not behind these
 * doors: a session's own tools, a trigger's check script and a plugin job run outside the server
 * (a copy starts no plugin jobs, plugin-jobs/index.ts). A new kind fails to compile until it is
 * placed here.
 */
export const DOOR_REACH: Readonly<Record<OutwardDoorKind, 'account' | 'walnut'>> = {
  'mail-send': 'account',
  'mail-unsubscribe': 'account',
  'mail-write': 'account',
  push: 'account',
  apns: 'account',
  'calendar-write': 'account',
  'task-sync': 'account',
  'plugin-fetch': 'account',
  'git-push': 'account',
  'companion-upload': 'account',
  'mcp-write': 'account',
  'cron-fire': 'walnut',
  'trigger-fire': 'walnut',
  'trigger-arm': 'walnut',
  'plugin-jobs': 'walnut',
  'session-wake': 'walnut',
  'host-credential': 'walnut',
}

export type OutwardDoorChecker = (kind: OutwardDoorKind, opId: string) => void

let checker: OutwardDoorChecker | null = null
let query: (() => boolean) | null = null

/** Why this process never writes to the person's accounts (closeAccountDoors), or null. */
let accountIsolation: string | null = null
/** The account kinds a closed process still opens on purpose (closeAccountDoors `open`). */
let accountKindsOpen: ReadonlySet<OutwardDoorKind> = new Set()

/**
 * The refusal of an account door closed now, or null: a copy's (closeAccountDoors) first, then a host
 * replica's hold (replica-doors.ts), then the sync door of a replica that counts its sends with its
 * leader (`sync`: assertOutwardDoor, which cannot ask the leader).
 */
function closedDoorRefusal(kind: OutwardDoorKind, opId: string, sync: boolean): Error | null {
  if (DOOR_REACH[kind] !== 'account') return null
  if (accountIsolation !== null && !accountKindsOpen.has(kind)) return isolationRefusal(kind, opId, accountIsolation)
  const words = heldDoorWords(kind, opId) ?? (sync ? needsOpIdWords(kind, opId) : null)
  return words ? doorRefusal(words) : null
}

/**
 * A door's refusal for a reason of this process, not of the permit: the permit's kind
 * (isPermitRefusal), so each door does what its onRefusal says, marked `isolated` so a route says
 * `message` itself (doorRefusalMessage). `known` (the op's state) marks a begin refused because the
 * op is known already (knownOpState): the caller settles by that state and never sends it again.
 */
export function doorRefusal(message: string, known?: KnownOpState): Error {
  const err = new Error(message)
  err.name = 'PermitNotHeld'
  Object.assign(err, { isolated: true }, known ? { opKnown: true, opState: known } : {})
  return err
}

/** Whether the write permission guards the outward doors in this process. */
export function leaderPermitActive(): boolean {
  return checker !== null
}

let opKinds: ReadonlySet<OutwardDoorKind> = new Set()

/**
 * Door kinds whose op id this server also registers with the witnesses before it acts, beside the mail sends that
 * always do: with the automatic takeover on (boot.ts), a routine's scheduled slot and a trigger's fire, so a slot or a
 * fire the old leader ran after the copy its successor started from is set aside there, never run twice. Empty: as
 * before.
 */
export function setRegisteredOpKinds(kinds: readonly OutwardDoorKind[]): void {
  opKinds = new Set(kinds)
}

/** Whether `kind` registers its op id here now (setRegisteredOpKinds), with a permit that can register it. */
export function registersOps(kind: OutwardDoorKind): boolean {
  return checker !== null && sender !== null && opKinds.has(kind)
}

/**
 * Whether a door that reaches an account (DOOR_REACH 'account') must ask: the permit guards this
 * process, it runs on a copy of the person's data (closeAccountDoors), or it is a host replica
 * that sends only through its leader (holdAccountDoorsUntilLeader, installReplicaOutwardSender).
 * The check such a door makes before it acts, in place of `leaderPermitActive()`.
 */
export function accountDoorsGuarded(): boolean {
  return checker !== null || accountIsolation !== null || replicaGuardsAccounts()
}

/**
 * A server on a copy of the person's data (core/remote-sync-isolation.ts accountIsolationReason)
 * closes every door that reaches an account for the life of the process; the permit and the other
 * doors are untouched. `why` is said in each refusal. `open` names account kinds kept open on
 * purpose (task-sync while WALNUT_ALLOW_REMOTE_SYNC_IN_TEST=1, its documented end-to-end test of a
 * sync plugin). Null opens them all again (each boot decides afresh; tests).
 */
export function closeAccountDoors(why: string | null, open: readonly OutwardDoorKind[] = []): void {
  accountIsolation = why
  accountKindsOpen = new Set(why === null ? [] : open)
}

let permitMounted = false

/** boot.ts: a permit runtime is mounted in this process (set when it starts, cleared when it stops). */
export function setPermitMounted(mounted: boolean): void {
  permitMounted = mounted
}

/** boot.ts: whether a permit runtime is mounted in this process. */
export function permitMountedNow(): boolean {
  return permitMounted
}

/** Why the account doors are closed in this process (closeAccountDoors), or null. */
export function accountDoorsClosedWhy(): string | null {
  return accountIsolation
}

/** Throws (the permit's PermitNotHeld) when this machine may not act now. */
export function assertOutwardDoor(kind: OutwardDoorKind, opId: string): void {
  const closed = closedDoorRefusal(kind, opId, true)
  if (closed) throw closed
  checker?.(kind, opId)
}

/**
 * A closed account door's refusal: the permit's kind (isPermitRefusal), so the door does what its
 * onRefusal says, marked `isolated` so a route can say why (doorRefusalMessage).
 */
function isolationRefusal(kind: OutwardDoorKind, opId: string, why: string): Error {
  return doorRefusal(
    `This Walnut is an isolated test server (${why}), so it never changes your real accounts:`
    + ` it did not act (${kind} ${opId}).`,
  )
}

/**
 * `assertOutwardDoor` for a door that must never throw (a push sender, a fire claim): the
 * refusal's message, or null when this machine may act. Any other error still throws.
 */
export function outwardDoorRefusal(kind: OutwardDoorKind, opId: string): string | null {
  try {
    assertOutwardDoor(kind, opId)
    return null
  } catch (err) {
    if (!isPermitRefusal(err)) throw err
    return (err as Error).message || 'this machine does not hold the write permission'
  }
}

/**
 * Whether the doors are open now, without acting (a timer deciding whether a slot is due).
 * True when no permit guards this process.
 */
export function outwardDoorsOpen(): boolean {
  return query ? query() : (replicaSender()?.open?.() ?? true)
}

/**
 * Whether the outward doors guard this process: the leader's write permission does, or a host replica's
 * sends go only through its leader (installReplicaOutwardSender). What a closed door held back is held
 * and carried out when the doors open (the leader's permit arriving, or a replica's leader answering
 * again), on both.
 */
export function outwardDoorsGuarded(): boolean {
  return leaderPermitActive() || replicaSendPathInstalled()
}

/**
 * Who holds the write permission a refused send waits for, in a sentence's own words: the leader when this process
 * sends through it (a host replica that runs a plugin for its leader), else this server.
 */
export function permitHolderWords(): string {
  return replicaSendPathInstalled() ? "Walnut's leader" : 'this server'
}

let lastSendGate: string | null = null

/**
 * Why the leader last refused to count a send from this host replica (its gate: backend-leader-sends.ts), or null once it counts
 * again: the queued words of a send held back say the real cause at that time (review round 4, M1).
 */
export function rememberSendGate(why: string | null): void {
  lastSendGate = why
}
export function lastSendGateWhy(): string | null {
  return lastSendGate
}

/** A permit guards this process and its doors are closed now (a timer holds its due work back). */
export function doorsClosed(): boolean {
  return checker !== null && !outwardDoorsOpen()
}

/** How often a timer holding due work back behind closed doors looks again. */
export const DOORS_CLOSED_RECHECK_MS = 60_000

/**
 * The shortest delay of a timer whose due work fires only through a door: `openFloorMs` while
 * the doors are open, a minute while they are closed (no 1 s loop over work it may not fire).
 */
export function doorTimerFloorMs(openFloorMs = 1_000): number {
  return doorsClosed() ? DOORS_CLOSED_RECHECK_MS : openFloorMs
}

/** The permit runtime only: null unregisters both (and the switch's commit gate). */
export function setOutwardDoorChecker(c: OutwardDoorChecker | null, open: (() => boolean) | null = null): void {
  checker = c
  query = c ? open ?? (() => false) : null
  if (!c) {
    sender = null
    heldSaid.clear()
    setSwitchCommitGate(null)
  }
}

/**
 * A leader switch's commit, as the doors of the acts that can cut a link (OutwardDoor.cutsLinks)
 * ask it. The rule is the one every host connect waits on before this Walnut speaks from a new
 * home (moved-home.ts judgeSwitchedHere, switchCommitGate): unconfirmed while a switch made this
 * home the Walnut's and the new holder's record has not stood on a witness majority. Registered
 * by the permit's boot (boot.ts) only: with the experiment off there is none and nothing waits.
 */
export interface SwitchCommitGate {
  /** Why the commit is not confirmed yet, or null (confirmed, or no switch to wait for). */
  unconfirmed(): string | null
  /** Settles once it is: true confirmed, false the permit stopped first. */
  confirmed(): Promise<boolean>
}

let commitGate: SwitchCommitGate | null = null
const confirmListeners = new Map<string, () => void>()
let confirmWatch: Promise<void> | null = null

/** The permit's boot only: null unregisters (and forgets what waited for the commit). */
export function setSwitchCommitGate(g: SwitchCommitGate | null): void {
  commitGate = g
  confirmListeners.clear()
  confirmWatch = null
}

/** Why a leader switch's commit is not confirmed yet in this process, or null (none registered: null). */
export function switchCommitUnconfirmed(): string | null {
  return commitGate?.unconfirmed() ?? null
}

/** The refusal of a door held for the commit: the permit's kind (isPermitRefusal), marked `commitHeld`. */
function commitHeldRefusal(kind: OutwardDoorKind, opId: string, why: string): Error {
  const err = new Error(
    `the leader switch's commit is not confirmed yet (${why}), so nothing that can cut a host's or a witness's link is done until it is (${kind} ${opId})`,
  )
  err.name = 'PermitNotHeld'
  ;(err as Error & { commitHeld?: true }).commitHeld = true
  return err
}

/** A door held for the switch's commit (assertLinkCutDoor), not refused by the permit. */
export function isSwitchCommitHeld(err: unknown): boolean {
  return isPermitRefusal(err) && (err as { commitHeld?: unknown }).commitHeld === true
}

/**
 * assertOutwardDoor for an act that can cut a host's or a witness's link (OutwardDoor.cutsLinks):
 * the permit first, then the switch's commit. Throws the permit's refusal kind either way.
 */
export function assertLinkCutDoor(kind: OutwardDoorKind, opId: string): void {
  assertOutwardDoor(kind, opId)
  const why = switchCommitUnconfirmed()
  if (why !== null) throw commitHeldRefusal(kind, opId, why)
}

/** assertLinkCutDoor for a door that must never throw: the refusal's message, or null. */
export function linkCutDoorRefusal(kind: OutwardDoorKind, opId: string): string | null {
  return linkCutDoorHeld(kind, opId)?.message ?? null
}

/** The code a person's request answers (503) while a leader switch's commit holds it: it goes through in a moment. */
export const SWITCH_COMMIT_PENDING = 'switch_commit_pending'
export const SWITCH_COMMIT_PENDING_MESSAGE = 'Walnut is finishing the switch to this machine; try again in a minute.'
/** The server log's line when the commit gate first lets an act go in this process (moved-home.ts switchCommitGate): said once. */
export const SWITCH_COMMIT_GATE_OPEN_LINE = 'leader switch: the commit gate is open; acts that can cut a host\'s link may go'

/**
 * linkCutDoorRefusal with what held it, for an answer to a person: `switch_commit_pending` (the
 * switch's commit, SWITCH_COMMIT_PENDING_MESSAGE) or `not_permitted` (the permit's sentence). Null
 * when the act may go.
 */
export function linkCutDoorHeld(kind: OutwardDoorKind, opId: string): { code: 'switch_commit_pending' | 'not_permitted'; message: string } | null {
  try {
    assertLinkCutDoor(kind, opId)
    return null
  } catch (err) {
    if (!isPermitRefusal(err)) throw err
    if (isSwitchCommitHeld(err)) return { code: SWITCH_COMMIT_PENDING, message: SWITCH_COMMIT_PENDING_MESSAGE }
    return { code: 'not_permitted', message: (err as Error).message || 'this machine does not hold the write permission' }
  }
}

/**
 * Run `fn` once, when the switch's commit is confirmed: what a door held for it (a host's bridge
 * mint, its door credential) goes then. One subscription per `key`, as onceOutwardDoorsOpened. In
 * memory: the doors' own retries (a bridge push's backoff and tick, the next link) still carry it
 * after a restart. Dropped when the permit stops first. No gate registered: nothing is held, and
 * nothing runs.
 */
export function onceSwitchCommitConfirmed(key: string, fn: () => void): void {
  const gate = commitGate
  if (!gate) return
  confirmListeners.set(key, fn)
  if (confirmWatch) return
  const watch: Promise<void> = gate.confirmed().catch(() => false).then((ok) => {
    if (commitGate !== gate || confirmWatch !== watch) return
    confirmWatch = null
    const due = [...confirmListeners.values()]
    confirmListeners.clear()
    if (!ok) return
    for (const f of due) {
      try { f() } catch { /* one listener never stops the others */ }
    }
  })
  confirmWatch = watch
}

/**
 * A restore drill's trial server (src/core/trial-start/): it holds no write permission and asks
 * none, so every door refuses for the life of the process, as they do in a switch's trial that
 * the witnesses have not let act. The refusal is the permit's kind (isPermitRefusal), so each
 * door does what its onRefusal says.
 */
export function closeOutwardDoorsForTrial(purpose: string): void {
  setOutwardDoorChecker((kind, opId) => {
    const err = new Error(`a ${purpose} trial server never acts outward (refused: ${kind} ${opId})`)
    err.name = 'PermitNotHeld'
    throw err
  }, () => false)
}

/**
 * A send's op id, registered with the witnesses before it goes out (permit core, "Outward
 * sends"): what the runtime registers. `begin` throws PermitNotHeld when the send may not go
 * (no permission, an id an earlier holder left unknown, one known as sent); `report` says how it
 * ended: 'sent', 'not-sent' (it surely never left: the request never reached the network), or
 * 'unknown' (left as it is: never sent again, listed for a person).
 */
export interface OutwardSender {
  /** A host replica's sender only: whether its leader answers now (a send is counted only then); absent: always. */
  open?(): boolean
  begin(kind: OutwardDoorKind, opId: string): Promise<void>
  report(opId: string, outcome: 'sent' | 'not-sent' | 'unknown'): void
}

let sender: OutwardSender | null = null

/** The permit runtime only: null unregisters. */
export function setOutwardSender(s: OutwardSender | null): void {
  sender = s
}

/**
 * Before a send with a stable op id (only a mail's idempotency key, sends.ts execute): register
 * it and begin it, then reportOutwardSend once it ends. No-op while no permit guards this process.
 */
export async function beginOutwardSend(kind: OutwardDoorKind, opId: string): Promise<void> {
  const closed = closedDoorRefusal(kind, opId, false)
  if (closed) throw closed
  const viaLeader = DOOR_REACH[kind] === 'account' ? replicaSender() : null
  if (viaLeader) { await viaLeader.begin(kind, opId); return }
  if (!checker) return
  if (!sender) { assertOutwardDoor(kind, opId); return }
  await sender.begin(kind, opId)
}

/** After a send begun with beginOutwardSend. No-op while no permit guards this process. */
export function reportOutwardSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown'): void {
  const viaLeader = replicaSender()
  if (viaLeader) { viaLeader.report(opId, outcome); return }
  if (checker) sender?.report(opId, outcome)
}

/** Whether a send begun here is counted by this server's own write permission (its checker and sender). */
export function permitCountsSends(): boolean {
  return checker !== null && sender !== null
}

/** A held work's run: a promise when it is async (a replay), so the backoff can wait for it. */
type DoorsOpenedFn = () => void | PromiseLike<unknown>

const onceListeners = new Map<string, DoorsOpenedFn>()

/**
 * Run `fn` once, the next time the doors open (this machine got the permission): work a refusal
 * held back (a trigger push, the held pushes, a routine's timer) goes then. In memory: work a
 * restart must not lose is held on disk instead (src/core/deferred-door-work.ts). One
 * subscription per `key`: a second call with the same key replaces the first, so a refusal
 * repeated every minute subscribes once. Never called while no permit guards.
 */
export function onceOutwardDoorsOpened(key: string, fn: DoorsOpenedFn): void {
  onceListeners.set(key, fn)
  armReplicaRetry(key, fn)
}

/** How long held work on a host replica waits before it is tried again on its own, doubling to a cap (review round 3, N5). */
export const REPLICA_RETRY_FIRST_MS = 15_000
export const REPLICA_RETRY_MAX_MS = 5 * 60_000
const replicaRetryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const replicaRetryAttempts = new Map<string, number>()

/**
 * A host replica's doors open when its leader's presence flips to answering, but a refusal can come while presence
 * already says answering (the stream's "no answer" is 4 s, the quiet window 30 s; a leader holding no permit refuses
 * every send): the work parked here would wait for a flip that never comes. So the held work is run again on its own
 * after a growing wait (15 s, 30 s ... capped at 5 min). It re-holds itself when refused again, which arms the next,
 * longer wait; passing, it leaves nothing armed. A real opening runs it at once and starts the waits over. The
 * leader's own permit runs no timer (its runtime notifies).
 */
function armReplicaRetry(key: string, fn: DoorsOpenedFn): void {
  if (!replicaSendPathInstalled()) return
  const old = replicaRetryTimers.get(key)
  if (old) clearTimeout(old)
  const attempt = replicaRetryAttempts.get(key) ?? 0
  const wait = Math.min(REPLICA_RETRY_FIRST_MS * 2 ** attempt, REPLICA_RETRY_MAX_MS)
  const timer = setTimeout(() => {
    replicaRetryTimers.delete(key)
    if (onceListeners.get(key) !== fn) return
    onceListeners.delete(key)
    replicaRetryAttempts.set(key, attempt + 1)
    let ran: void | PromiseLike<unknown> = undefined
    try { ran = fn() } catch { /* the held work's own failure never stops the clock */ }
    // Not held again: it passed, so the next hold of this key starts over. Async work holds again
    // only once it has run (a replay reads its file first): asked at once, every wait was the first.
    const passed = () => { if (!onceListeners.has(key)) replicaRetryAttempts.delete(key) }
    if (ran && typeof ran.then === 'function') ran.then(passed, passed)
    else passed()
  }, wait)
  timer.unref?.()
  replicaRetryTimers.set(key, timer)
}

function clearReplicaRetries(): void {
  for (const t of replicaRetryTimers.values()) clearTimeout(t)
  replicaRetryTimers.clear()
  replicaRetryAttempts.clear()
}

const heldSaid = new Set<string>()

/**
 * Work a closed door held back, the one pattern of every holder (board reminders, held pushes,
 * filter moves, plugin jobs, creates): `say` (its one log line) once per period of closed doors
 * for `key`, and `fn` once the doors open (onceOutwardDoorsOpened, same key, so a refusal
 * repeated every minute subscribes once). The period ends when the doors open.
 */
export function holdUntilDoorsOpen(key: string, fn: DoorsOpenedFn, say?: () => void): void {
  if (say && !heldSaid.has(key)) {
    heldSaid.add(key)
    say()
  }
  onceOutwardDoorsOpened(key, () => {
    heldSaid.delete(key)
    return fn()
  })
}

/**
 * Tests only: forget every subscription, as a restart does (what a closed door held in memory is
 * gone; what it held on disk, deferred-door-work.ts, is not).
 */
export function _forgetDoorsOpenedListenersForTesting(): void {
  onceListeners.clear()
  clearReplicaRetries()
  heldSaid.clear()
}

/**
 * Where work a closed door held is kept on disk, relative to the home (src/core/deferred-door-work.ts).
 * Here, so the permit runtime can tell at boot whether there is any without loading that module.
 */
export const DEFERRED_DOOR_WORK_FILE = 'cache/leader-deferred-work.json'

const everyListeners = new Set<() => void>()

/**
 * Run `fn` each time the doors open (every lead, and a lease that ran out and stood again): for
 * work a closed door refused that nothing else brings back before its sweep, and that cannot
 * tell which of its rounds was refused (the leader's copies to its followers,
 * replication/replica-targets.ts). Work that knows it was held subscribes once instead
 * (onceOutwardDoorsOpened). Returns the unsubscribe.
 */
export function onOutwardDoorsOpened(fn: () => void): () => void {
  everyListeners.add(fn)
  return () => { everyListeners.delete(fn) }
}

/** The permit runtime only. */
export function notifyOutwardDoorsOpened(): void {
  const once = [...onceListeners.values()]
  onceListeners.clear()
  clearReplicaRetries()
  for (const fn of [...once, ...everyListeners]) {
    try { fn() } catch { /* one listener never stops the others */ }
  }
}

/**
 * What a route answers (503) for a refused door: the person asked for something this server may
 * not do now, which is neither their mistake nor a crash.
 */
export const NOT_LEADER_MESSAGE = 'This Walnut server does not hold the write permission right now (another server leads,'
  + ' or this one is still starting), so it did not act. Try again in a moment.'

/**
 * The sentence a route answers for a refused door: a closed account door (closeAccountDoors) says
 * that this Walnut is a copy, any other the permit's NOT_LEADER_MESSAGE.
 */
export function doorRefusalMessage(err: unknown): string {
  return isIsolationRefusal(err) ? (err as Error).message : NOT_LEADER_MESSAGE
}

/** A refusal of a closed account door (closeAccountDoors), not of the permit. */
export function isIsolationRefusal(err: unknown): boolean {
  return isPermitRefusal(err) && (err as { isolated?: unknown }).isolated === true
}

/** A refusal a door can tell from its own errors. */
export function isPermitRefusal(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as { name?: unknown }).name === 'PermitNotHeld'
}

/** How a known op stands (permit runtime, beginSend): the begin was refused because of it. */
export type KnownOpState = 'sent' | 'not-sent' | 'unknown' | 'sending'

/**
 * A begin refused because its op is known already (field `opKnown`, its state in `opState`), or
 * null for any other error, a refusal for want of the permission included (a later server that may
 * send retries that one). A known op is never sent again under its id, whatever the permission:
 * 'sent' and 'not-sent' are its outcome; 'unknown' an earlier holder registered it and never said
 * how it ended; 'sending' this process began it and has not reported yet.
 */
export function knownOpState(err: unknown): KnownOpState | null {
  if (!isPermitRefusal(err)) return null
  const e = err as { opKnown?: unknown; opState?: unknown }
  if (e.opKnown !== true) return null
  return e.opState === 'sent' || e.opState === 'not-sent' || e.opState === 'sending' ? e.opState : 'unknown'
}

/**
 * A begin refused as 'unknown' whose op an earlier process of this same machine registered (doors.ts knownOpState):
 * that process stopped or died with it begun. Its work, if it went out, went out from this machine's own data, which
 * a sender that dedups by its own key there (a trigger fire's message id in the session queue) can tell.
 */
export function knownOpOfEarlierRun(err: unknown): boolean {
  return knownOpState(err) === 'unknown' && (err as { opEarlierRun?: unknown }).opEarlierRun === true
}

/**
 * The machine that registered an op a begin was refused as 'unknown' for, when the witnesses' record names it;
 * `self`: this very machine (an earlier process of it, before another machine led this data: a switch back).
 */
export function knownOpBy(err: unknown): { by: string; self?: true } | undefined {
  if (knownOpState(err) !== 'unknown') return undefined
  const e = err as { opBy?: unknown; opBySelf?: unknown }
  return typeof e.opBy === 'string' && e.opBy ? { by: e.opBy, ...(e.opBySelf === true ? { self: true as const } : {}) } : undefined
}
