/**
 * The page side of a thread card's close (experiment threads_close_motion; the plan, its numbers
 * and their reasons: close-motion.ts). One mechanism for every surface that draws thread cards: a
 * surface's root runs it through useLeaveMotion (tests/web/thread-close-motion-guard.test.ts).
 *
 * React takes a card out in the commit that drops it (his action, a read from the server, a merge).
 * The very node is put back where it stood, inert and hidden from every query for a card, before the
 * frame is drawn: in the surface's own commit (ahead of its scroll keeper, which so sees nothing
 * move), else a microtask after a commit of the card alone. Then, once every commit of that task is
 * in (a move's line, thread-moves.ts, comes in one of its own):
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
 *    press it; the list's own keeper of the focus then runs as before);
 *  - what React draws beside it meanwhile (the ask's line in its place) waits unseen until it leaves the flow;
 *  - a root that goes whole with its card (the chat's top, a task row) hands the close to a run on
 *    the box that stays (leave-handover.ts: `surface`), which plays it the same way.
 *
 * Not a close: a card removed with others (several at once: a filter, another node shown), a list
 * holding more than one card removed whole (a fold), or a removal right after a click outside every
 * card (his own change of the view: a fold, a filter, the top's arrows). Motion off (automation):
 * nothing runs here.
 */
import { closeFrames, closePlan, coverMs, type ClosePlan } from './close-motion';
import { glideFrom, spotsOf } from './leave-glide';
import { motionMode } from '@/utils/motion';
import { roomBelow } from '@/hooks/scroll-anchor';
import {
  CARD_ROWS, LEAVING_ATTR, LEFT_FLOW_EVENT, MAX_AT_ONCE, VIEW_CHANGE_MS, besideOf, cardsIn, dropParent, focusKeeper, focusNearest, followersOf, gapOf, hideAround, holdBox,
  leftByHimAt, liftParent, markLeaving, reinsert, releaseBox, showAgain, slides, stopSlide, viewChangedAt, watchInput, type Removed,
} from './leave-motion-parts';
import { edgeRoom } from '@/hooks/useScrollAnchor';
import { isProgrammaticScroll, markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { isTypingField } from '@/utils/focus-unless-typing';
import { log } from '@/utils/log';
import '@/styles/thread-close-motion.css';

const MOVE_LINE = '[data-testid="org-thread-move-note"]';
/** A card gone this soon after his action went in its frame (threads_leave_at_once): its motion starts at the action. */
const ACTION_FRAME_MS = 200;

export { CARD_ROWS, LEAVING_ATTR, LEFT_FLOW_EVENT, noteOwnLeave, type Removed } from './leave-motion-parts';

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
  /** The fade of the copy as a whole (one of `fades`). */
  boxFade: Animation | null;
  slides: Animation[];
  timer: Animation | null;
  lifted: HTMLElement | null;
  box: HTMLElement | null;
  /** It told the page it left the flow (LEFT_FLOW_EVENT): once. */
  left: boolean;
  /** What React drew beside it while it held its room, unseen until it leaves the flow (holdBeside). */
  hid: Array<{ el: HTMLElement; display: string }>;
}

export interface LeaveMotion {
  readonly root: HTMLElement;
  /** Put back what React just removed: called in the owner's commit, ahead of its scroll keeper. */
  flush(): void;
  stop(): void;
  /**
   * The root goes whole (leave-handover.ts): its one card, live or on its way out, with when its close
   * started and the focus it held; the run ends, leaving the card where it stands (it goes with the root).
   */
  handoff(): Handoff | null;
  /** A surface's run: put back what left with its card, and play its close on from `h.at` (none when taller than `maxHeight`). */
  take(r: Removed, h: Handoff, maxHeight: number): void;
}

/** A root's one card as the root goes: the card, its threads, when its close started (null: not yet), the focus it held, and its copy when it was on its way out. */
export interface Handoff { card: HTMLElement; ids: string[]; at: number | null; focus: Element | null; copy: HTMLElement | null }

/**
 * `surface`: the run a surface's close is handed to (leave-handover.ts), on the box that stays
 * (the chat's body, a task list): it watches only that box's own children, holds no scroll box that
 * does not scroll, never positions the box (its layers keep their containing block) and ends itself
 * once its close is over (`onIdle`).
 */
export interface LeaveOptions { surface?: boolean; onIdle?: () => void }

export function attachLeaveMotion(root: HTMLElement, opts: LeaveOptions = {}): LeaveMotion {
  watchInput();
  const surface = !!opts.surface;
  const ghosts = new Set<Ghost>();
  const room = edgeRoom('paddingBottom');
  let box = scrollBoxOf(root);
  let pointer: { x: number; y: number } | null = null;

  const boxNow = (): HTMLElement | null => {
    if (!(box && box.isConnected && box.contains(root))) {
      box?.removeEventListener('scroll', onScroll);
      box = scrollBoxOf(root);
      box?.addEventListener('scroll', onScroll, { passive: true });
    }
    // A surface's box only when it scrolls up and down (a row of columns scrolls sideways: never its padding).
    return surface && box && box.scrollHeight <= box.clientHeight + 1 ? null : box;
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

  function putBack(r: Removed, card: HTMLElement, arrivals: ReadonlySet<Node>): void {
    const { node } = r;
    // Only a focus gone with it (to nothing): one still on the page stays where it is.
    const active = document.activeElement;
    const was = !active || active === document.body ? keeper.lost() : null;
    const focus = was && node.contains(was) ? was : null;
    if (!reinsert(r, root)) return;
    track(node, card, focus, !!node.nextSibling && arrivals.has(node.nextSibling));
  }

  /** A node put back on its way out: hidden from every query, its close timed from his action when it was his. */
  function track(node: HTMLElement, card: HTMLElement, focus: Element | null, swap: boolean, from?: Handoff): Ghost {
    const marked = markLeaving(node);
    const ids = from?.ids.length ? from.ids : marked;
    const now = performance.now();
    const his = leftByHimAt(ids);
    const g: Ghost = {
      el: node, card, ids, acted: his !== null || !!focus, focus, typing: !!focus && isTypingField(focus), swap, wrap: null,
      // Gone in the frame of his action: the motion runs from his action, however long its commit took
      // (or on from where the close it takes over had come).
      at: from?.at ?? (his !== null && now - his < ACTION_FRAME_MS ? his : now), state: 'hold', deferred: false, plan: null, fades: [], boxFade: null, slides: [], timer: null, lifted: null, box: null, left: false, hid: [],
    };
    ghosts.add(g);
    return g;
  }

  /**
   * React removed what holds a card on its way out a commit after the card (its group, empty now: its
   * head and list; the list of a view with no card left): that goes back too, out of every query,
   * fades with the card and leaves the flow with it, so the card is never cut off in the middle.
   */
  function adopt(r: Removed, inside: Ghost[]): void {
    if (!reinsert(r, root)) return;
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
    if (surface) {
      // A surface's box: what is drawn beside its copy (the chat's top again, the row in its new place) waits.
      holdBeside(records.flatMap((rec) => Array.from(rec.addedNodes)).filter((n): n is HTMLElement => n instanceof HTMLElement && !n.hasAttribute(LEAVING_ATTR)));
      return;
    }
    const removed: Removed[] = [];
    const arrivals = new Set<Node>();
    const others: HTMLElement[] = [];
    for (const rec of records) {
      if (rec.type !== 'childList') continue;
      rec.addedNodes.forEach((n) => {
        if (!(n instanceof HTMLElement) || n.hasAttribute(LEAVING_ATTR) || !n.isConnected) return;
        if (cardsIn(n).length) arrivals.add(n); else others.push(n);
      });
      rec.removedNodes.forEach((n) => { if (n instanceof HTMLElement && !n.hasAttribute(LEAVING_ATTR)) removed.push({ node: n, parent: rec.target, prev: rec.previousSibling, next: rec.nextSibling }); });
    }
    // A card drawn again (a write that failed brings it back) takes its copy away at once.
    if (arrivals.size) for (const g of ghosts) if (g.state !== 'hold' && drawnAgain(g.ids)) cancel(g);
    if (!removed.length || motionMode() === 'off') { holdBeside(others); return; }
    for (const r of removed) {
      if (r.node.isConnected) continue;
      const inside = [...ghosts].filter((g) => g.state !== 'done' && g.state !== 'out' && r.node !== g.el && r.node.contains(g.el));
      if (inside.length) adopt(r, inside);
    }
    const closes = removed.map((r) => ({ r, cards: r.node.isConnected ? [] : cardsIn(r.node) })).filter((x) => x.cards.length === 1);
    if (!closes.length || closes.length > MAX_AT_ONCE || performance.now() - viewChangedAt() < VIEW_CHANGE_MS) { holdBeside(others); return; }
    for (const x of closes) putBack(x.r, x.cards[0]!, arrivals);
    holdBeside(others);
    if (late) decide(); else queueMicrotask(decide);
  }

  /**
   * What React draws right beside a card on its way out while the card still holds its room (the ask's
   * one line in place of its card, until the server has his answer) waits unseen until the card leaves
   * the flow: the rows below never take its room twice, and it shows as they glide.
   */
  function holdBeside(added: readonly HTMLElement[]): void {
    for (const n of added) {
      const g = [...ghosts].find((x) => (x.state === 'hold' || x.state === 'fade' || x.state === 'held') && besideOf(x.wrap ?? x.el, n));
      if (g) hide(g, n);
    }
  }
  function hide(g: Ghost, n: HTMLElement): void {
    g.hid.push({ el: n, display: n.style.display });
    n.style.display = 'none';
  }

  function decide(): void {
    for (const g of [...ghosts]) {
      if (g.state !== 'hold') continue;
      if (!(g.wrap ?? g.el).isConnected) { finish(g); continue; }
      if (!surface && drawnAgain(g.ids)) {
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
    const held = !surface && !g.acted && !g.swap && pointerBelow(g.el);
    g.plan = closePlan(1, mode, false);
    if (!g.plan) { finish(g); return; }
    log.debug('threads', 'a card leaves with the close motion', { threadId: g.ids[0], mode, held, acted: g.acted, swap: g.swap });
    if (g.focus && !g.typing) focusNear(g);
    if (g.swap) { place(g, 1); showAgain(g.hid); }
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
    // A close taken over from the root that went (handoff): its grey box and words fade on as they were.
    if (plan.grey && !g.card.querySelector(':scope > .thread-leaving-fill')) {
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
    g.boxFade = g.el.animate(frames.box, opts);
    g.fades.push(g.boxFade);
    // Timed from his action, not from the first frame the page gets to draw after it (a busy commit
    // can hold that frame back by 90 ms): a late frame shows the fade as far as it has come.
    for (const a of g.fades) a.startTime = g.at;
  }

  /**
   * Out of the flow, drawn where it stands: under the rows (z -1) or, over a card that took its place,
   * above it. A surface's copy is placed in the box its layers already use (its offset parent), the
   * box it leaves never positioned, at its own depth, last in that box.
   */
  function place(g: Ghost, z: number): void {
    const out = g.wrap ?? g.el;
    const r = out.getBoundingClientRect();
    stopSlide(out);
    let at = out.parentElement!;
    const op = surface ? out.offsetParent : null;
    if (op instanceof HTMLElement && op !== document.body) at = op;
    else { liftParent(at); g.lifted = at; }
    const pr = at.getBoundingClientRect();
    Object.assign(out.style, {
      position: 'absolute', top: `${r.top - pr.top - at.clientTop + at.scrollTop}px`, left: `${r.left - pr.left - at.clientLeft + at.scrollLeft}px`,
      width: `${r.width}px`, height: `${r.height}px`, margin: '0', boxSizing: 'border-box',
    });
    if (!surface) out.style.zIndex = String(z);
    // Last in its box: the rules that read the box's first child or a row's neighbour (the chat's room
    // under its top) read the rows as they will stand.
    else out.parentElement!.appendChild(out);
    leftFlow(g);
  }

  /** The page learns the copy no longer holds its room (a surface's own keeper of it lets the room go: SessionActionStrip). */
  function leftFlow(g: Ghost): void {
    if (g.left) return;
    g.left = true;
    (g.wrap ?? g.el).dispatchEvent(new Event(LEFT_FLOW_EVENT));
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
    for (const f of followers) stopSlide(f);
    const before = spotsOf(followers);
    const st0 = b?.scrollTop ?? 0;
    const was = room.px;
    const pad = out.getBoundingClientRect().height + gapOf(out.parentElement) + 64;
    // Room enough that nothing clamps the scroll as it leaves the flow; then only the room the scroll
    // stands in stays (nothing above moves), and his own scroll takes that back (trimRoom).
    if (b) { holdBox(b); g.box = b; room.set(root, was + pad); }
    place(g, -1);
    showAgain(g.hid);
    if (b) {
      room.set(root, Math.max(was, roomBelow(st0, b.scrollHeight - b.clientHeight - room.px)));
      if (Math.abs(b.scrollTop - st0) >= 0.5) { markProgrammaticScroll(); b.scrollTop = st0; }
    }
    // On the close's own timeline (from his action), so a busy frame that ran this late shows the glide
    // as far as it has come; a held card's starts now, when he left.
    const start = wasHeld || !g.plan ? null : g.at + g.plan.coverMs;
    if (mode === 'full') {
      followers.forEach((f, i) => {
        const a = glideFrom(f, before[i]!);
        if (!a) return;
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
    showAgain(g.hid);
    leftFlow(g);
    (g.wrap ?? g.el).remove();
    if (g.lifted) dropParent(g.lifted);
    if (g.box) releaseBox(g.box);
    ghosts.delete(g);
    if (surface && !ghosts.size) { stop(); opts.onIdle?.(); }
  }

  function cancel(g: Ghost): void {
    for (const a of g.slides) a.cancel();
    finish(g);
  }

  /** The focus it held goes to the nearest control of another card in view now and at rest, else a group's head. */
  function focusNear(g: Ghost): void {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const shift = g.swap ? 0 : g.el.getBoundingClientRect().height + gapOf(g.el.parentElement);
    focusNearest(root, g.el, liveCards(), boxNow()?.getBoundingClientRect() ?? null, shift);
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
  const listen = !surface;
  const keeper = focusKeeper(root, listen);
  if (listen) {
    root.addEventListener('pointermove', onPointer, { passive: true });
    root.addEventListener('pointerover', onPointer, { passive: true });
    root.addEventListener('pointerleave', onLeave, { passive: true });
  }
  box?.addEventListener('scroll', onScroll, { passive: true });
  const mo = new MutationObserver((records) => process(records, true));
  // A surface's box: its own children only (the chat's body holds the whole timeline).
  mo.observe(root, { childList: true, subtree: !surface });
  let stopped = false;

  function stop(keep = false): void {
    if (stopped) return;
    stopped = true;
    mo.disconnect();
    if (listen) {
      root.removeEventListener('pointermove', onPointer);
      root.removeEventListener('pointerover', onPointer);
      root.removeEventListener('pointerleave', onLeave);
    }
    keeper.stop();
    box?.removeEventListener('scroll', onScroll);
    for (const g of [...ghosts]) {
      if (!keep) { cancel(g); continue; }
      // It goes with the root: left where it stands, its grey box and words fading on (the run that
      // takes it over fades the root as a whole instead), its run's holds let go.
      g.state = 'done';
      for (const a of [g.timer, g.boxFade, ...g.slides]) a?.cancel();
      if (g.lifted) dropParent(g.lifted);
      if (g.box) releaseBox(g.box);
      ghosts.delete(g);
    }
    room.set(root, 0);
  }

  return {
    root,
    flush: () => process(mo.takeRecords(), false),
    stop: () => stop(),
    handoff: () => {
      const going = [...ghosts].filter((g) => g.state !== 'done' && root.contains(g.el));
      const live = liveCards();
      let h: Handoff | null = null;
      if (going.length === 1 && !live.length) {
        const g = going[0]!;
        h = { card: g.card, ids: g.ids, at: g.at, focus: g.focus ?? keeper.lost(), copy: g.wrap ?? g.el };
      } else if (!going.length && live.length === 1) {
        h = { card: live[0]!, ids: [live[0]!.dataset.threadId!], at: null, focus: keeper.lost(), copy: null };
      }
      stop(true);
      return h;
    },
    take: (r, h, maxHeight) => {
      if (!stopped && reinsert(r, root)) {
        // Taller than a surface (a column, a page): no close, gone before it is drawn.
        if (r.node.getBoundingClientRect().height <= maxHeight) {
          const g = track(r.node, h.card, h.focus, false, h);
          // Drawn in the same commit between it and what followed it (the row in its new section): it waits too.
          if (r.next?.parentNode === r.node.parentNode) for (let n = r.node.nextElementSibling; n && n !== r.next; n = n.nextElementSibling) if (n instanceof HTMLElement) hide(g, n);
        } else r.node.remove();
      }
      if (!ghosts.size) { stop(); opts.onIdle?.(); return; }
      decide();
    },
  };
}
