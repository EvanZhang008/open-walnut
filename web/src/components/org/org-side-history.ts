/**
 * How the Org page's side panel (`?open=`) moves the browser history. One rule, every layout:
 *
 *   - A thing the user opens beside the page (a task, a session) is a new place: it PUSHES one
 *     entry, marked `orgSide` with the panel it was opened over (`over`: none, or the node's kept
 *     panel the page showed), so Back returns to where the user was on Org, never to the page
 *     before Org.
 *   - Opening another thing from an entry such an opening pushed REPLACES it (keeping the mark):
 *     Back still returns to that same place in one step, however many things were opened. Opening
 *     the thing already shown replaces too: a Back that changes nothing is an empty step.
 *   - The panel's own close goes Back from an entry an opening pushed, so the history and the screen
 *     agree and no empty Back is left; pushed over a panel, that panel closes on the entry it lands
 *     on too. An entry no opening pushed (a link, a reload, a kept panel) loses the panel in place.
 *   - A Back that takes the panel away is the user's close: the node's kept panel (readNodeOpen) is
 *     let go too, or the page would open it again at once.
 *
 * 2026-12-13: on a wide window the opening replaced, so after a task opened from a thread card,
 * Back left Org for Home. Every way the page opens something beside it (a thread's chip, a chat's
 * pill, a Tasks row, a Board card, a letter's Answer, a session, the taskbar) reaches `openSide`,
 * and only it writes an opening into `?open=` (tests/web/org-side-history-guard.test.ts).
 */
import type { NavigateOptions } from 'react-router-dom';

/** The router state of the entry the browser is on now (react-router keeps it under `usr`). */
export function entryState(): unknown {
  return (window.history.state as { usr?: unknown } | null)?.usr ?? null;
}

/** The router's index of the entry the browser is on now: a push adds one, a replace keeps it, and
 *  Back or Forward lands on another. */
export function entryIndex(): number | null {
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : null;
}

/** The index `placeIndex` gives a place the browser has already left: no entry's, so what comes next is a move. */
export const LEFT_ENTRY = -1;

/**
 * The entry a place drawn with `open` stands on, for an effect that runs after that drawing reached the
 * screen. A Back pressed in between has already moved the browser: its index is then the next place's,
 * and read as this one's the Back looked like the page's own write and the panel it closed came back
 * (2026-12-22: a task opened, Back at once, the panel stayed). The address says which place it is on.
 */
export function placeIndex(open: string | null, search: string = window.location.search): number | null {
  return (new URLSearchParams(search).get('open') || null) === (open || null) ? entryIndex() : LEFT_ENTRY;
}

export interface SideMark { orgSide: true; over: string | null }

/** The entry's mark when an opening beside the page pushed it, else null. */
export function sideMark(state: unknown = entryState()): SideMark | null {
  const m = state as { orgSide?: unknown; over?: unknown } | null;
  if (!m || m.orgSide !== true) return null;
  return { orgSide: true, over: typeof m.over === 'string' && m.over ? m.over : null };
}

/** The navigate options of an opening of `next` beside the page; `open` is what the panel shows now.
 *  The thing already shown opens nowhere new: no entry, so no Back that changes nothing. */
export function sideOpenNav(open: string | null, next: string, state: unknown = entryState()): NavigateOptions {
  if (sideMark(state) || open === next) return { replace: true, state };
  const mark: SideMark = { orgSide: true, over: open };
  return { state: mark };
}

/**
 * The panel's own close. An entry an opening pushed goes Back to the one it was pushed over
 * (`back`), and when that one showed a panel, the panel closes there too (`back-then-close`): the
 * history keeps no step the close left behind. Any other entry (a link, a reload, a kept panel the
 * page brought back) loses the panel in place (`replace`).
 */
export type ClosePlan = 'back' | 'back-then-close' | 'replace';
export function closePlan(state: unknown = entryState()): ClosePlan {
  const mark = sideMark(state);
  if (!mark) return 'replace';
  return mark.over ? 'back-then-close' : 'back';
}

export interface SidePlace { node: string; open: string | null }

/**
 * A Back or Forward (`pop`) that left the same node with its panel gone: the user closed the
 * panel through history, so its kept copy goes too.
 */
export function poppedSideClosed(prev: SidePlace | null, now: SidePlace, pop: boolean): boolean {
  return pop && !!prev && prev.node === now.node && !!prev.open && !now.open;
}
