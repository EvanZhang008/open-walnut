/**
 * THE one judge of what the user's words mean for a decision that waits on the user, asked by every door those words reach a
 * card by. An answer given in the chat must end the card's question, but matching words in code would also end questions that
 * are still open: a message may start with a choice's label, or contain it, and not choose it. Code cannot tell an answer from
 * a question back. The agent that reads the words can, and says it.
 *
 *  - Typed on the card itself, or pressed there: his answer, whatever it says (thread-return.ts).
 *  - Any other words of his (his chat, taken there by a reply's line, a merge, a split or thread_file) end nothing. They are
 *    kept on the card as his message, marked `beside` (ThreadMessage), and the question stays with its choices.
 *  - The agent says that they answer it, and with which words (`answerSaid`: words="..." on its line, thread_update
 *    user_words, thread_file answers): Walnut checks that he wrote them after he was asked, and the message is his answer.
 *    A choice is his pick there only when his whole message is that choice: kept as a press is (`onQuestion`), marked `quoted`.
 *  - A label alone is no exception: a "Yes" in the chat may answer another question there, and must not become the answer to
 *    the card that turn wrote.
 *
 * Of every kind: the card's own question, one left open beside it, the task's own question shown there, a letter and a Board
 * choice (these two end by their own item alone). A message filed before this rule has no mark and reads as it did.
 * Every write that ends a question is listed in tests/core/org/question-enders-guard.test.ts. Pure but for the switch.
 */
import { cutEnd } from '../text-cut.js';
import { sameDecisionId, shownAskId } from './ask-id-words.js';
import { eachMessageRead } from './reads-nothing.js';
import { choicesOf } from './thread-ask-choices.js';
import { itemQuestion, settledBy, withReplies } from './thread-picked.js';
import { labelSaid } from './thread-repick.js';
import { decisionNamedIn, personsReply } from './thread-answer-facts.js';
import { taskAskWaits } from './thread-decision-waits.js';
import { decisionSettled, validReplies, type ThreadReply } from './thread-requests.js';
import { endedReportAsk } from './thread-return.js';
import { liveHeld } from './held-marks.js';
import type { ThreadMessage } from './thread-message-types.js';
import { clipTo } from './thread-answer-max.js';
import type { ThreadPatch } from './thread-patch-types.js';
import type { OrgThread } from './thread-types.js';
import { questionsOn } from './undecided.js';

/** The same message of the agent, before a write and after it. */
export const sameReply = (a: ThreadReply, b: ThreadReply): boolean => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at);

/** The questions that wait on a card (undecided.ts, the one reading). */
export { questionsOn };

/** A decision that waits on him on a card. `r`: the message that asks it; none for one the card only shows (its task's) or an item's. */
export interface Waiting { kind: 'own' | 'report' | 'letter' | 'choice'; id?: string; at: string; ask: string; labels: readonly string[]; r?: ThreadReply }

/** Every decision that waits on him on `t`, of every kind. */
export function waitingOnCard(t: OrgThread): Waiting[] {
  if (t.closed || t.movedTo || t.mergedInto) return [];
  const labels = (os?: ReadonlyArray<{ label: string }>): string[] => (os ?? []).map((o) => o.label), report = t.reportAsk && taskAskWaits(t) ? t.reportAsk : undefined;
  const item = (['letter', 'choice'] as const).find((kind) => liveHeld(t, kind)), its = item && itemQuestion(t, item);
  const own: Waiting[] = questionsOn(t).filter((r) => (!report || r.askId !== report.id) && !(its && sameReply(r, its))).map((r) => ({ kind: 'own', ...(r.askId ? { id: r.askId } : {}), at: r.at, ask: r.ask ?? r.text, labels: labels(choicesOf(r)), r }));
  if (item) own.unshift({ kind: item, at: t.needsAt ?? t.createdAt, ask: t.ask ?? t.title, labels: labels(t[item]?.options), ...(item === 'letter' ? { id: t.letter!.id } : { id: t.choice!.id }) });
  // Not filed as a message of its own (a card from before the requests): the card's own question and choices. One question per
  // id: a message that asks it under the card's own id, left open, is that question already (a merge files the one it brings so).
  else if (t.state === 'needs' && !own.some((w) => !w.r!.undecided || (!!t.askId && w.id === t.askId))) own.push({ kind: 'own', ...(t.askId ? { id: t.askId } : {}), at: t.needsAt ?? t.createdAt, ask: t.ask ?? t.title, labels: labels(t.options) });
  return report ? [...own, { kind: 'report', id: report.id, at: report.at, ask: report.ask ?? t.title, labels: report.options ?? [] }] : own;
}

/** What `t` still asks him once the agent called its words outdated, and what ends that; undefined: nothing. For the call's answer: he goes on being asked, and only the agent can know it. Pure. */
export function stillAsksNote(t: OrgThread): string | undefined {
  const on = waitingOnCard(t);
  if (!on.length) return undefined;
  const ends = (w: Waiting): string => (w.kind === 'letter' ? 'a letter, which ends by his answer there' : w.kind === 'choice' ? 'a Board choice, which ends by his answer there'
    : w.kind === 'report' || sameDecisionId(w.id, t.reportAsk?.id) ? 'the task\'s own question, which ends when its status report asks it no more (task_report_set)' : 'close with close_why ends it');
  return `The card still asks him: ${on.map((w) => `${JSON.stringify(w.ask.length > NOTE_ASK_MAX ? `${w.ask.slice(0, cutEnd(w.ask, NOTE_ASK_MAX - 1))}\u2026` : w.ask)} (${ends(w)})`).join('; ')}.`;
}
const NOTE_ASK_MAX = 80;

/** Of these ids, the questions that waited on him on `was` and wait no more on `t`, the same card after the write: what a `supersedes` really ended there. Read from the card, never from what was asked of it. Pure. */
export function endedOn(was: OrgThread, t: OrgThread, ids: readonly string[] | undefined): Array<{ id: string }> {
  if (!ids?.length) return [];
  const before = waitingOnCard(was), now = waitingOnCard(t), on = (ws: readonly Waiting[], id: string) => ws.some((w) => sameDecisionId(w.id, id));
  // The report's own, hidden while the card asks another: over only as its message says so.
  const hidden = (id: string): boolean => sameDecisionId(t.reportAsk?.id, id) && ![t.opener, ...t.messages].flatMap((h) => validReplies(h?.replies)).some((r) => r.kind === 'ask' && sameDecisionId(r.askId, id) && !!r.acted);
  return ids.filter((id) => on(before, id) && !on(now, id) && !hidden(id)).map((id) => ({ id }));
}

/** What a write that says "new" is told where it was counted as a question asked already, `id`: unsaid, its writer takes one answer for two. */
export const sameAsSaid = (id: string | undefined): string | undefined => id && `Counted as the same question as ${id}, asked already; another matter needs other words.`;

/**
 * What the agent is told of a write that asked on `t` (`was`: the card before it) where other questions of the card wait: a question put with no word of
 * which it is ends none of them (undecided.ts), and only the agent knows whether it is one of them in other words. Each is named
 * with its id and the call that ends the older one. One that names a question by id has said it, and one whose `supersedes` ended some too.
 * Words sent with no question of their own went to the card's own, which it says. Read from ids alone. Pure.
 */
export function othersAskNote(was: OrgThread, t: OrgThread, patch: Pick<ThreadPatch, 'state' | 'ask' | 'options' | 'decision' | 'supersedes'>): string | undefined {
  const asks = patch.state === 'needs' || !!patch.ask || (Array.isArray(patch.options) && patch.options.length > 0);
  if (!asks || endedOn(was, t, patch.supersedes).length || (patch.decision !== undefined && patch.decision !== 'same' && patch.decision !== 'new')) return undefined;
  // Said to be new, and the very write of one that waited there before, sent twice (ask-alike.ts putTwice).
  const put = shownAskId(t);
  if (patch.decision === 'new' && put && waitingOnCard(was).some((w) => sameDecisionId(w.id, put))) return sameAsSaid(put);
  const now = waitingOnCard(t).filter((w) => w.kind === 'own' && !!w.id), own = now.find((w) => sameDecisionId(w.id, t.askId)), beside = now.filter((w) => w !== own);
  if (!own || !beside.length) return undefined;
  const say = (ws: readonly Waiting[]): string => ws.map((w) => `${w.id} ${JSON.stringify(clipTo(w.ask, NOTE_ASK_MAX))}`).join('; ');
  if (sameDecisionId(was.askId, t.askId)) {
    return patch.decision === 'same' || !patch.ask?.trim() ? `${t.id}: these words went to its own question, ${say([own])}. Also still asked there: ${say(beside)}. If they belong to ${beside.length > 1 ? 'one of these' : 'that one'}, send them with decision="<its id>", and ${own.id} again with its own words.` : undefined;
  }
  return `${t.id} asks him ${now.length} questions now: ${say([own])}, just put, and ${say(beside)}, not answered yet. If the new one is ${beside.length > 1 ? 'one of these' : 'that one'} in other words, he is asked one thing twice: end the older one with thread_update {"id":"${t.id}","supersedes":["${beside[0]!.id}"]}${beside.length > 1 ? ' (its own id)' : ''}. If it is another matter, leave both.`;
}

/** He typed `m` on the card it is on, or to the letter that holds: about what it asks him (one a merge brought was typed elsewhere). */
const typedThere = (m: Pick<ThreadMessage, 'via' | 'mergedFrom'>): boolean => (m.via === 'follow-up' || m.via === 'letter') && !m.mergedFrom;

/**
 * The question his message `m` ended on `t`, as `t` was before it: the one whose field he wrote in, else the card's own, else
 * the only one left open. Undefined where it is not known which. Pure.
 */
export function endedWait(t: OrgThread, m: Pick<ThreadMessage, 're' | 'reReplies'>): Waiting | undefined {
  // Two messages may each hold an "A2": the name is the reply's within the message he wrote under.
  const on = waitingOnCard(t), under = m.re === 'opener' ? t.opener : t.messages.find((x) => x.id === m.re), field = validReplies(under?.replies).filter((r) => m.reReplies?.includes(r.name));
  return on.find((w) => w.r && field.some((r) => sameReply(r, w.r!))) ?? on.find((w) => !w.r?.undecided) ?? (on.length === 1 ? on[0] : undefined);
}

/**
 * His message `m` as it stands on `t`, which it reached by a door of the chat: marked `beside` where `t` asks him, so nothing
 * reads it as an answer. As it is when he typed it there, when it names the decision it answers, and on a card that asks nothing.
 */
export function judged(t: OrgThread, m: ThreadMessage): ThreadMessage {
  if (!eachMessageRead() || m.beside || m.inBox || typedThere(m) || !personsReply(m) || decisionNamedIn(m) || m.onQuestion?.named) return m;
  return waitingOnCard(t).length ? { ...m, beside: true } : m;
}

/**
 * A message that is not his answer, beside the decision it stands by: an agent's words. It answers nothing and reads as `by` wrote it; without this an agent's words
 * would be filed as his and end his decision. Pure.
 */
export function besideAsWritten(m: ThreadMessage, by?: ThreadMessage['by']): ThreadMessage {
  return { ...m, beside: true, readsNothing: true, ...(by ? { by } : {}) };
}

/** The newest question of `t` (or the one `id` names), where his chat words are its answer, with that message: newer words of his may take its place. */
export function chatAnswered(t: OrgThread, id?: string): { w: Waiting; by: ThreadMessage } | undefined {
  if (t.closed) return undefined;
  const asks = [t.opener, ...t.messages].flatMap((h) => h?.replies ?? []).filter((r) => r.kind === 'ask' && (!id || r.askId?.toLowerCase() === id.toLowerCase()));
  const r = asks.reduce<ThreadReply | undefined>((a, b) => (!a || b.at >= a.at ? b : a), undefined), by = r?.acted && t.messages.find((m) => m.quoted && m.at === r.acted!.at);
  return r && by ? { w: { kind: 'own', ...(r.askId ? { id: r.askId } : {}), at: by.at, ask: r.ask ?? r.text, labels: choicesOf(r).map((c) => c.label), r }, by } : undefined;
}

/**
 * The question `id` of `t` that words of his ended with every other one of their Request (request-replied.ts), where that message
 * names another as its answer, or none: the agent may say it answers this one. Pure.
 */
export function endedBeside(t: OrgThread, id: string): { w: Waiting; by: ThreadMessage } | undefined {
  if (t.closed) return undefined;
  const its = [t.opener, ...t.messages].flatMap((h) => h?.replies ?? []).filter((r) => r.kind === 'ask' && r.acted && r.askId?.toLowerCase() === id.toLowerCase());
  const r = its.at(-1), by = r && t.messages.find((m) => m.at === r.acted!.at && !m.quoted && personsReply(m) && m.answers?.ask_id.toLowerCase() !== id.toLowerCase() && m.onQuestion?.pick === undefined);
  return r && by ? { w: { kind: 'own', id, at: r.at, ask: r.ask ?? r.text, labels: choicesOf(r).map((c) => c.label), r }, by } : undefined;
}

/** `w` as the agent names it: by its id, with its first words. */
const named = (w: Waiting): string => `${w.id ? `decision="${w.id}" ` : ''}(${w.ask.replace(/\s+/g, ' ').slice(0, 60)})`;

/** The decision of `t` the agent's word is about: the one it names, else the one that waits; or why none, in one line for it (`none`: nothing waits there). */
export function whichDecision(t: OrgThread, id?: string): { w: Waiting } | { why: string; none?: true } {
  const on = waitingOnCard(t), its = id ? on.filter((w) => w.id?.toLowerCase() === id.toLowerCase()) : on;
  if (!on.length) return { none: true, why: `no decision waits on him on ${t.id}${t.closed ? ', which is closed; what is new for him goes on another thread' : '; his words close it only with state="done" on the line, or close in thread_update'}` };
  if (!its.length) return { why: `${id} is no decision that waits on ${t.id}; name one of these: ${on.map((w) => named(w)).join(', ')}` };
  if (its.length > 1) return { why: `${its.length} decisions wait on ${t.id}; name the one his words answer, on the line or in thread_update: ${its.map((w) => named(w)).join(', ')}` };
  const w = its[0]!;
  if (w.kind === 'letter') return { why: `${t.id} waits on his letter ${w.id}: answer that with human_inbox_answer {"id":"${w.id}"} and his words in user_words` };
  if (w.kind === 'choice') return { why: `${t.id} waits on a Board choice (${w.id}): it ends on its Board, by his press or your edit there` };
  return { w };
}

/**
 * `t` with his message `id`, which stands on it, as his answer to `w`, on the agent's word. His pick only when his whole message is that
 * choice: the words the agent quoted may be only a part of it, and the rest may reject that choice (a label after a "not").
 * Any other message is his answer in words, whole. The question ends as it ends when he answers on the card; one his chat words ended
 * before (`was`, chatAnswered) holds this answer now, as another pick takes the place of a pick (thread-repick.ts). Pure.
 */
export function answeredWith(t: OrgThread, w: Waiting, id: string, at: string, was?: ThreadMessage): OrgThread {
  const own = !was && w.kind === 'own' && t.state === 'needs' && (!w.r || !w.r.undecided), { options: _o, ...asked } = t;
  const pick = labelSaid(t.messages.find((x) => x.id === id)?.text ?? '', w.labels), old = was?.onQuestion?.pick;
  let m: ThreadMessage | undefined;
  const messages = t.messages.map((x) => {
    if (x.id !== id) return x;
    const { beside: _b, ...rest } = x;
    return (m = { ...rest, quoted: true, onQuestion: { ...(w.id ? { askId: w.id } : {}), named: true, ...(pick === undefined ? {} : { pick }) }, ...(w.id ? { answers: { ask_id: w.id } } : {}), ...(pick === undefined ? {} : { picked: true as const }),
      ...(old && pick && old !== pick ? { repick: { was: old, options: [...w.labels], ...(w.id ? { askId: w.id } : {}) } } : {}) });
  });
  if (!m) return t;
  const said = m, next: OrgThread = { ...(own ? { ...asked, state: 'working' as const } : t), ...(w.kind === 'report' ? endedReportAsk(t) : {}), messages, updatedAt: at };
  return withReplies(next, (r) => (r.kind === 'ask' && (was || !decisionSettled(r)) && (w.r ? sameReply(r, w.r) : !!w.id && r.askId === w.id) ? settledBy(r, said) : r));
}
