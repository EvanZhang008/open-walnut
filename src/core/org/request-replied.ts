/**
 * What his words typed in a box of a card reply to: the whole Request that box is in, as the card draws it
 * (request-groups.ts), never only the message they name: a reply to a Request handles what stood in it. Each message of the
 * node he had before him there is read by them (hadBefore: never one filed after his card was drawn, nor one he put aside
 * until later), and what came after his words is his to read. Another Request of the thread is not touched.
 *
 * Which decision they answer: words that name none (a Reply, the foot of the card) answer each one that waits in that Request
 * and he had before him; the one whose option they name holds that pick, and an option two of them offer picks none
 * (OnQuestion.several). Words typed in a decision's own field, in the Reply of one he answered (`pressedReply`, the message that asked
 * it), and a press on an option, name that decision and are about it
 * alone: another decision there waits on. An id no message of the card holds answers nothing.
 *
 * Asked by the write of his words (threads-model.ts fileMessage, for the old read marks and the state), by the requests
 * layer (thread-requests-write.ts boxReplies, boxAsk), and by the page before the server answers (web thread-drawn-now.ts).
 *
 * None, so these act as they did: his act on a reply, Acknowledge, a Branch out, words
 * an agent or an automation wrote, and words in no box of a Request (the chat, the thread as a whole, the summary alone). Pure.
 */
import { BRANCH_OUT, drewNot } from './box-ref.js';
import { stoodThen } from './reads-nothing.js';
import { requestGroups } from './request-groups.js';
import { actMarked, personsReply } from './thread-answer-facts.js';
import { asideNow, isOpenerCopy } from './thread-message-fields.js';
import type { ThreadMessage } from './thread-message-types.js';
import { joinedCardAt } from './choice-card-at.js';
import { choicesOf } from './thread-ask-choices.js';
import { pickedIn } from './thread-picked.js';
import { pickedAlone } from './thread-repick.js';
import { markedAnswer } from './thread-said.js';
import { askStands, requestsOf, standingAsk, validReplies, type RequestThread, type ThreadReply, type ThreadRequestView } from './thread-requests.js';

type Said = Pick<ThreadMessage, 'at' | 'text' | 'via' | 'images' | 'delivery' | 're' | 'reReplies' | 'replyTo' | 'pressedReply' | 'chose' | 'act' | 'onQuestion' | 'beside' | 'drewTo'>;
type On = RequestThread & { state?: string; askId?: string; needsAt?: string; reportAsk?: { at: string } };

/** `m` is one option of `r`, and nothing more. */
const alone = (r: ThreadReply, m: Said): boolean => pickedAlone(m, choicesOf(r).map((c) => c.label), r.ask);

/** The requests of `t`, as it was before his message `m`, that are the Request `m` replies to; `field`: the decision whose own field he typed it in; `press`: it is one option of that decision and nothing more, which its press answers already; `alone`: they were typed in the field of that decision, so they answer nothing else. */
function repliedTo(t: On, m: Said): { its: ThreadRequestView[]; field?: ThreadReply; press?: true; alone?: true } {
  // The question his press, or his words in its own field, name by its id, whether it waits or he answered it before.
  const on = m.onQuestion?.named && (m.via === 'follow-up' || m.onQuestion.pick !== undefined) ? m.onQuestion.askId : undefined;
  if (!(m.re || on || (m.chose && m.via === 'follow-up')) || !personsReply(m) || actMarked(m) || m.reReplies?.includes(BRANCH_OUT)) return { its: [] };
  const all = requestsOf(t).filter((q) => q.no !== undefined);
  // The question of the card's own field, which names no box; else the one message or the box he wrote under.
  // A result that came after it does not hide it: an answer sent as one arrives still reads what stood before the question.
  const asks = askNamed(all, on) ?? (m.re || on ? undefined : ownAsk(all, t)), named = asks?.r.id ?? m.replyTo?.id;
  const home = asks?.q ?? (named ? all.find((q) => q.replies.some((r) => r.id === named)) : undefined) ?? all.find((q) => (m.re === 'opener' ? !q.messageIds.length && q.from !== 'person' : !!m.re && q.messageIds.includes(m.re)));
  // The Reply of a question he answered names it by the message that asked it: a word more on that one. A `replyTo` of no such press is the server's own reading.
  const replied = m.pressedReply && home?.replies.find((r) => r.kind === 'ask' && r.id === m.replyTo!.id);
  const own = asks?.r ?? replied ?? home?.replies.find((r) => r.kind === 'ask' && m.reReplies?.includes(r.name));
  const press = !!own && alone(own, m);
  // Typed in the field of `own`: they name it by its id, or their box draws questions alone (a question the card keeps open, KeptAnswer.tsx).
  const itself = !!own && (own === replied || (m.re ? !m.replyTo && !!m.reReplies?.every((name) => home?.replies.some((r) => r.name === name && r.kind === 'ask')) : !!on));
  if (!home || (!press && on && !m.re && m.via !== 'follow-up')) return { its: [] };
  return { its: wholeOf(t, all, home), ...(own ? { field: own } : {}), ...(press ? { press } : {}), ...(itself ? { alone: true as const } : {}) };
}

/** `home` and the other requests of `all` that are one Request with it, as the card of `t` draws it. */
function wholeOf(t: On, all: readonly ThreadRequestView[], home: ThreadRequestView): ThreadRequestView[] {
  const ids = new Set(requestGroups(t).find((g) => g.ids.some((id) => home.messageIds.includes(id)))?.ids);
  return all.filter((q) => q === home || q.messageIds.some((id) => ids.has(id)));
}

/** What his answer `by` to the question stored as reply `ask` reads with it: every other message of its Request he had before him that is not a question, by its id (the first post's copy has none of its own: the post's). Pure. */
export function readWithAnswer(t: On, ask: string, by: HisAct): string[] {
  return requestOfAsk(t, ask).flatMap((q) => q.replies.flatMap((r) => { const id = r.id ?? (isOpenerCopy(r) ? (t.opener as { id?: string } | undefined)?.id : undefined); return id && r.kind !== 'ask' && !r.acted && hadBefore(t, r, by) ? [id] : []; }));
}

/** The requests of the one Request the question stored as reply `ask` stands in. Pure. */
export function requestOfAsk(t: On, ask: string): ThreadRequestView[] {
  const all = requestsOf(t).filter((q) => q.no !== undefined), home = all.find((q) => q.replies.some((r) => r.id === ask));
  return home ? wholeOf(t, all, home) : [];
}

/** The question `id` and its request, the newest asking of it. */
function askNamed(all: readonly ThreadRequestView[], id: string | undefined): { q: ThreadRequestView; r: ThreadReply } | undefined {
  return id ? all.flatMap((q) => q.replies.flatMap((r) => (r.kind === 'ask' && r.askId?.toLowerCase() === id.toLowerCase() ? [{ q, r }] : []))).sort((a, b) => b.r.at.localeCompare(a.r.at))[0] : undefined;
}

/** `r` is the question the card of `t` itself waits on. */
const isOwn = (r: ThreadReply, t: On): boolean => t.state === 'needs' && (r.askId ?? null) === (t.askId ?? null);

/** The question the card of `t` waits on, as its own field asks it, whatever came in its Request after it: the newest asking. */
function ownAsk(all: readonly ThreadRequestView[], t: On): { q: ThreadRequestView; r: ThreadReply } | undefined {
  return all.flatMap((q) => q.replies.flatMap((r) => (askStands(r, t) && isOwn(r, t) ? [{ q, r }] : []))).sort((a, b) => b.r.at.localeCompare(a.r.at))[0];
}

/** A decision that waits on him; `own`: the one the thread itself waits on, not another left open on it. */
export interface WaitingAsk { q: ThreadRequestView; r: ThreadReply; own: boolean }

/** His words or his press: when, how far the card before him went (ThreadMessage.drewTo), and the message he pressed Reply on. */
export type HisAct = Pick<ThreadMessage, 'at' | 'drewTo' | 'replyTo'>;

/** When the server had all of `r`: a reply whose turn said more goes on in place, its first filing kept and its time later, and a question may be explained anew in place (`wordedAt`). */
const wholeAt = (r: Pick<ThreadReply, 'at' | 'filedAt' | 'wordedAt'>): string => [r.at, r.filedAt, r.wordedAt ?? ''].reduce((a, b) => (b > a ? b : a));

/** When a merge put `word` of the node on card `t`, a stored reply or an answer kept on his message; '' for one said here. Pure. */
export function broughtAt(t: { messages: readonly unknown[] }, word: { id?: string; at: string; text: string }): string {
  const its = (x: { id?: string; at: string; text: string } | undefined): boolean => !!x && (word.id && x.id ? x.id === word.id : x.at === word.at && x.text === word.text);
  return joinedCardAt((t.messages as readonly ThreadMessage[]).find((m) => m.mergedAt && (its(markedAnswer(m)) || validReplies(m.replies).some(its))) ?? {});
}

/**
 * He had `r`, a message of `t`, before him when he did `by`, so his act may read it: the one rule of both doors, words typed in a
 * Request and a press on an option, and of the page's own drawing before the server answers (words typed on the whole card go by
 * the same comparison: threads-model.ts recordReaction). Newer than all his
 * card drew, it is his to read (2026-12-29: an update that came between the drawing and his press was marked read, unseen). A
 * client that says nothing of its card (the phone): what was said and filed by then, by the server's clock. One a merge brought here
 * after his card was drawn was not on it, and one his page names as never on his screen (box-ref.ts drewLess) is his to read as well.
 * One he put aside until later stays aside, but for the one he wrote on. Pure.
 */
export function hadBefore(t: On, r: ThreadReply, by: HisAct): boolean {
  if (r.id && r.id === by.replyTo?.id) return true;
  const id = r.id ?? (isOpenerCopy(r) ? (t.opener as { id?: string } | undefined)?.id : undefined);
  if (id && drewNot(by.drewTo).has(id)) return false;
  return stoodThen(wholeAt(r), by) && stoodThen(broughtAt(t, r), by) && !asideNow(r, t.opener, Date.parse(by.at));
}

/**
 * How far the card of `t` goes: the time of its newest message, or of the merge that brought it here. The server says it on each card it serves (`drawn_to`), and a
 * client sends back what the card before him said, with his words or his press (box-ref.ts BoxRef.drewTo): no client works it out. Pure.
 */
export function drawnTo(t: { opener?: unknown; messages: readonly unknown[]; replyAt?: string; replyJoined?: { at: string }; needsAt?: string; createdAt?: string }): string | undefined {
  let last = [t.replyAt, t.replyJoined?.at, t.needsAt, ...t.messages.map((m) => (m as { mergedAt?: string }).mergedAt)].filter((x): x is string => !!x).sort().at(-1);
  for (const h of [t.opener, ...t.messages] as Array<{ at?: string; from?: string; answer?: { at: string; filedAt?: string }; replies?: unknown } | undefined>) {
    for (const r of [...validReplies(h?.replies), ...(h?.answer ? [{ at: h.answer.at, filedAt: h.answer.filedAt ?? h.answer.at }] : []), ...(h === t.opener && h?.at ? [{ at: h.at, filedAt: h.at }] : [])]) if (!last || wholeAt(r) > last) last = wholeAt(r);
  }
  // Nothing of the node's yet: what comes first is news all the same.
  return last ?? t.createdAt;
}

/**
 * The question `t` waits on him with was put after all he had before him as he began the words of `by`, which name no question: they answer
 * nothing he saw, so it waits on. By the send's own word (`drewTo`); a client that says nothing of its card is ruled as before. A question
 * only said anew in place is the one he had. Pure.
 */
export function askedSince(t: On, by: Pick<HisAct, 'at' | 'drewTo'>): boolean {
  if (!by.drewTo) return false;
  const r = ownAsk(requestsOf(t), t)?.r, at = r ? [r.at, r.filedAt, broughtAt(t, r)].filter((x): x is string => !!x).sort().at(-1) : t.state === 'needs' ? t.needsAt : t.reportAsk?.at;
  return (!!r?.id && drewNot(by.drewTo).has(r.id)) || (!!at && !stoodThen(at, by));
}

/** The decisions that wait in `its` and he had before him when he did `by`: the thread's own first, then the newest. */
function decisionsIn(its: readonly ThreadRequestView[], t: On, by?: HisAct): WaitingAsk[] {
  // The card's own question too where a result came after it: it goes on asking (ownAsk).
  const own = ownAsk(its, t)?.r;
  const waits = its.flatMap((q) => q.replies.flatMap((r) => (askStands(r, t) && (!by || hadBefore(t, r, by)) && (r === own || r === standingAsk(q.replies, t) || (r.undecided && r.keptOpen)) ? [{ q, r, own: isOwn(r, t) }] : [])));
  return waits.sort((a, b) => Number(b.own) - Number(a.own) || b.r.at.localeCompare(a.r.at));
}

/** What his message `m` does in the Request it was typed in, the card as it was before it. `reads`: its requests, all read. `ends`: the decisions it answers. `several`: two of them offer the option it names, and his box says neither, so it is the pick of none (OnQuestion.several). */
export interface Handled { reads: ThreadRequestView[]; ends: WaitingAsk[]; several?: true }
export function handledBy(t: On, m: Said): Handled {
  const { its, field, press, alone: itself } = repliedTo(t, m), waits = decisionsIn(its, t, m).filter((w) => !itself || w.r.id === field?.id);
  if (press) return { reads: its, ends: [] };
  const pressed = waits.filter(({ r }) => alone(r, m)), named = waits.filter(({ r }) => pickedIn(r, m));
  // Typed in the field of another, it answers that one too, in words.
  if (pressed.length === 1) return { reads: its, ends: waits.filter((w) => w === pressed[0] || w.r.id === field?.id) };
  // One option never answers two questions: in the field of one it is that one's, and the other waits.
  if (named.length > 1) return field && pickedIn(field, m) ? { reads: its, ends: waits.filter((w) => w.r.id === field.id || !named.includes(w)) } : { reads: its, ends: waits, several: true };
  return { reads: its, ends: waits };
}
