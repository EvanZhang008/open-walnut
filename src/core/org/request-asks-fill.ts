/**
 * The one plain line of a question asked before threads_request_response was on, added later
 * (RequestFields.asks, the head of its Request on the card). From then on the agent that answers writes
 * it on its card line (request-words-write.ts); the questions before it have none, so their cards open on
 * his long words. Someone who read the thread writes the lines, and this puts them there.
 *
 * It adds that line and touches nothing else: his words, the replies, what he read and the order stay. A
 * line goes only on a question whose Request has none, so a head he has read is never reworded. Undo
 * takes off exactly the lines it is given, and only where they still stand as written: give it the lines a
 * write answered as `written`, and an agent's own line is never taken. No mark and no time
 * moves; the page that shows the card is told, so it draws the line at once.
 */
import { aboutText, asksLine } from '../../lib/card-said-places.js';
import { askedKey, requestRoots, writeTitles } from './request-titles.js';
import { Edit } from './thread-requests-edit.js';
import { isPointerThread } from './thread-requests.js';
import type { OrgThread } from './threads-model.js';

/** `about`: its Request's description, put on and taken off with the line. */
export interface QuestionLine { message: string; asks: string; about?: string }
/** Why a line was left out: no question of his by that id, an empty line, one over ASKS_MAX (it would be cut mid-sentence), its Request has a line, or (undo) its line is another by now. */
export type LineLeft = { message: string; why: 'no_question' | 'empty' | 'too_long' | 'has_line' | 'not_this_line' };
export interface LinesDone { written: string[]; left: LineLeft[] }

/** `t` with each of `lines` on its question (or, `undo`, off it), and what was written and left. Itself when nothing was. Pure. */
export function withQuestionLines(t: OrgThread, lines: readonly QuestionLine[], undo = false): { t: OrgThread } & LinesDone {
  const e = new Edit(t);
  // Every message of one Request: those of its number, and those of each question grouped with it.
  const rootOf = requestRoots(e);
  const lined = new Set(e.msgs.filter((m) => askedKey(m) && m.asks?.trim()).map(rootOf));
  const written: string[] = [];
  const left: LineLeft[] = [];
  for (const { message, asks, about } of lines) {
    const i = e.msgs.findIndex((m) => m.id === message);
    const m = e.msgs[i];
    const line = asksLine(asks);
    const why = !askedKey(m) ? 'no_question' : !line ? 'empty' : line !== asks.replace(/\s+/gu, ' ').trim() ? 'too_long' : undo ? (m!.asks === line ? null : 'not_this_line') : lined.has(rootOf(m!)) ? 'has_line' : null;
    if (why) { left.push({ message, why }); continue; }
    if (!undo) lined.add(rootOf(m!));
    const its = undo ? undefined : about?.trim() ? aboutText(about) : m!.asksAbout;
    e.setMessage(i, { asks: undo ? undefined : line, ...(its !== m!.asksAbout ? { asksAbout: its } : {}) });
    written.push(message);
  }
  return { t: e.t, written, left };
}

/**
 * The same, written on `taskId`'s open thread; answers what was written and left. Written as every
 * title is (request-titles.ts writeTitles): it changes no word, number or read mark. Undo works on a closed thread
 * too, and finds each message wherever the node holds it now (a question split out took its line along).
 */
export async function writeQuestionLines(taskId: string, threadId: string, lines: readonly QuestionLine[], undo = false): Promise<LinesDone & { thread: string }> {
  const out: LinesDone & { thread: string } = { thread: threadId, written: [], left: [] };
  await writeTitles(taskId, threadId, (home, read) => {
    // The step may run again on a fresh read: the answer is the last run's.
    Object.assign(out, { thread: home.id, written: [], left: [] });
    const changed = new Map<OrgThread, OrgThread>();
    const put = (t: OrgThread, own: readonly QuestionLine[]) => {
      const got = withQuestionLines(t, own, undo);
      if (got.t !== t) changed.set(t, got.t);
      out.written.push(...got.written);
      out.left.push(...got.left);
    };
    const here = new Set(home.messages.map((m) => m.id));
    const away = undo ? lines.filter((l) => !here.has(l.message)) : [];
    put(home, lines.filter((l) => !away.includes(l)));
    for (const l of away) put(read.threads.find((t) => !isPointerThread(t) && t.messages.some((m) => m.id === l.message)) ?? home, [l]);
    return changed;
  }, { closedToo: undo });
  return out;
}
