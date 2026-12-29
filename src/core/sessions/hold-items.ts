/**
 * The items of a close hold (result_report.owed, owed-to-user.ts), each ended on its own. A task left him one or more things
 * when its close was refused; one of them may be the question its report asks. That one is asked where every question of a
 * report is, and ends when it ends there: he answered it on its card, in the task's chat, on the card or the task the report
 * left it to, a lead answered it in his place, its session said why it is over, or its report asks another question. The rest
 * of the hold stays before him, and the hold ends with its last item.
 *
 * An item is a question by the decision id both hold; where one side has none (an older hold, a step of a note), by the same
 * words within the one task (same-ask.ts askedInWords), never by close ones. Pure.
 */
import { askedInWords } from '../same-ask.js';
import { openOwed, type HeldItemEnd, type TaskOwed, type TaskResultReport } from '../peers/structured-reply.js';
import { ASK_OVER } from '../ask-decision.js';
import type { StatusReport } from '../user-status.js';
import type { Task } from '../types.js';

/** A question by its decision id and its words. */
export interface HeldQuestion { id?: string; ask?: string }
/** A task's report as far as its hold reads it. */
type Asked = Pick<StatusReport, 'state' | 'ask' | 'ask_id' | 'last_ask'>;
/** What a write of the task changes of its hold. */
export type HoldChange = Pick<Task, 'result_report'> | Record<string, never>;

export const HELD_ASK_MAX = 300;
/** The end of a question he answered at the place the task's report left it to. */
export const ANSWERED_THERE = 'Answered where the task left it.';
/** A step of the task's own note: words of no question. */
const NOTE_STEP = /^\s*(?:\[(?:TODO|WIP|WAIT|BLOCKED)\]\s|[*_]{0,2}you[*_]{0,2}\s*:)/i;

/** Cut to `max` characters, never inside a surrogate pair. */
export function cut(t: string, max = HELD_ASK_MAX): string {
  const chars = Array.from(t);
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : t;
}

/** What a hold of these items asks him: a question in its own words, else the list of them. */
export const heldAskOf = (items: readonly string[]): string =>
  cut(items.length === 1 && !NOTE_STEP.test(items[0]!) ? items[0]! : `Left for you when this task was closed: ${items.map((t, n) => `${n + 1}) ${t}`).join('; ')}`);

/** `item` as he reads it by itself. */
export const heldWords = (owed: Pick<TaskOwed, 'items' | 'ask'>, item: string): string => (owed.items.length === 1 ? owed.ask : heldAskOf([item]));

const sameId = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** `item` of the hold is that question. */
export function isHeldItem(owed: Pick<TaskOwed, 'items' | 'ask' | 'ids'>, item: string, q: HeldQuestion): boolean {
  const id = owed.ids?.[item];
  return id && q.id ? sameId(id, q.id) : askedInWords(q.ask, item) || askedInWords(q.ask, heldWords(owed, item));
}

/** The items of the open hold that are that question. */
export const heldItems = (owed: TaskOwed | undefined, q: HeldQuestion): string[] => owed?.items.filter((i) => isHeldItem(owed, i, q)) ?? [];

/** The questions the task asks him elsewhere than in its hold: its report's own, and each one a card of its own took off it. */
export const askedBeside = (r: StatusReport | null | undefined, taken: ReadonlyArray<{ ask: Pick<StatusReport, 'ask' | 'ask_id'> }>): HeldQuestion[] =>
  [...(r?.state === 'needs' && r.ask ? [r] : []), ...taken.map((t) => t.ask)].map(({ ask, ask_id }) => ({ ask, ...(ask_id ? { id: ask_id } : {}) }));

/** That question is over: off the hold, which ends with its last item. The items that end leave the result's not-done list too. */
export function endHeld(report: TaskResultReport | undefined, q: HeldQuestion, end: Omit<HeldItemEnd, 'item' | 'id'>): HoldChange {
  const owed = openOwed(report), over = heldItems(owed, q);
  if (!report || !owed || !over.length) return {};
  const items = owed.items.filter((i) => !over.includes(i));
  const ended = [...(owed.ended ?? []), ...over.map((item): HeldItemEnd => ({ item, ...(owed.ids?.[item] ? { id: owed.ids[item] } : {}), ...end }))];
  const { not_done, ...rest } = report, left = not_done?.filter((i) => !over.includes(i));
  return { result_report: { ...rest, ...(left?.length ? { not_done: left } : {}),
    owed: items.length ? { ...owed, items, ask: heldAskOf(items), ended } : { ...owed, ended, settled: { at: end.at, ...(end.by ? { by: end.by } : {}), how: 'taken', ...(end.note ? { note: end.note } : {}) } } } };
}

/** The items that ended as `was` says are his again, first in the hold: his answer was taken back, or the word of it never reached the task. */
export function heldAgain(report: TaskResultReport | undefined, was: (e: HeldItemEnd) => boolean): HoldChange {
  const owed = report?.owed, back = owed?.ended?.filter(was) ?? [];
  if (!report || !owed || !back.length) return {};
  // Settled as a whole by another word since (a close, a lead's settle): that one stands.
  if (owed.settled && !back.some((e) => e.at === owed.settled!.at)) return {};
  const { settled: _over, ended, ...open } = owed, texts = back.map((e) => e.item), left = ended!.filter((e) => !back.includes(e));
  // One that ended as the hold's last item kept its place in the list.
  const items = [...texts, ...(owed.settled ? [] : owed.items).filter((i) => !texts.includes(i))];
  return { result_report: { ...report, not_done: [...new Set([...(report.not_done ?? []), ...texts])], owed: { ...open, items, ask: heldAskOf(items), ...(left.length ? { ended: left } : {}) } } };
}

const questionOf = (r: Pick<StatusReport, 'ask' | 'ask_id'>): HeldQuestion => ({ ask: r.ask, ...(r.ask_id ? { id: r.ask_id } : {}) });
/** Two questions of one task are one: by their ids when both have one, else by the same words. */
export const sameHeld = (a: HeldQuestion, b: HeldQuestion): boolean => (a.id && b.id ? sameId(a.id, b.id) : askedInWords(a.ask, b.ask));

/**
 * The hold once the report `next` takes the place of `prev`: the question `prev` asked is over where `next` says how it ended
 * (`last_ask.over`), where he answered it at the place it was left to (`answered`), and where `next` asks another one. One
 * that a card of the task took, or that still waits at another place, is not.
 */
export function heldAfterReport(report: TaskResultReport | undefined, prev: Asked | null | undefined, next: Asked, answered: boolean): HoldChange {
  if (!openOwed(report) || prev?.state !== 'needs' || !prev.ask) return {};
  const q = questionOf(prev), asks = next.state === 'needs' && !!next.ask?.trim();
  if (asks && sameHeld(q, questionOf(next))) return {};
  const last = next.last_ask, over = !asks && last?.over && sameHeld(q, last) ? last.over : undefined;
  const at = new Date().toISOString();
  if (over) return endHeld(report, q, { at, ...(over.by ? { by: over.by } : {}), note: over.why });
  if (answered) return endHeld(report, q, { at, by: 'human', note: ANSWERED_THERE });
  return asks ? endHeld(report, q, { at, note: ASK_OVER.replaced }) : {};
}
