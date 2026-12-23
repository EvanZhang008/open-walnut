/**
 * A status line never asks him to decide (2026-11-24, the threads inspection: four live cards in
 * Done asked him to decide, written by status lines, with no buttons and nothing in his Needs you;
 * one asked him to answer again after he had answered five times). A line writes a thread's state
 * and summary, and no line writes needs (it carries no options and no user_kind), so an ask said in
 * one reads as a result. The line is not written (status-threads.ts planThreadWrites), and the next
 * question names the thread and says where a decision goes: FOR_USER_ASK for a task, a thread_update
 * into needs for an Org node. Kept in memory: after a restart the next such line is caught again.
 */
import { asksHimNow } from '../org/thread-summary-content.js';
import { cutEnd } from '../text-cut.js';
import { ridingLine, unrideLine } from './status-riding.js';

/** How long a dropped line is named in the questions that follow. */
const NAMED_MS = 24 * 3_600_000;
const TASKS_MAX = 500;

const asked = new Map<string, Map<string, number>>();

/** Record the threads whose line was dropped for asking, and forget the ones that got a line written. */
export function noteLineAsks(taskId: string, dropped: readonly string[], written: readonly string[], now = Date.now()): void {
  const cur = asked.get(taskId) ?? new Map<string, number>();
  for (const id of written) cur.delete(id);
  for (const id of dropped) cur.set(id, now);
  if (cur.size) asked.set(taskId, cur); else asked.delete(taskId);
  if (asked.size > TASKS_MAX) asked.delete(asked.keys().next().value!);
}

/**
 * The task's threads whose last line asked him and was dropped, newer than NAMED_MS. `threads`: the
 * task's threads as read now; a mark of one closed, moved or gone since is forgotten (review
 * 2026-11-25: a mark nothing cleared was asked about at every reminder for a day).
 */
export function linesThatAsked(taskId: string, now = Date.now(), threads?: ReadonlyArray<{ id: string; closed?: unknown; movedTo?: unknown }>): Set<string> {
  const cur = asked.get(taskId);
  if (cur && threads) {
    const open = new Set(threads.filter((t) => !t.closed && !t.movedTo).map((t) => t.id));
    noteLineAsks(taskId, [], [...cur.keys()].filter((id) => !open.has(id)), now);
  }
  return new Set([...(asked.get(taskId) ?? new Map<string, number>())].filter(([, at]) => now - at <= NAMED_MS).map(([id]) => id));
}

/** The mark beside such a thread in the question. */
export const ASKED_MARK = 'your last line asked the user to decide and was not written';
/** The mark beside a thread whose stored card asks him to decide outside needs (an older build wrote it; status-thread-pick.ts asks it first). */
export const CARD_ASKS_MARK = 'its card asks the user to decide, with no buttons and outside his Needs you';

/** The rule the question adds when a listed thread carries ASKED_MARK. */
export function askedRule(org: boolean, oneCard: boolean): string {
  const where = org
    ? 'a thread_update into needs, with user_kind and options when he picks among choices'
    : `FOR_USER_ASK, with FOR_USER_ASK_OPTIONS when he picks among choices${oneCard ? ' and FOR_USER_ASK_THREAD: <ref>' : ''}`;
  return `A line that asks the user to decide is never written: his card would read it as a result with no buttons. Ask a decision that still waits on ${where}, and give each marked thread a line with its result only.`;
}

/**
 * The listed threads with their marks: a card line the turn's end refused (`refused`, its text), a
 * line dropped for asking (`asked`), else a card stored asking him outside needs (`cardAsks`: an
 * older build wrote it, and only a line or a thread_update can fix it, so the question names it). Pure.
 */
export function markAsks<T extends { id: string; state: string; reply?: string }>(listed: readonly T[], dropped: ReadonlySet<string>, refused: ReadonlyMap<string, string> = new Map()): Array<T & { asked?: boolean; cardAsks?: boolean; refused?: string }> {
  return listed.map((t) => {
    // A card line the turn's end did not write is asked first, like a dropped line, with why on its row.
    const why = refused.get(t.id);
    if (why) return { ...t, asked: true, refused: why };
    return dropped.has(t.id) ? { ...t, asked: true } : t.state !== 'needs' && asksHimNow(t.reply) ? { ...t, cardAsks: true } : t;
  });
}

/** How many decisions already up the question quotes, and how much of each. */
const UP_MAX = 3;
const UP_ASK_MAX = 160;

/**
 * The question's part on the decisions the task's own threads already carry in needs
 * (org/card-decision.ts askedOnThreads; a card line put them up): '' for none. 2026-11-25: a
 * session that had put a decision up with its line said it again as FOR_USER_ASK, and he saw it
 * twice. The question says it is up, so the session need not say it twice. Said again all the same,
 * the session names the card's decision id (FOR_USER_ASK_ID), and Walnut keeps it on the thread
 * only by that id (askOnNeedsThread), however it was worded (review 2026-11-25, N2: "Wood or
 * plastic for the compost bin?" and "Should the compost bin be wood or plastic?" are one decision
 * that no strict word rule joins). A card holding your ask's id by likeness of words only (2026-12-15)
 * is listed with that id and its one door, the card line naming it (M2 of that review). Pure.
 */
export function decisionsUpPart(asks: ReadonlyArray<{ ask: string; id?: string; byWords?: string; thread?: string }>): string {
  const quoted = asks.slice(0, UP_MAX).map((a) => {
    const w = a.ask.replace(/\s+/g, ' ').trim();
    // An id it holds only because its words look like your ask's joins nothing (org/ask-alike.ts): its door is named.
    const id = a.id ? ` (${a.id})` : a.byWords ? ` (${a.thread ? `${a.thread}, ` : ''}not yet ${a.byWords}: if it is that decision, its card line with decision="${a.byWords}")` : '';
    return `"${w.slice(0, cutEnd(w, UP_ASK_MAX))}"${id}`;
  });
  if (!quoted.length) return '';
  return `\nYour threads' cards already ask him: ${quoted.join('; ')}. A decision up there stays out of FOR_USER_ASK, which is for another decision only (your earlier ask too, once a card asks it); named there anyway, FOR_USER_ASK_ID is that card's id. FOR_USER_STATE is needs-you while one waits on him.`;
}

/** The decisions set aside while he asks about them (org/card-decision.ts asideOnThreads): asked nowhere, decided by nobody but him. '' for none. */
export function asidePart(asks: ReadonlyArray<{ ask: string; id?: string }>): string {
  const quoted = asks.slice(0, UP_MAX).map((a) => { const w = a.ask.replace(/\s+/g, ' ').trim(); return `"${w.slice(0, cutEnd(w, UP_ASK_MAX))}"${a.id ? ` (${a.id})` : ''}`; });
  return quoted.length ? `\nSet aside while he asks about it, still his to decide: ${quoted.join('; ')}. Never in FOR_USER_ASK, and no reason for needs-you: its card line puts it back with his answer. His silence is no yes.` : '';
}

/** How much of the card's question the told line quotes. */
const TOLD_ASK_MAX = 160;

/**
 * The one line a session hears when its report's ask looks like an open card's decision, whichever
 * of the two paths saw it first (org/ask-alike.ts tellAlikeAsk: status-riding.ts rideLine, and the
 * card's row of the next question). It names the side question's field, so it lives here. `askId`:
 * the task's decision id, given only for a card the task's own session put up, whose line may name it.
 */
export function alikeAnswerText(thread: string, cardAsk: string, askId?: string): string {
  const w = cardAsk.replace(/\s+/g, ' ').trim();
  const join = askId ? `its card line with decision="${askId}" makes them one, or ` : '';
  return `Your report's ask looks like the decision ${thread}'s card asks ("${w.length > TOLD_ASK_MAX ? `${w.slice(0, TOLD_ASK_MAX - 1)}…` : w}"): if it is that one, ${join}leave it out of FOR_USER_ASK, the card asks him; if another, nothing.`;
}

/**
 * Card lines the turn's end did not write, waiting to be told on their thread's row of the next
 * status question (org/reply-card-told.ts). Each is told once: it rides the session's next message
 * under its `ride` key as well, and whichever comes first tells it; the other path then says nothing.
 */
type RefusedPart = { ride: string; text: string };
const refusedRows = new Map<string, Map<string, { sid: string; parts: RefusedPart[]; at: number }>>();

export function noteRefusedRow(taskId: string, threadId: string, sid: string, part: RefusedPart, now = Date.now()): void {
  const cur = refusedRows.get(taskId) ?? new Map<string, { sid: string; parts: RefusedPart[]; at: number }>();
  const had = cur.get(threadId);
  // Another refusal for the same thread and session: one row says them all.
  const parts = had && had.sid === sid ? [...had.parts.filter((p) => p.ride !== part.ride), part] : [part];
  cur.set(threadId, { sid, parts, at: now });
  refusedRows.set(taskId, cur);
  if (refusedRows.size > TASKS_MAX) refusedRows.delete(refusedRows.keys().next().value!);
}

/**
 * What the question asked of `sid` says on each thread's row: the refusals still riding its next
 * message (one a message told already is forgotten here). Read before the question is built.
 */
export function refusedRowsFor(taskId: string, sid: string | undefined, now = Date.now()): Map<string, string> {
  const out = new Map<string, string>();
  const cur = refusedRows.get(taskId);
  if (!cur) return out;
  for (const [id, r] of cur) {
    r.parts = now - r.at > NAMED_MS ? [] : r.parts.filter((p) => ridingLine(r.sid, p.ride) !== undefined);
    if (!r.parts.length) { cur.delete(id); continue; }
    if (r.sid === sid) out.set(id, r.parts.map((p) => p.text).join(' '));
  }
  if (!cur.size) refusedRows.delete(taskId);
  return out;
}

/** The question asked of `sid` listed these threads with their refusals: told, so nothing rides for them any more. */
export function toldOnRows(taskId: string, sid: string | undefined, listed: readonly string[]): string[] {
  const cur = refusedRows.get(taskId);
  if (!cur || !sid) return [];
  const told = listed.filter((id) => cur.get(id)?.sid === sid);
  forgetRefusedRows(taskId, sid, told);
  return told;
}

/** Lines for these threads were written since: what still rides about them is no news, and goes. */
export function forgetRefusedRows(taskId: string, sid: string, written: readonly string[]): void {
  const cur = refusedRows.get(taskId);
  if (!cur) return;
  for (const id of written) {
    const r = cur.get(id);
    if (!r || r.sid !== sid) continue;
    for (const p of r.parts) unrideLine(sid, p.ride);
    cur.delete(id);
  }
  if (!cur.size) refusedRows.delete(taskId);
}

/** The mark on a thread's row whose card line was not written, and the rule the question adds once for them. */
export const refusedMark = (text: string): string => `your card line was not written: ${text.slice(0, cutEnd(text, REFUSED_SHOWN_MAX))}`;
export const REFUSED_RULE = 'A thread whose card line was not written: its line here says where it stands, and the fix its mark names goes in your next reply.';
const REFUSED_SHOWN_MAX = 480;

/** Tests only. */
export function resetLineAsks(): void {
  asked.clear();
  refusedRows.clear();
}
