/**
 * His presses on the Acknowledge at the foot of a lighter card (thread-light-foot.tsx), and what stands in its two seats. A press reads
 * several answers and has one Undo, which says how many that press read and stays while they are greyed. The seat at the right is where
 * he presses: Acknowledge, then its Undo. Where there is more to acknowledge while an Undo stands (he opened long answers since), that
 * Undo stands beside it. Pure.
 */
export interface FootPress { /** How many answers it read. */ n: number; /** Their names, and the marks of the boxes it read whole: a mark goes as soon as one answer of its box is his again. */ names: readonly string[]; /** They were seen greyed. */ greyed?: true; /** The server took it: it can be taken back. Greyed and not yet: its Undo waits. */ filed?: true }

/** Those of `list` that stand: something of it greyed still, or made a moment ago (the grey comes a frame later). */
export const stillOut = (list: readonly FootPress[], greyed: (name: string) => boolean, filed: (p: FootPress) => boolean): FootPress[] =>
  list.flatMap((p) => (p.names.some(greyed) ? [{ ...p, greyed: true as const, ...(p.filed || filed(p) ? { filed: true as const } : {}) }] : p.greyed ? [] : [p]));

/** Its Undo is there to press: the server took it and can take it back (`filed`), or it is still on its way. */
export const undoable = (p: FootPress, filed: boolean, pending: boolean): boolean => filed || (!!p.greyed && (pending || !p.filed));

/**
 * Those of his presses (`taken`, by the names each read) that read several answers of this foot and that it does not know (`known`): made at
 * another foot of the thread. By conversation each Request has one, the List's card has one for them all, and he goes from one to the other
 *. `of`: the answers this foot is for, each by its
 * names. One that read an answer this foot has not is none of them.
 */
export const madeElsewhere = (taken: ReadonlyArray<readonly string[]>, known: readonly FootPress[], of: ReadonlyArray<readonly string[]>): FootPress[] =>
  taken.flatMap((names) => {
    const read = new Set(names.map((name) => of.findIndex((x) => x.includes(name))));
    return read.size > 1 && !read.has(-1) && !known.some((p) => names.every((name) => p.names.includes(name))) ? [{ n: read.size, names }] : [];
  });

/** The answers whose Undo is at the foot: none of them has another in its own row. */
export const namesOut = (list: readonly FootPress[]): ReadonlySet<string> => new Set(list.flatMap((p) => (p.n > 1 ? p.names : [])));

/** `left`: the answers this key would read; `kept`: the long ones it leaves alone; `out`: his presses, oldest first; `canUndo`: that one can be taken back, or will be. */
export function footSeats({ left, kept, out, canUndo }: { left: number; kept: number; out: readonly FootPress[]; canUndo: (p: FootPress) => boolean }): { asks: boolean; seat: FootPress | undefined; beside: FootPress | undefined } {
  // One it read alone has its Undo in its own row.
  const undos = out.filter((p) => p.n > 1 && canUndo(p)).reverse();
  // One that stands whole beside others he has not opened is this key's too, as those are; where an Undo stands, that one's own key does.
  const asks = left > (kept && !undos.length ? 0 : 1);
  return { asks, seat: asks ? undefined : undos[0], beside: undos[asks ? 0 : 1] };
}
