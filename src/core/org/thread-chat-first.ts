/**
 * His chat message is chat until a line of the node's takes it (experiment threads_chat_first, part 2
 * of threads_agent_files; 2026-12-16, a lead counted 6 placement asks for 7 of his messages). Filing
 * still opens a provisional thread for it (thread-one-matter.ts forNowMark, `chatOnly` beside `forNow`),
 * so it has its id, its number and its place in Pending triage while its turn runs. The node is asked
 * nothing about it (thread-capture.ts hint, thread-rules.ts AGENT_FILES_TAG_RULE), the Stop check holds
 * nothing for it (thread-for-now.ts forNowAtStop) and no judge reads it. At the turn end that read it
 * (thread-for-now.ts settleForNow hands each such thread here), by the turn's lines alone
 * (thread-agent-files.ts placeTurn):
 *  - a line names it: opened, its marks go and it is a card;
 *  - the turn's lines write one thread: it joins that one, as the node's merge line would
 *    (threads-store.ts mergeThread with the reply's turn, so its words read answered there);
 *  - else it is chat: the thread is removed (his words stay in the chat and, for Main and a lead too,
 *    in the unanswered-message record: sessions/user-asks.ts), and the session's next message says
 *    once which messages it left (chatLeftLine). A thread that gained anything since (his Follow up,
 *    the node's line or summary, another thread joined or hung under it) only loses its marks.
 * Only a thread with the `chatOnly` mark is ever removed, and only here
 * (tests/core/org/thread-followup-joins-doors-guard.test.ts). Never throws.
 */
import { log } from '../../logging/index.js';
import type { CardTag } from '../../lib/card-tag.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';
import { chatLeftLine, placeTurn } from './thread-agent-files.js';
import { waitsOnHisDecision } from './thread-one-matter.js';
import type { ForNowTurn } from './thread-for-now.js';

/** A thread still as a turn end may remove it: chat only, open, his chat messages alone (`ids`, as read), nothing of the node's on it, nothing joined or hung under it. Pure. */
export function stillChat(threads: readonly OrgThread[], t: OrgThread, ids: readonly string[]): boolean {
  if (!t.forNow || !t.chatOnly || t.closed || t.mergedInto || t.movedTo || t.apart || t.branchOf) return false;
  if (t.messages.length !== ids.length || t.messages.some((m, i) => m.id !== ids[i] || m.via !== 'chat')) return false;
  // The chat reply stored on his message (thread-answers.ts) is the chat's own: it stays in the chat, so it keeps nothing here.
  if (t.replyAt || t.reply || t.lineReplyAt || t.opener) return false;
  return !threads.some((x) => x.mergedInto?.id === t.id || x.branchOf?.id === t.id);
}

/** His messages of `t` the reminder names: their number (#n) and words. Pure. */
const leftOf = (t: OrgThread): Array<{ req?: number; text: string }> =>
  t.messages.map((m: ThreadMessage) => ({ ...(m.req !== undefined && !m.reqNode ? { req: m.req } : {}), text: m.text }));

/** The riding key of one turn end's reminder: one per end, so it rides once. */
export const chatLeftKey = (sid: string, upTo: string): string => `chat-left:${sid}:${upTo}`;

/**
 * Settle the chat-only threads `marked` this end hands over (thread-for-now.ts settleForNow), by
 * `lines`, the turn's lines as they name the threads now, over `threads` as read. `clear`: the marks
 * of these ids go (thread-for-now.ts writeMarks). Never throws.
 */
export async function settleChatFirst(input: ForNowTurn, threads: readonly OrgThread[], lines: readonly CardTag[], marked: readonly OrgThread[], clear: (ids: string[]) => Promise<unknown>): Promise<void> {
  try {
    const row = (provisional: string, more: Record<string, unknown>) => log.task.info('one matter: placed', { taskId: input.taskId, provisional, stopRan: input.stopRan, chatFirst: true, ...more });
    const { unreadByTurn } = await import('./thread-for-now.js');
    const places = placeTurn(threads, lines, marked);
    const opened: string[] = [];
    const chat: OrgThread[] = [];
    for (const t of marked) {
      const place = places.get(t.id) ?? { how: 'chat' as const };
      if (place.how === 'opened') { opened.push(t.id); row(t.id, { by: 'session', how: 'opened', kept: t.id }); }
      // Still queued, or filed after the end: the turn that reads it places it.
      else if ((!input.after || t.forNow! > input.after) && unreadByTurn(t, input.turn)) row(t.id, { by: 'none', how: 'unread', kept: t.id });
      else if (place.how === 'join' && await joinTurn(input, t, place.into)) row(t.id, { by: 'session', how: 'turn', kept: place.into });
      else chat.push(t);
    }
    if (opened.length) await clear(opened);
    if (chat.length) await leaveAsChat(input, chat, row);
  } catch (err) {
    log.task.warn('one matter: chat-only threads of his were not settled', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * `t` joins `into`, the one thread the turn's lines write, as a merge line of the node's would, with
 * the reply's turn (its words there read answered: thread-question.ts mergedState). Checked inside the
 * write: `t` still chat only with the messages read, `into` still open and not waiting on his decision,
 * so the store never refuses it (a refused join would be kept as a join for later: thread-join-due.ts).
 * Answers whether it joined.
 */
async function joinTurn(input: ForNowTurn, t: OrgThread, into: string): Promise<boolean> {
  const ids = t.messages.map((m) => m.id);
  try {
    const store = await import('./threads-store.js');
    await store.mergeThread(input.taskId, t.id, into, `task:${input.taskId}`, {
      replyTurn: input.turn,
      when: (cur) => {
        const p = cur.threads.find((x) => x.id === t.id);
        const x = cur.threads.find((y) => y.id === into);
        return !!p && !!x && !!p.chatOnly && !!p.forNow && p.messages.length === ids.length && p.messages.every((m, i) => m.id === ids[i])
          && !x.closed && !x.mergedInto && !x.movedTo && !waitsOnHisDecision(x);
      },
    });
    return true;
  } catch (err) {
    log.task.info('one matter: a chat-only thread did not join the turn\'s thread', { taskId: input.taskId, provisional: t.id, into, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

/** One locked write: each of `chat` still as read goes (stillChat), any other loses its marks and stays a card; then the reminder rides once. */
async function leaveAsChat(input: ForNowTurn, chat: readonly OrgThread[], row: (id: string, more: Record<string, unknown>) => void): Promise<void> {
  const read = new Map(chat.map((t) => [t.id, t.messages.map((m) => m.id)] as const));
  const store = await import('./threads-store.js');
  const { gone, kept } = await store.writeThreadsFor(input.taskId, (cur) => {
    const out = { gone: [] as OrgThread[], kept: [] as string[] };
    const threads = cur.threads.flatMap((t) => {
      const ids = read.get(t.id);
      if (!ids || !t.forNow || !t.chatOnly) return [t];
      if (stillChat(cur.threads, t, ids)) { out.gone.push(t); return []; }
      out.kept.push(t.id);
      const { forNow: _f, chatOnly: _c, ...rest } = t;
      return [rest as OrgThread];
    });
    const n = out.gone.length + out.kept.length;
    return { file: { ...cur, threads }, out, ...(n ? { changed: { kind: 'swept' as const } } : {}) };
  });
  for (const t of gone) row(t.id, { by: 'none', how: 'chat' });
  for (const id of kept) row(id, { by: 'none', how: 'own', kept: id });
  const line = chatLeftLine(gone.flatMap(leftOf));
  if (!line) return;
  const { rideLine } = await import('../sessions/status-riding.js');
  rideLine(input.sessionId, chatLeftKey(input.sessionId, input.turn.upTo), line);
}
