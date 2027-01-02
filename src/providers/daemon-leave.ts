/**
 * What a Walnut that leaves a daemon turns off there: the per-home duties a daemon carries out by
 * itself, on a clock or by dialling out, each turned off with its own configure command and the
 * empty setting the leader would push (2026-11-29: a service set move emptied this Walnut's
 * triggers, plugin jobs and follower on the shared daemon it left, but not its bridge, and that
 * daemon and the set's took the companion's bridge from each other every ~1.5 s, 68,000 times in
 * a day). One list, every leaver:
 *
 *   - a service set move, before its flip (service-set-move-checks.ts dropWalnutScope and
 *     stopFollowerThere): every duty here; the move's hold also makes a push of any of them wait
 *     (service-set-hold.ts), so a re-push cannot turn one back on there before the flip;
 *   - the leader switch's old machine (core/leader/switch/host-follow.ts dropOwnDaemonDuties):
 *     SWITCH_DROPS.
 *
 * Every other per-home state a daemon keeps says why it may stay (daemon-twin-state.ts `leave`, and
 * HOME_FILE_SITES below for each module that keys a file by a home); a new one that says nothing
 * fails tests/providers/daemon-leave-ratchet.test.ts. Turning a duty off is undone by the leader's
 * own next push (a put-back's redial pushes them all), so nothing here deletes data a put-back needs.
 *
 * Every send here is an empty setting: it arms nothing, so it passes no outward door
 * (core/leader/switch/doors.ts guards the callers that may arm).
 *
 * Once a move is done, another alias's link to the daemon it left (one machine under two names) sends
 * each duty there only in its off setting (service-set-leader.ts movedAwayFrom, DaemonConnection.send).
 *
 * A move completed before this fix left its bridge on at the daemon it left; that bridge is stopped
 * by rotating the host alias's bridge token (host_bridge_token_rotate), not from here.
 */

export type LeavingDutyId = 'triggers' | 'jobs' | 'follower' | 'bridge'

export interface LeavingDuty {
  /** The command that sets it (the leader's own push). */
  cmd: string
  /** What the daemon does by itself while it is on. */
  acts: string
  /** The command's params that turn it off for `home`. */
  off(home: string, walnutId: string): Record<string, unknown>
  /**
   * Where a daemon keeps it between restarts, and how the kept text reads while it is on: what a Walnut's own
   * server looks at in the daemon it left (old-programs-core.ts). `base`: the daemon's dir; its `state` dir (a
   * service's own, else the daemon's dir); or `tmp`, a service's state dir, else the account's ~/.open-walnut/tmp.
   */
  kept: { base: 'dir' | 'state' | 'tmp'; file(key: string): string; on(kept: Record<string, unknown>): boolean }
  /** What is still on, as a person reads it after "still has". */
  still: string
}

const some = (v: unknown): boolean => Array.isArray(v) && v.length > 0

export const LEAVING_DUTIES: Readonly<Record<LeavingDutyId, LeavingDuty>> = {
  triggers: { cmd: 'triggers.configure', acts: 'checks each trigger on its clock and fires into sessions', off: (home) => ({ home, config: { version: 1, triggers: [] } }),
    kept: { base: 'state', file: (key) => `walnuts/${key}/triggers.json`, on: (k) => some(k.triggers) }, still: 'this Walnut\'s triggers' },
  jobs: { cmd: 'jobs.configure', acts: 'runs plugin jobs on their schedules', off: (home, walnutId) => ({ home, spec: { v: 1, home, walnutId, jobs: [] } }),
    kept: { base: 'tmp', file: (key) => `plugin-jobs/jobs-${key}.json`, on: (k) => some(k.jobs) }, still: 'this Walnut\'s plugin jobs' },
  // `everyHome`: with it, the followers of this Walnut kept under another of its homes go too (a leader switch's
  // old machine keeps one under the new leader's home, host-server-other-home-v1); an older daemon removes this home's.
  follower: { cmd: 'server.configure', acts: 'keeps a Walnut server running there, which starts work by itself', off: (home) => ({ home, spec: null, everyHome: true }),
    kept: { base: 'tmp', file: (key) => `host-server/server-${key}.json`, on: (k) => !!k.spec && typeof k.spec === 'object' }, still: 'a second Walnut server of this Walnut' },
  bridge: { cmd: 'bridge.configure', acts: 'dials the cloud companion and serves what it relays', off: (home) => ({ home, enabled: false }),
    kept: { base: 'dir', file: (key) => `walnuts/${key}/bridge.json`, on: (k) => k.enabled === true }, still: 'this Walnut\'s link to the cloud companion' },
}

/** The commands that set a leaving duty (the move's hold makes each wait). */
export const LEAVING_COMMANDS: ReadonlySet<string> = new Set(Object.values(LEAVING_DUTIES).map((d) => d.cmd))

/**
 * What the leader switch's old machine turns off on its own daemon. Not the follower: the switch sets
 * this Walnut's host service up there on purpose (configureOldMachineHostService). Not the plugin
 * jobs: that daemon is one of the new leader's hosts once the hosts follow it, and the new leader
 * pushes it the jobs it runs there (the declared move makes the old home the new leader's,
 * core/leader/switch/moved-home.ts).
 */
export const SWITCH_DROPS: readonly LeavingDutyId[] = ['triggers', 'bridge']

/** The daemon a leaver reaches (a link, a DaemonConnection). */
export interface LeftDaemon {
  send(cmd: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown>
}

/** Turn one duty off for `home` on `to` (the daemon's reply; a send that threw answers `{ok: false, error}`). */
export async function sendOff(to: LeftDaemon, id: LeavingDutyId, home: string, o: { walnutId?: string; timeoutMs?: number } = {}): Promise<Record<string, unknown>> {
  const duty = LEAVING_DUTIES[id]
  return to.send(duty.cmd, duty.off(home, o.walnutId ?? ''), o.timeoutMs ?? 20_000)
    .then((reply) => (reply && typeof reply === 'object' ? reply : {}) as Record<string, unknown>)
    .catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }))
}

/**
 * The off setting of the leaving duty `cmd` sets, for the home (and Walnut) a push of it names: what a
 * link to a daemon this Walnut left sends in its place (DaemonConnection.send). Null for any other
 * command, and for a push that names no home (an older daemon's single scope: an off setting there
 * would reach another Walnut's too).
 */
export function offParamsFor(cmd: string, params: Record<string, unknown>): Record<string, unknown> | null {
  const duty = Object.values(LEAVING_DUTIES).find((d) => d.cmd === cmd)
  if (!duty || typeof params.home !== 'string' || !params.home) return null
  const walnutId = (params.spec as { walnutId?: unknown } | null | undefined)?.walnutId
  return { ...duty.off(params.home, typeof walnutId === 'string' ? walnutId : ''), ...(typeof params.traceId === 'string' ? { traceId: params.traceId } : {}) }
}

/** A daemon that does not know the command has nothing of it to turn off. */
export function unknownCommand(reply: Record<string, unknown>): boolean {
  return reply.ok !== true && /unknown command/i.test(String(reply.error ?? ''))
}

/**
 * Every daemon module that keys a file or a directory by a Walnut's home, with how many such sites
 * it has and what that state is: a leaving duty (turned off above), or why it may stay after this
 * Walnut left. tests/providers/daemon-leave-ratchet.test.ts counts the sites in the source
 * (`walnutScope.dirFor/scopeDirs/keyOf(`, `deps.keyOf(`, a `'walnuts'` dir), so a new per-home file
 * fails there until it is listed here.
 */
export const HOME_FILE_SITES: Readonly<Record<string, { sites: number; state: LeavingDutyId | { stays: string } }>> = {
  'daemon-cloud-bridge.ts': { sites: 4, state: 'bridge' },
  'daemon-trigger-set.ts': { sites: 2, state: 'triggers' },
  'daemon-trigger-store.ts': { sites: 3, state: { stays: 'the triggers\' set and memory (seen items, cursor): read only by armed triggers, and the move empties the set; a put-back re-arms them with this memory' } },
  'plugin-jobs-core.ts': { sites: 3, state: 'jobs' },
  // A follower may also sit under another home of the same Walnut (host-server-other-home-v1): the follower duty's `everyHome` removes those too.
  'host-server-core.ts': { sites: 2, state: 'follower' },
  'daemon-hooks.ts': { sites: 4, state: { stays: 'hooks.json: run only inside this Walnut\'s sessions there, which the move stops' } },
  'daemon-standalone.ts': { sites: 5, state: { stays: 'the notes\' attachments copy, the leader record\'s key, the key a look for old programs reads by, the hooks fold of a declared home move, the service sets\' base dir: data read when asked, never on a clock' } },
  'daemon-transcripts.ts': { sites: 1, state: { stays: 'turn-snapshots.json: applied only at the turn ends of this Walnut\'s sessions there, which the move stops' } },
  'daemon-host-services.ts': { sites: 1, state: { stays: 'the workspace allow list: read only when a command of this Walnut asks for a workspace' } },
  'workspace-core.ts': { sites: 1, state: { stays: 'the same workspace allow list (its own per-home dir)' } },
  'leader-core.ts': { sites: 1, state: { stays: 'the leader record: it answers only what is asked (the companion asks over this Walnut\'s bridge, which is off); kept so a put-back continues its epoch' } },
  'host-replica-core.ts': { sites: 4, state: { stays: 'the host read copy (notes, memory, skills): read only by this Walnut\'s follower and sessions there, both off' } },
  'host-start-core.ts': { sites: 4, state: { stays: 'spawn templates, personas and pending starts: read only by a start of this Walnut, which the move holds and then sends to the set' } },
  'offline-host-core.ts': { sites: 1, state: { stays: 'the offline host\'s read copy: it answers only a call of this Walnut\'s sessions there (stopped) or a fire of its triggers (emptied)' } },
  'offline-journal-core.ts': { sites: 6, state: { stays: 'the offline journal: the move drains it to empty before the flip (an alias home\'s own file is folded into its Walnut\'s: foldHome)' } },
  'served-walnuts-core.ts': { sites: 2, state: { stays: '`daemon.serves.json`: when this Walnut was last seen there; it ages out by itself (7 days)' } },
}

/**
 * The other daemon commands that write per-home or per-session state, which are not a setting of
 * their own: the leader's item commands (daemon-connection.ts LEADER_ONLY_COMMANDS) and the others
 * that write state. Each writes into the state of a DAEMON_TWIN_STATE entry (whose `leave` covers it),
 * acts once when sent and keeps nothing that acts later, or says why what it keeps may stay. The
 * rule: any command that writes state the daemon acts on by itself, whatever its name, is listed
 * here or in DAEMON_TWIN_STATE.
 */
export const LEADER_ITEM_COMMANDS: Readonly<Record<string, { into: string } | { once: string } | { stays: string }>> = {
  'replica.put': { into: 'replica.sync' },
  'replica.drop': { into: 'replica.sync' },
  'attachments.put': { into: 'attachments.sync' },
  'attachments.drop': { into: 'attachments.sync' },
  'secrets.put': { into: 'secrets.sync' },
  'secrets.remove': { into: 'secrets.sync' },
  'leader.claim': { into: 'leader.configure' },
  'session.left': { into: 'host.slice' },
  'triggers.state.seed': { into: 'triggers.configure' },
  'triggers.claim': { once: 'claims one fire for the asking server' },
  'taskdir.remove': { once: 'removes one task directory' },
  'leader.stopping': { stays: 'marks that server run as stopping for at most 90 s, in memory only (leader-restart-hold.ts): it holds a call of its Walnut that needs the leader until the next run binds, and a restart of the host\'s Walnut server forgets it' },
  'taskdir.ensure': { once: 'makes one task directory, which does nothing by itself' },
  'cron.supervision': { stays: 'one session\'s cron supervision (it restarts that CLI on its crons): the move stops no session whose crons run (its look reads a session with crons armed as busy, and a stop of a cron owner is refused), so none it moves has supervision on there' },
}
