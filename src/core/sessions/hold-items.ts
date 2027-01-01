/**
 * The items of a close hold (result_report.owed, owed-to-user.ts), each ended on its own. A task left him one or more things
 * when its close was refused; one of them may be the question its report asks. That one is asked where every question of a
 * report is, and ends when it ends there: he answered it on its card, in its own box, on the card or the task the report
 * left it to, a lead answered it in his place, or its session said why it is over. A line of his in the task's chat that names no
 * question ends the report's, and not this, nor does another question of the report: the hold then asks it itself. The rest of the
 * hold stays before him, and the hold ends with its last item.
 *
 * An item is a question by the decision id both hold; where one side has none (an older hold, a step of a note), by the same
 * words within the one task (same-ask.ts askedInWords), never by close ones. Pure.
 */
import { randomBytes } from 'node:crypto';
import { askedInWords } from '../same-ask.js';
import { LEFT_FOR_YOU as LEFT } from '../action-needed.js';
import { openOwed, owedToHim, type HeldDecision, type HeldItemEnd, type HeldPlace, type TaskOwed, type TaskResultReport } from '../peers/structured-reply.js';
import { askFormFrom, type StatusReport } from '../user-status.js';
import { ASK_OVER, looseAsks, readDeclared, sentTwice } from '../ask-decision.js';
import { endedByHisLine } from '../org/ask-taken-report.js';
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

/** The task said its question `was` is the question `id` too: what the open hold keeps of the first goes by the second, or is over where the hold keeps that one. */
export function oneHeld(report: TaskResultReport | undefined, was: string, id: string, end: { at: string; by: string }): HoldChange {
  const owed = openOwed(report), its = heldItems(owed, { id: was });
  if (!report || !owed || !its.length) return {};
  if (heldItems(owed, { id }).length) return endHeldItems(report, its, { ...end, note: ASK_OVER.elsewhere });
  return { result_report: { ...report, owed: { ...owed, ids: { ...owed.ids, ...Object.fromEntries(its.map((i) => [i, id])) } } } };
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

/**
 * The held question the report `next` asks again, by the id its session said or in its very words (said to be "new", only that very write again: ask-decision.ts sentTwice): that id. Undefined: another
 * one, and the ids say which as ever (ask-decision.ts). Pure.
 */
export function idBesideHeld(task: Pick<Task, 'result_report'> & Partial<Pick<Task, 'status_report'>>, next: StatusReport): string | undefined {
  const owed = openOwed(task.result_report);
  if (!owed?.ids || next.state !== 'needs' || !next.ask?.trim()) return undefined;
  const { id: said, isNew } = readDeclared(next.ask_id, undefined);
  if (isNew) return heldAsks(undefined, task.result_report).find((q) => sentTwice(q, next))?.ask_id;
  // The report asks one in these words itself, with an id of its own: that is the one put again.
  const own = task.status_report;
  if (!said && own?.state === 'needs' && own.ask_id && askedInWords(own.ask, next.ask)) return undefined;
  const again = owed.items.find((i) => owed.ids![i] && (said ? sameId(owed.ids![i]!, said) : askedInWords(next.ask, heldWords(i))));
  return again && owed.ids[again];
}

/**
 * The open hold of `result` asks him `q` of its task: THE one split of who asks an earlier question. One a hold of his keeps is asked by the hold; any
 * other waits on the report beside its own (org/ask-beside-ask.ts). A lead's own hold asks him nothing, so it keeps none. Pure.
 */
export const heldForHim = (result: TaskResultReport | undefined, q: Pick<StatusReport, 'ask' | 'ask_id'>): boolean => heldItems(owedToHim(result), questionOf(q)).length > 0;

/** The questions a task asked before that its hold (of `result`) alone asks now, but for the one its report `r` asks, the last left first: each as a report asking it. Pure. */
export function heldAsks(r: StatusReport | null | undefined, result: TaskResultReport | undefined): StatusReport[] {
  const owed = owedToHim(result), asked = r?.state === 'needs' && r.ask ? heldItems(owed, questionOf(r)) : [];
  return (owed?.items ?? []).flatMap((i): StatusReport[] => {
    const form = owed!.forms?.[i];
    if (!form || asked.includes(i)) return [];
    return [{ state: 'needs', at: owed!.at, ask: heldWords(i), ...(owed!.ids?.[i] ? { ask_id: owed!.ids[i] } : {}), ...(form.kind ? { ask_kind: form.kind } : {}), ...(form.options ? { ask_options: form.options } : {}), ...(form.more ? { ask_more: form.more } : {}) }];
  }).reverse();
}

/** The questions a task's report `r` itself asks beside its own, on no card (ask-decision.ts looseAsks). Pure. */
export const reportBeside = (r: StatusReport | null | undefined, result: TaskResultReport | undefined): StatusReport[] => looseAsks(r).filter((q) => !heldForHim(result, q));

/** Every question he is asked beside the one of the task's report `r`, on the report or by the hold, each once. Pure. */
export const asksBeside = (r: StatusReport | null | undefined, result: TaskResultReport | undefined): StatusReport[] => [...reportBeside(r, result), ...heldAsks(r, result)];

/**
 * The hold once the report `next` takes the place of `prev`: the question `prev` asked is over where `next` says how it ended
 * (`last_ask.over`), and where he answered it at the place it was left to (`answered`). It is not because `next` asks another
 * one: he has not answered it, so the hold asks it beside that one. Nor is one that a card of the task took, or that still waits at
 * another place; nor one that ended with a line of his in the chat, which may be about anything.
 */
export function heldAfterReport(report: TaskResultReport | undefined, prev: StatusReport | null | undefined, next: StatusReport, answered: boolean): HoldChange {
  const own = ownHeldAfter(report, prev, next, answered);
  if (!endedByHisLine(next, prev)) return own;
  // Those that waited beside it on no card are over with it, off a lead's own hold too, or that lead could not close over them.
  return looseAsks(prev).reduce<HoldChange>((out, q) => ({ ...out, ...endHeld(out.result_report ?? report, questionOf(q), { at: next.at, by: 'human', note: ASK_OVER.set }) }), own);
}

function ownHeldAfter(report: TaskResultReport | undefined, prev: Asked | null | undefined, next: Asked, answered: boolean): HoldChange {
  if (!openOwed(report) || prev?.state !== 'needs' || !prev.ask) return {};
  const q = questionOf(prev), asks = next.state === 'needs' && !!next.ask?.trim();
  if (asks && sameHeld(q, questionOf(next))) return {};
  const last = next.last_ask, over = last?.over && sameHeld(q, last) ? last.over : undefined;
  const at = new Date().toISOString();
  if (over && over.why !== ASK_OVER.chat) return endHeld(report, q, { at, ...(over.by ? { by: over.by } : {}), note: over.why });
  if (answered) return endHeld(report, q, { at, by: 'human', note: ANSWERED_THERE });
  return stillAsked(report, q, prev);
}

/** The hold asks him `q` itself from here on (heldForHim), as the report `was` asked it: under its id, with its choices, and the card's decision that report had left it to, or none. */
export function stillAsked(report: TaskResultReport | undefined, q: HeldQuestion, was: Asked): HoldChange {
  const owed = owedToHim(report), its = heldItems(owed, q);
  if (!report || !owed || !its.length) return {};
  const to = leftTo(was), form = askFormFrom(was.ask!, was.ask_kind, was.ask_options, was.ask_more), each = <V>(v: V): Record<string, V> => Object.fromEntries(its.map((i) => [i, v]));
  const { asked: before, ...rest } = owed, asked = { ...Object.fromEntries(Object.entries(before ?? {}).filter(([i]) => !its.includes(i))), ...(to ? each(to) : {}) };
  return { result_report: { ...report, owed: { ...rest, ...(q.id ? { ids: { ...each(q.id), ...owed.ids } } : {}), ...(Object.keys(asked).length ? { asked } : {}), forms: { ...owed.forms, ...each(form) } } } };
}
