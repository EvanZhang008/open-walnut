/**
 * How many Claude Code processes this machine keeps alive, and when a quiet one exits
 * (2026-11-11, the Operations VP: the Mac's load reached 215 to 328 from memory, not CPU, with
 * about 50 live CLIs of 0.3 to 1.1 GB each; swap 16 of 17.4 GB, 64 MB free; "MEMORY TIGHT" about
 * 180 times a day). A session whose turn is over holds its whole process for nothing: the next
 * message resumes the same conversation from its transcript (`--resume`), and triggers and waits
 * wake it through Walnut as before. So, for sessions on THIS machine (the server's own host), and
 * since 2026-12-11 on every host it runs sessions on (below):
 *
 *  1. Idle exit: a session whose turn ended and that has been quiet for `local_idle_exit_minutes`
 *     (default 30; the maintainer's Mac sets 15) exits. Never one whose own work runs on after its
 *     turn (a background command or subagent, an agent team, an armed wakeup or /loop), one waiting
 *     on a permission prompt, Main or a VP, or one the user is in now (typed into its chat or had it
 *     open within that window). Those keep the plain idle timeout.
 *  2. Live limit: past `local_live_limit` live processes (default one per 2.4 GB of memory, 4 to
 *     64: 20 on a 48 GB Mac, 6 on 16 GB), the health monitor stops the longest-quiet sessions whose
 *     turn is over (quiet at least EVICT_MIN_QUIET_MS) until the count is back at the limit, Main
 *     and the VPs last; and an automatic start (hosts/placement.ts) finds the machine full only when
 *     its processes that must stay alive already fill the limit, so it waits in the start queue
 *     instead of adding a process that nothing could make room for. A person's own start and a
 *     message that resumes a session are never held; the limit trims the idle ones after.
 *
 * The stop itself is the idle reap's (session-health-monitor.ts reapIdleSession): through the
 * daemon that owns the process, never a signal from here.
 *
 * Every host (2026-12-11, the Walnut VP: clouddev had 93 live CLIs, 78 of them idle, 62 quiet
 * more than 2 hours, about 23 GB of CLIs and 19 GB of their MCP servers): the idle exit and the
 * live limit hold for a host's sessions too, the limit sized by that host's memory as its own
 * Walnut server reports it (hosts/host-loads.ts), 64 at most. Memory pressure shortens the exit
 * only on this machine (the pressure read is this machine's). A host session's quiet clock starts
 * when this server attached it, never earlier: its transcript lives on the host. A host whose own
 * Walnut server runs and judges its sessions (`judge: 'host'`) applies both rules to them itself, as
 * this machine's sessions, sized by its own memory (session-channel/host-resend.ts 'idle-exit'); the
 * leader leaves those sessions alone.
 *
 * Why these defaults for any install: a cold resume costs a few seconds once; an idle CLI costs
 * 0.3 to 1.1 GB for as long as it lives. 30 minutes keeps a session alive across a short break in
 * a conversation, and half the old 60. A process per 2.4 GB leaves room for the OS, the browser
 * and the server on a small machine and matches the 20 measured as safe on the 48 GB Mac.
 */
import os from 'node:os';
import type { SessionRecord, Task } from '../types.js';
import { IS_EPHEMERAL, WALNUT_HOME } from '../../constants.js';
import { semanticLaneDecision } from '../search/semantic-default.js';
import { execHostOf, rowOwnedHere, thisHostKey } from './session-row-owner.js';
import { isHostReplica } from '../server-role.js';

export const DEFAULT_IDLE_EXIT_MINUTES = 30;
/** A just-ended turn keeps its process this long before the live limit may stop it: the status
 *  question, the summary and a follow-up message usually come within it. */
export const EVICT_MIN_QUIET_MS = 5 * 60_000;
export const LIVE_GB_PER_SESSION = 2.4;
export const MIN_LIVE_LIMIT = 4;
export const MAX_LIVE_LIMIT = 64;
const GB = 1024 ** 3;

export interface LiveSessionConfig {
  local_idle_exit_minutes?: number;
  local_live_limit?: number;
  /** 0 = the user asked Walnut never to stop a quiet session: no live limit unless one is set. */
  idle_timeout_minutes?: number;
}

function setting(v: unknown): number | null {
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

let isolatedCache: boolean | undefined;
/** A server that is not the person's own (the test runner, an ephemeral child, a data home in a
 *  temp or task dir, a fake HOME), by the rule every such switch reads. Its sessions are test
 *  fakes, so the defaults (both sized by this machine) would make a test pass on a big machine and
 *  fail on a small one (2026-11-12: a 4-core 16 GB CI runner got a limit of 6 and refused the 7th
 *  session of tests/e2e/engine-split.test.ts). An explicit setting still applies there. */
export function isolatedServer(): boolean {
  if (isolatedCache === undefined) {
    isolatedCache = isolatedServerOf({ hostReplica: isHostReplica(), env: process.env, isEphemeral: IS_EPHEMERAL, walnutHome: WALNUT_HOME });
  }
  return isolatedCache;
}

/**
 * isolatedServer's rule. On a host's own Walnut server (server-role.ts isHostReplica) only the test
 * runner, an ephemeral child and a temp data home count: that server is a real install by how it
 * comes to be (its leader installs it in a data dir of its own under the host root and the host's
 * process manager starts it, with whatever HOME and task-dir variables that manager was started
 * with), and its idle exit and live limit are the only ones its sessions get (the leader leaves a
 * host-judged session's reaps to it, and `local_*` settings are the leader machine's, never copied:
 * replication/config-allowlist.ts). Read as isolated there, a host kept every CLI it started.
 */
export function isolatedServerOf(i: { hostReplica: boolean; env: NodeJS.ProcessEnv; isEphemeral: boolean; walnutHome: string; accountHome?: string }): boolean {
  const env = { ...i.env, WALNUT_SEARCH_V2_SEMANTIC: undefined, ...(i.hostReplica ? { HOME: undefined } : {}) };
  return !semanticLaneDecision({
    env, isEphemeral: i.isEphemeral, walnutHome: i.walnutHome,
    ...(i.hostReplica ? { taskDirRoots: [] } : {}), ...(i.accountHome ? { accountHome: i.accountHome } : {}),
  }).on;
}

/** Tests: read the server as isolated (true), as a real install (false), or by its rule again (undefined). */
export function _setIsolatedServerForTesting(v: boolean | undefined): void {
  isolatedCache = v;
}

/** The idle exit on this machine, in ms; null when off (setting 0; no setting on an isolated server). */
export function localIdleExitMs(cfg: LiveSessionConfig | undefined, isolated = isolatedServer()): number | null {
  const set = setting(cfg?.local_idle_exit_minutes);
  if (set === null && isolated) return null;
  const m = set ?? DEFAULT_IDLE_EXIT_MINUTES;
  return m === 0 ? null : m * 60_000;
}

/** The live process limit this machine's memory allows: never 0, never more than MAX_LIVE_LIMIT. */
export function memoryLiveLimit(memTotalBytes = os.totalmem()): number {
  const byMem = memTotalBytes > 0 ? Math.floor(memTotalBytes / GB / LIVE_GB_PER_SESSION) : MIN_LIVE_LIMIT;
  return Math.min(MAX_LIVE_LIMIT, Math.max(MIN_LIVE_LIMIT, byMem));
}

/** The live process limit on this machine; 0 = none (also with no setting on an isolated server). */
export function localLiveLimit(cfg: LiveSessionConfig | undefined, memTotalBytes = os.totalmem(), isolated = isolatedServer()): number {
  const set = setting(cfg?.local_live_limit);
  if (set !== null) return Math.floor(set);
  if (isolated) return 0;
  if (cfg?.idle_timeout_minutes === 0) return 0;
  return memoryLiveLimit(memTotalBytes);
}

/** The live limit of another host, by the memory its server reports (0: not known, no limit
 *  this tick). The setting 0 and idle_timeout_minutes 0 turn it off as they do here; a number in
 *  local_live_limit is this machine's alone (on an isolated server, a set one turns host limits on). */
export function hostLiveLimit(cfg: LiveSessionConfig | undefined, memTotalBytes: number | null | undefined, isolated = isolatedServer()): number {
  if (setting(cfg?.local_live_limit) === 0) return 0;
  if (isolated && setting(cfg?.local_live_limit) === null) return 0;
  if (cfg?.idle_timeout_minutes === 0) return 0;
  if (!memTotalBytes || !(memTotalBytes > 0)) return 0;
  return memoryLiveLimit(memTotalBytes);
}

/** A record of another host whose CLI process is alive there, as the record says. */
export function isHostLiveProcess(s: Pick<SessionRecord, 'host' | 'judge' | 'archived' | 'process_status' | 'provider'>): boolean {
  if (!execHostOf(s) || s.archived) return false;
  if (s.process_status !== 'running' && s.process_status !== 'idle') return false;
  return s.provider !== 'sdk' && s.provider !== 'embedded';
}

/** A record of this machine whose CLI process is alive (as the record says; the health monitor
 *  corrects a dead one within a tick). SDK and embedded sessions have no process of their own. On a
 *  host's own Walnut server its own rows (they name its host key: session-row-owner.ts rowOwnedHere)
 *  are this machine's; on the leader a row naming any host is not. */
export function isLocalLiveProcess(s: Pick<SessionRecord, 'host' | 'judge' | 'archived' | 'process_status' | 'pid' | 'provider'>): boolean {
  if ((s.host && !rowOwnedHere(s, thisHostKey())) || s.archived) return false;
  if (s.process_status !== 'running' && s.process_status !== 'idle') return false;
  if (s.pid == null) return false;
  return s.provider !== 'sdk' && s.provider !== 'embedded';
}

/** What the runner knows of a live session (providers/claude-code-session.ts sessionRunner). */
export interface LiveRunnerView {
  isInTurn?(claudeSessionId: string): boolean | null;
  hasWorkOutlivingTurn?(claudeSessionId: string): boolean;
  isCronArmed?(claudeSessionId: string): boolean;
  /** Attached, and the daemon's first snapshot not applied yet: whether a cron is armed is not known (bounded). */
  isCronUnknown?(claudeSessionId: string): boolean;
  hasPendingPermission?(claudeSessionId: string): boolean;
  isTeamActive?(claudeSessionId: string): boolean;
}

export type StayReason = 'turn' | 'own-work' | 'loop' | 'prompt' | 'team' | 'user-here';

/**
 * Why this live process must stay, or null when it may exit to give its memory back. A session
 * the runner does not hold reads by its record: `running` is in a turn.
 */
export function mustStay(
  s: Pick<SessionRecord, 'claudeSessionId' | 'process_status'>, runner: LiveRunnerView | null | undefined, userHere: boolean,
): StayReason | null {
  const sid = s.claudeSessionId;
  const inTurn = runner?.isInTurn?.(sid) ?? null;
  if (inTurn === true || (inTurn === null && s.process_status === 'running')) return 'turn';
  if (runner?.hasWorkOutlivingTurn?.(sid)) return 'own-work';
  // A cron not known yet (right after an attach) stays too: a restart must not end a live loop.
  if (runner?.isCronArmed?.(sid) || runner?.isCronUnknown?.(sid)) return 'loop';
  if (runner?.hasPendingPermission?.(sid)) return 'prompt';
  if (runner?.isTeamActive?.(sid)) return 'team';
  if (userHere) return 'user-here';
  return null;
}

/** Main and the VPs: the idle exit leaves them alone, and the live limit stops them last. */
export function exitsLast(task: Pick<Task, 'org_role'> | null | undefined): boolean {
  return task?.org_role === 'main' || task?.org_role === 'lead' || task?.org_role === 'router';
}

/** How recently a person must have been in a session's chat for it to stay (both rules, both readers). */
export function userHereWindowMs(cfg: LiveSessionConfig | undefined): number {
  return localIdleExitMs(cfg) ?? USER_HERE_FALLBACK_MS;
}
const USER_HERE_FALLBACK_MS = 15 * 60_000;

/** Whether a person is in this session's chat now or was within `withinMs`. */
export async function userHereIn(
  s: Pick<SessionRecord, 'claudeSessionId' | 'chatInputAt' | 'taskId'>, withinMs: number, now = Date.now(),
): Promise<boolean> {
  return (await userHereBy(s, withinMs, now)).length > 0;
}

/** What makes a person here (userHereIn): 'typed', 'heartbeat', 'streaming', or 'unknown' when it could not be read. */
export async function userHereBy(
  s: Pick<SessionRecord, 'claudeSessionId' | 'chatInputAt' | 'taskId'>, withinMs: number, now = Date.now(),
): Promise<string[]> {
  try {
    const { userInTaskChatBy } = await import('../org/user-away.js');
    return await userInTaskChatBy(s.taskId, [s], withinMs, now);
  } catch {
    // Unknown: keep it, a wrong stop costs the user a cold resume while he types.
    return ['unknown'];
  }
}

export interface EvictionCandidate {
  claudeSessionId: string;
  /** Since its last output, ms. */
  quietMs: number;
  /** Main or a VP (exitsLast). */
  last: boolean;
}

/**
 * The order the live limit stops sessions in: everyone else before Main and the VPs, the longest
 * quiet first; only those quiet at least EVICT_MIN_QUIET_MS. Pure.
 */
export function evictionOrder(candidates: readonly EvictionCandidate[]): EvictionCandidate[] {
  return candidates
    .filter((c) => c.quietMs >= EVICT_MIN_QUIET_MS)
    .slice()
    .sort((a, b) => (Number(a.last) - Number(b.last)) || (b.quietMs - a.quietMs));
}
