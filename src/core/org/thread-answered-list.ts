/**
 * His messages that read as "nobody answered yet" and are not, named one by one after each was read (step `answered_by`
 * of thread-one-shape-run.ts):
 * - with a `reply`: that reply of the node, stored under another request of the same thread, answers this message too. It
 *   takes the number of the message's request into its own `for`, as a reply written to several requests holds them;
 * - without one: the message asked for nothing (thanks, half a sentence), and holds that itself (ThreadMessage.asksNothing); it
 *   may be one that only its words keep from waiting (settledByWords), so that the mark says it and no reader need go by them;
 * - with `did_ask`: it holds that and is not so (2026-12-29: ten of fifteen marks, read again by their meaning, were his yes to
 *   something or a question), so the mark goes, on a closed thread too; with a `reply`, that one answers it, as above;
 * - with `not_by`: its `reply`, said before it, was put down as its answer (earlyAnswers), so that goes, and what it hid waits again.
 * Nothing else is written: no word, no act, no read mark, no time. Pure.
 *
 * Refused, and named with why: a message or a reply that is not on the thread, a closed thread, a message with no number,
 * a reply of another node's numbering or of the message's own request, a message that waits for nothing already, one that
 * would wait on with this answer (a reply that only says "on it"; a message still on its way), and an answer that would
 * end the wait of another message the list does not name (two messages of one number). A reply said before the message is refused
 * too: it is no answer to it, and his next question, filed in that same request, would count as answered by it. With `did_ask`: a message with no mark, one
 * its `reply` does not answer once no reader goes by its words, and one whose mark kept another message waiting or not.
 */
import { requestKey, requestsOf, type RequestThread } from './thread-requests.js';
import { asksAnswer } from './thread-answer-facts.js';
import { readsAsPlainReaction } from './plain-reaction.js';
import { statusItemsOf, type Status5Thread } from './thread-status5.js';
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';
import type { OrgThread } from './threads-model.js';

/** `reply`: the one that answers the message; none: the message asked for nothing. `did_ask`: it asked for something, and is marked as if not. */
export interface AnsweredItem { thread: string; message: string; reply?: string; did_ask?: true; /** `reply` is no answer to it, for it was said before it. */ not_by?: true }
/** A reply that is stored as the answer to a request whose every message came after it: `message`, the first of them. */
export interface EarlyAnswer { message: string; reply: string }
/** A message of his that waits for no answer only because its words are on the list of plain reactions; `no_number`: in no Request yet. */
export interface ByWords { message: string; at: string; open: boolean; no_number?: true }
export const NOT_ANSWERED = ['message_not_found', 'reply_not_found', 'closed', 'no_number', 'another_node', 'same_request', 'reply_before_message', 'not_waiting', 'still_waits', 'answers_more', 'not_marked', 'moves_another', 'not_its_answer', 'reply_after_message'] as const;
type Named = Omit<AnsweredItem, 'thread'>;
export interface Answered {
  made: Raw; done: Array<Named & { /** With `did_ask`: it waits for an answer now, or will once no reader goes by its words (on a closed thread: once it is open), or may once the thread's next write gives it the number it has not. */ waits?: 'now' | 'by_meaning' | 'once_numbered'; /** With `not_by`: his messages of that request that wait again. */ again?: string[] }>; refused: Array<Named & { why: (typeof NOT_ANSWERED)[number] }>;
  /** How many of his messages wait for an answer no more, less those that wait again. */
  ended: number;
}

/** His messages on `t` nobody answered yet, by id. */
const waiting = (t: unknown): Set<string> => new Set(statusItemsOf(t as Status5Thread).filter((x) => x.owed).flatMap((x) => x.boxes ?? []));

/** The request `v` is the one his message is numbered in. */
const sameOne = (v: { no?: number; node?: string }, its: { no?: number; node?: string }): boolean => v.no !== undefined && its.no !== undefined && requestKey(v.no, v.node) === requestKey(its.no, its.node);

/** `kept` with other words on his message `id`, a question to every reader: whether it waits by all else that is stored of it. */
const QUESTION = 'What then?';
const asking = (kept: Raw, id: string): Raw => withHeads(kept, (h) => (h.id === id ? { ...h, text: QUESTION } : h));
/** A closed thread as it would be open. */
const openAs = (kept: Raw): Raw => { const { closed: _closed, ...open } = kept; return open; };

/** The mark off his message, and his `reply` its answer where another request holds it. */
function asksAgain(kept: Raw, x: Named, no: number | undefined, elsewhere: boolean, closed: boolean, read: ReadBy): { made: Raw; waits?: 'now' | 'by_meaning' | 'once_numbered'; no?: (typeof NOT_ANSWERED)[number] } {
  const bare = withHeads(kept, (h) => { if (h.id !== x.message || h === kept.opener) return h; const { asksNothing: _mark, ...rest } = h; return rest; });
  const made = x.reply !== undefined && elsewhere ? withAnswer(bare, x, no) : bare, on = (raw: Raw): Set<string> => waiting(read(openAs(raw)));
  const was = on(kept), now = on(made), ever = on(asking(made, x.message)).has(x.message);
  if ([...new Set([...was, ...now])].some((id) => id !== x.message && was.has(id) !== now.has(id))) return { made: kept, no: 'moves_another' };
  if (x.reply !== undefined && ever) return { made: kept, no: 'still_waits' };
  return { made, ...(now.has(x.message) && !closed ? { waits: 'now' as const } : ever ? { waits: 'by_meaning' as const } : no === undefined ? { waits: 'once_numbered' as const } : {}) };
}

/**
 * His messages on `t` (stored: `kept`) that would wait for an answer if no reader went by their words (plain-reaction.ts): no mark says that
 * they ask for nothing. A closed thread reads as it would open. Pure.
 */
export function settledByWords(kept: Raw, t: OrgThread, read: ReadBy): ByWords[] {
  const its = t.messages.filter((m) => !m.asksNothing && readsAsPlainReaction(m.text) && asksAnswer({ ...m, text: QUESTION }));
  if (!its.length) return [];
  const raw = openAs(kept), now = waiting(read(raw));
  const waits = (m: OrgThread['messages'][number]): boolean => !now.has(m.id) && waiting(read(asking(raw, m.id))).has(m.id);
  return its.filter(waits).map((m) => ({ message: m.id, at: m.at, open: !t.closed, ...(m.req === undefined ? { no_number: true as const } : {}) }));
}

/** Every such reply of `t`: it can answer nothing said later, and it hides his next question in that request. Pure. */
export function earlyAnswers(t: { messages: ReadonlyArray<{ id: string; at: string; req?: number; reqNode?: string }> }): EarlyAnswer[] {
  const its = (no: number, node?: string) => t.messages.filter((m) => m.req === no && (m.reqNode ?? '') === (node ?? ''));
  return requestsOf(t as unknown as RequestThread).flatMap((v) => (v.derived ? [] : v.replies.flatMap((r) => (r.for ?? []).flatMap((no) => {
    const asked = its(no, v.node).sort((a, b) => a.at.localeCompare(b.at));
    return r.id && asked.length && asked[0]!.at > r.at ? [{ message: asked[0]!.id, reply: r.id }] : [];
  }))));
}

/** `at`: the run's time, on each mark. */
export function answeredList(kept: Raw, items: readonly AnsweredItem[], read: ReadBy, at: string): Answered {
  const out: Answered = { made: kept, done: [], refused: [], ended: 0 };
  const t = read(kept), closed = !!t?.closed, was = t && !closed ? waiting(t) : new Set<string>();
  const views = t ? requestsOf(t as unknown as RequestThread) : [];
  const numberOf = (id: string): { no?: number; node?: string } | undefined => { const m = t?.messages.find((x) => x.id === id); return m && { no: m.req, node: m.reqNode }; };
  const early = t && items.some((x) => x.not_by) ? earlyAnswers(t) : [];
  const byWords = new Set(t && !closed && items.some((x) => x.reply === undefined && !x.did_ask) ? settledByWords(kept, t, read).map((x) => x.message) : []);
  const isMarked = (id: string): boolean => !!t?.messages.find((x) => x.id === id && x.asksNothing);
  const why = ({ message, reply, did_ask, not_by }: Named): (typeof NOT_ANSWERED)[number] | null => {
    const its = numberOf(message);
    if (!its) return 'message_not_found';
    if (not_by) {
      const r = views.flatMap((v) => (v.derived || (v.node ?? '') !== (its.node ?? '') ? [] : v.replies)).find((x) => x.id === reply);
      return !r || its.no === undefined || !r.for?.includes(its.no) ? 'not_its_answer' : early.some((x) => x.reply === reply && numberOf(x.message)!.no === its.no) ? null : 'reply_after_message';
    }
    const under = reply === undefined ? undefined : views.find((v) => !v.derived && v.replies.some((r) => r.id === reply));
    if (reply !== undefined && !under) return 'reply_not_found';
    if (did_ask ? !isMarked(message) : closed) return did_ask ? 'not_marked' : 'closed';
    if (under && !(did_ask && sameOne(under, its))) {
      if (its.no === undefined) return 'no_number';
      if ((under.node ?? '') !== (its.node ?? '')) return 'another_node';
      if (sameOne(under, its)) return 'same_request';
      if (under.replies.find((r) => r.id === reply)!.at < t!.messages.find((x) => x.id === message)!.at) return 'reply_before_message';
    }
    return did_ask || was.has(message) || (reply === undefined && byWords.has(message)) ? null : 'not_waiting';
  };
  const go: Named[] = [];
  for (const { message, reply, did_ask, not_by } of items) { const x: Named = { message, ...(reply !== undefined ? { reply } : {}), ...(did_ask ? { did_ask } : {}), ...(not_by ? { not_by } : {}) }, no = why(x); if (no) out.refused.push({ ...x, why: no }); else go.push(x); }
  const named = new Set(go.map((x) => x.message));
  let now = was;
  for (const x of go) {
    if (x.not_by) {
      const its = numberOf(x.message)!, made = withHeads(out.made, (h) => ({ ...h, ...(repliesIn(h).some((r) => r.id === x.reply) ? { replies: (h.replies as unknown[]).map((r) => (isRaw(r) && r.id === x.reply ? without(r, its.no!) : r)) } : {}) }));
      const of = (raw: Raw): Set<string> => waiting(read(openAs(raw))), was1 = of(out.made), left = of(made), again = [...left].filter((id) => !was1.has(id));
      // It hid none but his own messages of that request, and nothing else waits less.
      if ([...was1].some((id) => !left.has(id)) || again.some((id) => !sameOne(numberOf(id) ?? {}, its))) { out.refused.push({ ...x, why: 'moves_another' }); continue; }
      out.made = made; out.done.push({ ...x, ...(again.length ? { again } : {}) }); now = closed ? was : left;
      continue;
    }
    if (x.did_ask) {
      const its = numberOf(x.message)!, under = views.find((v) => !v.derived && v.replies.some((r) => r.id === x.reply)), a = asksAgain(out.made, x, its.no, !!under && !sameOne(under, its), closed, read);
      if (a.no) { out.refused.push({ ...x, why: a.no }); continue; }
      out.made = a.made; out.done.push({ ...x, ...(a.waits ? { waits: a.waits } : {}) }); now = closed ? was : waiting(read(a.made));
      continue;
    }
    const made = withAnswer(out.made, x, numberOf(x.message)!.no, { by: 'list', at }), left = waiting(read(made));
    const no = left.has(x.message) ? 'still_waits' : [...now].some((id) => !left.has(id) && !named.has(id)) ? 'answers_more' : null;
    // One refused is on the list no more: no other answer may end its wait unsaid.
    if (no) { out.refused.push({ ...x, why: no }); named.delete(x.message); continue; }
    out.made = made; out.done.push(x); now = left;
  }
  out.ended = was.size - now.size;
  return out;
}

/** The reply `r`, no answer to request `no` any more. */
function without(r: Raw, no: number): Raw {
  const { for: its, ...rest } = r, left = (its as number[]).filter((n) => n !== no);
  return left.length ? { ...r, for: left } : rest;
}

/** `kept` with the one fact of `x` on it. */
const withAnswer = (kept: Raw, { message, reply }: Named, no: number | undefined, mark?: { by: string; at: string }): Raw => withHeads(kept, (h) => {
  if (reply === undefined) return h.id === message && h !== kept.opener ? { ...h, asksNothing: mark ?? true } : h;
  if (!repliesIn(h).some((r) => r.id === reply)) return h;
  return { ...h, replies: (h.replies as unknown[]).map((r) => (isRaw(r) && r.id === reply ? { ...r, for: [...new Set([...(Array.isArray(r.for) ? r.for : []), no])] } : r)) };
});
