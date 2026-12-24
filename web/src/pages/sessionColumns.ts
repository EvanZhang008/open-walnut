// Pure helpers for the home-page SessionPanel column queue.
// Extracted from MainPage.tsx so they can be unit-tested without React.
//
// Layout invariant:
//   [ drafts ... ][ unlocked ... ][ newly-locked ... first-locked ]
//    ↑ far left                                ↑ rightmost = pin anchor
//
// DRAFT columns are pinned to the FAR LEFT and stay there: a draft is "extra"
// by design (outside the panel budget, see trimUnlockedToMax) and must not
// interact with the real strip at all — so a real session opening must slide
// in BESIDE it, never push it out of its corner. Then unlocked real slots;
// locked slots occupy the right. Within the locked region, the FIRST slot the
// user locked sits rightmost (acts as a visual anchor), and subsequently-locked
// slots slide in from the left edge of the locked region. Unlock symmetrically
// drops the slot at the right edge of the unlocked region, next to the boundary
// the user just crossed.

import { isDraftColumnId, isPlaceholderColumnId, isWorkspaceWaitColumnId } from '@/utils/column-ids';
import { MAX_PANELS } from '@/hooks/session-panel-limits';

export interface SessionSlot {
  id: string;
  locked: boolean;
  /**
   * The column's React key while its id changes in place (a prefix adopting its
   * full id, a pending column getting its session, a draft becoming its launch,
   * plan -> exec): absent means the id. The column element stays, so the sessions
   * area's auto-animate never plays the swap as a remove plus an insert, which
   * scaled the new panel in under a click aimed at its header (2026-10-31,
   * WebKit: Files 24 px off for a frame). The panel inside still remounts (keyed
   * by the id; with the experiment stable_chat_scrollers on it stays and keys its body by the id,
   * and a column a new session takes in place carries the closed one's key, keepColumnKeys).
   * Never persisted (writeColumns keeps id and locked).
   */
  key?: string;
  /** The id this slot held before its latest in-place swap (replaceSessionColumn): the
   *  taskbar reads it to tell a swap from a session leaving the strip. Never persisted. */
  from?: string;
}

let columnKeySeq = 0;

/** The React key of a column: kept across in-place id swaps (SessionSlot.key). */
export function columnKey(slot: SessionSlot): string {
  return slot.key ?? slot.id;
}

/**
 * The strip with one React key per column, never two alike, for every later strip too: a slot
 * whose own id is the key another column carries (a recycled column keeps the key of the session
 * it replaced, recycleClosedColumn; that session opened again comes in as a new column) takes a
 * fresh `col:<n>` as it comes in, and keeps it, so neither column's key changes later. MainPage
 * runs every strip it sets through this; the same array when nothing changes.
 */
export function settleColumnKeys(cols: SessionSlot[]): SessionSlot[] {
  const carried = new Set(cols.flatMap(c => (c.key ? [c.key] : [])));
  if (!cols.some(c => !c.key && carried.has(c.id))) return cols;
  return cols.map(c => (!c.key && carried.has(c.id) ? { ...c, key: `col:${++columnKeySeq}` } : c));
}

/**
 * Experiment stable_chat_scrollers (through keepColumnKeys): an open that put the new session exactly where the one it
 * closed was (one in, one out at the same place, every other column where it was: a strip with one
 * unpinned column, or the pins' free slot) gives the new slot the closed column's key, so the
 * column, its panel and the panel's scroll box stay the same elements and only the session in them
 * changes (utils/kept-element.ts). Any other open is returned as it is: a column React has to move
 * is taken out and put back, which tears its scroll box down like a removal. No `from`: the closed
 * session left the strip, it was not replaced by its own continuation.
 */
export function recycleClosedColumn(before: SessionSlot[], after: SessionSlot[], openedId: string): SessionSlot[] {
  if (before.some(c => c.id === openedId)) return after;
  const at = after.findIndex(c => c.id === openedId);
  if (at === -1) return after;
  const gone = before.filter(c => !after.some(a => a.id === c.id));
  if (gone.length !== 1) return after;
  const closed = gone[0];
  if (isPlaceholderColumnId(closed.id) || before.indexOf(closed) !== at || after[at].locked !== closed.locked) return after;
  const othersBefore = before.filter(c => c !== closed).map(columnKey);
  const othersAfter = after.filter((_, i) => i !== at).map(columnKey);
  if (othersBefore.length !== othersAfter.length || othersBefore.some((k, i) => k !== othersAfter[i])) return after;
  return after.map((c, i) => (i === at ? { ...c, key: columnKey(closed) } : c));
}

/**
 * Experiment stable_chat_scrollers, run on every strip MainPage sets: a column keeps its key
 * whatever wrote the strip. A slot the writer rebuilt from bare ids (the address on Back and
 * Forward, a restore) takes the key its session's column had; a session that came in where the one
 * that left was takes that column (recycleClosedColumn), whichever open put it there.
 */
export function keepColumnKeys(before: SessionSlot[], after: SessionSlot[]): SessionSlot[] {
  const had = new Map(before.flatMap(c => (c.key ? [[c.id, c.key] as const] : [])));
  const taken = new Set(after.flatMap(c => (c.key ? [c.key] : [])));
  let next = after;
  if (after.some(c => !c.key && had.has(c.id) && !taken.has(had.get(c.id)!))) {
    next = after.map(c => {
      const key = !c.key ? had.get(c.id) : undefined;
      if (!key || taken.has(key)) return c;
      taken.add(key);
      return { ...c, key };
    });
  }
  const opened = next.filter(c => !c.key && !isPlaceholderColumnId(c.id) && !before.some(b => b.id === c.id));
  return opened.length === 1 ? recycleClosedColumn(before, next, opened[0].id) : next;
}

/**
 * The order of the columns in the document, given their keys as they stand on screen (`shown`,
 * left to right) and the document order of the commit before (`before`). A column that stays keeps
 * its place among the others that stay, whatever side it now stands on: MainPage places each column
 * by layout (flex `order`), so a change of sides moves no element. React moves a keyed child by
 * taking it out of the document and putting it back, and a scroll box that left the document starts
 * at its top again with nothing unmounted (2026-12-24: two chats changed sides and the Threads list
 * in the moved column went from the middle to its top; the chat's own transcript does the same).
 * A column that opens goes in beside its neighbour on screen (after the nearest one to its left that
 * stays, else before the nearest to its right), so the document reads left to right until a change
 * of sides, and no column that stays is moved by an open or a close. `before` itself when nothing changed.
 */
export function columnDomOrder(before: readonly string[], shown: readonly string[]): readonly string[] {
  const here = new Set(shown);
  const order = before.filter((k, i) => here.has(k) && before.indexOf(k) === i);
  const placed = new Set(order);
  shown.forEach((key, at) => {
    if (placed.has(key)) return;
    placed.add(key);
    for (let i = at - 1; i >= 0; i--) {
      const left = order.indexOf(shown[i]);
      if (left !== -1) { order.splice(left + 1, 0, key); return; }
    }
    for (let i = at + 1; i < shown.length; i++) {
      const right = order.indexOf(shown[i]);
      if (right !== -1) { order.splice(right, 0, key); return; }
    }
    order.push(key);
  });
  return order.length === before.length && order.every((k, i) => k === before[i]) ? before : order;
}

/** Real (budget-counting) columns: everything but the free-riding placeholders. */
function realColumns(cols: SessionSlot[]): SessionSlot[] {
  return cols.filter(c => !isPlaceholderColumnId(c.id));
}

/** How many columns count against the budget right now. */
export function realColumnCount(cols: SessionSlot[]): number {
  return realColumns(cols).length;
}

/**
 * The column budget an OPEN gets right now.
 *
 * `max` (the user's panel count) unless the pins alone fill it: then the budget is
 * the pins plus ONE free slot, never past MAX_PANELS. A pin means "keep this panel",
 * not "stop opening sessions" — with every budgeted slot locked, a pill click used
 * to answer with a toast and nothing else, so the strip grows by one for the next
 * session instead. Only `addSessionColumn` reads this: when an open uses the grant,
 * the caller (MainPage) writes the new width into the panel-count setting at once,
 * so every picker shows the number of panels on screen and the strip is back to
 * "size = setting" (2026-10-02: a strip of 3 under a picker saying "2" was confusing).
 * Going back down is the user's own pick; restores and count changes fit the setting,
 * never this grant. The free slot is shared, not cumulative — under a count the pins
 * fill, the next open reuses it (one in, one out) rather than growing again.
 */
export function panelBudget(cols: SessionSlot[], max: number): number {
  const locked = realColumns(cols).filter(c => c.locked).length;
  // Pins only: a budget of 0 with nothing pinned (triage holding the one slot of
  // a 1-panel strip) stays 0, it is not a strip the pins filled.
  if (locked === 0 || locked < max) return max;
  return Math.min(Math.max(max, locked + 1), MAX_PANELS);
}

/** Slots the trim may never evict: user-pinned, or a placeholder mid-flight
 *  (`draft:`/`pending:`) whose column holds state that lives nowhere else. */
function trimExempt(slot: SessionSlot): boolean {
  return slot.locked || isPlaceholderColumnId(slot.id);
}

export function splitByLock(cols: SessionSlot[]): { unlocked: SessionSlot[]; locked: SessionSlot[] } {
  const unlocked: SessionSlot[] = [];
  const locked: SessionSlot[] = [];
  for (const c of cols) (c.locked ? locked : unlocked).push(c);
  return { unlocked, locked };
}

/** Partition the unlocked region into the draft prefix (pinned far left) and
 *  the rest (real + pending slots). Drafts are never locked (a draft panel has
 *  no lock control), so partitioning only the unlocked half is complete. */
function splitDrafts(unlocked: SessionSlot[]): { drafts: SessionSlot[]; rest: SessionSlot[] } {
  const drafts: SessionSlot[] = [];
  const rest: SessionSlot[] = [];
  for (const c of unlocked) (isDraftColumnId(c.id) ? drafts : rest).push(c);
  return { drafts, rest };
}

/** Where a slot lands on insert/move: a draft goes to the FAR LEFT (before
 *  other drafts — it's the one just asked for); anything else goes leftmost
 *  of the REAL region, i.e. right after the draft prefix, so opening a session
 *  never bumps a draft out of its corner. */
function insertLeftmost(id: string, unlocked: SessionSlot[], locked: SessionSlot[], key?: string): SessionSlot[] {
  // A slot that only moves keeps its column's key: a new key would build the column again.
  const slot: SessionSlot = key ? { id, locked: false, key } : { id, locked: false };
  if (isDraftColumnId(id)) return [slot, ...unlocked, ...locked];
  const { drafts, rest } = splitDrafts(unlocked);
  return [...drafts, slot, ...rest, ...locked];
}

/**
 * Shrink the REAL columns to `max` by dropping evictable slots from the RIGHT,
 * leaving every surviving slot exactly where it was.
 *
 * PLACEHOLDERS (`draft:`/`pending:`) ARE EXTRA — outside the budget entirely:
 * they neither count toward `max` nor get evicted, and their presence must not
 * change what happens to the real columns by one pixel. The column IS their
 * state (a draft holds unsent text, a pending column an in-flight launch), so
 * they can't be evicted; and if they CONSUMED budget, opening a session while a
 * draft was up would evict one more real panel than the same click without it
 * (shipped bug: max=3 + draft, open a session → TWO live panels vanished).
 * "现有的就是现有的逻辑…draft 是单独额外的,不去争抢" — the real strip behaves
 * exactly as if the placeholder weren't there. The extra column self-expires:
 * pending→real makes it count (and be evictable), and the next trim resolves
 * the strip; a closed draft just leaves.
 *
 * Among the real columns, LOCKED slots are still exempt — visible overflow is
 * preferred over evicting a user's pin — so when locked alone exceed `max` this
 * drops every evictable slot and still overflows.
 *
 * IT MUST PRESERVE THE INCOMING ORDER. This used to return
 * `[...unlocked.slice(0, keep), ...locked]`, i.e. it rebuilt the strip from the
 * lock-partitioned halves, which made a shrink do two things nobody asked for:
 *   - `[A* B C]` → `[B A*]`: the locked column, sitting LEFT of the survivors,
 *     was moved to the right — a pinned panel visibly jumping across the strip
 *     during an unrelated 3→2 change.
 *   - `[A B C*]` → `[A C*]`: it dropped B, the MIDDLE column, because
 *     `unlocked.slice(0, keep)` counts within the partitioned run rather than
 *     along the visual row. From the user's side a window in the middle
 *     vanished while the rightmost one stayed.
 * Both read as "a random panel disappeared". Walking right-to-left over the
 * original array evicts what the user actually sees as last, and keeps the rest
 * of the row untouched.
 */
export function trimUnlockedToMax(cols: SessionSlot[], max: number, keep?: ReadonlySet<string>): SessionSlot[] {
  // The budget applies to REAL columns only — placeholders ride for free.
  const real = realColumns(cols);
  if (real.length <= max) return cols;
  const kept = (c: SessionSlot) => trimExempt(c) || (keep?.has(c.id) ?? false);
  let toDrop = real.length - Math.max(max, real.filter(kept).length);
  if (toDrop <= 0) return cols;
  const doomed = new Set<SessionSlot>();
  for (let i = cols.length - 1; i >= 0 && toDrop > 0; i--) {
    if (kept(cols[i])) continue;
    doomed.add(cols[i]);
    toDrop--;
  }
  return cols.filter(c => !doomed.has(c));
}

/**
 * The columns a capacity shrink (a narrower window, the phone layout) closed, back once the
 * room is: a resize never closes what the person opened (2026-11-09 review: a window made
 * narrow, then wide, kept only the CEO's panel, and in the phone layout nothing went to the
 * taskbar either). Up to the budget, in the order they were closed; ones open again stay put.
 */
export function regrowColumns(cols: SessionSlot[], evicted: readonly SessionSlot[], max: number): SessionSlot[] {
  const room = max - realColumns(cols).length;
  if (room <= 0) return cols;
  const back = evicted.filter(s => !cols.some(c => c.id === s.id)).slice(0, room);
  return back.length ? [...cols, ...back] : cols;
}

/**
 * The shrink's closed columns still waiting for a regrow: without the ones the user closed since
 * (`closed`: a column's ×, a chip's ×, a completed task's close) and the ones on the strip again
 * (`strip`: opened again by a click, a chip, a link), whose later fate is the user's. A widen
 * must never bring back a column the user closed (2026-11-10 review). Returns `pending` itself
 * when nothing dropped out.
 */
export function pendingRegrow(pending: readonly SessionSlot[], strip: readonly SessionSlot[], closed: ReadonlySet<string>): SessionSlot[] {
  const next = pending.filter(s => !closed.has(s.id) && !strip.some(c => c.id === s.id));
  return next.length === pending.length ? (pending as SessionSlot[]) : next;
}

/**
 * Returns `cols` unchanged (reference-equal) iff `id` is new and the pins leave no
 * slot even after the lock grant (MAX_PANELS columns locked) — callers use
 * `next === prev` to detect this rejection path and show a toast. Any other case
 * yields a new array.
 *
 * An open evicts AT MOST ONE real column. The trim target is the budget or the
 * strip's current size, whichever is larger: a strip can legitimately sit above
 * the budget (the lock grant was used, then a pin was released — unlocking never
 * closes anything), and the first click after that must not make two panels
 * vanish to catch up. It shrinks when the user closes a column, which is also
 * the one answer to "how do I get back to N": close one.
 */
export function addSessionColumn(cols: SessionSlot[], id: string, triageOpen: boolean, maxColumns: number): SessionSlot[] {
  const max = panelBudget(cols, triageOpen ? maxColumns - 1 : maxColumns);
  const existing = cols.find(c => c.id === id);
  if (existing) {
    const filtered = cols.filter(c => c.id !== id);
    const { unlocked, locked } = splitByLock(filtered);
    // Locked branch re-uses the existing object reference on purpose — preserves
    // React key+memo identity so the locked panel's subtree doesn't remount
    // when the user clicks its pill. Unlocked branch constructs fresh because
    // the slot is moving to leftmost (of the real region — drafts stay put);
    // no stability benefit worth the branch cost.
    return existing.locked
      ? [...unlocked, existing, ...locked]     // locked: left edge of locked region
      : insertLeftmost(id, unlocked, locked, existing.key);  // unlocked: leftmost of its region
  }
  const { unlocked, locked } = splitByLock(cols);
  // A placeholder (a fork or quick-start on its way) is outside the budget, so it is
  // never refused: refusing it lost the launch, whose column then had nowhere to land.
  // Nor is an open while an unpinned real column is on screen (the overflow column
  // settleOpenedColumns keeps past the ceiling): that one yields, one in, one out.
  const overflowYields = locked.length >= MAX_PANELS && unlocked.some(c => !isPlaceholderColumnId(c.id));
  if (locked.length >= max && !isPlaceholderColumnId(id) && !overflowYields) return cols; // every slot pinned, no grant left — caller shows toast
  const target = Math.max(max, realColumns(cols).length);
  return trimUnlockedToMax(insertLeftmost(id, unlocked, locked), target);
}

/**
 * The trim after placeholders became real sessions (a draft's Start, a fork or a
 * quick-start resolving): that is an OPEN, so it follows addSessionColumn's rules.
 * `before` is the strip of the previous commit.
 *
 * The budget takes the lock grant (`panelBudget`): every pin filling the count gets
 * one free slot on top, and the caller writes the grown width into the count, as a
 * pill click does. Before 2026-11-03 this trimmed to the bare count, and with every
 * column pinned the only column it could take was the session the user had just
 * started ("new task created when all panel lock in home page get lost"). The
 * columns that just became real are never what it drops: past the grant's ceiling
 * (MAX_PANELS pins) the strip keeps the new session as an overflow column rather
 * than closing it. Like any open it evicts at most one column: the floor is the
 * real-column count of `before`.
 */
export function settleOpenedColumns(
  cols: SessionSlot[],
  before: readonly SessionSlot[],
  triageOpen: boolean,
  maxColumns: number,
): SessionSlot[] {
  const wasReal = new Set(realColumns([...before]).map(c => c.id));
  const opened = new Set(realColumns(cols).filter(c => !wasReal.has(c.id)).map(c => c.id));
  const budget = panelBudget(cols.filter(c => !opened.has(c.id)), triageOpen ? maxColumns - 1 : maxColumns);
  return trimUnlockedToMax(cols, Math.max(budget, wasReal.size), opened);
}

/**
 * Fit a RESTORED strip (sessionStorage, a deep link) to the panel count. Replaces the
 * old `slice(0, max)`: a positional cut ignored locks, so with the pins on the right
 * it kept the free column and dropped the user's anchor. Pins are never cut; a free
 * column saved over the count (the count was lowered in another tab, or the write
 * that should have followed a grant never landed) is what goes.
 */
export function fitRestoredColumns(cols: SessionSlot[], max: number): SessionSlot[] {
  return trimUnlockedToMax(cols, max);
}

/**
 * The strip a URL names (`?sessions=`, ids only, on load or Back/Forward), given the saved
 * strip: each id keeps the lock it had there, and every saved PIN the URL leaves out stays
 * open. A pin is the user's "keep this panel"; an old link or a Back must not close it.
 * Pins go to the locked region on the right, in their saved order.
 */
export function mergeUrlColumns(urlIds: readonly string[], saved: readonly SessionSlot[]): SessionSlot[] {
  const lockedById = new Map(saved.map(s => [s.id, s.locked]));
  const named = new Set(urlIds);
  const fromUrl = urlIds.map(id => ({ id, locked: lockedById.get(id) ?? false }));
  const keptPins = saved.filter(s => s.locked && !named.has(s.id)).map(s => ({ id: s.id, locked: true }));
  if (keptPins.length === 0) return withSavedWaits(fromUrl, saved);
  const { unlocked, locked } = splitByLock(fromUrl);
  return withSavedWaits([...unlocked, ...locked, ...keptPins], saved);
}

/**
 * A launch waiting for its workspace (`pending:ws-<taskId>`) is kept across a reload, but a URL
 * never names one (it carries real session ids only), so the URL's strip would close it while
 * its setup still runs. Each saved one goes back beside the saved column it followed.
 */
function withSavedWaits(cols: SessionSlot[], saved: readonly SessionSlot[]): SessionSlot[] {
  const out = [...cols];
  saved.forEach((s, i) => {
    if (!isWorkspaceWaitColumnId(s.id) || out.some(c => c.id === s.id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex(c => c.id === saved[j].id);
      if (k >= 0) { at = k + 1; break; }
    }
    out.splice(at, 0, { id: s.id, locked: s.locked });
  });
  return out;
}

/**
 * Unconditional leftmost insert — the "overflow license".
 *
 * Contract, and every clause of it is deliberate: NO max check, NO trim, NO
 * all-locked rejection. The user pressed "+"; a new column MUST appear, even
 * when every panel is locked and the strip is already at max. Overflow is the
 * accepted cost (hard requirement of the one-verb-"New" design) and it expires
 * on its own: the inserted id is a placeholder, so it's trim-exempt only while
 * it stays one — the moment it becomes a real session (or is closed) the normal
 * eviction rules apply and the strip shrinks back.
 *
 * Never returns `cols` reference-equal for a NEW id, so callers must not read a
 * same-reference result as a rejection signal (unlike `addSessionColumn`, this
 * function has no rejection path). An id already in the strip is moved rather
 * than duplicated, matching `addSessionColumn`'s existing-id behavior.
 */
export function forceAddSessionColumn(cols: SessionSlot[], id: string): SessionSlot[] {
  const existing = cols.find(c => c.id === id);
  if (existing) {
    const filtered = cols.filter(c => c.id !== id);
    const { unlocked, locked } = splitByLock(filtered);
    // Locked branch re-uses the existing object reference (React key+memo
    // identity — see addSessionColumn); unlocked moves to its region's leftmost.
    return existing.locked
      ? [...unlocked, existing, ...locked]
      : insertLeftmost(id, unlocked, locked, existing.key);
  }
  const { unlocked, locked } = splitByLock(cols);
  return insertLeftmost(id, unlocked, locked);
}

/** `cols` with a slot for each draft id it lacks (drafts are placeholders: trim-exempt). */
export function withDraftSlots(cols: SessionSlot[], draftIds: readonly string[]): SessionSlot[] {
  return draftIds.reduce((acc, id) => (acc.some(c => c.id === id) ? acc : forceAddSessionColumn(acc, id)), cols);
}

export function removeSessionColumn(cols: SessionSlot[], id: string): SessionSlot[] {
  return cols.filter(c => c.id !== id);
}

/**
 * Put back a column the person just watched leave (the Undo of a completed task's
 * column), in the place it had and with the pin it had: `index` is where it sat in the
 * strip, clamped into its own region (unlocked after the drafts, or the pins on the
 * right) so the drafts-first / pins-last layout still holds.
 *
 * Already open: unchanged. No room left under the person's panel COUNT (another open took
 * the slot while the Undo was on screen, or every panel is pinned): it comes back as a
 * normal open, so the budget rules decide who yields or whether the lock grant applies,
 * never a strip past the panel count without the count following (the caller does that),
 * and a pinned one is pinned again on arrival.
 */
export function restoreSessionColumn(
  cols: SessionSlot[],
  slot: SessionSlot,
  index: number,
  triageOpen: boolean,
  maxColumns: number,
): SessionSlot[] {
  if (cols.some(c => c.id === slot.id)) return cols;
  const count = triageOpen ? maxColumns - 1 : maxColumns;
  if (realColumns(cols).length >= count) {
    const opened = addSessionColumn(cols, slot.id, triageOpen, maxColumns);
    return slot.locked && opened.some(c => c.id === slot.id && !c.locked) ? toggleLockSlot(opened, slot.id) : opened;
  }
  const { unlocked } = splitByLock(cols);
  const [lo, hi] = slot.locked
    ? [unlocked.length, cols.length]
    : [splitDrafts(unlocked).drafts.length, unlocked.length];
  const at = Math.min(Math.max(index, lo), hi);
  return [...cols.slice(0, at), { id: slot.id, locked: slot.locked }, ...cols.slice(at)];
}

export function replaceSessionColumn(cols: SessionSlot[], oldId: string, newId: string): SessionSlot[] {
  const idx = cols.findIndex(c => c.id === oldId);
  if (idx === -1) return cols;
  if (oldId === newId) return cols;
  // newId may already occupy another slot — e.g. a column opened from a deep link
  // with a truncated id adopts its canonical id while the full id is already open.
  // A blind overwrite would leave two slots with the same id (duplicate React keys
  // and two panels streaming one session), so collapse into one slot instead,
  // keeping the target position and locking if either slot was locked.
  const existing = cols.findIndex(c => c.id === newId);
  if (existing !== -1) {
    const locked = cols[existing].locked || cols[idx].locked;
    return cols
      .filter((_, i) => i !== idx)
      .map(c => (c.id === newId ? { ...c, locked, from: oldId } : c));
  }
  const next = [...cols];
  // A fresh `col:<n>` keeps the kept key apart from every id and from every other
  // kept key: one id swapped away twice (plan P -> E1, P opened again -> E2) must
  // not give two columns one key.
  next[idx] = { id: newId, locked: cols[idx].locked, key: cols[idx].key ?? `col:${++columnKeySeq}`, from: oldId };
  return next;
}

/**
 * Lock moves slot to the left edge of the locked region (first-locked stays
 * rightmost as the pin anchor; newly-locked slots push in from the left).
 * Unlock moves slot to the right edge of the unlocked region.
 */
export function toggleLockSlot(cols: SessionSlot[], id: string): SessionSlot[] {
  const target = cols.find(c => c.id === id);
  if (!target) return cols;
  const rest = cols.filter(c => c.id !== id);
  const { unlocked, locked } = splitByLock(rest);
  return target.locked
    ? [...unlocked, { ...target, locked: false }, ...locked]
    : [...unlocked, { ...target, locked: true }, ...locked];
}
