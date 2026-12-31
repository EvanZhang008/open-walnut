/**
 * Which question of a card a press, or words typed in a decision's own field, answer. A page can still show an older
 * question while the task already asks another one with the same options, so the option alone does not name the question:
 * the answer would be stored on one the reader never saw. The page says it: the question by its id, and the option pressed
 * (box-ref.ts PressRef). A send with no id that quotes the question (`Answer to "<question>": <option>`, user-status.ts
 * askAnswerText) says it by those words, exactly. Any other send says nothing here, and gets the default reading. Pure.
 */
import { cardAnswerReadings } from '../user-status.js';
import type { BoxRef, PressRef } from './box-ref.js';
import { choicesOf } from './thread-ask-choices.js';
import { isDecisionAck } from './decision-ack.js';
import { taskAskWaits } from './thread-decision-waits.js';
import { optionWithin, pickOf, pickWithin, type RepickThread } from './thread-repick.js';
import { validReplies, type ThreadReply } from './thread-requests.js';
import type { OnQuestion, PickBy } from './thread-message-types.js';
import type { OrgThread, ThreadReportAsk } from './thread-types.js';

/** The question being answered: whether it waits on the user now, the option pressed, and, for one the card holds as asked before, that asking. */
export interface PressedQuestion { id?: string; waits: boolean; pick?: string; /** How he gave `pick`, where the send says (OnQuestion.by). */ by?: PickBy; /** The option and no word more, or an Acknowledge of it (decision-ack.ts). */ alone: boolean; asked?: ThreadReply; /** Its words. */ ask?: string; options: readonly string[] }

interface Question { id?: string; also?: readonly string[]; ask?: string; options: readonly string[]; waits: boolean; asked?: ThreadReply }

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** The same words, one of them maybe cut short with an ellipsis (a summary is). */
const sameWords = (a: string | undefined, b: string | undefined): boolean => {
  const [x, y] = [flat(a), flat(b)], cut = (s: string, whole: string) => s.endsWith('\u2026') && s.length > 20 && whole.startsWith(s.slice(0, -1).trimEnd());
  return !!x && !!y && (x === y || cut(x, y) || cut(y, x));
};
const sameId = (a: string | undefined, b: string): boolean => !!a && a.toLowerCase() === b.toLowerCase();

/** The questions of `t`, those that wait on the user first, then the newest. */
function questionsOf(t: OrgThread): Question[] {
  const place = (p: ThreadReportAsk, waits: boolean): Question => ({ id: p.id, ...(p.also ? { also: p.also } : {}), ...(p.ask ? { ask: p.ask } : {}), options: p.options ?? [], waits });
  const own: Question[] = t.state === 'needs' ? [{ ...(t.askId ? { id: t.askId } : {}), ...(t.ask ? { ask: t.ask } : {}), options: (t.options ?? []).map((o) => o.label), waits: true }] : [];
  const asks = [t.opener, ...t.messages].flatMap((h) => (h?.replies?.length ? validReplies(h.replies) : [])).filter((r) => r.kind === 'ask' && !!r.askId).sort((a, b) => b.at.localeCompare(a.at));
  const waits = taskAskWaits(t), its = t.reportAsk ? [place(t.reportAsk, waits)] : [];
  return [...own, ...(waits ? its : []), ...asks.map((r): Question => ({ id: r.askId!, ...(r.ask ? { ask: r.ask } : {}), options: r.options ?? [], waits: false, asked: r })), ...(waits ? [] : its), ...(t.reportAsk?.was ?? []).map((p) => place(p, false))];
}

/**
 * The question the id `ask` stands for now. Drawn before its agent put those very words under the id of another question here
 * (undecided.ts leftOutFrom), it is one question with that one, which waits by its own id. The one reading of it for a press.
 */
function standsFor(all: readonly Question[], ask: string): Question | undefined {
  const named = all.find((x) => sameId(x.id, ask) || !!x.also?.some((id) => sameId(id, ask)));
  return named?.asked?.acted?.how === 'legacy' ? all.find((x) => x.waits && sameWords(x.ask, named.ask)) ?? named : named;
}

/**
 * The press names a question of `t` by its id and an option that question never offered: a page drawn before the card changed, or one
 * that took the question for another. It answers nothing, and no pick that stands there gives way to it. Told from what is stored: an id
 * the card does not know, a question with no options, and the task's own question, whose words its status cuts, are judged by nobody here. Pure.
 */
export function offersNoSuchPick(t: OrgThread, press: PressRef | undefined): boolean {
  const ask = press?.ask;
  if (press?.pick === undefined || ask === undefined || (t.reportAsk && sameId(t.reportAsk.id, ask))) return false;
  // The options of every asking of that question, under the id it was pressed by and the one it waits by.
  const all = questionsOf(t), now = standsFor(all, ask), its = all.filter((x) => sameId(x.id, ask) || x === now || (!!now?.id && sameId(x.id, now.id))), labels = [...new Set(its.flatMap((x) => [...x.options, ...(x.asked ? choicesOf(x.asked).map((c) => c.label) : [])]))];
  // Ticked together they are one pick of several: good while each is an option of that question.
  return labels.length > 0 && pickWithin(press.pick, labels) === undefined;
}

/** How he gave an option, as his send says it: a page that names the question names what he pressed too, so with none named he typed it. A send that names neither does not say. Pure. */
export const pickBy = (press: PressRef | undefined): PickBy | undefined => (press?.pick !== undefined ? 'press' : press?.ask !== undefined ? 'typed' : undefined);

/** The question of `t` that the words `text` answer; undefined: neither the send nor its words name one. */
export function pressedQuestion(t: OrgThread, text: string, press?: PressRef): PressedQuestion | undefined {
  const all = questionsOf(t), frames = cardAnswerReadings(text);
  const ask = press?.ask, byId = ask === undefined ? undefined : standsFor(all, ask);
  const quoted = frames.flatMap((f) => { const x = all.find((y) => sameWords(y.ask, f.ask)); return x ? [{ x, words: f.words }] : []; })[0];
  const q = byId ?? quoted?.x;
  // An id and quoted words that are both none of the card's: another question, whatever waits here now.
  if (!q) return ask !== undefined && frames.length ? { id: ask, waits: false, alone: false, options: [] } : undefined;
  if (isDecisionAck(text)) return { ...(q.id ? { id: q.id } : {}), waits: q.waits, alone: true, ...(q.asked ? { asked: q.asked } : {}), ...(q.ask ? { ask: q.ask } : {}), options: q.options };
  const said = [text, ...frames.filter((f) => sameWords(q.ask, f.ask)).map((f) => f.words)];
  const pressed = press?.pick === undefined ? undefined : pickWithin(press.pick, q.options);
  const hit = said.map((words) => ({ words, pick: optionWithin(words, q.options) })).find((x) => x.pick !== undefined);
  const pick = pressed ?? hit?.pick, by = pick === undefined ? undefined : pickBy(press);
  return { ...(q.id ? { id: q.id } : {}), waits: q.waits, ...(pick !== undefined ? { pick } : {}), ...(by ? { by } : {}), alone: pick !== undefined && said.some((w) => flat(w).toLowerCase() === flat(pick).toLowerCase()), ...(q.asked ? { asked: q.asked } : {}), ...(q.ask ? { ask: q.ask } : {}), options: q.options };
}

/** What a press on a question that already has a pick changes: the option that stood, as another pick from its own card says it (thread-repick.ts). */
export function repickedBy(t: RepickThread, q: PressedQuestion | undefined): { was: string; options: string[]; askId?: string } | undefined {
  const was = q?.asked && !q.waits && q.pick !== undefined ? pickOf(q.asked, t)?.label : undefined;
  return was !== undefined && was !== q!.pick ? { was, options: [...q!.options], ...(q!.id ? { askId: q!.id } : {}) } : undefined;
}

/** Where a send says it was typed: the box of a card and the replies it names there (threads-model.ts FileMessageInput). */
export interface PlaceRef { re?: string | undefined; reReplies?: readonly string[] | undefined; reReply?: { id: string } | undefined }

/**
 * A send that names a question by its id and, in the same breath, the place of another: the id is the question he answered, and the place
 * counts only where it names that same one (or none). A page left open from before keeps sending both, and its place can be an older
 * question's: taken by it, his answer is stored on that one and the question he answered goes on waiting. `other`: the card knows the id,
 * so the place is dropped. `unknown`: it does not, and his words answer nothing here, never the place's question. Every door asks this. Pure.
 */
export function idOverPlace(t: OrgThread, press: PressRef | undefined, place: PlaceRef | undefined): 'other' | 'unknown' | undefined {
  const ask = press?.ask;
  if (ask === undefined || place?.re === undefined) return undefined;
  const head = place.re === 'opener' ? t.opener : t.messages.find((m) => m.id === place.re);
  const placed = (head?.replies?.length ? validReplies(head.replies) : []).flatMap((r) => (r.kind === 'ask' && r.askId && (place.reReplies?.includes(r.name) || (!!r.id && r.id === place.reReply?.id)) ? [r.askId] : []));
  if (!placed.length || placed.some((id) => sameId(id, ask))) return undefined;
  // A question joined to another is one with it, by the id of either: the one reading of an id (pressedQuestion) says which.
  const question = (id: string) => pressedQuestion(t, '', { ask: id }), named = question(ask);
  if (!named) return 'unknown';
  return placed.some((id) => { const q = question(id); return !!q?.id && !!named.id && sameId(q.id, named.id); }) ? undefined : 'other';
}

/** Over a send's own fields: it has no place, and goes by the id it names, as a send that never had one. */
export const NO_PLACE = { re: undefined, reAt: undefined, reReplies: undefined, reReply: undefined, fromCard: undefined, boxOff: undefined } as const;

/** The place a box names, as the filing reads it. Pure. */
export const placeOf = (box: BoxRef | undefined): PlaceRef | undefined => box && { re: box.re, reReplies: box.replies, ...(box.reply ? { reReply: { id: box.reply } } : {}) };

/**
 * What a send from the box of a question kept beside the card's own says he chose there: the option it names as pressed, or, with none
 * named, the label his whole words are. Undefined: another question than the box's, or his own words. Pure.
 */
export function chosenInBox(t: Pick<OrgThread, 'opener' | 'messages'>, re: string, names: readonly string[], text: string, press: PressRef | undefined): OnQuestion | undefined {
  const head = re === 'opener' ? t.opener : t.messages.find((m) => m.id === re);
  const r = validReplies((head as { replies?: unknown } | undefined)?.replies).filter((x) => x.kind === 'ask' && names.includes(x.name)).at(-1);
  if (!r?.askId || (press?.ask !== undefined && !sameId(r.askId, press.ask))) return undefined;
  const pick = press?.pick === undefined ? optionWithin(text, r.options ?? []) : pickWithin(press.pick, r.options ?? []), by = pickBy(press);
  return pick === undefined ? undefined : { askId: r.askId, pick, ...(by ? { by } : {}) };
}
