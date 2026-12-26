/**
 * What of the Time view By conversation still needs him: ONE rule for its red dot, for what stands above the line at its
 * end, and for the number over the list with the key that goes to the next (2026-12-26, two raters: "11 need you" stood
 * over fifteen red dots, the number counting threads and the list drawing conversations). List, Tree and By thread draw
 * threads, and there the number is the threads' (thread-needs-him.ts). The number's key steps through what it counts, one
 * conversation after the other down the page, two of one thread as two (useThreadSweep.ts).
 */
import { useLayoutEffect } from 'react';
import type { PageSweep } from './thread-sweep-page-model';
import type { Conversation } from './thread-time-model';

/** `c` needs him; `greyed`: his press here took it. A thread of a task below is in the list only for what it asks him. Pure. */
export const needsHimIn = (c: Conversation, greyed: boolean): boolean => !greyed && (!c.b || !(c.read || c.his));

/** How the key finds `c` on the page (thread-sweep-frame.tsx stopIdOf): its item by its own id, a thread of a task below, drawn as its card, by the thread's. */
const stopOf = (c: Conversation): string => (c.b ? c.id : c.t.id);

/** A list of conversations: each one's stop, as drawn (`order`), those that need him (`needs`), and whose thread each is (`of`). */
export type TimeNeeds = Pick<PageSweep, 'order'> & { needs: string[]; of: Record<string, string> };

/** `list` in the order the page draws it. Pure. */
export const timeNeeds = (list: readonly Conversation[], greyed: ReadonlySet<string>): TimeNeeds => ({
  needs: list.filter((c) => needsHimIn(c, greyed.has(c.id))).map(stopOf),
  order: list.map(stopOf),
  of: Object.fromEntries(list.map((c) => [stopOf(c), c.t.id])),
});

/** The count of what the page draws: its cards', or its conversations' where those are what it draws. Pure. */
export const countDrawn = (s: PageSweep, time: TimeNeeds | null | undefined): PageSweep & Partial<Pick<TimeNeeds, 'of'>> => (time ? { count: { ...s.count, needs: time.needs }, order: time.order, of: time.of } : s);

/** Where the key goes on from: `at`, or, where the page counts by the other way since (List, By conversation), what of its thread is drawn first. Pure. */
export const goesOnFrom = (s: Partial<Pick<TimeNeeds, 'of'>> & Pick<PageSweep, 'order'>, at: { id: string; thread: string } | null): string | null =>
  (!at ? null : s.order.includes(at.id) ? at.id : s.order.find((id) => (s.of?.[id] ?? id) === at.thread) ?? at.id);

/** Says `now` to the page around the list before it is painted, when it is another; null as the list goes. */
export function useSayNeeds(now: TimeNeeds, say: (n: TimeNeeds | null) => void): void {
  useLayoutEffect(() => { say(now); }, [say, JSON.stringify(now)]); // eslint-disable-line react-hooks/exhaustive-deps -- by what it says
  useLayoutEffect(() => () => say(null), [say]);
}
