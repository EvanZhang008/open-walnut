/**
 * What of the Time view By conversation still needs him: ONE rule for its red dot, for what stands above the line at its
 * end, and for the number over the list with the key that goes to the next (2026-12-26, two raters: "11 need you" stood
 * over fifteen red dots, the number counting threads and the list drawing conversations). List, Tree and By thread draw
 * threads, and there the number is the threads' (thread-needs-him.ts).
 */
import { useLayoutEffect } from 'react';
import type { PageSweep } from './thread-sweep-page-model';
import type { Conversation } from './thread-time-model';

/** `c` needs him; `greyed`: his press here took it. A thread of a task below is in the list only for what it asks him. Pure. */
export const needsHimIn = (c: Conversation, greyed: boolean): boolean => !greyed && (!c.b || !(c.read || c.his));

/** The threads of a list of conversations: each once, as drawn (`order`), and one for each conversation that needs him (`needs`). */
export type TimeNeeds = Pick<PageSweep, 'order'> & { needs: string[] };

/** Pure. */
export const timeNeeds = (list: readonly Conversation[], greyed: ReadonlySet<string>): TimeNeeds => ({
  needs: list.filter((c) => needsHimIn(c, greyed.has(c.id))).map((c) => c.t.id),
  order: [...new Set(list.map((c) => c.t.id))],
});

/** The count of what the page draws: its cards', or its conversations' where those are what it draws. Pure. */
export const countDrawn = (s: PageSweep, time: TimeNeeds | null | undefined): PageSweep => (time ? { count: { ...s.count, needs: time.needs }, order: time.order } : s);

/** Says `now` to the page around the list before it is painted, when it is another; null as the list goes. */
export function useSayNeeds(now: TimeNeeds, say: (n: TimeNeeds | null) => void): void {
  useLayoutEffect(() => { say(now); }, [say, JSON.stringify(now)]); // eslint-disable-line react-hooks/exhaustive-deps -- by what it says
  useLayoutEffect(() => () => say(null), [say]);
}
