/**
 * What an owner puts inside its composer (the session's controls row, the note's band, a chip): the box is
 * handed one fixed outlet for each, and only the outlet draws when the owner makes its node anew.
 *
 * 2026-12-29: a write of a chat's own task drew its panel and the panel's message box with it, and a change of its
 * session drew the box three times, for a controls row and a note band the panel makes at each of its draws;
 * nothing the box itself shows had changed.
 *
 * The node reaches its outlet by context, in the same commit as the owner's draw, so what stands there is as
 * new as before. A composer inside a slot (the side chat opens in the controls row) has its own provider.
 */
import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react';

const SLOTS = ['savedSlot', 'overBoxSlot', 'noteSlot', 'contextPill', 'controlsSlot', 'sendSlot'] as const;
type Slot = (typeof SLOTS)[number];
type Nodes = Partial<Record<Slot, ReactNode>>;

const ComposerSlots = createContext<Nodes>({});
export function ComposerSlotsProvider({ nodes, children }: { nodes: Nodes; children: ReactNode }) {
  return <ComposerSlots.Provider value={nodes}>{children}</ComposerSlots.Provider>;
}

function Outlet({ slot }: { slot: Slot }) { return <>{useContext(ComposerSlots)[slot]}</>; }
const OUTLETS = Object.fromEntries(SLOTS.map((s) => [s, <Outlet key={s} slot={s} />])) as Record<Slot, ReactNode>;

/** Calls `then` once a draw of the owner stands in the page: for a part of the box that reads what a slot shows.
 *  It stands before the controls row, so where the row's handle is made again in that draw it is not there yet:
 *  the box then draws once more, finds it, and stops. */
export function AfterSlotsDraw({ then }: { then: () => void }) { useContext(ComposerSlots); useLayoutEffect(then); return null; }

/** The owner's nodes, and its props with an outlet in the place of each. An empty slot, or one the box calls
 *  itself (sendSlot as a function), stays as it was given. Pure. */
export function slotsApart<P extends object>(props: P): { nodes: Nodes; rest: P } {
  const nodes: Nodes = {};
  const rest = { ...props } as Record<string, unknown>;
  for (const s of SLOTS) {
    const node = rest[s];
    if (!node || node === true || typeof node === 'function') continue;
    nodes[s] = node as ReactNode;
    rest[s] = OUTLETS[s];
  }
  return { nodes, rest: rest as P };
}
