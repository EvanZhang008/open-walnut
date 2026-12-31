/**
 * Where the user's unanswered messages to a task live (user-asks-model.ts says why and how they
 * close): one JSON file per task at `WALNUT_HOME/user-asks/<taskId>.json`, written under the file
 * lock. Only the leader keeps them; a companion files and reads none.
 *
 * Main and the VPs keep them too: a message of his no card line takes stays chat, on no thread
 * (org/thread-chat-first.ts). A plugin's own task never does.
 */
import { isDecisionAck } from '../org/decision-ack.js';
import { watchLoop, type WatchLoop } from '../watch-guard/loops.js';
import path from 'node:path';
import fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { readJsonFile, updateJsonFile } from '../../utils/fs.js';
import type { SessionRecord, Task } from '../types.js';
import { keepsThreads } from '../org/keeps-threads.js';
import { orgEnabledCached } from '../org/org-enabled.js';
import { requeueTaskSearch } from '../search/task-requeue.js';
import { filedCount,
  addAsk, applyOwed, asksToJudge, closeAll, dueToWake, MAX_ASK_STOP_NUDGES, normalizeUserAsks, openAsks, owedQuestionBlock, personWordsText,
  owedReadback, owedStopReason, owedWakeBody, prune, UNANSWERED_WAKE_ATTRS, readOwedLine, staleOwed, type UserAsk, type UserAsksFile,
} from './user-asks-model.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { promptRollback } from './prompt-blocks.js';
import { threadWordsFor } from './user-asks-threads.js';
import { lastStated } from './hook-statement.js';
import { lineUuidFor } from '../../providers/batch-uuid.js';
import { readBackHeld } from './words-told.js';
import { USER_WORDS_HINT } from '../hints/hint-origin.js';
import type { WordsRule } from './user-words-readback.js';

const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const dir = () => path.join(WALNUT_HOME, 'user-asks');

function fileOf(taskId: string): string | null {
  return TASK_ID_RE.test(taskId) ? path.join(dir(), `${taskId}.json`) : null;
}

async function companion(): Promise<boolean> {
  const { isCompanion } = await import('../server-role.js');
  return isCompanion();
}

export async function readUserAsks(taskId: string): Promise<UserAsksFile> {
  const file = fileOf(taskId);
  if (!file || await companion()) return normalizeUserAsks(null, taskId);
  return normalizeUserAsks(await readJsonFile<unknown>(file, null), taskId);
}

/** His words in `taskId`'s chat for its search document (personWordsText); '' when none. Never throws. */
export async function readPersonWords(taskId: string): Promise<string> {
  try {
    return personWordsText(await readUserAsks(taskId));
  } catch {
    return '';
  }
}

/**
 * The tasks with a file of his words; with `changedAfterMs`, only those whose file was written
 * after that time (by its mtime). Never throws.
 */
export async function listPersonWordsTasks(changedAfterMs?: number): Promise<string[]> {
  if (await companion()) return [];
  try {
    const ids = (await fs.readdir(dir())).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -'.json'.length)).filter((id) => fileOf(id));
    if (changedAfterMs === undefined) return ids;
    const out: string[] = [];
    for (const id of ids) {
      const st = await fs.stat(fileOf(id)!).catch(() => null);
      if (st && st.mtimeMs > changedAfterMs) out.push(id);
    }
    return out;
  } catch {
    return [];
  }
}

/** Every task with words of his on file, for a full index build. Never throws. */
export async function readAllPersonWords(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const taskId of await listPersonWordsTasks()) {
    const words = await readPersonWords(taskId);
    if (words) out.set(taskId, words);
  }
  return out;
}

async function mutate(taskId: string, fn: (cur: UserAsksFile) => UserAsksFile): Promise<UserAsksFile | null> {
  const file = fileOf(taskId);
  if (!file || await companion()) return null;
  let out: UserAsksFile | null = null;
  await updateJsonFile<unknown>(file, null, (raw) => {
    out = fn(normalizeUserAsks(raw, taskId));
    return out;
  });
  return out;
}

/** A task whose chat Walnut files the user's messages for: every one but a plugin's own (see the header). */
export function filesUserAsks(task: Pick<Task, 'org_role' | 'plugin_only'> | null | undefined): boolean {
  return !!task && !task.plugin_only;
}

export interface UserAskCapture {
  /** File it. Call after the text is safely queued. Never throws. */
  commit(): Promise<void>;
}

/** Plan filing the user's words in this message to `task`'s chat; null when there are none to file. */
export async function prepareUserAskCapture(input: {
  task: Pick<Task, 'id' | 'org_role' | 'plugin_only' | 'phase'> | null | undefined;
  message: string;
  inChat: boolean;
  sid?: string;
  key?: string;
  /** The transcript line it goes out as (UserAsk.line). */
  line?: string;
  now?: number;
  /** The card he sent it from, when he did (UserAsk.card). */
  thread?: { id?: string; ask?: string; box?: string };
}): Promise<UserAskCapture | null> {
  const task = input.task;
  if (!task || !filesUserAsks(task)) return null;
  const { userWordsOf } = await import('../org/thread-capture.js');
  const words = userWordsOf(input.message, { inChat: input.inChat });
  // His Acknowledge of a decision asks nothing: no answer is owed for it (org/decision-ack.ts).
  if (!words || isDecisionAck(words.text) || (!words.text && !words.images.length)) return null;
  const at = new Date(input.now ?? Date.now()).toISOString();
  // Sent with no line of its own (the phone, a task's first words), it goes out under the one its row's id makes.
  const line = input.line ?? (input.key ? lineUuidFor([{ id: input.key }]) : undefined);
  return {
    async commit() {
      try {
        await mutate(task.id, (cur) => addAsk(cur, {
          id: `ua-${randomBytes(4).toString('hex')}`, at, text: words.text, via: words.via === 'letter' ? 'letter' : 'chat',
          ...(words.images.length ? { images: words.images } : {}),
          ...(words.about ? { about: words.about } : {}),
          ...(input.sid ? { sid: input.sid } : {}),
          ...(input.key ? { key: input.key } : {}),
          ...(line ? { line } : {}),
          ...(input.thread?.id ? { card: [input.thread.id, input.thread.ask, input.thread.box].filter(Boolean).join(' ') } : words.letter ? { card: words.letter } : {}),
        }).file);
        // His words are in the task's search document: refresh it (no-op without the index).
        requeueTaskSearch(task.id);
      } catch (err) {
        log.session.warn('user asks: message not filed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
      }
    },
  };
}

/** His answers to a prompt's questions as one text: each question, then what he picked or typed on lines of its own (a code alone on a line is hidden, credential-text.ts). Pure. */
export function promptAnswerText(answers: Record<string, string>): string {
  return Object.entries(answers).filter(([, a]) => a.trim()).map(([q, a]) => `Asked: ${q.trim()}\nHe answered:\n${a.trim()}`).join('\n\n');
}

/**
 * Keep the words he started a session with (a new task's first message, a start with a message): they pass
 * no chat send, and are often the longest he writes in the task (2026-12-23: a try of the readback found
 * every message but the first). Only a person's own start. Never throws.
 */
export async function fileLaunchWords(input: { taskId: string; message: string; source: string; callerSid?: string; sid?: string;
  /** Names the start, so one that is retried or recovered is filed once. */ key?: string;
  /** The caller knows who typed it (a socket's own check, a rewind to his message). */ person?: boolean }): Promise<void> {
  try {
    const { isPersonSource } = await import('./send-sent-by.js');
    if (!input.taskId || !input.message.trim() || input.callerSid?.trim() || !(input.person ?? isPersonSource(input.source))) return;
    const { getTask } = await import('../task-manager.js');
    const task = await getTask(input.taskId).catch(() => null);
    await (await prepareUserAskCapture({ task, message: input.message, inChat: true, ...(input.sid ? { sid: input.sid } : {}), ...(input.key ? { key: input.key } : {}) }))?.commit();
  } catch (err) {
    log.session.warn('user asks: first message not filed', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** The line of a transcript a rewind goes back to: the ids of every message it holds, its rows' and the ones they were sent under, and when it was written. */
export interface RowOfHis { timestamp?: string; ids?: readonly string[] }

/** The rows a reader made of the line `target` is of, in order: several messages sent together are one line, the line's id on its last row (history-parse.ts `lineUuid`). Pure. */
export function lineRowsOf<R extends { msgId?: string; lineUuid?: string }>(messages: ReadonlyArray<R>, target: R): R[] {
  const line = target.lineUuid ?? target.msgId;
  const rows = line ? messages.filter((m) => m.lineUuid === line || m.msgId === line) : [];
  return rows.length ? rows : [target];
}

type LineRow = { msgId?: string; lineUuid?: string; walnutMessageId?: string; timestamp?: string };

/** That line, from the rows a reader made of it: several messages he sent together are one line (history-parse.ts `lineUuid`). Pure. */
export function rowOfHis(messages: ReadonlyArray<LineRow>, target: LineRow): RowOfHis {
  return { timestamp: target.timestamp, ids: lineRowsOf(messages, target).flatMap((m) => [m.msgId, m.walnutMessageId].filter((id): id is string => !!id)) };
}

/**
 * His messages a rewind to `row` leaves in the conversation: those sent before the row's own message. It is
 * found by its line's id (UserAsk.line) or the id it was sent under (UserAsk.key, which names its line too:
 * batch-uuid.ts lineUuidFor, for one message or several that went out as one line). A row none of them names
 * leaves those sent before it was written; the newest of these is the row's own message where it was filed
 * before lines were kept, and he took that one back. Pure.
 */
export function keptByRewind(asks: readonly UserAsk[], row: RowOfHis): UserAsk[] {
  const sorted = [...asks].sort((x, y) => x.at.localeCompare(y.at));
  const ids = new Set(row.ids);
  const own = sorted.findIndex((a, i) => (!!a.line && ids.has(a.line)) || (!!a.key && (ids.has(a.key) || startsLine(sorted, i, ids))));
  if (own >= 0) return sorted.slice(0, own);
  const t = Date.parse(row.timestamp ?? '');
  if (!Number.isFinite(t)) return sorted;
  const before = sorted.filter((a) => Date.parse(a.at) < t);
  return before.length && !before.at(-1)!.line ? before.slice(0, -1) : before;
}

/** Messages of his one line may hold, as the queue joins them. */
const LINE_MAX = 10;

/** Whether the messages from `i` on went out as one of the lines `ids`. */
function startsLine(asks: readonly UserAsk[], i: number, ids: ReadonlySet<string>): boolean {
  const rows: { id: string }[] = [];
  for (const a of asks.slice(i, i + LINE_MAX)) {
    if (!a.key) return false;
    rows.push({ id: a.key });
    if (ids.has(lineUuidFor(rows))) return true;
  }
  return false;
}

/** Session `sessionId` went back in place: what he took back there is no longer read to it, nor owed. A message to another session, or one that names none, stays. Never throws. */
export async function dropRewoundWords(taskId: string | undefined, sessionId: string, row: RowOfHis): Promise<void> {
  if (!taskId) return;
  try {
    const rest = (f: UserAsksFile): UserAsk[] => {
      const own = f.asks.filter((a) => a.sid === sessionId);
      const kept = new Set(keptByRewind(own, row).map((a) => a.id));
      return f.asks.filter((a) => a.sid !== sessionId || kept.has(a.id));
    };
    const cur = await readUserAsks(taskId);
    if (rest(cur).length === cur.asks.length) return;
    await mutate(taskId, (f) => ({ ...f, asks: rest(f), filed: filedCount(f) }));
    requeueTaskSearch(taskId);
  } catch (err) {
    log.session.warn('user asks: rewound words not dropped', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * A copy of a conversation (a fork, a rewind) lives in a new task: his words in it come along, or the
 * copy's first compaction has nothing of them to read back. Closed: the task they were asked in owes
 * them; by nothing, since the copy goes on with what that task may have completed. `rewoundTo`: a rewind to this row, which with all after it is no part of the copy. `session`: only
 * what that conversation holds, not what he wrote to another session of the task since it began. Never throws.
 */
export async function carryUserWords(fromTaskId: string | undefined, toTaskId: string | undefined, opts: { rewoundTo?: RowOfHis; session?: { id: string; startedAt?: string } } = {}): Promise<void> {
  if (!fromTaskId || !toTaskId || fromTaskId === toTaskId) return;
  try {
    const own = opts.session;
    const all = (await readUserAsks(fromTaskId)).asks;
    // One that names no session is its own only until another session of the task was written to.
    const others = own?.startedAt ? all.filter((a) => a.sid && a.sid !== own.id && a.at >= own.startedAt!).map((a) => a.at).sort()[0] : undefined;
    const from = all.filter((a) => !own || a.sid === own.id || (!!own.startedAt && a.at < own.startedAt) || (!a.sid && (!others || a.at < others)));
    const kept = (opts.rewoundTo ? keptByRewind(from, opts.rewoundTo) : from).map(({ closedBy: _there, ...a }): UserAsk => ({ ...a, state: 'closed', closedAt: a.closedAt ?? a.at }));
    if (!kept.length) return;
    await mutate(toTaskId, (cur) => {
      const have = new Set(cur.asks.map((a) => a.id));
      const asks = [...kept.filter((a) => !have.has(a.id)), ...cur.asks].sort((x, y) => x.at.localeCompare(y.at));
      // Not filed here: the count of his messages is the other task's.
      return { ...cur, asks, filed: cur.filed ?? cur.asks.length };
    });
    requeueTaskSearch(toTaskId);
  } catch (err) {
    log.session.warn('user asks: words not carried to the copy', { fromTaskId, toTaskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** What the clients send when he only closes a prompt's questions: no words of his. */
const DISMISSED = 'User dismissed the questions';

/**
 * Keep what he picked or typed in a session's prompt (a question's answers, a refusal's reason). It is a
 * decision of his that no chat message holds, and a compaction's summary may drop it as it drops any
 * other words of his. Never throws.
 */
export async function filePromptAnswer(input: { taskId?: string; sid: string; requestId: string; text: string; now?: number }): Promise<void> {
  const text = input.text.trim();
  if (!input.taskId || !text || text === DISMISSED) return;
  try {
    const { getTask } = await import('../task-manager.js');
    const task = await getTask(input.taskId).catch(() => null);
    // Main's and a lead's too, whatever their Threads do: a prompt's answer is no chat message, so no thread holds it.
    if (!task || task.plugin_only) return;
    await mutate(task.id, (cur) => addAsk(cur, {
      id: `ua-${randomBytes(4).toString('hex')}`, at: new Date(input.now ?? Date.now()).toISOString(), text, via: 'question',
      sid: input.sid, key: `prompt:${input.requestId}`,
    }).file);
    requeueTaskSearch(task.id);
  } catch (err) {
    log.session.warn('user asks: prompt answer not filed', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * What the turn-end status question adds for `taskId`, with the ids it lists. `seenBy`: only asks
 * filed by then (the turn's end): one he sent while the question waited is for the next turn, and
 * a session that never saw it would call it answered. Never throws.
 */
export async function owedQuestionFor(taskId: string, nowMs = Date.now(), seenBy = nowMs): Promise<{ block: string; listed: string[] }> {
  try {
    const asks = asksToJudge(await readUserAsks(taskId)).filter((a) => Date.parse(a.at) <= seenBy);
    return { block: owedQuestionBlock(asks, nowMs), listed: asks.map((a) => a.id) };
  } catch {
    return { block: '', listed: [] };
  }
}

/** Record the status answer's FOR_USER_OWED verdict on the asks it was shown. Never throws. */
export async function applyOwedAnswer(taskId: string, listed: readonly string[], answer: string, at = new Date().toISOString()): Promise<string[]> {
  if (!listed.length) return [];
  const owed = readOwedLine(answer);
  if (!owed) return [];
  let closed: string[] = [];
  try {
    await mutate(taskId, (cur) => {
      const r = applyOwed(cur, listed, owed, at);
      closed = r.closed;
      return r.file;
    });
    if (closed.length) log.session.info('user asks: answered', { taskId, closed });
  } catch (err) {
    log.session.warn('user asks: verdict not recorded', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
  return closed;
}

/** The task completed: nothing of its chat is owed any more. */
export async function closeUserAsks(taskId: string): Promise<void> {
  const cur = await readUserAsks(taskId).catch(() => null);
  if (!cur || !openAsks(cur).length) return;
  await mutate(taskId, (f) => prune(closeAll(f, 'complete', new Date().toISOString()), Date.now())).catch(() => null);
}

/**
 * The readback after a compaction (open-items.ts). '' when nothing is owed. `short`: his words come
 * whole beside it (user-words-readback.ts), so this only names the owed ones; `whole`: the ids that do,
 * named here by id alone. Never throws.
 */
export async function owedReadbackFor(task: Pick<Task, 'id' | 'org_role' | 'plugin_only' | 'phase'>, nowMs = Date.now(), short = false, whole?: ReadonlySet<string>): Promise<string> {
  if (!filesUserAsks(task) || task.phase === 'COMPLETE') return '';
  try {
    const open = openAsks(await readUserAsks(task.id));
    return short ? owedReadback(open, nowMs, 2_000, 200, whole) : owedReadback(open, nowMs);
  } catch {
    return '';
  }
}

/**
 * The record a session's readback of his words is made from (user-words-readback.ts); null when the
 * task has none. A record that cannot be read throws: the caller then leaves the
 * readback due, never told.
 */
export async function wordsRecordFor(task: Pick<Task, 'id' | 'plugin_only'>): Promise<UserAsksFile | null> {
  if (task.plugin_only) return null;
  const file = await readUserAsks(task.id);
  return file.asks.length ? file : null;
}

/** How far apart the clocks of a boundary and of his record may be: a message given whole twice costs less than one given short too early. */
export const WORDS_CLOCK_MARGIN_MS = 10 * 60_000;

/**
 * Which of his messages this session's readback gives as one line (user-words-readback.ts WordsRule):
 * of those the last readback to this conversation listed, the ones settled, or with nothing new since. None
 * when it has no such list (the rule then only says where each matter stands, for the record of this
 * readback), or with the prompt rollback on. Never throws.
 */
export async function wordsRuleFor(
  task: Pick<Task, 'id' | 'phase'>, file: UserAsksFile, record: Partial<Pick<SessionRecord, 'claudeSessionId' | 'hintState' | 'lastCompactAt' | 'inPlaceRewinds'>> | null | undefined, nowMs = Date.now(),
): Promise<WordsRule | undefined> {
  if (promptRollback()) return undefined;
  const { asksStandingFor } = await import('./settled-asks.js');
  const standing = await asksStandingFor(task, file.asks);
  const told = lastStated(record?.hintState?.told[USER_WORDS_HINT], record ?? {}, nowMs);
  const readBack = readBackHeld(told, record ?? {});
  return { ...standing, ...(readBack ? { readBack } : {}) };
}

/** Stale owed asks of these tasks, for a lead's team note. Never throws. */
export async function staleOwedOf(tasks: readonly Pick<Task, 'id' | 'org_role' | 'plugin_only' | 'phase' | 'user_status'>[], nowMs = Date.now()): Promise<Map<string, UserAsk[]>> {
  const out = new Map<string, UserAsk[]>();
  let names: Set<string>;
  try {
    names = new Set(await fs.readdir(dir()));
  } catch {
    return out;
  }
  for (const t of tasks) {
    if (!filesUserAsks(t) || t.phase === 'COMPLETE' || !names.has(`${t.id}.json`)) continue;
    const file = await readUserAsks(t.id).catch(() => normalizeUserAsks(null, t.id));
    const stale = staleOwed(file, t.user_status, await threadWordsFor(t.id, file.asks), nowMs);
    if (stale.length) out.set(t.id, stale);
  }
  return out;
}

/** Owed this long, the Stop hook names it even with no compaction since. */
const STOP_NAMES_OLD_MS = 2 * 3600_000;

/**
 * The Stop hook's words for asks this session's task has owed a while, or null. Only an ask the
 * session may have lost (a compaction since he wrote, or owed for hours): a turn that is just now
 * giving the answer is not held for it. Each ask is named at most MAX_ASK_STOP_NUDGES times;
 * never while its own work runs on or it parked, nor once its status handed him the move (owedAsks).
 * Never throws.
 */
export async function owedAtStop(callerSid: string | undefined, nowMs = Date.now()): Promise<{ reason: string; asks: string[] } | null> {
  const sid = (callerSid ?? '').trim();
  if (!sid || await companion().catch(() => true)) return null;
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const record = await getSessionByClaudeId(sid).catch(() => null);
    const taskId = record?.taskId;
    if (!taskId) return null;
    const { listTasksByIds } = await import('../task-manager.js');
    const task = (await listTasksByIds([taskId]).catch(() => []))[0];
    if (!task || !filesUserAsks(task) || task.phase === 'COMPLETE') return null;
    const compactedAt = Date.parse(record?.lastCompactAt ?? '');
    const file = await readUserAsks(taskId);
    const named = staleOwed(file, task.user_status, await threadWordsFor(taskId, file.asks), nowMs)
      .filter((a) => (a.nudges ?? 0) < MAX_ASK_STOP_NUDGES)
      .filter((a) => compactedAt > Date.parse(a.at) || nowMs - Date.parse(a.at) >= STOP_NAMES_OLD_MS)
      .slice(-5);
    if (!named.length) return null;
    const { progressReason } = await import('./request-progress.js');
    if (await progressReason({ sessionId: sid, taskId, phase: task.phase })) return null;
    const ids = new Set(named.map((a) => a.id));
    await mutate(taskId, (cur) => ({ ...cur, asks: cur.asks.map((a) => (ids.has(a.id) ? { ...a, nudges: (a.nudges ?? 0) + 1 } : a)) }));
    return { reason: owedStopReason(named, nowMs), asks: [...ids] };
  } catch {
    return null;
  }
}

/**
 * One pass: a session with no turn running whose task still owes the user an answer for
 * OWED_WAKE_MS is woken once about it, a stopped one too (the user waits; a reaped session is how
 * the 2026-11-03 question went unanswered for seven hours). Not a task that parked itself, a
 * snoozed one, an ask its status handed back to him (owedAsks), one its thread wakes (owedWaker), or
 * a session in error. Returns the woken task ids.
 */
export async function wakeIdleOwed(nowMs = Date.now()): Promise<string[]> {
  const woken: string[] = [];
  let names: string[];
  try {
    names = (await fs.readdir(dir())).filter((n) => n.endsWith('.json'));
  } catch {
    return woken;
  }
  const { listTasksByIds } = await import('../task-manager.js');
  const tasks = await listTasksByIds(names.map((n) => n.slice(0, -5))).catch(() => [] as Task[]);
  for (const task of tasks) {
    try {
      if (!filesUserAsks(task) || task.phase === 'COMPLETE' || task.phase === 'WAITING' || task.user_status?.snoozed) continue;
      // An ask a thread of the task holds is woken by the thread re-check (org/thread-recheck.ts, org on
      // only): one wake, not two. One no thread holds is woken here (owedWaker).
      const file = await readUserAsks(task.id);
      const wake = { keepsThreads: keepsThreads(task), orgOn: orgEnabledCached() };
      const due = dueToWake(file, task.user_status, await threadWordsFor(task.id, file.asks), nowMs, wake);
      if (!due.length) continue;
      const { getSessionsForTask } = await import('../session-tracker.js');
      const { pickDeliverySession } = await import('../routines/session-target.js');
      const target = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []));
      if (!target || target.process_status === 'running' || target.process_status === 'error') continue;
      const { sessionRunner } = await import('../../providers/claude-code-session.js');
      if (sessionRunner.isTurnRunning(target.claudeSessionId)) continue;
      const at = new Date(nowMs).toISOString();
      const ids = new Set(due.map((a) => a.id));
      // Recorded first: a failed wake never repeats every pass.
      await mutate(task.id, (cur) => ({ ...cur, asks: cur.asks.map((a) => (ids.has(a.id) ? { ...a, wokenAt: at } : a)) }));
      const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
      const { sendMessageToSession } = await import('../session-message-queue.js');
      const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
      await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
        kind: 'trigger',
        attrs: { ...UNANSWERED_WAKE_ATTRS },
        body: owedWakeBody(due, nowMs),
      }), { source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id });
      woken.push(task.id);
      log.session.info('user asks: idle session woken', { taskId: task.id, sessionId: target.claudeSessionId, asks: [...ids] });
    } catch (err) {
      log.session.warn('user asks: wake failed', { taskId: task.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return woken;
}

const WAKE_INTERVAL_MS = 5 * 60_000;
let live = false;
let timer: ReturnType<typeof setInterval> | null = null;
let beat: WatchLoop | null = null;

/** On the primary: a completion closes the task's asks, and idle owed asks wake their session once. */
export async function startUserAsks(opts: { ephemeral?: boolean } = {}): Promise<{ stop(): void }> {
  if (live || process.env.WALNUT_USER_ASKS === '0') return { stop: () => {} };
  live = true;
  const { bus, EventNames } = await import('../event-bus.js');
  bus.subscribe('user-asks', (event) => {
    const data = event.data as { task?: Task; newPhase?: string } | undefined;
    if (data?.newPhase === 'COMPLETE' && data.task?.id) void closeUserAsks(data.task.id);
  }, { global: true, interest: [EventNames.TASK_PHASE_CHANGED] });
  // An ephemeral server's copied asks are someone else's: it wakes nobody about them.
  if (!opts.ephemeral || process.env.WALNUT_USER_ASKS === '1') {
    beat = watchLoop('user-asks', WAKE_INTERVAL_MS);
    timer = setInterval(() => { if (homeWritesStopped()) return; beat?.tick(() => wakeIdleOwed()); }, WAKE_INTERVAL_MS);
    timer.unref?.();
  }
  return {
    stop: () => {
      live = false;
      if (timer) clearInterval(timer);
      timer = null;
      beat?.stop();
      bus.unsubscribe('user-asks');
    },
  };
}
