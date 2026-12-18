/**
 * A permission prompt in a turn another task's note started goes to that task.
 *
 * A prompt shows in the user's Needs you: only he may allow a tool. But when the turn was
 * started by another task's note, not by him, he never asked for that work, and the task that
 * woke the session did not know it stopped (2026-12-18: a VP's "no reply needed" note woke a
 * month-old session; it stopped on an MCP tool's prompt at 07:51Z and sat in his Needs you
 * until a check found it at 12:05Z). So the waker hears of the prompt at once, with what it
 * can do: deny it with the way to go instead (a lead's answers_ask, which denies and never
 * allows), stop the session and send it that way, or tell the user what the tool is for.
 * Nothing here allows a tool or answers a prompt.
 *
 * Who woke it is read from the turn's opening line, the transcript row that started it
 * (read live, never a cached copy from an earlier turn): every peer note in it from another task, unless
 * the user's own words are in that line too (he started it with them). A waker that already
 * hears of this edge is left out: an asker holding an open request (the request watch tells
 * it the target waits on a human).
 */
import { log } from '../../logging/index.js';
import { buildWalnutMessage, isWalnutFrame, parseWalnutMessages } from '../peers/walnut-message-tag.js';
import { hintBlocksIn } from '../hints/hint-format.js';

export interface TurnWaker { taskId: string; sessionId?: string; requestId?: string }

/** The tasks whose notes started the turn `openerText` opened; none when the user's words are in it. Pure. */
export function turnWakersOf(openerText: string | undefined, ownTaskId?: string): TurnWaker[] {
  if (!openerText) return [];
  let text = openerText;
  for (const block of hintBlocksIn(text)) text = text.replace(block, '');
  const { envelopes, outside } = parseWalnutMessages(text);
  // The user's own words opened it (alone, or with notes riding them): he is there.
  if (outside.trim()) return [];
  const wakers = new Map<string, TurnWaker>();
  for (const e of envelopes) {
    if (e.kind !== 'peer-note' && e.kind !== 'reply') continue;
    const taskId = e.attrs['from-task'];
    // A script's note names no task; Walnut's own frame (send-frame.ts) is no task's word.
    if (!taskId || e.attrs.anonymous === 'true' || isWalnutFrame(e.attrs.from)) continue;
    if (taskId === ownTaskId || wakers.has(taskId)) continue;
    wakers.set(taskId, {
      taskId,
      ...(e.attrs['from-session'] ? { sessionId: e.attrs['from-session'] } : {}),
      ...(e.attrs.request ? { requestId: e.attrs.request } : {}),
    });
  }
  return [...wakers.values()];
}

/** The notice the waker reads. Pure. */
export function wokenPromptNoticeText(input: {
  task: { id: string; title: string }; toolName: string; leads: boolean;
}): string {
  const { task, toolName, leads } = input;
  const deny = leads
    ? `deny it with the way to go instead: task_send {"to":"${task.id}","answers_ask":true,"text":"<what to do instead>"} (this denies the tool, never allows it)`
    : `stop it (task_stop {"id":"${task.id}"}) and send it the way to go instead; a message sent while the prompt is open waits until it is answered`;
  return buildWalnutMessage({
    kind: 'notification',
    attrs: {
      from: 'Walnut', about: task.title, 'about-task': task.id, outcome: 'awaiting_human',
      note: 'a task your message woke is stopped on a permission prompt',
    },
    body: `"${task.title}" (${task.id}), which your message woke, is stopped on a permission prompt: Claude Code asks to allow ${toolName}. `
      + 'Allowing a tool is the user\'s decision, and the prompt shows in his Needs you, but he did not ask for this turn: it is yours to settle. '
      + `If the work can go another way, ${deny}. If it truly needs ${toolName}, tell the user in one sentence what it is for. `
      + 'Never answer it by allowing the tool yourself.',
  });
}

/** Prompts already told about, and those being told now, by request id (the CLI asks again every
 *  60 s with the same id: a read that failed or timed out is tried again then). */
const told = new Set<string>();
const telling = new Set<string>();

export function _resetWokenPromptNotices(): void { told.clear(); telling.clear(); }

/** How long the read of the turn's opening line may take; past it the next re-ask tries again. */
export const OPENER_READ_MS = 30_000;

/** The line that opened the session's current turn, read live; null when that read failed or ran out of time. */
async function openingLine(sessionId: string): Promise<string | undefined | null> {
  const { turnEndTranscript } = await import('./turn-end-transcript.js');
  const { lastTurnOf } = await import('./session-request-notify.js');
  // Never a cached copy: one from before this turn opened names the wrong waker.
  const read = turnEndTranscript(sessionId, { notBefore: Date.now() });
  read.catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const out = await Promise.race([
    read.then((t) => ({ t }), () => null),
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), OPENER_READ_MS); timer.unref?.(); }),
  ]).finally(() => clearTimeout(timer));
  if (!out) return null;
  return lastTurnOf(out.t?.messages)?.openedBy?.text;
}

/**
 * A prompt just came in on `sessionId` (server.ts session:permission-request): tell the tasks whose
 * notes started its turn. Best effort and never throws: a notice that cannot go leaves the prompt
 * where it already is, in the user's Needs you, and the CLI's next re-ask tries again.
 */
export async function tellWakersOfPrompt(input: {
  sessionId: string; taskId?: string; requestId: string; toolName: string;
}): Promise<{ told: string[] }> {
  if (told.has(input.requestId) || telling.has(input.requestId)) return { told: [] };
  telling.add(input.requestId);
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    // A failed read throws to the catch below: the next re-ask tries again (never settled as "no task").
    const taskId = input.taskId || (await getSessionByClaudeId(input.sessionId))?.taskId;
    if (!taskId) return settled(input.requestId, []);
    const opener = await openingLine(input.sessionId);
    if (opener === null) return { told: [] };
    const wakers = turnWakersOf(opener, taskId);
    if (wakers.length === 0) return settled(input.requestId, []);
    const { listTasks } = await import('../task-manager.js');
    const everything = await listTasks();
    const task = everything.find((t) => t.id === taskId);
    if (!task || task.phase === 'COMPLETE') return settled(input.requestId, []);
    const { pendingRequestsForTarget } = await import('../session-requests.js');
    const pending = await pendingRequestsForTarget({ sessionId: input.sessionId, taskId }).catch(() => []);
    const { standsAbove } = await import('./ask-answer.js');
    const { taskNewsTarget, sendTaskNews } = await import('../task-news.js');
    const { NOTICE_SOURCE } = await import('./subtask-notices.js');
    const sent: string[] = [];
    for (const w of wakers) {
      // An asker with an open request hears the request's own notice that its target waits on a
      // human (session-hooks/builtins.ts session-request-watch). A parent is told here all the same:
      // its subtask notice "blocked" only rides its next turn, and an idle parent would never hear it.
      if (pending.some((r) => (w.requestId && r.id === w.requestId) || (w.sessionId && r.fromSessionId === w.sessionId))) continue;
      const waker = everything.find((t) => t.id === w.taskId);
      if (!waker || waker.phase === 'COMPLETE') continue;
      const target = await taskNewsTarget(waker.id);
      if (!target) continue;
      const text = wokenPromptNoticeText({ task: { id: task.id, title: task.title }, toolName: input.toolName, leads: standsAbove(waker, task, everything) });
      await sendTaskNews(NOTICE_SOURCE, target.sessionId, text, waker.id, `woken-prompt-${input.requestId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64)}`);
      sent.push(waker.id);
    }
    if (sent.length > 0) log.session.info('a prompt in a turn another task started was told to that task', { sessionId: input.sessionId, taskId, tool: input.toolName, wakers: sent });
    return settled(input.requestId, sent);
  } catch (err) {
    log.session.warn('the task that woke a session was not told of its prompt', { sessionId: input.sessionId, error: err instanceof Error ? err.message : String(err) });
    return { told: [] };
  } finally {
    telling.delete(input.requestId);
  }
}

/** The prompt is decided for good: its re-asks tell nobody again. */
function settled(requestId: string, sent: string[]): { told: string[] } {
  told.add(requestId);
  if (told.size > 2000) told.delete(told.values().next().value!);
  return { told: sent };
}
