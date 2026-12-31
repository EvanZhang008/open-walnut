/**
 * The items of a close hold (result_report.owed, owed-to-user.ts), each ended on its own. A task left him one or more things
 * when its close was refused; one of them may be the question its report asks. That one is asked where every question of a
 * report is, and ends when it ends there: he answered it on its card, in its own box, on the card or the task the report
 * left it to, a lead answered it in his place, its session said why it is over, or its report asks another question. A line of
 * his in the task's chat that names no question ends the report's, and not this: the hold then asks it itself. The rest of the
 * hold stays before him, and the hold ends with its last item.
 *
 * An item is a question by the decision id both hold; where one side has none (an older hold, a step of a note), by the same
 * words within the one task (same-ask.ts askedInWords), never by close ones. Pure.
 */
import { randomBytes } from 'node:crypto';
import { askedInWords } from '../same-ask.js';
import { LEFT_FOR_YOU as LEFT } from '../action-needed.js';
import { openOwed, type HeldDecision, type HeldItemEnd, type HeldPlace, type TaskOwed, type TaskResultReport } from '../peers/structured-reply.js';
import { askFormFrom, type StatusReport } from '../user-status.js';
import { ASK_OVER, readDeclared } from '../ask-decision.js';
import type { Task } from '../types.js';

/** A question by its decision id and its words. */
export interface HeldQuestion { id?: string; ask?: string }
/** A task's report as far as its hold reads it. */
type Asked = Pick<StatusReport, 'state' | 'ask' | 'ask_id' | 'last_ask' | 'decision_owner' | 'ask_kind' | 'ask_options' | 'ask_more'>;
/** What a write of the task changes of its hold. */
export type HoldChange = Pick<Task, 'result_report'> | Record<string, never>;

export const HELD_ASK_MAX = 300;
/** The end of a question he answered at the place the task's report left it to. */
export const ANSWERED_THERE = 'Answered where the task left it.';
/** What a step of the task's own note begins with (its label, "You:"): words of no question, and none he needs to read. */
const NOTE_STEP = /^\s*(?:\[(?:TODO|WIP|WAIT|BLOCKED)\]\s+(?:[*_]{0,2}you[*_]{0,2}\s*:[*_]{0,2}\s*)?|[*_]{0,2}you[*_]{0,2}\s*:[*_]{0,2}\s*)/i;

/** Cut to `max` characters, never inside a surrogate pair. */
export function cut(t: string, max = HELD_ASK_MAX): string {
  const chars = Array.from(t);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : t;
}

/** An item without the mark of the note it was read from. */
export const heldPlain = (item: string): string => item.replace(NOTE_STEP, '') || item;

/** What a hold of these items asks him: one in its own words (a step of a note after what it is), else the list of them. */
export const heldAskOf = (items: readonly string[]): string =>
  cut(items.length > 1 ? `${LEFT}${items.map((t, n) => `${n + 1}) ${t}`).join('; ')}` : NOTE_STEP.test(items[0]!) ? `${LEFT}${heldPlain(items[0]!)}` : items[0]!);

/** `item` as he reads it by itself. */
export const heldWords = (item: string): string => heldAskOf([item]);

const sameId = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** `item` of the hold is that question. */
export function isHeldItem(owed: Pick<TaskOwed, 'items' | 'ask' | 'ids' | 'asked'>, item: string, q: HeldQuestion): boolean {
  const id = owed.ids?.[item], there = owed.asked?.[item]?.id;
  if (there && q.id && sameId(there, q.id)) return true;
  if (id && q.id) return sameId(id, q.id);
  // `owed.ask` of a hold of one: what an older Walnut worded it as.
  return [item, heldWords(item), ...(owed.items.length === 1 ? [owed.ask] : [])].some((words) => askedInWords(q.ask, words));
}

/** The items of the open hold that are that question. */
export const heldItems = (owed: TaskOwed | undefined, q: HeldQuestion): string[] => owed?.items.filter((i) => isHeldItem(owed, i, q)) ?? [];

/** The questions the task asks him elsewhere than in its hold: its report's own, and each one a card of its own took off it. */
export const askedBeside = (r: StatusReport | null | undefined, taken: ReadonlyArray<{ ask: Pick<StatusReport, 'ask' | 'ask_id'> }>): HeldQuestion[] =>
  [...(r?.state === 'needs' && r.ask ? [r] : []), ...taken.map((t) => t.ask)].map(({ ask, ask_id }) => ({ ask, ...(ask_id ? { id: ask_id } : {}) }));

/** That question is over: off the hold, which ends with its last item. The items that end leave the result's not-done list too. */
export const endHeld = (report: TaskResultReport | undefined, q: HeldQuestion, end: Omit<HeldItemEnd, 'item' | 'id'>): HoldChange =>
  endHeldItems(report, heldItems(openOwed(report), q), end);

/**
 * The hold as it is before `items` end while the report `r` asks them, or has just ended them: each keeps its question's form, its choices too.
 * A hold holds none while the report asks, so an answer he takes back would leave him the bare question.
 */
export function withForms(report: TaskResultReport | undefined, items: readonly string[], r: Asked | null | undefined): TaskResultReport | undefined {
  const owed = openOwed(report), was = r?.state === 'needs' && r.ask ? r : r?.last_ask?.over?.asked;
  if (!report || !owed || !was?.ask) return report;
  const its = items.filter((i) => !owed.forms?.[i] && isHeldItem(owed, i, questionOf(was)));
  if (!its.length) return report;
  const form = askFormFrom(was.ask, was.ask_kind, was.ask_options, was.ask_more);
  return { ...report, owed: { ...owed, forms: { ...owed.forms, ...Object.fromEntries(its.map((i) => [i, form])) } } };
}

/** Those items of the open hold are over (endHeld). */
export function endHeldItems(report: TaskResultReport | undefined, over: readonly string[], end: Omit<HeldItemEnd, 'item' | 'id'>): HoldChange {
  const owed = openOwed(report);
  if (!report || !owed || !owed.items.some((i) => over.includes(i))) return {};
  const items = owed.items.filter((i) => !over.includes(i));
  // Of an item that was owed again after an end with no answer of his, the last end alone is kept.
  const ended = [...(owed.ended ?? []).filter((e) => !over.includes(e.item)), ...owed.items.filter((i) => over.includes(i)).map((item): HeldItemEnd => ({ item, ...(owed.ids?.[item] ? { id: owed.ids[item] } : {}), ...(owed.places?.[item] ? { place: owed.places[item] } : {}), ...(owed.asked?.[item] ? { asked: owed.asked[item] } : {}), ...(owed.forms?.[item] ? { form: owed.forms[item] } : {}), ...end }))];
  const { not_done, ...rest } = report, left = not_done?.filter((i) => !over.includes(i));
  return { result_report: { ...rest, ...(left?.length ? { not_done: left } : {}),
    owed: items.length ? { ...owed, items, ask: heldAskOf(items), ended } : { ...owed, ended, settled: { at: end.at, ...(end.by ? { by: end.by } : {}), how: 'taken', ...(end.note ? { note: end.note } : {}) } } } };
}

/** The items that ended as `was` says are his again, first in the hold: his answer was taken back, or the word of it never reached the task. */
export function heldAgain(report: TaskResultReport | undefined, was: (e: HeldItemEnd) => boolean): HoldChange {
  const owed = report?.owed, back = owed?.ended?.filter(was) ?? [];
  if (!report || !owed || !back.length) return {};
  const { settled, ended, ...rest } = owed, left = ended!.filter((e) => !back.includes(e));
  // Settled as a whole by another word since (a close, a lead's settle), not by the end of its last item: that word stands for what it
  // was about, the things still open then. One he had ended before is none of them, so it is his again, unless he closed the task himself.
  const whole = settled && !ended!.some((e) => e.at === settled.at) ? settled : undefined;
  // A lead may say `taken` too, so it is who said it, and a close by one Walnut could not name counts as his.
  const his = whole?.by === 'human' || (whole?.how === 'taken' && whole.by === 'unknown');
  const texts = [...new Set(back.map((e) => e.item))].filter((i) => !whole || (!his && !owed.items.includes(i)));
  if (whole && !texts.length) return { result_report: { ...report, owed: { ...rest, settled, ...(left.length ? { ended: left } : {}) } } };
  // What that word settled keeps its end, each by itself.
  if (whole) left.push(...owed.items.map((item): HeldItemEnd => ({ item, ...(owed.ids?.[item] ? { id: owed.ids[item] } : {}), ...(owed.places?.[item] ? { place: owed.places[item] } : {}), at: whole.at, by: whole.by, ...(whole.note ? { note: whole.note } : {}) })));
  const { ids: _ids, item_ids: _boxes, places: _places, asked: _asked, forms: _forms, ...bare } = rest, open: typeof rest = whole ? bare : rest, its = back.filter((e) => texts.includes(e.item));
  // One that ended as the hold's last item kept its place in the list.
  const items = [...texts, ...(settled ? [] : owed.items).filter((i) => !texts.includes(i))];
  const of = <V>(key: (e: HeldItemEnd) => V | undefined): Record<string, V> => Object.fromEntries(its.flatMap((e) => { const v = key(e); return v === undefined ? [] : [[e.item, v]]; }));
  const ids = { ...open.ids, ...of((e) => e.id) }, places = { ...open.places, ...of((e) => e.place) }, asked = { ...open.asked, ...of((e) => e.asked) }, forms = { ...open.forms, ...of((e) => e.form) };
  // One a later hold took over with its end alone gets a box again; a hold an older Walnut wrote has none.
  const boxes = open.item_ids ?? (owed.items.length && !whole ? undefined : {});
  // The result is open again with it.
  const { settled: _whole, ...result } = report;
  return { result_report: { ...(whole ? result : report), not_done: [...new Set([...(report.not_done ?? []).filter((i) => !whole || !owed.items.includes(i)), ...texts])], owed: { ...open, items, ask: heldAskOf(items),
    ...(Object.keys(ids).length ? { ids } : {}), ...(Object.keys(places).length ? { places } : {}), ...(Object.keys(asked).length ? { asked } : {}), ...(Object.keys(forms).length ? { forms } : {}), ...(boxes ? { item_ids: { ...of(() => newItemBox()), ...boxes } } : {}), ...(left.length ? { ended: left } : {}) } } };
}

/** An id for the box of an item, and whether an id is one: also of an item that is over, which a stale page still shows. */
export const newItemBox = (): string => `hold-${randomBytes(6).toString('hex')}`;
export const isItemBox = (id: string): boolean => /^hold-[0-9a-f]{12}$/.test(id);
/** The item of the open hold whose own box goes by `id`. */
export const itemOfBox = (report: TaskResultReport | undefined, id: string): string | undefined => {
  const owed = openOwed(report);
  return owed?.items.find((i) => owed.item_ids?.[i] === id);
};

/** The card's decision the report `r` left its question to; undefined: it left it to none, or to a place that is no card of the task tree. */
const leftTo = (r: Pick<StatusReport, 'decision_owner'> | null | undefined): HeldDecision | undefined => {
  const ref = r?.decision_owner;
  return ref?.thread && ref.decisionId && !ref.apart && !ref.standing && !ref.letter ? { task: ref.taskId, id: ref.decisionId } : undefined;
};

/** The decision of a card elsewhere that `item` of the open hold of `task` stands for: the one its report leaves it to now, else the one the hold keeps. */
export function askedElsewhere(task: Pick<Task, 'result_report' | 'status_report'>, item: string): HeldDecision | undefined {
  const owed = openOwed(task.result_report), r = task.status_report;
  if (!owed) return undefined;
  return (r?.state === 'needs' && isHeldItem(owed, item, questionOf(r)) ? leftTo(r) : undefined) ?? owed.asked?.[item];
}

const questionOf = (r: Pick<StatusReport, 'ask' | 'ask_id'>): HeldQuestion => ({ ask: r.ask, ...(r.ask_id ? { id: r.ask_id } : {}) });
/** Two questions of one task are one: by their ids when both have one, else by the same words. */
export const sameHeld = (a: HeldQuestion, b: HeldQuestion): boolean => (a.id && b.id ? sameId(a.id, b.id) : askedInWords(a.ask, b.ask));

export const samePlace = (a: HeldPlace, b: HeldPlace): boolean =>
  ('letter' in a ? 'letter' in b && a.letter === b.letter : 'choice' in b && a.choice === b.choice && a.board === b.board);

/** What the last hold of `task` kept of its items' ends, however often the task was closed and opened again since: its note is one text that says of no line when it was written, so a line in the same words is the one he answered. */
export const heldEnds = (task: Pick<Task, 'result_report'>): HeldItemEnd[] => task.result_report?.owed?.ended ?? [];

/** What a result that takes the place of `report` keeps of a hold that is over: how its things ended, and nothing open. */
export const endsKept = (report: TaskResultReport | undefined): Pick<TaskResultReport, 'owed'> => {
  const owed = report?.owed;
  return owed?.ended?.length && !openOwed(report) ? { owed: { items: [], ask: '', at: owed.at, by: owed.by, ended: owed.ended } } : {};
};

/**
 * He ended that thing himself, by its last end: the task owes it to him no more, though the line of its note still stands. One
 * that still asks him at its own place (`asksThere`: a letter, a Board choice, a card) is past only by his words in its box
 * here, since every other end of his would have ended it there. One that ended with no word of his is owed still.
 */
export function endedByHim(ends: readonly HeldItemEnd[], item: { text: string; id?: string; place?: HeldPlace }, asksThere = false): boolean {
  const { place } = item, q = { ask: heldPlain(item.text), id: item.id };
  const end = ends.filter((e) => (place ? !!e.place && samePlace(e.place, place) : sameHeld({ ask: heldPlain(e.item), id: e.id }, q))).at(-1);
  return end?.by === 'human' && (!asksThere || !!end.row);
}

/** What the question of a report is beside the ones an open hold keeps (idBesideHeld): one of them, or one of its own. */
export interface BesideHeld { again?: string; own?: true }

/**
 * Which decision the report `next` asks while the hold keeps questions of the task: a held one, by the id its session said or
 * in the same words (`again`, that id), or, in other words than the question `prev` asked with that id not said, one of its
 * own (`own`): nothing but close words says the two are one. None: the ids say it as ever (ask-decision.ts).
 */
export function idBesideHeld(task: Pick<Task, 'result_report'>, prev: Asked | null | undefined, next: Pick<StatusReport, 'state' | 'ask' | 'ask_id'>): BesideHeld {
  const owed = openOwed(task.result_report);
  if (!owed || next.state !== 'needs' || !next.ask?.trim()) return {};
  const { id: said } = readDeclared(next.ask_id, undefined);
  const again = owed.items.find((i) => owed.ids?.[i] && (said ? sameId(owed.ids[i]!, said) : askedInWords(next.ask, heldWords(i))));
  if (again) return { again: owed.ids![again]! };
  return (!said || !prev?.ask_id || !sameId(said, prev.ask_id)) && prev?.state === 'needs' && !!prev.ask && heldItems(owed, questionOf(prev)).length > 0 && !askedInWords(prev.ask, next.ask) ? { own: true } : {};
}

/** A question the task asked before that the hold alone asks now, the last of them, but for the one `report` asks: with its id where it has one. */
export function keptQuestion(result: TaskResultReport | undefined, report: Asked | null | undefined): { ask: string; id?: string } | undefined {
  const owed = openOwed(result), asked = report?.state === 'needs' && report.ask ? heldItems(owed, questionOf(report)) : [];
  const item = owed?.items.filter((i) => owed.forms?.[i] && !asked.includes(i)).pop();
  return item === undefined ? undefined : { ask: heldWords(item), ...(owed!.ids?.[item] ? { id: owed!.ids[item] } : {}) };
}

/** The word of a report that a question is over though he did not answer it (`close_why`), whose word it is, and the id of the question it is about: the one its session named, or was asked about. */
export interface SaidOver { why: string; by: string; id?: string }

/** The question `said` is about is another than the one the report `prev` asks: one the hold alone asks, if any. */
export const saidOfAnother = (said: Pick<SaidOver, 'id'> | undefined, prev: Asked | null | undefined): boolean =>
  !!said?.id && !(prev?.state === 'needs' && !!prev.ask && !!prev.ask_id && sameId(said.id, prev.ask_id));

/**
 * The hold once the report `next` takes the place of `prev`: the question `prev` asked is over where `next` says how it ended
 * (`last_ask.over`, or `said` beside another question), and where he answered it at the place it was left to (`answered`). It is
 * not because `next` asks another one: he has not answered it, so it is asked beside that one. Nor is one
 * that a card of the task took, or that still waits at another place; nor one that ended with a line of his in the
 * chat, which may be about anything. A question the hold alone asks (keptQuestion) ends by `said` only when that names it by its
 * id: he may have answered another one meanwhile, and a word about that one ends none he has not answered.
 */
export function heldAfterReport(report: TaskResultReport | undefined, prev: Asked | null | undefined, next: Asked, answered: boolean, said?: SaidOver): HoldChange {
  if (!openOwed(report)) return {};
  if (said && saidOfAnother(said, prev)) {
    const its = questionOf(next), ends = next.state === 'needs' && !!its.id && sameId(its.id, said.id!) ? {} : endHeld(report, { id: said.id }, { at: new Date().toISOString(), by: said.by, note: said.why });
    return { ...ends, ...heldAfterReport(ends.result_report ?? report, prev, next, answered) };
  }
  const asks = next.state === 'needs' && !!next.ask?.trim();
  if (prev?.state !== 'needs' || !prev.ask) return {};
  const q = questionOf(prev);
  if (asks && sameHeld(q, questionOf(next))) return {};
  const last = next.last_ask, over = !asks && last?.over && sameHeld(q, last) ? last.over : undefined;
  const at = new Date().toISOString();
  if (over && over.why !== ASK_OVER.chat) return endHeld(report, q, { at, ...(over.by ? { by: over.by } : {}), note: over.why });
  if (answered) return endHeld(report, q, { at, by: 'human', note: ANSWERED_THERE });
  if (asks && said) return endHeld(report, q, { at, by: said.by, note: said.why });
  return stillAsked(report, q, prev);
}

/** The hold asks `q` itself from here on, as the report `was` asked it: with its choices, and the card's decision that report had left it to, or none. */
function stillAsked(report: TaskResultReport | undefined, q: HeldQuestion, was: Asked): HoldChange {
  const owed = openOwed(report), its = heldItems(owed, q);
  if (!report || !owed || !its.length) return {};
  const to = leftTo(was), form = askFormFrom(was.ask!, was.ask_kind, was.ask_options, was.ask_more);
  const { asked: before, ...rest } = owed, asked = { ...Object.fromEntries(Object.entries(before ?? {}).filter(([i]) => !its.includes(i))), ...(to ? Object.fromEntries(its.map((i) => [i, to])) : {}) };
  return { result_report: { ...report, owed: { ...rest, ...(Object.keys(asked).length ? { asked } : {}), forms: { ...owed.forms, ...Object.fromEntries(its.map((i) => [i, form])) } } } };
}
