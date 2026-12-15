/**
 * Which background jobs a server starts, by role, placement and capability
 * (docs/plan/walnut-replica-servers-impl.md, section 2; stage 5 of
 * docs/plan/walnut-companion-unified-replica.md).
 *
 * One row per job `startServer` (and the modules that gate themselves) can
 * start, with two columns: `leader` (the Mac) and `replica` (every replica: the
 * server on a host the user picked, `walnut web --replica`, and the companion).
 * Nearly everything is off in the replica column: a replica must never touch the
 * Mac's daemon, the user's data or another Walnut's files. What only the
 * companion does is not a column but a capability: the manifest of each one
 * (src/core/capabilities/) names the rows it turns on for a replica that has it.
 * A companion that sets nothing has the four marked companionDefault, so every row
 * still equals the `CLOUD_MODE` truth it had (tests/core/boot-policy.test.ts recomputes it per row).
 *
 * `companionUntil` marks a job the companion still runs on its own pipeline with
 * no capability for it yet: the named stage of the companion plan moves it onto
 * the replica core, makes it a capability row or turns it off.
 *
 * A gate reads `bootPolicy(job)` instead of a raw `CLOUD_MODE`; conditions that
 * are not about the role (ephemeral, env opt-outs, cloud.exec.enabled) stay at the gate.
 *
 * A third column, `trial`, is a trial start (docs/reference/leader-switch.md "The trial column"):
 * a server started once on a home only to show that the home reads back. Two things start one:
 * the leader switch, on the new leader's promoted home, and the restore drill, on a backup it
 * restored (docs/reference/backups.md, "Restore drill"; src/core/trial-start/). It runs only what that needs (HTTP, the databases and their migrations,
 * the guards on them); every route that acts outward, timer, watcher, session pass, plugin, git job and anything that
 * reaches outside the home is off. The trial is a leader start, so a row is on in a trial only
 * when it is on in the leader column too. server.ts sets the mode once, right after the write
 * permission's boot step decided it is a switch's trial (or the drill's ticket was taken,
 * src/core/trial-start/ticket.ts), before any gate reads the table.
 */

import { placement, type Placement } from './server-role.js'
import { capabilitiesAt, capabilityOfJob, type Capability } from './capabilities.js'
import { closeDaemonDialsForTrial } from '../providers/daemon-dial-gate.js'

/** How this process booted: a normal server, or a trial start (the trial column). */
export type BootMode = 'normal' | 'trial'

/** What started a trial: the leader switch, or the restore drill. */
export type TrialPurpose = 'leader-switch' | 'restore-drill'

let mode: BootMode = 'normal'
let purpose: TrialPurpose | null = null

/**
 * Set once per boot by server.ts, before the first gate reads the table. A trial names its purpose.
 * A trial start also speaks to no host: every daemon or host dial of this process refuses from here
 * on (providers/daemon-dial-gate.ts), the one place both trial purposes pass. Back to normal does not
 * open them (the trial's own stop sets it): only the next startServer does (resetDaemonDialsForBoot).
 */
export function setBootMode(next: 'normal'): void
export function setBootMode(next: 'trial', why: TrialPurpose): void
export function setBootMode(next: BootMode, why?: TrialPurpose): void {
  mode = next
  purpose = next === 'trial' ? why ?? null : null
  if (next === 'trial') closeDaemonDialsForTrial(purpose ?? 'trial')
}

export function bootMode(): BootMode {
  return mode
}

/** What started this trial; null outside a trial. */
export function trialPurpose(): TrialPurpose | null {
  return purpose
}

/** The stage of docs/plan/walnut-companion-unified-replica.md that decides a `companionUntil` row. */
export type CompanionStage = '2c' | '5b'

export interface BootRow {
  job: string
  /** The Mac. */
  leader: boolean
  /** Every replica, the host replica and the companion alike. */
  replica: boolean
  /** A trial start (the header): on only where the trial needs it to read the home back. */
  trial: boolean
  /** On the companion also, until this stage (see the header). Never on a capability's row. */
  companionUntil?: CompanionStage
  /** Why a replica that lacks the capability turning it on (if any) does not run it (one line). */
  why: string
}

const OFF_HOST_DATA = 'the Mac owns this; a host replica only reads copies'
const OFF_HOST_DAEMON = 'a host replica never runs or reaches a session side of its own'
const OWN_ROWS_ON_HOST = 'the leader\'s boot pass over every row; a host that runs its sessions recovers its own rows from its session side (session-channel/host-resend.ts)'

export const BOOT_POLICY = [
  { job: 'foreign-db-guard', leader: true, replica: false, trial: true, why: 'copies have one writer, the apply connection; the instance lock still holds' },
  { job: 'cloud-exec', leader: false, replica: false, trial: false, why: 'cloud.exec is a companion setting' },
  { job: 'local-daemon', leader: true, replica: false, trial: false, why: OFF_HOST_DAEMON },
  { job: 'cloud-box-probe', leader: true, replica: false, trial: false, why: 'the Mac probes its cloud box' },
  { job: 'local-claude-probe', leader: true, replica: false, trial: false, why: 'sessions on the host start through the Mac until WP12' },
  { job: 'trust-proxy', leader: false, replica: true, trial: false, why: 'the tunnel in front is a loopback reverse proxy, as on the companion' },
  { job: 'companion-ingest-routes', leader: false, replica: false, trial: false, why: '/git/data and /bridge/* live only on the leader door' },
  { job: 'backup-routes', leader: true, replica: false, trial: false, why: OFF_HOST_DATA },
  { job: 'plugin-apps', leader: true, replica: false, trial: true, why: 'only the plugins its leader placed there load on a host replica (capability plugin-backends, src/replica/plugin-backends.ts); their apps stay the leader\'s' },
  // The host network (docs/reference/host-network.md): the companion keeps the machine
  // list and checks every join; the Mac reads the list and dials the machines.
  { job: 'host-network-door', leader: false, replica: false, trial: false, why: 'invites are made and checked on the public door' },
  { job: 'host-network', leader: true, replica: false, trial: false, why: 'the Mac dials the machines; a replica reaches none of its own' },
  { job: 'plugin-jobs', leader: true, replica: false, trial: false, why: 'only the Mac says which plugin jobs run on which machine' },
  { job: 'v1-forward', leader: false, replica: false, trial: false, companionUntil: '5b', why: 'the host replica front (WP2) forwards instead' },
  { job: 'backup-leader', leader: false, replica: false, trial: false, why: 'only the companion may stand in' },
  { job: 'leader-heartbeat', leader: true, replica: false, trial: false, why: 'the leader heartbeat is the Mac' },
  { job: 'replica-pushes', leader: true, replica: false, trial: false, why: 'only the leader pushes copies' },
  { job: 'self-api-credential', leader: false, replica: true, trial: false, why: 'no loopback trust on a host replica, own calls carry a credential' },
  { job: 'setup-token-banner', leader: false, replica: false, trial: false, why: 'devices come from the device copy, nothing is claimed here' },
  { job: 'terminal-sweep', leader: true, replica: false, trial: false, why: 'the terminal stays with the Mac' },
  { job: 'letter-push', leader: true, replica: false, trial: false, why: 'no relay credential is copied' },
  { job: 'work-card', leader: true, replica: false, trial: false, why: 'the lock-screen card is read from the tasks and pushed with the APNs key, both on the Mac' },
  { job: 'approvals', leader: true, replica: false, trial: false, why: 'approvals live on the leader; a replica forwards every approvals route to it' },
  { job: 'audio', leader: true, replica: false, trial: false, why: 'no capture or transcriber on a host' },
  { job: 'git-pull', leader: true, replica: false, trial: false, why: 'a replica reads copies; git sync is the Mac\'s backup and writes no replica\'s data dir (4d)' },
  { job: 'git-auto-commit', leader: true, replica: false, trial: false, why: 'copies are not committed; what a box writes for the Mac goes through its journal (4d)' },
  { job: 'git-maintenance', leader: true, replica: false, trial: false, why: 'the bare hub the Mac backs up to lives behind /git/data, on the bridge door' },
  { job: 'git-compaction', leader: true, replica: false, trial: false, why: 'the Mac is the sole compactor' },
  // A host that runs and judges its sessions recovers its own rows from its session side, which starts
  // only when the switch says so (session-channel/host-resend.ts: restart recovery, and the stale
  // repair that offers it each restart's death); tests/core/session-channel/host-restart-recovery.test.ts.
  { job: 'session-auto-recover', leader: true, replica: false, trial: false, why: OWN_ROWS_ON_HOST },
  { job: 'session-reconcile', leader: true, replica: false, trial: false, why: OWN_ROWS_ON_HOST },
  { job: 'completed-task-session-migration', leader: true, replica: false, trial: true, companionUntil: '2c', why: 'the session copy is written by the apply connection only' },
  { job: 'one-session-per-task', leader: true, replica: false, trial: false, why: 'the session copy is written by the apply connection only' },
  { job: 'credential-mask-regeneration', leader: true, replica: false, trial: false, why: 'masked text and its kept originals are the leader\'s; a replica stores what it is sent' },
  { job: 'stream-file-cleanup', leader: true, replica: false, trial: false, why: 'a host replica keeps no session streams' },
  { job: 'session-integrity-check', leader: true, replica: false, trial: false, why: OFF_HOST_DATA },
  // Stage 4d: the companion reads its copy of the Mac's notes too, so it watches and indexes no vault of its own.
  { job: 'notes-watcher', leader: true, replica: false, trial: false, why: 'notes live in the copy (WP6; the companion\'s since 4d)' },
  { job: 'notes-semantic', leader: true, replica: false, trial: false, why: 'the search copy is used instead' },
  { job: 'search-wiring', leader: true, replica: false, trial: false, why: 'the search copy is used instead' },
  { job: 'thread-ai', leader: true, replica: false, trial: false, why: 'side threads are named on the Mac' },
  { job: 'revoke-queue', leader: true, replica: false, trial: false, why: 'a revoke reaches the host replica as a device round' },
  { job: 'send-path-canary', leader: true, replica: false, trial: false, why: OFF_HOST_DAEMON },
  { job: 'primary-store-jobs', leader: true, replica: false, trial: false, why: 'projections, backups, auto-continue are the Mac' },
  { job: 'companion-queues', leader: false, replica: false, trial: false, companionUntil: '5b', why: 'writes away go to the host journal (WP10)' },
  // The companion on the same path (WP13): its forward rides a stream through the Mac's own daemon.
  { job: 'companion-stream-door', leader: true, replica: false, trial: false, why: 'only the leader takes the companion\'s forward streams' },
  { job: 'companion-stream-forward', leader: false, replica: false, trial: false, companionUntil: '5b', why: 'the host replica front (WP2) forwards on its own link' },
  // Hub forwards (hub-forward-v1): a joined machine's connection to one of the primary's own loopback ports.
  { job: 'hub-port-door', leader: true, replica: false, trial: false, why: 'only the primary connects its own loopback ports for its machines' },
  { job: 'hook-task-domains', leader: true, replica: false, trial: false, why: 'task and cron hook actions fire on the Mac' },
  { job: 'session-request-sweep', leader: true, replica: false, trial: false, why: OFF_HOST_DATA },
  { job: 'lane-orphan-passes', leader: true, replica: false, trial: false, why: OFF_HOST_DATA },
  { job: 'lane-ask-sync', leader: true, replica: false, trial: false, why: OFF_HOST_DATA },
  { job: 'pin-retirement', leader: true, replica: false, trial: false, why: OFF_HOST_DATA },
  { job: 'usage-collect', leader: true, replica: false, trial: false, why: 'the leader reads every host\'s usage through its Walnut server for Usage & Costs' },
  { job: 'budget-letters', leader: true, replica: false, trial: false, why: 'the leader tells the user about budget pauses; the hosts keep each pause until it does' },
  { job: 'session-health-monitor', leader: true, replica: false, trial: false, why: OFF_HOST_DAEMON },
  // Stage 4d: off on the companion too. Its project skill writes went to the box's disk, a
  // copy of the Mac's skills that git sync no longer brings round.
  { job: 'overview-maintainer', leader: true, replica: false, trial: false, why: 'project skills are written on the Mac; a replica holds a copy' },
  // Off on the companion too (2026-11-14): it summarised into the box's copy of the project row,
  // a model call the Mac's own summary replaces (the Mac counts the task once it holds it).
  { job: 'project-summary', leader: true, replica: false, trial: false, why: 'project summaries are written on the Mac; a replica holds a copy' },
  { job: 'host-learning', leader: true, replica: false, trial: false, why: 'host profiles have one writer, the Mac' },
  // On the companion the counter, like the engine below, takes only the box's own git sync and
  // backup jobs (cron/jobs.ts cloudModeSkipsJob), leading or not: the Mac's routines never run there.
  { job: 'routine-wake', leader: true, replica: false, trial: false, why: 'routines never run on a host replica' },
  // replicaCloud false: startWorkspaceWatch returned at once on the companion (its own env read at 8b0fb0e08).
  { job: 'workspace-watch', leader: true, replica: false, trial: false, why: OFF_HOST_DATA },
  { job: 'host-wiring', leader: true, replica: false, trial: false, why: 'no ssh and no host links of its own' },
  { job: 'expose-runtime', leader: true, replica: false, trial: false, why: 'the host tunnel follows the Mac settings through the Walnut server there (WP2)' },
  { job: 'update-check', leader: true, replica: false, trial: false, companionUntil: '5b', why: 'the Mac installs the host replica' },
  { job: 'plugins', leader: true, replica: false, trial: false, companionUntil: '5b', why: 'plugin credentials are never copied' },
  { job: 'companion-plugin-cards', leader: false, replica: false, trial: false, companionUntil: '5b', why: 'only the plugins its leader placed there load on a host replica (capability plugin-backends, src/replica/plugin-backends.ts); their cards stay the leader\'s' },
  { job: 'plugin-sync-polling', leader: true, replica: false, trial: false, why: 'only the plugins its leader placed there load on a host replica (capability plugin-backends, src/replica/plugin-backends.ts); capability plugin-backends polls those there, the leader holds them' },
  // The companion's engine runs its own git sync and backup jobs only (cloudModeSkipsJob), leading or not.
  { job: 'cron', leader: true, replica: false, trial: false, why: 'routines never run on a host replica' },
  { job: 'triage-bootstrap', leader: true, replica: false, trial: false, why: 'the Mac owns cron-jobs.json' },
  { job: 'board-store-watch', leader: true, replica: false, trial: false, why: 'boards are copies on a host replica (WP4)' },
  { job: 'board-kanban-watch', leader: true, replica: false, trial: false, why: 'board facts are written on the Mac' },
  { job: 'board-reminders', leader: true, replica: false, trial: false, why: 'the reminders clock runs on the Mac' },
  { job: 'wait-until', leader: true, replica: false, trial: false, why: 'the wait_until clock runs on the Mac' },
  { job: 'health-monitor', leader: true, replica: false, trial: false, why: 'the health monitor watches the Mac\'s server and files its fix tasks there' },
  { job: 'user-status', leader: true, replica: false, trial: false, why: 'task statuses are written on the Mac' },
  { job: 'host-exec-grants', leader: true, replica: false, trial: false, why: 'grants for commands on other hosts are kept on the Mac' },
  { job: 'fleet-secrets', leader: true, replica: false, trial: false, why: 'the Mac holds the secrets and sends each host its copies' },
  { job: 'private-task-gate', leader: true, replica: false, trial: false, why: 'the Mac pushes tasks to outside services, so it judges them first' },
  { job: 'title-reconciler', leader: true, replica: false, trial: false, why: 'titles are written on the Mac' },
  { job: 'link-tags', leader: true, replica: false, trial: false, why: 'link tags are written on the Mac' },
  { job: 'pr-watch', leader: true, replica: false, trial: false, why: 'pull request status is written on the Mac, which holds the GitHub sign-in' },
  { job: 'change-watch', leader: true, replica: false, trial: false, why: 'change status is written on the Mac, which holds the sign-ins its providers read with' },
  { job: 'notes-indexer', leader: true, replica: false, trial: false, why: 'notes live in the copy (WP6; the companion searches its copy since 4d)' },
  { job: 'stt-auto-setup', leader: true, replica: false, trial: false, why: 'voice is answered by the Mac or the companion' },
  // Added with the trial column (2026-11-22): gates that were `role() === 'leader'` (the org's
  // three), `!isFollower()` (the standby copy) or `!isEphemeral` alone (the disk watermark),
  // which the trial had to skip by flipping isEphemeral.
  { job: 'org-duties', leader: true, replica: false, trial: false, why: 'the org nodes\' duties run where the org lives, on the Mac' },
  { job: 'org-autostart', leader: true, replica: false, trial: false, why: 'Main and the VPs start their sessions on the Mac' },
  { job: 'start-queue', leader: true, replica: false, trial: false, why: 'starts queued for a host slot are begun by the Mac' },
  { job: 'standby-copy', leader: true, replica: false, trial: false, why: 'the standby copy is of the leader\'s data folder; a replica has none of its own' },
  // `!isEphemeral` alone before: every non-ephemeral box watches its own disk, a replica's too.
  { job: 'disk-watermark', leader: true, replica: true, trial: false, why: 'every box watches its own disk (on in the replica column)' },
  // Round 1 of the trial column's review: three more starts a trial must not run.
  // `role() === 'leader'` before (the routes beside it stay so):
  { job: 'browser-sign-in-sweep', leader: true, replica: false, trial: false, why: 'browser sign-ins are kept on the Mac; a host replica forwards them there' },
  // `!isFollower()` before:
  { job: 'focus-spaces', leader: true, replica: false, trial: false, why: 'the focus file and its quiet hold are the Mac\'s' },
  // Started on every server before (its experiment decides inside):
  { job: 'topics-runtime', leader: true, replica: true, trial: false, why: 'started on every box, its experiment decides (on in the replica column)' },
  // Walnut Connect (docs/reference/walnut-connect.md): the user's phones reach the leader's own
  // machine; a trial opens no door a phone could use.
  { job: 'connect-door', leader: true, replica: false, trial: false, why: 'a phone on Walnut Connect reaches the leader on its own machine' },
  // A box that keeps led asks (capability lead-approvals) rings the phones for them (approvals/notify.ts).
  { job: 'led-ask-ring', leader: false, replica: false, trial: false, why: 'only a box that keeps the asks of a host it leads rings for them; the leader rings for its own (approvals)' },
] as const satisfies readonly BootRow[]

export type BootJob = (typeof BOOT_POLICY)[number]['job']

const byJob = new Map<string, BootRow>(BOOT_POLICY.map((r) => [r.job, r]))

function column(row: BootRow, where: Placement, caps: ReadonlySet<Capability>, m: BootMode): boolean {
  if (m === 'trial' && !row.trial) return false
  if (where === 'mac') return row.leader
  if (row.replica) return true
  const cap = capabilityOfJob(row.job)
  if (cap !== undefined && caps.has(cap)) return true
  return where === 'cloud' && row.companionUntil !== undefined
}

/**
 * Whether this server starts `job`. Throws on an unknown job: a typo must not read as off.
 * `where`, `caps` and `m` default to this server's (a test reads another placement or mode with its defaults).
 */
export function bootPolicy(job: BootJob, where: Placement = placement(), caps: ReadonlySet<Capability> = capabilitiesAt(where), m: BootMode = mode): boolean {
  const row = byJob.get(job)
  if (!row) throw new Error(`boot policy: no row for job "${job}"`)
  return column(row, where, caps, m)
}

/** Every row's decision for this server, for the `boot policy` log line. */
export function bootPolicyDecisions(where: Placement = placement(), caps: ReadonlySet<Capability> = capabilitiesAt(where), m: BootMode = mode): { on: string[]; off: string[] } {
  const on: string[] = []
  const off: string[] = []
  for (const row of BOOT_POLICY) (column(row, where, caps, m) ? on : off).push(row.job)
  return { on, off }
}

/** The jobs a capability turns on (its rows), in table order. */
export function jobsOfCapability(cap: Capability): BootJob[] {
  return BOOT_POLICY.filter((r: BootRow) => capabilityOfJob(r.job) === cap).map((r) => r.job)
}
