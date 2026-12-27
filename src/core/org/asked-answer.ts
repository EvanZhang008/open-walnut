/**
 * THE one judge of what words of his mean for a decision that waits on him, asked by every door his words reach a card by
 * (2026-12-27: he answered in the chat and the card asked on for ever; two tries that read his words in code then ended
 * questions he had not answered: "no, wait" was stored as "No", "wait, larch" picked Larch). Code cannot tell an answer from
 * a question back. The agent that reads his words can, and says it.
 *
 *  - Typed on the card itself, or pressed there: his answer, whatever it says (thread-return.ts).
 *  - Any other words of his (his chat, taken there by a reply's line, a merge, a split or thread_file) end nothing. They are
 *    kept on the card as his message, marked `beside` (ThreadMessage), and the question stays with its choices.
 *  - The agent says that they answer it, and with which words (`answerSaid`: words="..." on its line, thread_update
 *    user_words, thread_file answers): Walnut checks that he wrote them after he was asked, and the message is his answer.
 *  - Plain equality is the one exception: his whole message IS the label of one choice, and nothing he wrote came after it.
 *
 * Of every kind: the card's own question, one left open beside it, the task's own question shown there, a letter and a Board
 * choice (these two end by their own item alone). A message filed before this rule has no mark and reads as it did.
 * Every write that ends a question is listed in tests/core/org/question-enders-guard.test.ts. Pure but for the switch.
 */
import { eachMessageRead } from './reads-nothing.js';
import { choicesOf, type Picked } from './thread-ask-choices.js';
import { choseOn, itemQuestion, settledBy, withReplies } from './thread-picked.js';
import { labelSaid, plainWords } from './thread-repick.js';
import { decisionNamedIn, personsReply } from './thread-answer-facts.js';
import { taskAskWaits } from './thread-decision-waits.js';
import { decisionSettled, requestsOf, type RequestThread, type ThreadReply } from './thread-requests.js';
import { endedReportAsk } from './thread-return.js';
import { liveHeld } from './held-marks.js';
import type { ThreadMessage } from './thread-message-types.js';
import type { OrgThread } from './thread-types.js';
import { keptDecisions, ofItem, undecidedOn } from './undecided.js';

/** The same message of the agent, before a write and after it. */
export const sameReply = (a: ThreadReply, b: ThreadReply): boolean => (a.id && b.id ? a.id === b.id : a.name === b.name && a.at === b.at);

/** The questions that wait on `t`, that no item ends: several may stand under one message of his (a merge, or one asked beside one left open). */
export function questionsOn(t: OrgThread): ThreadReply[] {
  if (t.closed) return [];
  const asked = requestsOf(t as unknown as RequestThread).flatMap((v) => undecidedOn(t, v.replies) ?? []);
  return [...asked, ...keptDecisions(t).filter((r) => !ofItem(r, t) && !asked.some((x) => sameReply(x, r)))];
}

/** A decision that waits on him on a card. `r`: the message that asks it; none for one the card only shows (its task's) or an item's. */
export interface Waiting { kind: 'own' | 'report' | 'letter' | 'choice'; id?: string; at: string; ask: string; labels: readonly string[]; r?: ThreadReply }

/** Every decision that waits on him on `t`, of every kind. */
export function waitingOnCard(t: OrgThread): Waiting[] {
  if (t.closed || t.movedTo || t.mergedInto) return [];
  const labels = (os?: ReadonlyArray<{ label: string }>): string[] => (os ?? []).map((o) => o.label), report = t.reportAsk && taskAskWaits(t) ? t.reportAsk : undefined;
  const item = (['letter', 'choice'] as const).find((kind) => liveHeld(t, kind)), its = item && itemQuestion(t, item);
  const own: Waiting[] = questionsOn(t).filter((r) => (!report || r.askId !== report.id) && !(its && sameReply(r, its))).map((r) => ({ kind: 'own', ...(r.askId ? { id: r.askId } : {}), at: r.at, ask: r.ask ?? r.text, labels: labels(choicesOf(r)), r }));
  if (item) own.unshift({ kind: item, at: t.needsAt ?? t.createdAt, ask: t.ask ?? t.title, labels: labels(t[item]?.options), ...(item === 'letter' ? { id: t.letter!.id } : { id: t.choice!.id }) });
  // Not filed as a message of its own (a card from before the requests): the card's own question and choices.
  else if (t.state === 'needs' && !own.some((w) => !w.r!.undecided)) own.push({ kind: 'own', ...(t.askId ? { id: t.askId } : {}), at: t.needsAt ?? t.createdAt, ask: t.ask ?? t.title, labels: labels(t.options) });
  return report ? [...own, { kind: 'report', id: report.id, at: report.at, ask: report.ask ?? t.title, labels: report.options ?? [] }] : own;
}

/** He typed `m` on the card it is on, or to the letter that holds: about what it asks him (one a merge brought was typed elsewhere). */
const typedThere = (m: Pick<ThreadMessage, 'via' | 'mergedFrom'>): boolean => (m.via === 'follow-up' || m.via === 'letter') && !m.mergedFrom;

/** Something he wrote in the chat came after his message `m` (a held copy of the same words is `m` itself): "Willow", then "actually, maple". */
function wroteAfter(threads: ReadonlyArray<Pick<OrgThread, 'messages'>>, m: ThreadMessage): boolean {
  const chat = threads.flatMap((t) => t.messages).filter((x) => x.via === 'chat' && x.id !== m.id && personsReply(x) && (!m.sid || !x.sid || x.sid === m.sid));
  const at = m.via === 'import' ? chat.filter((x) => plainWords(x.text) === plainWords(m.text)).map((x) => x.at).sort().pop() ?? m.at : m.at;
  return chat.some((x) => x.at > at);
}

/**
 * His message `m` as it stands on `t`, which it reached by a door of the chat: with the decision it picks (`answers`), or marked
 * `beside`, so nothing reads it as an answer. As it is when he typed it there, when it says what it answers already, and on
 * a card that asks him nothing. `threads`: the node's, as they are in this write.
 */
export function judged(t: OrgThread, m: ThreadMessage, threads: ReadonlyArray<Pick<OrgThread, 'messages'>>): ThreadMessage {
  if (!eachMessageRead() || m.beside || m.inBox || typedThere(m) || !personsReply(m) || decisionNamedIn(m)) return m;
  const on = waitingOnCard(t);
  if (!on.length) return m;
  const picks = m.images?.length ? [] : on.filter((w) => m.at >= w.at && labelSaid(m.text, w.labels) !== undefined), one = picks.length === 1 ? picks[0]! : undefined;
  return one?.id && (one.kind === 'own' || one.kind === 'report') && !wroteAfter(threads, m) ? { ...m, answers: { ask_id: one.id }, picked: true } : { ...m, beside: true };
}

/** The choice of `r` his message is, by its whole words (`judged`): "oak." for Oak. */
export const pickSaid = (r: ThreadReply, words: string): Picked | undefined => {
  const label = labelSaid(words, choicesOf(r).map((c) => c.label));
  return label === undefined ? undefined : choicesOf(r).find((c) => c.label === label);
};

/** `w` as the agent names it: by its id, with its first words. */
const named = (w: Waiting): string => `${w.id ? `decision="${w.id}" ` : ''}(${w.ask.replace(/\s+/g, ' ').slice(0, 60)})`;

/** The decision of `t` the agent's word is about: the one it names, else the one that waits; or why none, in one line for it. */
export function whichDecision(t: OrgThread, id?: string): { w: Waiting } | { why: string } {
  const on = waitingOnCard(t), its = id ? on.filter((w) => w.id?.toLowerCase() === id.toLowerCase()) : on;
  if (!on.length) return { why: `no decision waits on him on ${t.id}, so his words answer none there` };
  if (!its.length) return { why: `${id} is no decision that waits on ${t.id}: ${on.map(named).join(', ')}` };
  if (its.length > 1) return { why: `${its.length} decisions wait on ${t.id}: say which his words answer: ${its.map(named).join(', ')}` };
  const w = its[0]!;
  if (w.kind === 'letter') return { why: `${t.id} waits on his letter ${w.id}: answer that with human_inbox_answer {"id":"${w.id}"} and his words in user_words` };
  if (w.kind === 'choice') return { why: `${t.id} waits on a Board choice (${w.id}): it ends on its Board, by his press or your edit there` };
  return { w };
}

/**
 * `t` with his message `id`, which stands on it, as his answer to `w`, on the agent's word (`words`: the ones it quoted; a
 * choice they are, whole, is his pick). The question ends as it ends when he answers on the card. Pure.
 */
export function answeredWith(t: OrgThread, w: Waiting, id: string, words: string, at: string): OrgThread {
  const own = w.kind === 'own' && t.state === 'needs' && (!w.r || !w.r.undecided), { options: _o, ...asked } = t;
  let m: ThreadMessage | undefined;
  const messages = t.messages.map((x) => {
    if (x.id !== id) return x;
    const { beside: _b, ...rest } = x;
    return (m = { ...rest, ...(w.id ? { answers: { ask_id: w.id } } : {}), ...(labelSaid(words, w.labels) !== undefined ? { picked: true as const } : {}) });
  });
  if (!m) return t;
  const said = m, next: OrgThread = { ...(own ? { ...asked, state: 'working' as const } : t), ...(w.kind === 'report' ? endedReportAsk(t) : {}), messages, updatedAt: at };
  return withReplies(next, (r) => {
    if (r.kind !== 'ask' || decisionSettled(r) || !(w.r ? sameReply(r, w.r) : !!w.id && r.askId === w.id)) return r;
    const pick = pickSaid(r, words);
    return pick ? choseOn(r, said.at, pick) : settledBy(r, said);
  });
}
