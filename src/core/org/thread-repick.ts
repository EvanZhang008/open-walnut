/**
 * Changing the option picked on a decision: allowed as long as the agent has not acted on it, since nothing depends
 * on the pick until then. Pressing another option of the same decision sends it as the user's words to that decision's
 * own box (`re` with `reReplies`, thread-requests-write.ts boxAsk), so the decision holds the newest answer and the
 * earlier one stays in the thread. The message keeps what it changed (`repick`), and the session is told once,
 * with it: which it was and which it is (thread-pressed.ts pressOf).
 *
 * The card offers it until the agent that asked wrote anything on the thread after the pick (wroteSince). A press that was on
 * its way as the node wrote is still filed and told as a change: a press is never dropped. Pure, browser-safe.
 */
import { optionNamedBy } from '../ask-options.js';
import { severalIn } from '../pressed-button.js';
import { cardAnswerReadings } from '../user-status.js';
import { isDecisionAck } from './decision-ack.js';
import { personsReply } from './thread-answer-facts.js';
import { answeredAsk, isAnswerToAsk } from './same-question.js';
import type { AskChoice } from './thread-ask-choices.js';
import type { OnQuestion } from './thread-message-types.js';
import type { ThreadReply } from './thread-requests.js';

/** On his message: the decision whose pick it changes, the choices that stood there, and the one he had picked. */
export interface Repick { was: string; options: string[]; askId?: string }

/** A decision he made, as its options are drawn, each with its detail: the one he picked, by its label, and where another goes while it can still be his (repickAt). */
export interface Chose { options: AskChoice[]; pick?: string; change?: RepickPlace; /** With `change`: the decision's id, by which the pick is taken back. */ askId?: string }
/** Where another pick goes. `goesOut`: the thread it is on, where that pick may leave this machine as the first did (leaves-here-served.ts). */
export interface RepickPlace { re: string; replies: string[]; goesOut?: string }

type Said = { id: string; at: string; text?: string; re?: string; reReplies?: string[]; quoted?: true; images?: string[]; via?: string; answers?: { ask_id: string }; took?: { askId?: string }; onQuestion?: OnQuestion; repick?: Repick; beside?: true; delivery?: { withdrawn?: true; by?: string }; answer?: { at: string }; replies?: ThreadReply[] };
export interface RepickThread { id?: string; messages: readonly Said[]; opener?: { replies?: ThreadReply[] }; state?: string; askId?: string; closed?: unknown; replyAt?: string; reply_by?: string; by?: string; updatedAt?: string }

/** `repick` as read from disk; undefined when it is no such record. Pure. */
export function validRepick(raw: unknown): Repick | undefined {
  const x = raw as Partial<Repick> | null;
  if (!x || typeof x !== 'object' || typeof x.was !== 'string' || !Array.isArray(x.options) || !x.options.every((o) => typeof o === 'string')) return undefined;
  return { was: x.was, options: x.options, ...(typeof x.askId === 'string' ? { askId: x.askId } : {}) };
}

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
/**
 * Each way his words read: as they stand, and without the frame the page sends his answer to a task's own question in (`Answer to
 * "<question>": Oak`, user-status.ts askAnswerText), whole and around `ask` alone: words around a quoted option are no frame
 * (`not "the cheap one": Oak`). `ask` undefined: any frame, for a reader that knows the option already. Pure.
 */
export const waysRead = (text: string, ask?: string | null): string[] => [text, ...cardAnswerReadings(text).filter((r) => ask === undefined || (!!ask && flat(r.ask) === flat(ask))).map((r) => r.words)];

/** The option of `labels` that the whole of `words` is. A label with anything after it, beside it or on the line under it, is his own sentence ("Oak", then "is too dark"): kept as a choice of oak, it would say the opposite of what he wrote. Pure. */
export const optionWithin = (words: string, labels: readonly string[]): string | undefined => optionNamedBy(words, labels.map((label) => ({ value: label, label })));
/**
 * The options a send or a record NAMES as pressed: one, or those ticked together ("Oak, Pine": pressed-button.ts severalIn), which are one
 * pick with that text for its label (Picked.each). Never asked of his words: "No, Oak" typed is a sentence, no choice of both. Pure.
 */
export const pickWithin = (pick: string, labels: readonly string[]): string | undefined => optionWithin(pick, labels) ?? severalIn(pick, labels)?.join(', ');
/** Each option such a pick is, from its label. Pure. */
export const eachOption = (pick: string, labels: readonly string[]): readonly string[] => (labels.includes(pick) ? [pick] : severalIn(pick, labels) ?? [pick]);

/** What a message of his says of the option he picked. */
type Pressed = Pick<Said, 'text' | 'onQuestion' | 'beside' | 'quoted'>;
/**
 * The option of `labels` his message `m` picked on the question `ask`. THE one reader of a pick, whichever door it came through:
 * what the page said he pressed, or the agent quoted of his chat words (OnQuestion.pick), whatever words went with it, in the field of a question beside the card's own too (`by`); none for
 * chat words quoted that are no option, or kept beside it (asked-answer.ts); else, pressed or typed in the question's own field,
 * his words when they are the option and nothing more (optionWithin). `over`: the option on the first line, over words of his, counts
 * too: only for a choice an older release stored without the option, where the record says he chose and this is all that says which. Pure.
 */
export function optionOf(m: Pressed | undefined, labels: readonly string[], ask: string | undefined, over = false): string | undefined {
  if (!m || m.beside || m.onQuestion?.several || isDecisionAck(m.text)) return undefined;
  if (m.onQuestion?.pick !== undefined && (m.onQuestion.named || m.onQuestion.by)) return pickWithin(m.onQuestion.pick, labels);
  if (m.onQuestion?.named && m.quoted) return undefined;
  return waysRead(m.text ?? '', ask ?? null).map((w) => optionWithin(w, labels) ?? (over && w.trim().includes('\n') ? optionWithin(w.trim().split('\n')[0]!, labels) : undefined)).find((l) => l !== undefined);
}
/** His message is one of `labels` and nothing more. Pure. */
export const pickedAlone = (m: Pressed, labels: readonly string[], ask: string | undefined): boolean => {
  const pick = optionOf(m, labels, ask);
  return pick !== undefined && waysRead(m.text ?? '', m.onQuestion?.named ? undefined : ask ?? null).some((w) => flat(w).toLowerCase() === flat(pick).toLowerCase());
};

/**
 * His message `m` is his answer to the task's own question on a card's place: the send named that question (OnQuestion.named, or
 * the id a press on another card's copy of it sends: `answers`). Words that name none may be about anything on the card: the
 * question waits on (thread-goes-on.test.ts). THE one test of it. Pure.
 */
export const answersPlace = (m: Pick<Said, 'answers' | 'took' | 'onQuestion' | 'delivery'>, place: { id: string }): boolean =>
  isAnswerToAsk(m, place.id) && (!!m.answers || !!m.onQuestion?.named);

/** His words as a choice's label reads: case, spaces and the end's punctuation aside. A question mark stays: "Oak?" asks back. */
const plainWords = (s: string): string => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[\s.!,;:\u3002\u3001\u2026~]+$/u, '');
/** The one label his whole words are. */
export const labelSaid = (words: string, labels: readonly string[]): string | undefined => {
  const said = plainWords(words), hits = said ? labels.filter((l) => plainWords(l) === said) : [];
  return hits.length === 1 ? hits[0] : undefined;
};

/** The message of his that settled `r`, by its time; none when he took it back, or it is not among `messages`. */
const settledIt = (r: ThreadReply, messages: readonly Said[]): Said | undefined => messages.find((m) => m.at === r.acted?.at && !m.delivery?.withdrawn && personsReply(m));

/** A thread as the pick on one of its questions is read: his messages, and the replies each box holds. */
type Asked = Pick<RepickThread, 'messages' | 'opener'>;
/** `m` was put in the box of another question than `r`: an older one kept open is answered by the reply it stands in, with no id of its question. Pure. */
const putElsewhere = (t: Asked, m: Said, r: ThreadReply): boolean => {
  const asks = m.reReplies?.length ? (holdersOf(t).find((h) => h.re === m.re)?.replies ?? []).filter((x) => x.kind === 'ask' && m.reReplies!.includes(x.name)) : [];
  return asks.length > 0 && !asks.some((x) => x === r || (!!x.id && x.id === r.id) || (!!r.askId && x.askId === r.askId));
};

/** What he picked on the decision `r`: his own newest message (never a task's, personsReply) that names this very decision, else the one he pressed as it was settled. One he took back before it went counts for nothing. The message that settled it says it first: what he picked is kept there (`acted.pick`), and words of his own there are no pick, whatever he picked before. Pure. */
export function pickOf(r: ThreadReply, t: Asked): { label: string; by: Said } | undefined {
  if (!r.options?.length || (r.acted?.how !== 'choice' && r.acted?.how !== 'reply')) return undefined;
  const { acted, options } = r, { messages } = t;
  const over = acted.how === 'choice' && !acted.pick, by = settledIt(r, messages), said = by && (acted.pick?.label ?? optionOf(by, options, r.ask, over));
  if (by) return said ? { label: said, by } : undefined;
  const names = (m: Said): boolean => !!r.askId && [answeredAsk(m), m.repick?.askId].includes(r.askId);
  // Words that name another decision answer that one, however near they came: an answer to the next question must not read as a pick here that can be pressed.
  const others = (m: Said): boolean => !!r.askId && [answeredAsk(m), m.onQuestion?.askId, m.repick?.askId].some((id) => !!id && id !== r.askId);
  const near = (m: Said): boolean => acted.how === 'choice' && m.at >= r.at && Math.abs(Date.parse(m.at) - Date.parse(acted.at)) < 60_000 && !others(m) && !putElsewhere(t, m, r);
  const picks = (of: (m: Said) => boolean) => messages.flatMap((m) => { const label = !m.delivery?.withdrawn && personsReply(m) && of(m) ? optionOf(m, options, r.ask, over) : undefined; return label ? [{ label, by: m }] : []; });
  const newest = (list: ReturnType<typeof picks>) => list.reduce<(typeof list)[number] | undefined>((a, b) => (!a || b.by.at >= a.by.at ? b : a), undefined);
  return newest(picks(names)) ?? newest(picks(near));
}

/** The label of the option he picked on `r`: as the question keeps it, else, for a choice made before it kept one, as his message names it (pickOf). Pure. */
export const pickLabelOf = (r: ThreadReply, t: { messages?: readonly unknown[]; opener?: unknown }): string | undefined => r.acted?.pick?.label ?? pickOf(r, { messages: t.messages ?? [], opener: t.opener } as Asked)?.label;

const holdersOf = (t: Asked) => [{ re: 'opener', replies: t.opener?.replies ?? [] }, ...t.messages.map((m) => ({ re: m.id, replies: m.replies ?? [] }))];

/**
 * The agent whose decision it is (`whose`, the writer of its question) wrote on the thread after `at`: an answer, an
 * update, a new question, or where it stands. What another task wrote there is no act on his pick; words with no writer
 * on them count as the agent's. Pure.
 */
export function wroteSince(t: RepickThread, at: string, whose?: string): boolean {
  const its = (by: string | undefined): boolean => by !== 'human' && !(!!whose?.startsWith('task:') && !!by?.startsWith('task:') && by !== whose);
  return ((t.replyAt ?? '') > at && its(t.reply_by)) || (!!t.by && its(t.by) && (t.updatedAt ?? '') > at)
    || t.messages.some((m) => (m.answer?.at ?? '') > at) || holdersOf(t).some((h) => h.replies.some((r) => (r.filedAt ?? r.at) > at && its(r.by)));
}

/** Where another option of the decision `r` goes, held by box `re`; null once its pick stands: the node wrote since, the thread is over, or a letter holds it. `held`: he picked in this visit, and the card's row still asks it, the pick on it as `acted` alone; one he picked on another card (`there`) is changed on that card. Pure. */
export function repickAt(t: RepickThread, r: ThreadReply, re: string, held = false): RepickPlace | null {
  const here = held && !!r.askId && t.askId === r.askId && r.acted?.how === 'choice' && !r.acted.there;
  // Another question of the thread that waits stood there before his pick (one asked since is an act of the agent, wroteSince): it keeps this one's pick as little as no question does.
  const other = !!r.askId && !!t.askId && t.askId !== r.askId;
  const by = pickOf(r, t)?.by ?? (here ? { at: r.acted!.at, via: undefined } : undefined);
  return by && by.via !== 'letter' && !t.closed && (t.state !== 'needs' || here || other) && !wroteSince(t, by.at, r.by) ? { re, replies: [r.name], ...(r.leavesHere && t.id ? { goesOut: t.id } : {}) } : null;
}

/** The asks of the decision `askId` of `t` that something acted on (none: of every decision), each with the box that holds it, the newest first. */
const actedAsks = (t: RepickThread, askId?: string): Array<{ r: ThreadReply; re: string }> => holdersOf(t)
  .flatMap((h) => h.replies.filter((r) => r.kind === 'ask' && r.acted && (!askId || r.askId === askId)).map((r) => ({ r, re: h.re })))
  .reverse().sort((a, b) => (a.r.at < b.r.at ? 1 : a.r.at > b.r.at ? -1 : 0));

/** repickAt for the decision `askId` of `t` (none: the newest he picked on). Pure. */
export function repickOn(t: RepickThread, askId?: string, held = false): RepickPlace | null {
  const last = actedAsks(t, askId)[0];
  return last ? repickAt(t, last.r, last.re, held) : null;
}

/** repickOn for the decision `asked` puts to him, picked on in this visit: `t` is the row his card holds; none for a letter or a Board choice. Pure. */
export const repickHeld = (t: RepickThread, asked: { askId?: string }) => (asked.askId ? repickOn(t, asked.askId, true) : null);

/** repickHeld for every decision of `t` something acted on, by its id: what a card drawn as it stood at his press says of the thread as it is. None: no such decision. Pure. */
export function repicksHeld(t: RepickThread): Record<string, RepickPlace | null> | undefined {
  const ids = new Set(actedAsks(t).flatMap(({ r }) => r.askId ?? []));
  return ids.size ? Object.fromEntries([...ids].map((askId) => [askId, repickHeld(t, { askId })])) : undefined;
}

/** His picks another one took the place of (`repick`), by message id: the options say which one stands, so no line of his own says an older one. A message that carries more than the pick, words or a picture, stays, so that content is not hidden with the pick. A pick on a question kept open names no id, only the reply that asks it: one sent to that very reply is of the same question, so the earlier pick does not show under the options once it is changed. Pure. */
export function changedPicks(t: Pick<RepickThread, 'messages'>): ReadonlySet<string> {
  return new Set(t.messages.flatMap(({ repick, at, delivery, re, reReplies }) => (repick?.askId && !delivery?.withdrawn
    ? t.messages.filter((m) => m.at < at && !m.images?.length && personsReply(m) && ([answeredAsk(m), m.repick?.askId].includes(repick.askId) || (!!re && m.re === re && !!m.reReplies?.some((name) => reReplies?.includes(name)))) && pickedAlone(m, repick.options, undefined)).map((m) => m.id) : [])));
}

export type PickNow = NonNullable<ReturnType<typeof pickOf>> & { options: string[]; decision?: string };

/** The pick that stands on the decision `askId` of `t` (none: the newest he picked on), or stood by `until`. An ask of it that ended another way, asked again since, hides no pick; one he answered in words of his own does. Pure. */
export function pickNow(t: RepickThread, askId?: string, until?: string): PickNow | undefined {
  const messages = until ? t.messages.filter((m) => m.at <= until) : t.messages;
  const inWords = new Set<string>();
  for (const { r } of actedAsks(t, askId)) {
    if (r.askId && inWords.has(r.askId)) continue;
    const pick = pickOf(r, { ...t, messages });
    if (!pick && r.askId && settledIt(r, messages)) inWords.add(r.askId);
    if (pick) return { ...pick, options: r.options!, ...(r.askId ? { decision: r.askId } : {}) };
  }
  return undefined;
}

/** The question among the replies `names` of the box `re`. Pure. */
export const askInBox = (t: Asked, re: string, names: readonly string[]): ThreadReply | undefined => holdersOf(t).find((h) => h.re === re)?.replies.find((x) => x.kind === 'ask' && names.includes(x.name));

/** What `text`, sent to the box `re` naming the replies `names`, changes: his pick on the decision among them, when it is another of its options, or the send names one as pressed (`pressed`). Pure. */
export function repickBy(t: RepickThread, re: string, names: readonly string[], text: string, pressed?: string): Repick | undefined {
  const r = askInBox(t, re, names);
  const pick = r && pickOf(r, t), next = r && (pressed !== undefined ? pickWithin(pressed, r.options ?? []) : optionOf({ text }, r.options ?? [], r.ask));
  return pick && next && next !== pick.label ? { was: pick.label, options: r.options!, ...(r.askId ? { askId: r.askId } : {}) } : undefined;
}
