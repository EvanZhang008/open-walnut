/**
 * The Time view shows what is for him, both ways (2026-12-25, the user: "based on time, by default just hide the
 * Done and the WIP ... I have to scroll here and there"). The rest is one line at the list's end, "12 WIP and Done",
 * folded each time he comes; its items open under it, so nothing he has in front of him moves. By thread it holds what
 * is put aside too, and names it. The lighter list
 * (threads_light_card) has two such lines, "WIP · 3" and "Done · 14", each with its own items under it.
 *
 * What is done with while he looks stays where it is (`top`): it goes under the line at his next visit, or as he
 * presses the red dot. A greyed card goes there as its own minute is over (stay-minute.ts), as it leaves its group in the List;
 * with something left for him it stays. One he has under the open line stays there too when there is news on it (`rest`): the dot says so.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { onMinuteOver } from './ack-stay-release';
import { STATUS5_WORDS } from '../../../../src/core/org/status-words';

/** What this visit drew so far: above the line, and under it while it is open. */
export interface Drawn { top: Pick<ReadonlySet<string>, 'has'>; rest: Pick<ReadonlySet<string>, 'has'> }
/** One line at the end, with what it holds. */
export interface Rest<T> { key: string; items: T[]; open: boolean }

const NONE: ReadonlySet<string> = new Set();

/** `list` in its order: what stands above the line, and what under it. Pure. */
export function splitForHim<T>(list: readonly T[], idOf: (x: T) => string, forHim: (x: T) => boolean, drawn: Drawn): { top: T[]; rest: T[] } {
  const top: T[] = [], rest: T[] = [];
  for (const x of list) (!drawn.rest.has(idOf(x)) && (drawn.top.has(idOf(x)) || forHim(x)) ? top : rest).push(x);
  return { top, rest };
}

/** The line's words: `n` under it, `aside` of them put aside ("1 WIP, 2 Snoozed and Done"). */
export const restWords = (n: number, aside = 0): string =>
  !aside ? `${n} WIP and Done` : n > aside ? `${n - aside} WIP, ${aside} ${STATUS5_WORDS.wait} and Done` : `${aside} ${STATUS5_WORDS.wait}`;
const ONE = ['rest'];
/** The lighter list's: what is in the works, what he put aside, then what is done, in the order and by the words List heads its groups with. */
export const LIGHT_RESTS = ['wip', 'wait', 'done'], LIGHT_REST_WORDS: Readonly<Record<string, string>> = { wip: STATUS5_WORDS.wip, wait: STATUS5_WORDS.wait, done: STATUS5_WORDS.done };

/**
 * `view`: which list this is; `turn`: rises as its order is made by time again (his press on the dot, a leave from its
 * top); `kinds`: the lines at its end, in order, and `kindOf` which of them one goes under.
 */
export function useForHim<T>(view: string, turn: number, list: readonly T[], idOf: (x: T) => string, forHim: (x: T) => boolean, kinds: readonly string[] = ONE, kindOf: (x: T) => string = () => ONE[0]!): { top: T[]; /** The one line at its end, where it has one kind. */ rest: T[]; open: boolean; rests: Rest<T>[]; setOpen: (open: boolean, kind?: string) => void } {
  const drawn = useRef<{ view: string; turn: number; top: Set<string>; rest: Map<string, string> } | null>(null);
  const was = drawn.current;
  if (was?.view !== view || was.turn !== turn) drawn.current = { view, turn, top: new Set(), rest: new Map() };
  const visit = `${view}\n${turn}`;
  const [opened, setOpened] = useState<{ visit: string; kinds: ReadonlySet<string> }>({ visit, kinds: NONE });
  const open = opened.visit === visit ? opened.kinds : NONE;
  // Shut, a line holds nothing that is for him; open, what it holds stays under it.
  const held = (id: string) => { const kind = drawn.current!.rest.get(id); return kind !== undefined && open.has(kind) ? kind : undefined; };
  const { top, rest } = splitForHim(list, idOf, forHim, { top: drawn.current!.top, rest: { has: (id) => !!held(id) } });
  const rests = kinds.map((key): Rest<T> => ({ key, open: open.has(key), items: rest.filter((x) => (held(idOf(x)) ?? kindOf(x)) === key) }));
  useLayoutEffect(() => {
    const d = drawn.current!;
    for (const x of top) d.top.add(idOf(x));
    d.rest = new Map(rests.filter((r) => r.open).flatMap((r) => r.items.map((x) => [idOf(x), r.key])));
  });
  // By conversation an item has an id of its own: it becomes its line where it stands (ThreadTimeList.tsx).
  useEffect(() => onMinuteOver(({ ids }) => { for (const id of ids) drawn.current?.top.delete(id); }), []);
  return { top, rest, open: rests[0]!.open, rests, setOpen: (on, kind = kinds[0]!) => setOpened((o) => { const next = new Set(o.visit === visit ? o.kinds : NONE); if (on) next.add(kind); else next.delete(kind); return { visit, kinds: next }; }) };
}
