/**
 * The current prompt of a session a host's own service runs (judge-of.ts 'host'). A host builds none itself: its
 * copy has no profile of the user, no fleet and lagging switches, so what it built would be thinner than the
 * stored one. It asks the leader, which builds it as for a session of its own machine.
 *
 *   host: a compaction's quiet end (prompt-refresh-respawn.ts) or a cold resume (freshResumePrompt)
 *     ──► POST /api/v1/sessions/:id/current-prompt  { prompt it holds, cache facts, ... }
 *     ◄── { fresh, debtBytes, otherRole }   judged by the same rules (prompt-refresh.ts)
 *
 * Why (2026-12-22): a lead on a dev host had become a Pure leader while it ran. Its process still held the
 * worker's prompt ("do the work with your own tools", three times over) and the worker's hooks, and would for
 * life: a host's service respawned its sessions on their stored prompt only. The rule that took all of it back
 * had reached it as one chat notice, and it ran 98 commands of its own in a day.
 *
 * The leader away, or older than this route: the stored prompt stays, as before.
 */
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import type { PromptCacheFacts } from './prompt-cache.js';
import { freshResumePrompt, promptDebtBytes, promptRefreshable, type RefreshRecord } from './prompt-refresh.js';
import { isPureLeader, pureLeaderOfPrompt } from '../org/pure-leader.js';

/** What the leader is asked: what only the host holds of its session, the rest is on the leader's row. */
export interface LeaderPromptAsk {
  prompt: string;
  promptCache?: PromptCacheFacts;
  lastCompactUuid?: string;
  promptRefresh?: SessionRecord['promptRefresh'];
  /** Build it whatever a resume's cost rule says: the host judges the answer itself (prompt-refresh-respawn.ts verdict). */
  decided?: boolean;
}

export interface LeaderPromptAnswer {
  /** The prompt to go on, null to stay on the stored one. */
  fresh: string | null;
  /** Bytes of the current instructions the stored prompt lacks. */
  debtBytes: number;
  /** The process started as another role than the task has now (hooksOfOtherRole). */
  otherRole: boolean;
}

/** Nothing to move to: also what an older leader's 404 reads as. */
export const NO_PROMPT_MOVE: LeaderPromptAnswer = { fresh: null, debtBytes: 0, otherRole: false };

/**
 * A process started as a worker keeps the worker's hook words after its task became a Pure leader (Auto
 * crosses its line mid-run), and the other way round: hooks are read once, at start.
 */
export function hooksOfOtherRole(rec: Pick<SessionRecord, 'appliedAppendSystemPrompt' | 'profile'>, task: Task | null | undefined): boolean {
  if (process.env.WALNUT_HOOKS_RESPAWN === '0' || rec.profile?.slim || !task || !rec.appliedAppendSystemPrompt) return false;
  return pureLeaderOfPrompt(rec.appliedAppendSystemPrompt) !== isPureLeader(task);
}

/** On the leader: its row of the session with what the host holds newer, judged and built. */
export async function answerLeaderPrompt(row: SessionRecord, task: Task, ask: LeaderPromptAsk, now = Date.now()): Promise<LeaderPromptAnswer> {
  const record = {
    ...row, appliedAppendSystemPrompt: ask.prompt, promptCache: ask.promptCache,
    lastCompactUuid: ask.lastCompactUuid, promptRefresh: ask.promptRefresh,
  } as SessionRecord;
  if (!promptRefreshable(record as RefreshRecord)) return NO_PROMPT_MOVE;
  await (await import('./prompt-inputs.js')).refreshPromptInputs();
  const fresh = await freshResumePrompt(record, now, ask.promptCache, { decided: !!ask.decided });
  return { fresh, debtBytes: promptDebtBytes(record, task), otherRole: hooksOfOtherRole(record, task) };
}

type AskApi = { request(method: 'POST', path: string, body: unknown, opts: { sid: string | null }): Promise<{ status: number; body: unknown }> };

/** On a host: ask the leader. Null while it is away or did not answer in time (ask again later). */
export async function askLeaderPrompt(
  api: () => Promise<AskApi | null>,
  record: RefreshRecord & Pick<SessionRecord, 'claudeSessionId'>,
  facts: PromptCacheFacts | undefined,
  opts: { decided?: boolean; answers?: () => boolean } = {},
): Promise<LeaderPromptAnswer | null> {
  const stored = record.appliedAppendSystemPrompt;
  if (!stored || !record.taskId || record.lane) return NO_PROMPT_MOVE;
  const answers = opts.answers ?? (await import('../server-role.js')).leaderAnswers;
  if (!answers()) return null;
  const own = await api();
  if (!own) return null;
  const ask: LeaderPromptAsk = {
    prompt: stored, ...(facts ? { promptCache: facts } : {}), ...(record.lastCompactUuid ? { lastCompactUuid: record.lastCompactUuid } : {}),
    ...(record.promptRefresh ? { promptRefresh: record.promptRefresh } : {}), ...(opts.decided ? { decided: true } : {}),
  };
  // Said each time: a session that stays on another role's prompt unseen is what this is for.
  const missed = (why: number | string) => log.session.warn('leader prompt: not given, the session stays on its stored prompt for now', { sessionId: record.claudeSessionId, taskId: record.taskId, why });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), LEADER_PROMPT_WAIT_MS); timer.unref?.(); });
  const res = await Promise.race([own.request('POST', `/api/v1/sessions/${encodeURIComponent(record.claudeSessionId)}/current-prompt`, ask, { sid: record.claudeSessionId }).catch(() => null), late])
    .finally(() => clearTimeout(timer));
  if (!res) { missed('no answer'); return null; }
  // A leader older than this route.
  if (res.status === 404) return NO_PROMPT_MOVE;
  const b = res.body as Partial<LeaderPromptAnswer> | null;
  if (res.status !== 200 || !b || typeof b.debtBytes !== 'number') { missed(res.status); return null; }
  return { fresh: typeof b.fresh === 'string' && b.fresh ? b.fresh : null, debtBytes: b.debtBytes, otherRole: b.otherRole === true };
}

/** A resume waits on this: a leader slower than it leaves the session on its stored prompt. */
export const LEADER_PROMPT_WAIT_MS = 5_000;
