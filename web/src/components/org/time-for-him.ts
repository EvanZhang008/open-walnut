/**
 * The Time view shows what is for him, both ways (2026-12-25, the user: "based on time, by default just hide the
 * Done and the WIP ... I have to scroll here and there"). The rest is one line at the list's end, "12 WIP and Done",
 * folded each time he comes; its items open under it, so nothing he has in front of him moves.
 *
 * What is done with while he looks stays where it is (`top`): it goes under the line at his next visit, or as he
 * presses the red dot. One he has under the open line stays there too when there is news on it (`rest`): the dot says so.
 */
import { useLayoutEffect, useRef, useState } from 'react';

/** What this visit drew so far: above the line, and under it while it is open. */
export interface Drawn { top: ReadonlySet<string>; rest: ReadonlySet<string> }

const NONE: ReadonlySet<string> = new Set();

/** `list` in its order: what stands above the line, and what under it. Pure. */
export function splitForHim<T>(list: readonly T[], idOf: (x: T) => string, forHim: (x: T) => boolean, drawn: Drawn): { top: T[]; rest: T[] } {
  const top: T[] = [], rest: T[] = [];
  for (const x of list) (!drawn.rest.has(idOf(x)) && (drawn.top.has(idOf(x)) || forHim(x)) ? top : rest).push(x);
  return { top, rest };
}

/** The line's words. */
export const restWords = (n: number): string => `${n} WIP and Done`;

/**
 * `view`: which list this is; `turn`: rises as its order is made by time again (his press on the dot, a leave from its
 * top). `from`: the one he read as the list left the page: it is where he left it, whatever it is now.
 */
export function useForHim<T>(view: string, turn: number, list: readonly T[], idOf: (x: T) => string, forHim: (x: T) => boolean, from?: string): { top: T[]; rest: T[]; open: boolean; setOpen: (open: boolean) => void } {
  const drawn = useRef<{ view: string; turn: number; top: Set<string>; rest: Set<string> } | null>(null);
  const was = drawn.current;
  if (was?.view !== view || was.turn !== turn) drawn.current = { view, turn, top: new Set(was?.view !== view && from ? [from] : []), rest: new Set() };
  const visit = `${view}\n${turn}`;
  const [opened, setOpened] = useState<string | null>(null);
  const open = opened === visit;
  // Shut, the line holds nothing that is for him.
  const { top, rest } = splitForHim(list, idOf, forHim, open ? drawn.current! : { top: drawn.current!.top, rest: NONE });
  useLayoutEffect(() => {
    const d = drawn.current!;
    for (const x of top) d.top.add(idOf(x));
    if (open) for (const x of rest) d.rest.add(idOf(x)); else d.rest.clear();
  });
  return { top, rest, open, setOpen: (o) => setOpened(o ? visit : null) };
}
