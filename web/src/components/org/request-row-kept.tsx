/**
 * One Request of a card, kept as drawn while nothing it draws changed: his press on one message draws that
 * message, not the other 39 of a long card (2026-12-25: the card is drawn at every press, and each row was
 * handed new keys and a new status element each time).
 *
 * Each prop is compared by what it says; a prop added to RequestRow with no rule fails to compile here. The
 * row's own reads (the greyed set, its lines, its field) are hooks inside it and draw it by themselves.
 *   words, onShow, snooze   made anew per draw of the card: the same while what they were made from is the
 *                           same (`made`, `t`, `leave`, `run`), which the card says and this compares
 *   status                  an element: the same component with the same words
 */
import { isValidElement, memo, type ComponentProps, type ReactNode } from 'react';
import { RequestRow } from './RequestCard';
import { sameMinute } from './thread-item-same';

type RowProps = ComponentProps<typeof RequestRow>;
interface KeptProps extends RowProps {
  /** What the card made `words`, `onShow` and `snooze` from, beside this row's own props. */
  made: readonly unknown[];
}
type Same<K extends keyof KeptProps> = (a: KeptProps[K], b: KeptProps[K]) => boolean;

const same = (a: unknown, b: unknown): boolean => Object.is(a, b);
const byMade = (): boolean => true;
const sameList = (a: readonly unknown[], b: readonly unknown[]): boolean => a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

/** Two plain objects of plain values say the same. */
function sameFields(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>, keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => k in y && Object.is(x[k], y[k]));
}

/** Two status words draw the same: one component, its props by their fields, its clock by the minute. */
function sameStatus(a: ReactNode, b: ReactNode): boolean {
  if (Object.is(a, b)) return true;
  if (!isValidElement<Record<string, unknown>>(a) || !isValidElement<Record<string, unknown>>(b) || a.type !== b.type || a.key !== b.key) return false;
  const x = a.props, y = b.props, keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => (k === 'now' ? sameMinute(x.now as number, y.now as number) : sameFields(x[k], y[k])));
}

const RULES: { [K in keyof Required<KeptProps>]: Same<K> } = {
  id: same, asksHim: same, laid: same, rests: same, done: same, grey: same, comes: same, onFreed: same, atEnd: same, heads: same, t: same, state: same, leave: same, tasks: same, reply: same, fromFoot: same,
  now: sameMinute,
  run: (a, b) => a.length === b.length && a.every((x, i) => x.b === b[i]!.b && x.earlier === b[i]!.earlier),
  readWith: sameFields, h: sameFields,
  status: sameStatus,
  snooze: (a, b) => a?.waits === b?.waits && a?.soon === b?.soon,
  words: byMade, onShow: byMade,
  // A Request with a decision in it is drawn with the card: his answer to that is held by the card's own.
  inside: same,
  made: sameList,
};

/** Pure. */
export function sameRequest(a: Readonly<KeptProps>, b: Readonly<KeptProps>): boolean {
  return (Object.keys(RULES) as Array<keyof KeptProps>).every((k) => (RULES[k] as Same<typeof k>)(a[k] as never, b[k] as never));
}

export const KeptRequestRow = memo<KeptProps>(RequestRow, sameRequest);
