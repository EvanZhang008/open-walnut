/**
 * What a session panel's header shows at the width it has.
 *
 * A narrow column (three columns side by side, or the Mac app zoomed in) used to
 * wrap the tool row one chip per line, draw the window buttons over the chip
 * text, and run the title row's pills past the panel edge over the phase circle
 * (2026-10-02 report). Both rows now keep ONE line, the composer controls row's
 * way (composer-controls-fit.ts): the decision is a pure function of the room
 * and of every item's natural width, never of what is currently shown, so a
 * resize cannot make it oscillate.
 *
 * Tool row: the view chips leave in priority order into the row's own "..."
 * menu (a fact the user pinned first, then Plan, then Terminal before Board before
 * Files before Changed; Fork leaves last). Plan leaves early because it is known
 * only once the session record has loaded: a chip that arrives late must not push
 * the others into the menu. They follow a STRICT priority prefix, so a narrower row never shows a
 * chip that a wider one hid. A movable window button (kind 'window'; none of the header's
 * own since Minimize became fixed, 2026-12-16) is small and comes after: it takes whatever
 * room the chips leave, if it fits, so a wide chip that just missed the cut never leaves a
 * button-sized hole beside the "..." menu (2026-10-04: a hidden Heavy pill,
 * 90px wide, kept 60px of empty row and three buttons in the menu). The
 * activity time just hides (the kebab shows it) and takes what is left last. Before any of that, an
 * item with a short form (its words in `[data-fit-label]`, a pinned fact's names) folds to it, the
 * soonest-leaving first: the header rule's first step (HeaderFit.tsx), so a pill reads its words
 * where they fit and keeps its icons where they do not. Lock, Expand and Close never
 * leave: a cramped column is the moment to go full screen, and the user asked for
 * Expand and Close (2026-10-03) and for Lock (2026-10-04) to stay whatever the
 * width. Once anything is in the menu its "..." button always stays on the row: Fork
 * goes into the menu before "...", and in a column too narrow for the fixed buttons and
 * "..." (180 px) Locate, then Watch, then Minimize go in too (2026-11-24; Minimize 2026-12-16). Nothing from this row goes
 * into the title row's kebab, which is the task's menu.
 *
 * The title row has no fit of its own: its labels are one folded control
 * (SessionHeaderLabels.tsx), so the title takes the rest of the line.
 */

export type ToolItemKind = 'chip' | 'window' | 'info' | 'fixed';

export interface ToolRowItem {
  id: string;
  kind: ToolItemKind;
  /** 1 leaves last; higher leaves sooner. Ignored for `fixed`. */
  priority: number;
  /** Natural width in px; undefined before the first measurement. */
  width?: number;
  /** Its width folded to its short form (its `[data-fit-label]` words hidden); only items that have one. */
  shortWidth?: number;
  /** A fixed item that goes into the "..." menu, lowest first, only when the row cannot hold the
   *  fixed items and the menu's button. Unset: it never leaves (Lock, Expand, Close). */
  lastResort?: number;
}

export interface ToolRowFit {
  /** Ids shown on the row, in the caller's order (fixed items included). */
  visible: string[];
  /** Hidden chips and window buttons, listed in the "..." menu, in the caller's order. */
  inMore: string[];
  /** Hidden info items (the time); nowhere, their facts live elsewhere. */
  dropped: string[];
  /** Items shown in their short form, in the caller's order. */
  short: string[];
}

export interface ToolRowOptions {
  /** Gap between chips (`.session-meta-row-2-chips`). */
  chipGap: number;
  /** Gap between window buttons (`.session-panel-window-controls`). */
  windowGap: number;
  /** The least room kept between the two groups (`.session-meta-row-2`). */
  groupGap: number;
  /** The "..." button, priced only while a chip or a window button is hidden. */
  moreWidth: number;
}

/** A chip that has never been measured: one short chip. */
export const ASSUMED_TOOL_WIDTH = 44;
/** A window button that has not been measured yet (Locate waits for the task to load): the header's
 *  28 px icon key (btn btn-icon btn-ghost task-action-btn). Priced like a chip it would cost 44 instead of 28. */
export const ASSUMED_WINDOW_WIDTH = 28;

const widthOf = (item: ToolRowItem) => {
  if (item.width != null && item.width > 0) return item.width;
  return item.kind === 'window' || item.kind === 'fixed' ? ASSUMED_WINDOW_WIDTH : ASSUMED_TOOL_WIDTH;
};

/** The row's cost with `items` on it; the "..." button (in the chip group) is added only when `moreShown`. */
export function toolRowWidth(items: ToolRowItem[], moreShown: boolean, opts: ToolRowOptions): number {
  const left = items.filter((i) => i.kind === 'chip' || i.kind === 'info');
  const right = items.filter((i) => i.kind === 'window' || i.kind === 'fixed');
  const leftSlots = left.length + (moreShown ? 1 : 0);
  const leftWidth = left.reduce((sum, i) => sum + widthOf(i), 0)
    + (moreShown ? opts.moreWidth : 0)
    + Math.max(0, leftSlots - 1) * opts.chipGap;
  const rightWidth = right.reduce((sum, i) => sum + widthOf(i), 0) + Math.max(0, right.length - 1) * opts.windowGap;
  const groups = (leftSlots > 0 ? 1 : 0) + (right.length > 0 ? 1 : 0);
  return leftWidth + rightWidth + (groups === 2 ? opts.groupGap : 0);
}

export function fitToolRow(fullItems: ToolRowItem[], availableWidth: number, opts: ToolRowOptions): ToolRowFit {
  const order = fullItems.map((i) => i.id);
  const byOrder = (set: Set<string>) => order.filter((id) => set.has(id));
  const all = { visible: [...order], inMore: [], dropped: [], short: [] };
  // A row that has not been laid out reports no width; the hooks skip those
  // frames, so a non-positive width here is a real "no room".
  const room = Math.max(1, availableWidth);
  if (toolRowWidth(fullItems, false, opts) <= room) return all;

  // First step: what has a short form folds to it, the soonest-leaving first, while that makes it fit.
  let items = fullItems;
  const folded = new Set<string>();
  const foldable = fullItems.filter((i) => i.kind !== 'fixed' && i.shortWidth != null && i.shortWidth > 0)
    .sort((a, b) => b.priority - a.priority);
  for (const f of foldable) {
    items = items.map((i) => (i.id === f.id ? { ...i, width: i.shortWidth } : i));
    folded.add(f.id);
    if (toolRowWidth(items, false, opts) <= room) return { ...all, short: byOrder(folded) };
  }

  const fixed = items.filter((i) => i.kind === 'fixed');
  const movable = items.filter((i) => i.kind !== 'fixed').sort((a, b) => a.priority - b.priority);
  // What the "..." menu lists, chips before window buttons whatever their numbers; the time is listed nowhere.
  const listed = [...movable.filter((i) => i.kind === 'chip'), ...movable.filter((i) => i.kind === 'window')];
  const info = movable.filter((i) => i.kind === 'info');
  const fits = (set: ToolRowItem[], moreShown: boolean) => toolRowWidth(set, moreShown, opts) <= room;
  const kept: ToolRowItem[] = [...fixed];
  if (fits([...fixed, ...listed], false)) {
    // Only the time is out: nothing goes into the menu, so the row pays for no "..." button.
    kept.push(...listed);
  } else {
    // Something goes into the menu, so the row pays for its button, and the button always stays
    // where it can be pressed: a row whose fixed buttons fill it pushed Fork and "..." off its left
    // edge, so nothing in the menu could be reached (2026-11-24, a 180 px column). A fixed button
    // that may yield (`lastResort`: Locate, then Watch) goes into the menu before "..." is cut;
    // Lock, Expand and Close never do.
    for (const f of fixed.filter((i) => i.lastResort != null).sort((a, b) => a.lastResort! - b.lastResort!)) {
      if (fits(kept, true)) break;
      kept.splice(kept.indexOf(f), 1);
    }
    // The chips follow in priority order up to the FIRST that does not fit, Fork (the top one)
    // included: it goes into the menu first rather than push "..." out. The order is the whole
    // contract ("Terminal leaves before Board"), and a strict prefix is the one rule under which a
    // narrower row never shows a chip a wider one hid. The window buttons are small and all the
    // same size: each takes the room the chips left if it fits, so a wide chip that just missed
    // the cut never leaves a button-sized hole beside the "..." menu (2026-10-04).
    let chipsOpen = true;
    for (const item of listed) {
      if (item.kind === 'chip' && !chipsOpen) continue;
      if (fits([...kept, item], true)) kept.push(item);
      else if (item.kind === 'chip') chipsOpen = false;
    }
  }
  // The time has the least claim on the room: it takes what is left, and nothing lists it. Once a
  // chip is in the menu the row is cramped, and the room that chip left goes to the buttons, so the
  // time does not come back as the row narrows.
  const moreShown = listed.some((c) => !kept.includes(c)) || fixed.some((c) => !kept.includes(c));
  if (!moreShown) for (const item of info) if (fits([...kept, item], false)) kept.push(item);
  const keptIds = new Set(kept.map((i) => i.id));
  const hidden = items.filter((i) => !keptIds.has(i.id));
  return {
    visible: byOrder(keptIds),
    inMore: byOrder(new Set(hidden.filter((i) => i.kind !== 'info').map((i) => i.id))),
    dropped: byOrder(new Set(hidden.filter((i) => i.kind === 'info').map((i) => i.id))),
    short: byOrder(new Set([...folded].filter((id) => keptIds.has(id)))),
  };
}
