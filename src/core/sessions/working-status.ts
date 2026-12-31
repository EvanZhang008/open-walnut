/**
 * A task at work never shows the user words over 3 hours old (2026-12-25: three busy tasks read 18
 * to 59 hours behind, "not live yet" of what was live).
 *
 * The status question (status-question.ts) comes at a turn's end. A turn that ends while a helper or a
 * command still runs has no end of its own until that work drains (session-hooks/builtins.ts
 * `withheld`), so a task that always has one running was never asked; nor is one inside a single long
 * turn. Here the reconcile loop's tick asks such a task, once its words are WORK_WORDS_MAX_MS old, the
 * two lines a board shows of work under way: where it stands and what comes next. A side question reads
 * the conversation as it is at that moment, leaves nothing in it and stops no work.
 *
 * The words go in a field of their own (Task.work_words), shown while newer than the report's
 * (user-status.ts words). The report, with its state, its ask and when they were said, its phase and its
 * threads are a turn end's to move: a report dated anew brought back an ask the user had answered
 * (review 2026-12-25). A running task reads Working whatever they say.
 *
 * Not asked: a session with only commands running and no request of its own since its words (a dev
 * server left up): it has nothing new to say, and its prompt cache is cold, so each ask would write
 * the whole conversation again (status-reconcile.ts, the 2026-11-09 cost review). An ACP engine
 * answers a hidden question with a turn of its own, so it cannot be asked inside one.
 */
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import type { WorkWords } from './task-record-types.js';
import { isAcpEngine } from '../agents/engine-registry.js';
import { hostTryLevel, requestNotSent } from '../session-channel/leader-links.js';
import { cutEnd } from '../text-cut.js';
import { markerRe } from './status-marker.js';
import { wordsWrittenAt } from '../report-written.js';

/** How old a working task's words may get before it is asked: two more tries fit before 3 hours. */
export const WORK_WORDS_MAX_MS = 2 * 3_600_000;
/** An ask with no answer is tried again after this long... */
export const WORK_RETRY_MS = 25 * 60_000;
/** ...this many times for the same words, then only once in WORK_WORDS_MAX_MS. */
const TRIES = 6;
const PER_PASS = 4;
const TIMEOUT_MS = 3 * 60_000;
/** As a turn end's own lines are cut (session-hooks/builtins.ts). */
const FIELD_MAX = 240;

/** Session id → its last ask: when, for words written when, and how many for those. */
const tries = new Map<string, { at: number; since: number; n: number }>();

/**
 * When a working task's words were written, once they are WORK_WORDS_MAX_MS old (none yet: when its
 * session started); null when they are not, or the session is not at work. A report the task wrote
 * itself (task_report_set) dates from that call: a turn end's answer keeps its `next` and moves `at`
 * (own-ask-write.ts). Pure.
 */
export function wordsBehindWork(
  task: Pick<Task, 'phase' | 'status' | 'status_report' | 'work_words' | 'plugin_only'>,
  session: Pick<SessionRecord, 'process_status' | 'provider' | 'archived' | 'lane' | 'engine' | 'startedAt'>,
  nowMs: number,
): number | null {
  if (task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) return null;
  if (session.archived || session.process_status !== 'running') return null;
  if (session.provider === 'embedded' || session.lane?.startsWith('chat:') || isAcpEngine(session.engine)) return null;
  const r = task.status_report;
  const reported = Date.parse(r?.own_write_at ?? (r ? wordsWrittenAt(r) : '')) || 0;
  const since = Math.max(reported, Date.parse(task.work_words?.at ?? '') || 0) || Date.parse(session.startedAt ?? '');
  return Number.isFinite(since) && nowMs - since >= WORK_WORDS_MAX_MS ? since : null;
}

/** What the live session tells of its work (ClaudeCodeSessionRunner, or a host's session by proxy). */
export interface WorkFacts {
  /** Its CLI is between turns and only work it left running goes on. */
  onlyBackground: boolean;
  /** The kinds of that work still running (BackgroundTaskInfo.taskType). */
  running: Array<string | undefined>;
  /** Its conversation's last request to the model (prompt-cache.ts), or the last message into it. */
  lastRequestMs?: number;
  lastMessageMs?: number;
}

/**
 * Whether the session has more to say than words written at `since`: a turn runs, a helper works, or a
 * request or a message came after them. A last request unknown here (its host's server restarted) counts
 * once: `asked` says those words are an answer to this very question. Pure.
 */
export function hasWorkedSince(f: WorkFacts, since: number, asked: boolean): boolean {
  if (!f.onlyBackground || f.running.some((kind) => kind !== 'local_bash')) return true;
  if ((f.lastMessageMs ?? 0) > since) return true;
  return f.lastRequestMs === undefined ? !asked : f.lastRequestMs > since;
}

/** The question. `language`: the user's, when it is not English. Exported for tests. */
export function buildWorkingPrompt(title: string, language?: string): string {
  return `Walnut asks where this task ("${title.replace(/\s+/g, ' ').slice(0, 120)}") stands at this moment, for the user's board. Do not use any tool and do not continue the work. `
    + 'Your work goes on, and what the board says of it is hours old, so the user acts on words that may no longer hold: say what is true now (what is live, what still runs), not what you said before if it has changed since. '
    + 'Answer with only these two lines, one short sentence each, in plain words a non-engineer understands: no codenames, abbreviations, commit hashes, file names or internal ids.\n'
    + 'FOR_USER_NOW: where the work stands now.\n'
    + 'FOR_USER_NEXT: who does what next.'
    + (language ? `\nWrite both in ${language}, keeping identifiers and technical terms in their original form.` : '');
}

/** The two lines of an answer; null when it says neither. Pure. */
export function readWorkingWords(answer: string): Pick<WorkWords, 'now' | 'next'> | null {
  const line = (label: string): string | undefined => {
    const text = (markerRe(label, 'm').exec(answer)?.[1] ?? '').replace(/\s+/g, ' ').trim();
    return !text || /^(none|n\/a|unchanged)\b\.?$/i.test(text) ? undefined : text.slice(0, cutEnd(text, FIELD_MAX));
  };
  const [now, next] = [line('FOR_USER_NOW'), line('FOR_USER_NEXT')];
  return now ? { now, ...(next ? { next } : {}) } : null;
}

/** Ask one session and write its words, unless the task's report changed or it finished meanwhile. */
async function renewWords(task: Task, sessionId: string): Promise<boolean> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const { configuredUiLanguage, nonEnglishUiLanguage, uiLanguageName } = await import('../ui-language.js');
  const lang = nonEnglishUiLanguage(await configuredUiLanguage().catch(() => undefined));
  const answer = await sessionRunner.requestTurnCompleteSelfReport(sessionId, buildWorkingPrompt(task.title, lang ? uiLanguageName(lang) : undefined), TIMEOUT_MS);
  const words = readWorkingWords(answer);
  if (!words) {
    log.session.warn('working status: no words in the answer', { taskId: task.id, sessionId, chars: answer.length });
    return false;
  }
  const { updateTaskRaw } = await import('../task-manager.js');
  const work_words: WorkWords = { ...words, at: new Date().toISOString(), session_id: sessionId };
  const { changed } = await updateTaskRaw(task.id, { work_words }, {
    emitEvent: true, source: 'working-status',
    // A report stored meanwhile (its turn ended) is newer than what this question was asked of.
    shouldUpdate: (cur) => cur.phase !== 'COMPLETE' && cur.status !== 'done' && cur.status_report?.at === task.status_report?.at,
  });
  return changed;
}

/** One pass over the tasks at work. Returns the task ids asked. Called by the reconcile loop's tick. */
export async function runWorkingStatus(nowMs = Date.now()): Promise<string[]> {
  const asked: string[] = [];
  const { listTasks, getTask } = await import('../task-manager.js');
  const { listSessionsForTasks, getSessionByClaudeId } = await import('../session-tracker.js');
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  const { routerScopedStatus } = await import('./status-question.js');
  const { cliHostOf } = await import('./session-row-owner.js');
  const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
  const orgOff = !(await isOrgEnabled());
  const open = (await listTasks()).filter((t) => t.phase !== 'COMPLETE' && t.status !== 'done');
  const quieted = new Set(open.flatMap((t) => (t.team_stop?.members ?? []).map((m) => m.id)));
  const byId = new Map(open.filter((t) => !quieted.has(t.id) && !(orgOff && isOrgNode(t))).map((t) => [t.id, t] as const));
  for (const [sid, t] of tries) if (nowMs - t.at > 2 * WORK_WORDS_MAX_MS) tries.delete(sid);
  /** A host whose link was down this pass: its other sessions wait for the next one. */
  const unreachable = new Set<string>();
  for (const s of await listSessionsForTasks(new Set(byId.keys()))) {
    if (asked.length >= PER_PASS) break;
    const sid = s.claudeSessionId;
    if (!s.taskId || unreachable.has(cliHostOf(s)) || wordsBehindWork(byId.get(s.taskId)!, s, nowMs) === null) continue;
    // Read again: an ask before this one in the pass may have taken minutes.
    const [task, rec] = await Promise.all([getTask(s.taskId).catch(() => null), getSessionByClaudeId(sid).catch(() => null)]);
    const since = task && rec ? wordsBehindWork(task, rec, nowMs) : null;
    if (!task || since === null) continue;
    const last = tries.get(sid);
    const same = last?.since === since ? last.n : 0;
    if (last && nowMs - last.at < (same >= TRIES ? WORK_WORDS_MAX_MS : WORK_RETRY_MS)) continue;
    const live = await sessionRunner.getOrAttachLiveSession(sid).catch(() => undefined);
    if (!live || await routerScopedStatus(task.id, sid)) continue;
    const background = live.backgroundTasksSnapshot?.(sid) as { tasks?: Array<{ status?: string; taskType?: string }> } | null | undefined;
    const requestMs = Date.parse(sessionRunner.promptCacheOf(sid)?.requestAt ?? '');
    const facts: WorkFacts = {
      onlyBackground: sessionRunner.onlyBackgroundRuns(sid),
      running: (background?.tasks ?? []).filter((b) => b.status === 'running').map((b) => b.taskType),
      ...(Number.isFinite(requestMs) ? { lastRequestMs: requestMs } : {}),
      lastMessageMs: Date.parse(task.last_session_update ?? '') || 0,
    };
    if (!hasWorkedSince(facts, since, Date.parse(task.work_words?.at ?? '') === since)) continue;
    asked.push(task.id);
    tries.set(sid, { at: nowMs, since, n: same + 1 });
    const startedMs = Date.now();
    try {
      const stored = await renewWords(task, sid);
      log.session.info('working status: asked where its work stands', { taskId: task.id, sessionId: sid, wordsAt: new Date(since).toISOString(), stored, elapsedMs: Date.now() - startedMs });
    } catch (err) {
      // It never left this server: no try, and its host's other sessions wait for the next pass.
      if (requestNotSent(err)) {
        if (last) tries.set(sid, last); else tries.delete(sid);
        unreachable.add(cliHostOf(s));
        asked.pop();
      }
      log.session[hostTryLevel(err)]('working status: no answer', { taskId: task.id, sessionId: sid, error: err instanceof Error ? err.message : String(err), elapsedMs: Date.now() - startedMs });
    }
  }
  return asked;
}

/** Tests: forget every try, as a restart does. */
export function __resetWorkingStatus(): void {
  tries.clear();
}
