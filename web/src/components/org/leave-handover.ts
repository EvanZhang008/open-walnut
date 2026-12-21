/**
 * A surface that goes whole with its one card plays the same close (experiment
 * threads_close_motion). The card above a chat when it is the only one (the chat's top goes with
 * it: SessionActionStrip draws nothing then), a task row's card (the row's asks under it go), the
 * org rail's ask row: React removes the surface's root itself, so the run on that root (leave-motion.ts)
 * never sees its card go and ends with it.
 *
 * So a root's unmount hands its close over (useLeaveMotion): while React still has the root in the
 * page, it notes the root's place, up to the page; once the commit is in, before the frame is drawn,
 * what React removed around the card (the highest of those it took out) is put back where it stood,
 * in the box that stays, and a run on that box plays the close: the card fades with the surface
 * keeping its room, then the room is given back by the same glide (leave-glide.ts), so the chat or
 * the task list under it never jumps.
 *
 * Not a close: the root still in the page (a key change, a strict-mode remount), the card drawn
 * anywhere else in the page (opened in the Threads pane), the surface's neighbour or its row gone with
 * it (a task row that left, or moved to another section), more than one card in what was removed, a surface taller than a share of the
 * window (a column, a page), more than a few at once, or a removal right after a click outside every
 * card (his own change of the view: Threads opened, another chat).
 */
import { attachLeaveMotion, type Handoff, type LeaveMotion } from './leave-motion';
import { CARD_ROWS, LEAVING_ATTR, LEFT_FLOW_EVENT, MAX_AT_ONCE, VIEW_CHANGE_MS, cardsIn, viewChangedAt } from './leave-motion-parts';

/** What is taller than this share of the window is no surface. */
const MAX_SHARE = 0.6;

export interface Link { el: HTMLElement; parent: HTMLElement; prev: Node | null; next: Node | null }
interface Handed { links: Link[]; root: HTMLElement; h: Handoff }

let handed: Handed[] = [];
/** The run on each box that stays, while a close in it plays. */
const runs = new Map<HTMLElement, LeaveMotion>();

const live = (el: Element) => !el.closest(`[${LEAVING_ATTR}]`);

/** Where a root stood at its last commit: for a surface that draws no root while it stays mounted. */
export function placeOf(root: HTMLElement): Link | null {
  return root.parentElement ? { el: root, parent: root.parentElement, prev: root.previousSibling, next: root.nextSibling } : null;
}

/**
 * The root's run ends: note where the root stands, for the close of what goes with it. At its
 * unmount React still has the root in the page; a surface that stays mounted and draws no root (a
 * card with nothing to ask) has removed it already, and its place at the last commit (`was`) is the place.
 */
export function handOver(motion: LeaveMotion, was?: Link | null): void {
  const { root } = motion;
  // Its one card, or the one on its way out in it (React took the card out a commit before the root).
  const h = motion.handoff();
  if (!h) return;
  const links: Link[] = [];
  if (!root.isConnected) {
    if (!was || was.el !== root) return;
    links.push(was);
  } else {
    for (let el: HTMLElement = root; el.parentElement && el !== document.body; el = el.parentElement) {
      links.push({ el, parent: el.parentElement, prev: el.previousSibling, next: el.nextSibling });
    }
  }
  if (!handed.length) queueMicrotask(settle);
  handed.push({ links, root, h });
}

/** Once the commit is in: what React removed around each handed card, put back and played. */
function settle(): void {
  const batch = handed;
  handed = [];
  // His own change of the view, or a hidden page (no frame would play it): no close.
  const view = document.hidden || performance.now() - viewChangedAt() < VIEW_CHANGE_MS;
  const closes = new Map<HTMLElement, { link: Link; h: Handoff }>();
  for (const h of batch) {
    if (view || h.root.isConnected) continue;
    // The highest node React took out: the only one with no parent now.
    const link = h.links.find((l) => l.el.parentNode === null);
    if (!link || !link.parent.isConnected) continue;
    if (link.prev instanceof Element && link.prev.parentNode !== link.parent) continue;
    // A row's asks (data-asks-for) play only while their row is still in the list: a row that moved
    // (another section) took them with it.
    const row = link.el.dataset.asksFor;
    if (row && !Array.from(link.parent.querySelectorAll(`[data-task-id="${CSS.escape(row)}"]`)).some(live)) continue;
    const id = h.h.ids[0];
    if (!id || !link.el.contains(h.h.card) || cardsIn(link.el).filter(live).length > (live(h.h.card) ? 1 : 0)) continue;
    const q = CSS.escape(id);
    // Drawn elsewhere, as its card or as its title before its card draws (cards-soon.tsx): it did not leave.
    if (Array.from(document.querySelectorAll(`${CARD_ROWS}[data-thread-id="${q}"]:not([data-copy]), [data-testid="org-thread-soon"][data-thread-id="${q}"]`)).some(live)) continue;
    closes.set(link.el, { link, h: h.h });
  }
  const play = closes.size <= MAX_AT_ONCE ? [...closes.values()] : [];
  // A copy its root's run left where it stood, in a root still drawn (or in none played): gone now.
  for (const x of batch) if (!play.some((p) => p.h === x.h) && x.h.copy?.isConnected) x.h.copy.remove();
  for (const { link, h } of play) {
    const box = link.parent;
    let run = runs.get(box);
    if (!run) {
      run = attachLeaveMotion(box, { surface: true, order: 'at-cover', onIdle: () => runs.delete(box) });
      runs.set(box, run);
    }
    run.take({ node: link.el, parent: box, prev: link.prev, next: link.next }, h, window.innerHeight * MAX_SHARE);
  }
}

/**
 * For a surface's own keeper of its room (the chat top's float, SessionActionStrip): `drop` the room
 * once `el` no longer holds it. When its close put it back (this runs at its unmount, before that), at
 * the moment it leaves the flow; else in the next frame, before it is drawn, with `unmark` too.
 */
export function whenRoomGoes(el: HTMLElement, drop: () => void, unmark: () => void): void {
  requestAnimationFrame(() => {
    if (el.isConnected && el.hasAttribute(LEAVING_ATTR)) { el.addEventListener(LEFT_FLOW_EVENT, drop, { once: true }); return; }
    unmark();
    drop();
  });
}
