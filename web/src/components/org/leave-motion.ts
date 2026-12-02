/**
 * The page side of a thread card's close (experiment threads_close_motion; the plan, its numbers
 * and their reasons: close-motion.ts). One mechanism for every surface that draws thread cards: a
 * surface's root runs it through useLeaveMotion (tests/web/thread-close-motion-guard.test.ts).
 *
 * React takes a card out of the document in the commit that drops it: his own action, in that frame
 * (threads_leave_at_once), a read from the server, a merge. The very node it removed is put back
 * where it stood, inert and hidden from assistive tech, the pointer and every query for a card,
 * before the frame is drawn: in the surface's own commit (its layout effect, ahead of its scroll
 * keeper, useScrollAnchor, which so sees nothing move), else from a MutationObserver a microtask
 * after a commit of the card alone. Then, once every commit of that task is in (a move's line,
 * thread-moves.ts, comes in one of its own):
 *
 *  - a card drawn again in the same list (another group, its "Moved to" line, its x fold, a write
 *    that failed and brought it back) is no close: the copy goes at once, as before;
 *  - a close: the card turns into a grey box and fades where it stands, keeping its room, so
 *    nothing on the page moves yet. Once it is faint, it leaves the flow, drawn where it stands
 *    under the cards that close up over it; they are drawn where they were and glide to their
 *    places (transform only). The scroll keeper stands down meanwhile (SCROLL_HELD_ATTR), and when
 *    the list gets shorter than the scroll needs, that room stays at the list's bottom until his own
 *    scroll takes it back: the cards above and the scroll never move;
 *  - a card another card takes the place of in the same batch (the one card above a chat stepping on
 *    to the next thread) fades over the new one, which nothing moves;
 *  - a card closed above the one under his pointer, not by him (the agent's close, a read): it
 *    fades in place and keeps its room until the pointer leaves the list or he scrolls, so the card
 *    he reads stays where it is;
 *  - a focus that was in it goes, at the start, to the nearest button of another card that is in
 *    view both now and once the cards are at rest (never when he was typing: his next key would
 *    press it; the list's own keeper of the focus then runs as before).
 *
 * Not a close: a card removed with others (several at once: a filter, another node shown), a list
 * holding more than one card removed whole (a fold), or a removal right after a click outside every
 * card (his own change of the view: a fold, a filter, the top's arrows). Motion off (automation):
 * nothing runs here.
 */
import { closeFrames, closePlan, coverMs, glideMs, GLIDE_EASE, type ClosePlan } from './close-motion';
import { motionMode } from '@/utils/motion';
import { roomBelow } from '@/hooks/scroll-anchor';
import { CARD_ROWS, LEAVING_ATTR, cardsIn, dropParent, followersOf, gapOf, hideAround, holdBox, leftByHimAt, liftParent, markLeaving, releaseBox, slides, stopSlide } from './leave-motion-parts';
import { edgeRoom } from '@/hooks/useScrollAnchor';
import { isProgrammaticScroll, markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { isTypingField } from '@/utils/focus-unless-typing';
import { log } from '@/utils/log';
import '@/styles/thread-close-motion.css';

const MOVE_LINE = '[data-testid="org-thread-move-note"]';
const FOCUS_TARGETS = 'button:not([disabled]), a[href]';
/** A card's head: what opens it, the first control a focus that moves on to it takes. */
const CARD_HEAD = '.org-thread-head';
/** A card's x (it folds the card): the last control a moving focus takes. */
const CARD_FOLD = '.org-thread-close';
/** More cards than this gone in one batch is a redraw, not a close. */
const MAX_AT_ONCE = 3;
/** A removal this soon after a click outside every card is his own change of the view. */
const VIEW_CHANGE_MS = 400;
/** A card gone this soon after his action went in its frame (threads_leave_at_once): its motion starts at the action. */
const ACTION_FRAME_MS = 200;
/** A focus that went to nothing this long before its card left still counts as the card's. */
const FOCUS_LOST_MS = 1_000;

export { CARD_ROWS, LEAVING_ATTR, noteOwnLeave } from './leave-motion-parts';

// ---------- one root ----------

interface Ghost {
  el: HTMLElement;
  /** The card in it: the node itself, or the one card of a list removed whole. */
  card: HTMLElement;
  ids: string[];
  /** He took it away himself (or the focus was in it). */
  acted: boolean;
  /** The element that held the focus as it went, and whether he was typing there. */
  focus: Element | null;
  typing: boolean;
  /** Another card took its place in the same batch: it fades over that one. */
  swap: boolean;
  /** What React removed around it a commit later (its group, now empty), put back with it: it leaves the flow in its place. */
  wrap: HTMLElement | null;
  /** When React took it out (performance.now()): its fade runs from there, however late the next frame is drawn. */
  at: number;
  state: 'hold' | 'fade' | 'held' | 'out' | 'done';
  deferred: boolean;
  plan: ClosePlan | null;
  fades: Animation[];
  slides: Animation[];
  timer: Animation | null;
  lifted: HTMLElement | null;
  box: HTMLElement | null;
}

export interface LeaveMotion {
  readonly root: HTMLElement;
  /** Put back what React just removed: called in the owner's commit, ahead of its scroll keeper. */
  flush(): void;
  stop(): void;
}

interface Removed { node: HTMLElement; parent: Node; prev: Node | null; next: Node | null }

export function attachLeaveMotion(root: HTMLElement): LeaveMotion {
  const ghosts = new Set<Ghost>();
  const room = edgeRoom('paddingBottom');
  let box = scrollBoxOf(root);
  let pointer: { x: number; y: number } | null = null;
  let lastFocus: Element | null = null;
  let blurredAt: number | null = null;
  let viewChangeAt = -Infinity;

  const boxNow = (): HTMLElement | null => {
    if (box && box.isConnected && box.contains(root)) return box;
    box?.removeEventListener('scroll', onScroll);
    box = scrollBoxOf(root);
    box?.addEventListener('scroll', onScroll, { passive: true });
    return box;
  };

  const liveCards = (): HTMLElement[] =>
    Array.from(root.querySelectorAll<HTMLElement>(CARD_ROWS)).filter((c) => !c.closest(`[${LEAVING_ATTR}]`));

  /** The thread is drawn in this list still: in a group (never its Watching copy), or as its move's line. */
  const drawnAgain = (ids: readonly string[]): boolean => ids.some((id) => {
    const q = CSS.escape(id);
    return Array.from(root.querySelectorAll(`${CARD_ROWS}[data-thread-id="${q}"]:not([data-copy]), ${MOVE_LINE}[data-moved-id="${q}"]`))
      .some((el) => !el.closest(`[${LEAVING_ATTR}]`));
  });

  /** The pointer rests on a card below this one. */
  const pointerBelow = (el: HTMLElement): boolean => {
    if (!pointer) return false;
    const hit = document.elementFromPoint(pointer.x, pointer.y);
    const card = hit && root.contains(hit) ? hit.closest(CARD_ROWS) : null;
    return !!card && !!(el.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING);
  };

  /** Put a removed node back where it stood: after the node before it, or first; else before the node after it. */
  function reinsert(r: Removed): boolean {
    const { node, parent } = r;
    if (!(parent instanceof HTMLElement) || !parent.isConnected || !(parent === root || root.contains(parent))) return false;
    let at: Node | null;
    if (!r.prev) at = parent.firstChild;
    else if (r.prev.parentNode === parent) at = r.prev.nextSibling;
    else at = r.next && r.next.parentNode === parent ? r.next : null;
    parent.insertBefore(node, at);
    return true;
  }

  function putBack(r: Removed, card: HTMLElement, arrivals: ReadonlySet<Node>): void {
    const { node } = r;
    const active = document.activeElement;
    const lost = !active || active === document.body;
    const recent = blurredAt === null || performance.now() - blurredAt < FOCUS_LOST_MS;
    const focus = lost && recent && lastFocus && node.contains(lastFocus) ? lastFocus : null;
    if (!reinsert(r)) return;
    const ids = markLeaving(node);
    const now = performance.now();
    const his = leftByHimAt(ids);
    ghosts.add({
      el: node, card, ids, acted: his !== null || !!focus, focus, typing: !!focus && isTypingField(focus),
      swap: !!node.nextSibling && arrivals.has(node.nextSibling), wrap: null,
      // Gone in the frame of his action: the motion runs from his action, however long its commit took.
      at: his !== null && now - his < ACTION_FRAME_MS ? his : now, state: 'hold', deferred: false, plan: null, fades: [], slides: [], timer: null, lifted: null, box: null,
    });
  }

  /**
   * React removed what holds a card on its way out a commit after the card (its group, empty now: its
   * head and list; the list of a view with no card left): that goes back too, out of every query,
   * fades with the card and leaves the flow with it, so the card is never cut off in the middle.
   */
  function adopt(r: Removed, inside: Ghost[]): void {
    if (!reinsert(r)) return;
    hideAround(r.node);
    const plan = closePlan(1, motionMode());
    for (const g of inside) {
      g.wrap = r.node;
      if (!plan) continue;
      for (const child of Array.from(r.node.children)) {
        if (child.contains(g.el)) continue;
        const a = child.animate(closeFrames(plan).box, { duration: plan.fadeMs, easing: 'linear', fill: 'forwards' });
        a.startTime = g.at;
        g.fades.push(a);
      }
    }
  }

  function process(records: MutationRecord[], late: boolean): void {
    if (!records.length) return;
    const removed: Removed[] = [];
    const arrivals = new Set<Node>();
    for (const rec of records) {
      if (rec.type !== 'childList') continue;
      rec.addedNodes.forEach((n) => { if (n instanceof HTMLElement && !n.hasAttribute(LEAVING_ATTR) && n.isConnected && cardsIn(n).length) arrivals.add(n); });
      rec.removedNodes.forEach((n) => { if (n instanceof HTMLElement && !n.hasAttribute(LEAVING_ATTR)) removed.push({ node: n, parent: rec.target, prev: rec.previousSibling, next: rec.nextSibling }); });
    }
    // A card drawn again (a write that failed brings it back) takes its copy away at once.
    if (arrivals.size) for (const g of ghosts) if (g.state !== 'hold' && drawnAgain(g.ids)) cancel(g);
    if (!removed.length || motionMode() === 'off') return;
    for (const r of removed) {
      if (r.node.isConnected) continue;
      const inside = [...ghosts].filter((g) => g.state !== 'done' && g.state !== 'out' && r.node !== g.el && r.node.contains(g.el));
      if (inside.length) adopt(r, inside);
    }
    const closes = removed.map((r) => ({ r, cards: r.node.isConnected ? [] : cardsIn(r.node) })).filter((x) => x.cards.length === 1);
    if (!closes.length || closes.length > MAX_AT_ONCE || performance.now() - viewChangeAt < VIEW_CHANGE_MS) return;
    for (const x of closes) putBack(x.r, x.cards[0]!, arrivals);
    if (late) decide(); else queueMicrotask(decide);
  }

  function decide(): void {
    for (const g of [...ghosts]) {
      if (g.state !== 'hold') continue;
      if (!(g.wrap ?? g.el).isConnected) { finish(g); continue; }
      if (drawnAgain(g.ids)) {
        // His own card's other copy (Watching) follows a frame later: look once more then.
        if (g.acted && !g.deferred) { g.deferred = true; requestAnimationFrame(decide); continue; }
        finish(g);
        continue;
      }
      begin(g);
    }
  }

  function begin(g: Ghost): void {
    const mode = motionMode();
    const held = !g.acted && !g.swap && pointerBelow(g.el);
    g.plan = closePlan(1, mode, false);
    if (!g.plan) { finish(g); return; }
    log.debug('threads', 'a card leaves with the close motion', { threadId: g.ids[0], mode, held, acted: g.acted, swap: g.swap });
    if (g.focus && !g.typing) focusNear(g);
    if (g.swap) place(g, 1);
    fade(g, g.plan);
    if (g.swap) { g.state = 'out'; settle(g); return; }
    if (held) { g.state = 'held'; return; }
    g.state = 'fade';
    g.timer = g.el.animate([], { duration: g.plan.coverMs });
    g.timer.startTime = g.at;
    g.timer.finished.then(() => collapse(g), () => {});
  }

  function fade(g: Ghost, plan: ClosePlan): void {
    const frames = closeFrames(plan);
    const opts: KeyframeAnimationOptions = { duration: plan.fadeMs, easing: 'linear', fill: 'forwards' };
    if (plan.grey) {
      // The grey box under its words: its own layer in the card, under every child (close-motion.css).
      const card = g.card;
      if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
      card.style.isolation = 'isolate';
      for (const child of Array.from(card.children)) g.fades.push(child.animate(frames.words, opts));
      const layer = document.createElement('div');
      layer.className = 'thread-leaving-fill';
      card.prepend(layer);
      g.fades.push(layer.animate(frames.grey, opts));
    }
    g.fades.push(g.el.animate(frames.box, opts));
    // Timed from his action, not from the first frame the page gets to draw after it (a busy commit
    // can hold that frame back by 90 ms): a late frame shows the fade as far as it has come.
    for (const a of g.fades) a.startTime = g.at;
  }

  /** Out of the flow, drawn where it stands: under the rows (z -1) or, over a card that took its place, above it. */
  function place(g: Ghost, z: number): DOMRect {
    const out = g.wrap ?? g.el;
    const r = out.getBoundingClientRect();
    stopSlide(out);
    const parent = out.parentElement!;
    liftParent(parent);
    g.lifted = parent;
    const pr = parent.getBoundingClientRect();
    Object.assign(out.style, {
      position: 'absolute', top: `${r.top - pr.top - parent.clientTop}px`, left: `${r.left - pr.left - parent.clientLeft}px`,
      width: `${r.width}px`, height: `${r.height}px`, margin: '0', boxSizing: 'border-box', zIndex: String(z),
    });
    return r;
  }

  /** The faded card leaves the flow and the rows after it glide up over its place. */
  function collapse(g: Ghost): void {
    if (g.state === 'out' || g.state === 'done') return;
    const out = g.wrap ?? g.el;
    if (!out.isConnected) { finish(g); return; }
    const mode = motionMode();
    const wasHeld = g.state === 'held';
    g.state = 'out';
    const b = boxNow();
    const followers = followersOf(out, b ?? document.body);
    const before = followers.map((f) => f.getBoundingClientRect().top);
    for (const f of followers) stopSlide(f);
    const st0 = b?.scrollTop ?? 0;
    const was = room.px;
    const pad = out.getBoundingClientRect().height + gapOf(out.parentElement) + 64;
    // Room enough that nothing clamps the scroll as it leaves the flow; then only the room the scroll
    // stands in stays (nothing above moves), and his own scroll takes that back (trimRoom).
    if (b) { holdBox(b); g.box = b; room.set(root, was + pad); }
    place(g, -1);
    if (b) {
      room.set(root, Math.max(was, roomBelow(st0, b.scrollHeight - b.clientHeight - room.px)));
      if (Math.abs(b.scrollTop - st0) >= 0.5) { markProgrammaticScroll(); b.scrollTop = st0; }
    }
    const after = followers.map((f) => f.getBoundingClientRect().top);
    // On the close's own timeline (from his action), so a busy frame that ran this late shows the glide
    // as far as it has come; a held card's starts now, when he left.
    const start = wasHeld || !g.plan ? null : g.at + g.plan.coverMs;
    if (mode === 'full') {
      followers.forEach((f, i) => {
        const d = before[i]! - after[i]!;
        if (Math.abs(d) < 0.5) return;
        const a = f.animate([{ translate: `0 ${d}px` }, { translate: '0 0' }], { duration: glideMs(d), easing: GLIDE_EASE });
        if (start !== null && start < performance.now()) a.startTime = start;
        slides.set(f, a);
        g.slides.push(a);
        a.finished.then(() => { if (slides.get(f) === a) slides.delete(f); }, () => {});
      });
    }
    if (wasHeld) log.debug('threads', 'a held card closes up', { threadId: g.ids[0] });
    settle(g);
  }

  /** Done once its fade and every glide it started ended (or were cut short by a later close). */
  function settle(g: Ghost): void {
    void Promise.allSettled([...g.fades, ...g.slides].map((a) => a.finished)).then(() => finish(g));
  }

  /** A held card closes up once he leaves the list or scrolls himself, never before it is faint. */
  function release(): void {
    for (const g of ghosts) {
      if (g.state !== 'held') continue;
      const at = Number(g.fades[0]?.currentTime ?? Infinity);
      const wait = (g.plan?.grey ? coverMs() : g.plan?.fadeMs ?? 0) - at;
      if (wait > 0) {
        g.state = 'fade';
        g.timer = g.el.animate([], { duration: wait });
        g.timer.finished.then(() => collapse(g), () => {});
      } else collapse(g);
    }
  }

  function finish(g: Ghost): void {
    if (g.state === 'done') return;
    g.state = 'done';
    g.timer?.cancel();
    (g.wrap ?? g.el).remove();
    if (g.lifted) dropParent(g.lifted);
    if (g.box) releaseBox(g.box);
    ghosts.delete(g);
  }

  function cancel(g: Ghost): void {
    for (const a of g.slides) a.cancel();
    finish(g);
  }

  /** The focus it held goes to the nearest button of another card in view now and at rest, else a group's head. */
  function focusNear(g: Ghost): void {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const br = boxNow()?.getBoundingClientRect();
    const top = Math.max(br?.top ?? 0, 0);
    const bottom = Math.min(br?.bottom ?? window.innerHeight, window.innerHeight);
    const shift = g.swap ? 0 : g.el.getBoundingClientRect().height + gapOf(g.el.parentElement);
    const inView = (r: DOMRect, dy: number) => r.height > 0 && r.top >= top && r.bottom <= bottom && r.top - dy >= top && r.bottom - dy <= bottom;
    const cards = liveCards().filter((c) => c.getClientRects().length > 0);
    const below = cards.filter((c) => g.el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
    const above = cards.filter((c) => g.el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING).reverse();
    for (let k = 0; k < Math.max(below.length, above.length); k++) {
      for (const [card, dy] of [[below[k], shift], [above[k], 0]] as const) {
        if (!card) continue;
        const ctrls = Array.from(card.querySelectorAll<HTMLElement>(FOCUS_TARGETS)).filter((c) => c.getClientRects().length > 0);
        // A card below from its top: its head first, never its x, which a second Enter would press to fold it.
        const rank = (c: Element) => (c.matches(CARD_HEAD) ? 0 : c.matches(CARD_FOLD) ? 2 : 1);
        if (dy) ctrls.sort((a, b) => rank(a) - rank(b));
        else ctrls.reverse().sort((a, b) => Number(a.matches(CARD_FOLD)) - Number(b.matches(CARD_FOLD)));
        const hit = ctrls.find((c) => inView(c.getBoundingClientRect(), dy));
        if (hit) { hit.focus({ preventScroll: true }); return; }
      }
    }
    const head = Array.from(root.querySelectorAll<HTMLElement>('[data-testid="org-thread-group-head"]')).find((h) => inView(h.getBoundingClientRect(), 0));
    head?.focus({ preventScroll: true });
  }

  function trimRoom(): void {
    const b = boxNow();
    if (!b || room.px <= 0) return;
    room.set(root, Math.min(room.px, roomBelow(b.scrollTop, b.scrollHeight - b.clientHeight - room.px)));
  }

  // ---------- listeners ----------

  function onScroll(): void {
    if (isProgrammaticScroll()) return;
    trimRoom();
    release();
  }
  const onPointer = (e: PointerEvent) => { pointer = { x: e.clientX, y: e.clientY }; };
  const onLeave = () => { pointer = null; release(); };
  const onFocusIn = (e: FocusEvent) => { lastFocus = e.target instanceof Element ? e.target : null; blurredAt = null; };
  // The focus went elsewhere: it is no longer the list's. Gone to nothing (Chromium blurs a focused
  // button right before React removes its card), it counts for a moment still.
  const onFocusOut = (e: FocusEvent) => {
    if (e.relatedTarget instanceof Node) { if (!root.contains(e.relatedTarget)) lastFocus = null; return; }
    blurredAt = performance.now();
  };
  const onClick = (e: MouseEvent) => {
    if (!(e.target instanceof Element) || !e.target.closest(CARD_ROWS)) viewChangeAt = performance.now();
  };
  root.addEventListener('pointermove', onPointer, { passive: true });
  root.addEventListener('pointerover', onPointer, { passive: true });
  root.addEventListener('pointerleave', onLeave, { passive: true });
  root.addEventListener('focusin', onFocusIn);
  root.addEventListener('focusout', onFocusOut);
  root.addEventListener('click', onClick, true);
  box?.addEventListener('scroll', onScroll, { passive: true });
  const mo = new MutationObserver((records) => process(records, true));
  mo.observe(root, { childList: true, subtree: true });

  return {
    root,
    flush: () => process(mo.takeRecords(), false),
    stop: () => {
      mo.disconnect();
      root.removeEventListener('pointermove', onPointer);
      root.removeEventListener('pointerover', onPointer);
      root.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('focusin', onFocusIn);
      root.removeEventListener('focusout', onFocusOut);
      root.removeEventListener('click', onClick, true);
      box?.removeEventListener('scroll', onScroll);
      for (const g of [...ghosts]) cancel(g);
      room.set(root, 0);
    },
  };
}
