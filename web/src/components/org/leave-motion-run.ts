/**
 * One card's close, step by step, for the run of its surface (leave-motion.ts): the fade (a solid
 * striped grey box over it, ack-box.ts, the copy fading as a whole), its placing out of the flow, the closing-up of
 * what follows it (leave-glide.ts), and what it says when it ends (leave-motion-report.ts).
 */
import { FADE_MS, FLIP_AHEAD_MS, GREY_MS, SETTLE_MAX_MS, closeFrames, glideMs, type ClosePlan } from './close-motion';
import { glideOf, inOrder, playGlide, spotsOf } from './leave-glide';
import { shownGlides } from './leave-own-rows';
import { motionMode } from '@/utils/motion';
import { roomBelow } from '@/hooks/scroll-anchor';
import type { edgeRoom } from '@/hooks/useScrollAnchor';
import { PLACED_ATTR, forgetDrift, takeFraction, unstayBox, writeScroll } from './leave-scroll';
import { reportLeave, type FrameCount, type LeaveKind, type PlayedPhases } from './leave-motion-report';
import { onCopyClock, waitedMs } from './leave-motion-settle';
import { ACK_BOX_CLASS, ackBox, ackLabel, ackedTitleOf } from './ack-box';
import { COPY_ROWS, COVERS_ATTR, LEAVING_ATTR, LEFT_FLOW_EVENT, LINE_LOOKS, dropParent, entryLeftByHimAt, leftByHimAt, followersOf, gapOf, hideAround, holdBox, holdStill, letGo, liftParent, nearView, readsBelow, reinsert, releaseBox, showAgain, slides, stopSlide, type Removed } from './leave-motion-parts';

export interface Ghost {
  el: HTMLElement;
  /** The card in it: the node itself, or the one card of a list removed whole. */
  card: HTMLElement;
  ids: string[];
  /** He took it away himself (or the focus was in it). */
  acted: boolean;
  /** His own leave of it, told by his action (noteOwnLeave, or his Acknowledge of its answers): not only the focus. */
  own: boolean;
  /** The element that held the focus as it went, and whether he was typing there. */
  focus: Element | null;
  typing: boolean;
  /** Another card took its place in the same batch: it fades over that one. */
  swap: boolean;
  /** What React removed around it a commit later (its group, now empty), put back with it: it leaves the flow in its place. */
  wrap: HTMLElement | null;
  /** One answer of a card leaving it (the card stays): its thread and the id its Acknowledge sent; null for a card. */
  entry: { threadId: string; ackId: string } | null;
  /** When React took it out (performance.now()): its fade runs from there, however late the next frame is drawn. */
  at: number;
  /** 'new': put back, not decided yet; 'fade': grey, holding, fading (until it closes up); 'held': kept for his pointer; 'out': out of the flow. */
  state: 'new' | 'fade' | 'held' | 'out' | 'done';
  deferred: boolean;
  plan: ClosePlan | null;
  fades: Animation[];
  /** The fade of the copy as a whole (one of `fades`). */
  boxFade: Animation | null;
  slides: Animation[];
  timer: Animation | null;
  lifted: HTMLElement | null;
  /** It leaves the flow at the end of its still hold (armFlip). */
  early: boolean;
  /** What keeps the part of a pixel of its height in the flow once it left it (place), so the cards below move by whole pixels. */
  keeper: HTMLElement | null;
  box: HTMLElement | null;
  /** The box whose leave's release waits from its begin until it is done (stayBox). */
  stay: HTMLElement | null;
  /** The scroll took its gap (closeUp): its part of a pixel goes back by the scroll at its end (takeFraction). */
  kept: boolean;
  /** It told the page it left the flow (LEFT_FLOW_EVENT): once. */
  left: boolean;
  /** What React drew beside it, or his leave drew or took away, while it held its room: unseen, or kept as it stood (`display` null), until it leaves the flow (holdBeside, leave-own-rows.ts). */
  hid: Array<{ el: HTMLElement; display: string | null }>;
  /** How long its fade waited past the hold for the page's work to land (leave-motion-settle.ts), and since when it waits now. */
  extra: number;
  pausedAt: number | null;
  /** What stops the listeners and clocks of that wait. */
  stops: Array<() => void>;
  /** When it left the flow and the cards below started to move (null: not yet). */
  coverAt: number | null;
  /** Its motion as it plays (leave-motion-report.ts): what kind of leave, the frames counted from `countAt`, cut short. */
  kind: LeaveKind | null;
  count: ((p: PlayedPhases) => FrameCount) | null;
  /** When its frames are counted from: his action, or a held card's closing up. */
  countAt: number;
  cut: boolean;
  /** Why it played nothing, when it ends without its motion. */
  why: string | null;
  /**
   * The rows one Acknowledge reads, gone in one commit (his answer's box and the earlier update read
   * with it: thread-card-boxes-model.ts openShown), are one close (pairUp): `lead`, the last of them in
   * the page, keeps the clocks; `with`, the others, hold and fade on the same clock, leave the flow in
   * its commit and go in the same frame. `settled`: its own fades and glides ended.
   */
  lead: Ghost | null;
  with: Ghost[];
  settled: boolean;
}

/** Links the answers of one card that one Acknowledge took away in one commit (Ghost.lead). */
export function pairUp(gs: readonly Ghost[]): void {
  const by = new Map<string, Ghost[]>();
  for (const g of gs) if (g.entry) by.set(`${g.entry.threadId}\n${g.entry.ackId}`, [...(by.get(`${g.entry.threadId}\n${g.entry.ackId}`) ?? []), g]);
  for (const group of by.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const lead = group[group.length - 1]!;
    for (const g of group) if (g !== lead) { g.lead = lead; lead.with.push(g); }
  }
}

/** A row of a close settled: once every row of it has (itself, or its lead and the rows that go with it), they end in one frame. */
export function endTogether(g: Ghost, end: (g: Ghost) => void): void {
  g.settled = true;
  const all = g.lead ? [g.lead, ...g.lead.with] : [g, ...g.with];
  if (all.every((x) => x.settled || x.state === 'done')) for (const x of all) end(x);
}

type Room = ReturnType<typeof edgeRoom>;

export function fade(g: Ghost, plan: ClosePlan): void {
  const frames = closeFrames(plan);
  // Both ways: a frame whose clock reads before his action's stamp (the engine began it before the
  // commit's task ended) draws the first keyframe, never the grey layer's own full grey (2026-12-05, a
  // live recording in dark: the grey box drawn whole in its first frame, then 83 %, then whole again).
  const opts: KeyframeAnimationOptions = { duration: plan.fadeMs, easing: 'linear', fill: 'both' };
  // A close taken over from the root that went (handoff): its grey box fades on as it was.
  if (plan.grey && !g.card.querySelector(`:scope > .${ACK_BOX_CLASS}`)) {
    // The solid striped box over the whole card, its label saying what he did (ack-box.ts,
    // thread-close-motion.css): nothing of the card shows through it.
    const card = g.card;
    if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
    card.style.isolation = 'isolate';
    const title = g.entry ? null : ackedTitleOf(g.ids);
    const his = g.entry ? entryLeftByHimAt(g.entry.threadId, g.entry.ackId) !== null : title !== null;
    const layer = ackBox(card.ownerDocument, ackLabel(his, !!g.entry, title));
    card.appendChild(layer);
    g.fades.push(layer.animate(frames.grey, opts));
  }
  g.boxFade = g.el.animate(frames.box, opts);
  g.fades.push(g.boxFade);
  // Timed from his action, not from the first frame the page gets to draw after it (a busy commit
  // can hold that frame back by 90 ms): a late frame shows the fade as far as it has come.
  for (const a of g.fades) a.startTime = g.at;
}

/**
 * The copy leaves the flow at the end of the still hold, FLIP_AHEAD_MS before its fade, and the cards
 * below are held where they stand until the glide's own time (closeUp's delay): the layout of the
 * list without it, 65 to 100 ms in a list of 44 long cards at 4x CPU, lands while nothing moves
 * (2026-12-05, density spec). So that they are drawn exactly as they were, they move by whole pixels
 * as it leaves the flow (place: its keeper) and are held by a translate in their own style, painted
 * as before (holdStill); nothing of the page changes at his click or in the hold (the copy keeps its
 * exact height, no row gets a layer). `flip(left)`: it leaves the flow, its glide due `left` ms on.
 * Not while a row waits unseen beside it or a row of his leave waits (leave-own-rows.ts): that one
 * shows (or goes) as it leaves the flow, so it leaves at its fade's end as before.
 */
export function armFlip(g: Ghost, flip: (left: number) => void): void {
  if (!g.plan) return;
  g.early = true;
  keepBefore(g);
  const clock = g.el.animate([], { duration: Math.max(0, g.plan.fadeAtMs - FLIP_AHEAD_MS) });
  clock.startTime = g.at;
  // On the close's clock: a wait for the page's work holds it too (leave-motion-settle.ts).
  g.fades.push(clock);
  g.stops.push(() => clock.cancel());
  clock.finished.then(() => {
    if (g.state !== 'fade' || !g.plan || g.hid.length || !(g.wrap ?? g.el).isConnected) return;
    const left = Math.max(0, g.plan.coverMs - Number(g.timer?.currentTime ?? g.plan.coverMs));
    g.timer?.cancel();
    flip(left);
  }, () => {});
}

/**
 * React removed what holds a card on its way out a commit after the card (its group, empty now: its
 * head and list; the list of a view with no card left): that goes back too, out of every query,
 * fades with the card and leaves the flow with it, so the card is never cut off in the middle.
 */
export function adopt(r: Removed, inside: readonly Ghost[], root: HTMLElement): boolean {
  if (!reinsert(r, root)) return false;
  hideAround(r.node);
  for (const g of inside) {
    g.wrap = r.node;
    for (const child of Array.from(r.node.children)) if (!child.contains(g.el)) onCopyClock(g, child);
    // What leaves the flow is the group now: its keeper goes before it.
    keepBefore(g);
  }
  return true;
}

/** What its leaving kept in the page goes: its keeper of a part of a pixel (taken back by the scroll when it kept it), its holds of the box. */
export function dropHolds(g: Ghost): void {
  const part = g.keeper?.getBoundingClientRect().height ?? 0;
  g.keeper?.remove();
  g.keeper = null;
  if (g.kept && g.box && part > 0) takeFraction(g.box, part);
  if (g.box) releaseBox(g.box);
  g.box = null;
  if (g.stay) unstayBox(g.stay);
  g.stay = null;
}

/**
 * An answer whose card leaves while it holds (his Acknowledge all, the card's last answer): its own
 * grey box gives way to the card's in the card's grey time (GREY_MS), so one grey box is drawn, the
 * card's, never fading on its own older clock (2026-12-05 review: two greys, one gone before the other).
 */
export function giveWayToCard(g: Ghost): void {
  for (const a of g.fades.splice(0)) {
    const el = (a.effect as KeyframeEffect | null)?.target;
    const from = el instanceof HTMLElement ? Number(getComputedStyle(el).opacity) : NaN;
    a.cancel();
    if (!(el instanceof HTMLElement) || Number.isNaN(from)) continue;
    const layer = el.classList.contains(ACK_BOX_CLASS);
    const to = layer ? 0 : 1;
    if (Math.abs(from - to) < 0.01) { if (layer) el.remove(); continue; }
    const w = el.animate([{ opacity: from }, { opacity: to }], { duration: GREY_MS, easing: 'linear', fill: 'forwards' });
    if (layer) w.finished.then(() => el.remove(), () => {});
  }
  g.boxFade = null;
}

/**
 * Out of the flow, drawn where it stands: under the rows (z -1) or, over a card that took its place,
 * above it. A surface's copy is placed in the box its layers already use (its offset parent), the
 * box it leaves never positioned, at its own depth, last in that box.
 */
export function place(g: Ghost, z: number, surface: boolean): void {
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
  // Drawn in the box it scrolls with: the close motion's scroll writes keep it where it is (leave-scroll.ts).
  if (!surface) { out.style.zIndex = String(z); out.setAttribute(PLACED_ATTR, ''); }
  // Last in its box: the rules that read the box's first child or a row's neighbour (the chat's room
  // under its top) read the rows as they will stand.
  else out.parentElement!.appendChild(out);
  if (g.early && !surface) keepFraction(g, r.height);
  leftFlow(g);
}

/**
 * Out of the flow early (armFlip), its height's part of a pixel stays in it: the cards below move by
 * a whole number of pixels, so the transform that holds them where they stood draws them exactly as
 * they were (a part of a pixel draws their words anew). Its keeper is put in the list at the hold's
 * start, no height yet (keepBefore): put in as it leaves the flow, the list's change of children cost
 * that frame 250 ms (2026-12-05, density spec), its height alone nothing. It goes with the copy, the
 * cards then taking that part of a pixel as they come to rest.
 */
function keepFraction(g: Ghost, h: number): void {
  const part = h - Math.floor(h);
  if (part < 0.01) return;
  keepBefore(g, true);
  g.keeper!.style.height = `${part}px`;
}
/**
 * Its keeper, right before what leaves the flow (the group React removed a commit later, once it is
 * that: adopt): no height, and in a list spaced by its gap no gap of its own (the gap after it stands
 * for the card's), so nothing moves. Only for a card of a height with a part of a pixel, unless `now`.
 */
export function keepBefore(g: Ghost, now = false): void {
  if (!g.early || g.state === 'done' || (!now && g.state === 'out')) return;
  const out = g.wrap ?? g.el;
  const at = out.parentElement;
  if (!at || (!now && out.getBoundingClientRect().height % 1 < 0.01)) return;
  if (g.keeper?.parentElement === at && g.keeper.nextSibling === out) return;
  // An item of the list it stands in (a ul of cards), never a box of another kind there.
  const k = g.keeper ?? document.createElement(/^[UO]L$/.test(at.tagName) ? 'li' : 'div');
  k.setAttribute(LEAVING_ATTR, '');
  k.setAttribute('aria-hidden', 'true');
  k.dataset.testid = 'thread-leaving-keeper';
  Object.assign(k.style, { height: '0px', flex: 'none', padding: '0', border: '0', pointerEvents: 'none' });
  k.style.setProperty('margin', `${-gapOf(at)}px 0 0 0`, 'important');
  at.insertBefore(k, out);
  g.keeper = k;
}

/** What React drew beside it waits unseen until it leaves the flow (showAgain). */
export function hide(g: Ghost, n: HTMLElement): void {
  g.hid.push({ el: n, display: n.style.display });
  n.style.display = 'none';
}

/**
 * Its thread drawn again only as lines his own leave drew (`drawn`: its move's line, its folded line
 * by the card's word): the copy wins, the lines waiting unseen until it leaves the flow (2026-12-05:
 * a Working card whose answer he acknowledged turned into its move's line, and no grey hold played).
 * A card drawn again (a refusal, news) still takes the copy away.
 */
export function keepsOwnLines(g: Ghost, drawn: readonly HTMLElement[]): boolean {
  if (!drawn.length || !drawn.every((el) => el.matches(LINE_LOOKS))) return false;
  for (const el of drawn) if (!g.hid.some((h) => h.el === el)) hide(g, el);
  return true;
}

/** The page learns the copy no longer holds its room (a surface's own keeper of it lets the room go: SessionActionStrip). */
export function leftFlow(g: Ghost): void {
  if (g.left) return;
  g.left = true;
  (g.wrap ?? g.el).dispatchEvent(new Event(LEFT_FLOW_EVENT));
}

/**
 * How long the rows above stay where they are drawn for the copies in their hold among them (until the
 * last one's cover, when its own close takes them on), 0 with none; null when they cannot wait: a copy
 * placed among them (it would glide with them), one past its cover (held for his pointer), no motion.
 */
function holdAbove(above: readonly HTMLElement[], coverMs: number): number | null {
  const copies = above.flatMap((el) => [...(el.matches(COPY_ROWS) ? [el] : []), ...Array.from(el.querySelectorAll<HTMLElement>(COPY_ROWS))]);
  if (!copies.length) return 0;
  if (motionMode() !== 'full') return null;
  let ms = 0;
  for (const c of copies) {
    const clock = c.getAnimations().find((a) => a.effect instanceof KeyframeEffect && a.effect.getKeyframes().length > 0)?.currentTime;
    if (c.hasAttribute(PLACED_ATTR) || typeof clock !== 'number' || clock >= coverMs) return null;
    ms = Math.max(ms, coverMs - clock);
  }
  return ms;
}
/**
 * The faded card leaves the flow and what follows it glides up over its place: only what is in view
 * or near enough below to be seen gliding (nearView); the rest takes its place as it is. `b`: the box the list
 * scrolls in, held still meanwhile, with room enough at its bottom that its scroll never moves.
 * When he reads below it (readsBelow), the scroll takes the gap instead, so what he reads keeps its
 * place, and what stands above it comes down into its place, gliding the same way; where the scroll
 * cannot take all of it (near the list's top), or a copy of another close stands among the rows above
 * (it would come down with them), the rows below glide up as before. Every copy placed in the box
 * keeps where it is drawn as the scroll moves (leave-scroll.ts writeScroll).
 */
export function closeUp(g: Ghost, root: HTMLElement, room: Room, b: HTMLElement | null, surface: boolean, delayMs = 0): void {
  const out = g.wrap ?? g.el;
  // The rows that go with it (pairUp) stand right above it: together they are the room that closes up.
  const goes = g.with.filter((c) => c.state !== 'done' && c.el.isConnected);
  const height = out.getBoundingClientRect().height + goes.reduce((n, c) => n + c.el.getBoundingClientRect().height + gapOf(c.el.parentElement), 0);
  const gap = height + gapOf(out.parentElement);
  const followers = followersOf(out, b ?? document.body, nearView(height));
  const reads = !surface && !!b && followers.length > 0 && readsBelow(out, root, b);
  // What is seen coming down: what ends in the box's view once it moved by the gap.
  // (The rows that go with it are no part of it: they leave the flow with it.)
  const above = reads ? followersOf(out, b!, { top: b!.getBoundingClientRect().top - gap, bottom: window.innerHeight }, true).filter((x) => !goes.some((c) => c.el === x)) : [];
  // A copy of another close in its hold among them: they stay where they are drawn until its cover (its
  // own close takes them on from there); where they cannot, the rows below glide up instead.
  const waitAbove = reads ? holdAbove(above, g.plan?.coverMs ?? 0) : null;
  const keep = waitAbove !== null;
  const movers = keep ? [...above, ...followers] : followers;
  // Where each is drawn now, a glide still playing included: the next glide starts there, never a jump.
  const before = spotsOf(movers);
  for (const f of movers) stopSlide(f);
  if (keep) inOrder(before, above, b!.getBoundingClientRect().top);
  const restTop = followers[0]?.getBoundingClientRect().top ?? 0;
  const st0 = b?.scrollTop ?? 0;
  const was = room.px;
  const pad = gap + 64;
  // Room enough that nothing clamps the scroll as it leaves the flow; then only the room the scroll
  // stands in stays (nothing above moves), and his own scroll takes that back (trimRoom).
  if (b) { holdBox(b); g.box = b; room.set(root, was + pad); }
  place(g, -1, surface);
  // Then they leave the flow, each drawn where it stood (it is out of the flow already: they never move).
  for (const c of goes) { place(c, -1, surface); c.state = 'out'; c.coverAt = g.coverAt; }
  const shown = showAgain(g.hid);
  if (b) {
    // How far the rows below moved as it left the flow: the scroll takes that when he reads below.
    const shift = keep ? restTop - followers[0]!.getBoundingClientRect().top : 0;
    const to = shift >= 0.5 && st0 - shift >= 0 ? st0 - shift : st0;
    g.kept = to !== st0;
    if (!g.kept) forgetDrift(b);
    room.set(root, Math.max(was, roomBelow(to, b.scrollHeight - b.clientHeight - room.px)));
    // Every copy placed in the box stays where it is drawn, this one under what comes down over it.
    writeScroll(b, to, st0);
  }
  if (motionMode() !== 'full') return;
  // From now, never from when it was due: a close that runs late (a busy page) starts its glide where
  // the cards stand, a moment later, and never jumps a part of the way at once. The grey box is all
  // but gone by then, so the wait shows nothing.
  const on = (f: HTMLElement, a: Animation): void => {
    slides.set(f, a);
    g.slides.push(a);
    a.finished.then(() => { if (slides.get(f) === a) slides.delete(f); }, () => {});
  };
  const moves = movers.map((f, i) => ({ el: f, glide: glideOf(f, before[i]!), wait: keep && i < above.length ? Math.max(delayMs, waitAbove!) : delayMs }));
  // What showed now glides with the rows beside it, or waits unseen until every glide ended (leave-own-rows.ts).
  const rows = shownGlides(shown, moves);
  const all = [...moves, ...rows.glides.map((m) => ({ ...m, wait: delayMs }))];
  const end = Math.max(delayMs, ...all.map((m) => m.wait + (m.glide?.ms ?? 0)));
  for (const el of rows.waits) g.slides.push(el.animate([{ opacity: 0 }, { opacity: 0 }], { duration: end }));
  for (const { el: f, glide, wait: ms } of all) {
    if (!glide) continue;
    if (ms <= 0) { on(f, playGlide(f, glide)); continue; }
    // Held where it stood until its glide's time (holdStill), then it glides from there.
    const wait = f.animate([], { duration: ms });
    holdStill(f, glide.frames[0]!, wait);
    on(f, wait);
    wait.finished.then(() => {
      letGo(f, wait);
      if (g.state !== 'done' && !slides.has(f)) on(f, playGlide(f, glide));
    }, () => letGo(f, wait));
    // Its end lets go at once, whatever the wait's `finished` does (one paused for good never settles).
    g.stops.push(() => letGo(f, wait));
  }
}

/**
 * Done once its fade and every glide it started ended (or were cut short by a later close). Read
 * again after each, a frame on (a timer in a hidden tab): WebKit gives a paused animation a new
 * `finished` (a wait for the page's work). Never past the longest it can play (each animation's own
 * length, a wait for the page's work and a second more): a clock of its own, apart from every
 * animation (one paused for good never settles), then cuts it short through `cut`, which stops what
 * it still plays and lets go of what it holds (2026-12-05 reviews: a re-read in the same task
 * without end; a bound read only once every animation had settled).
 */
export function settle(g: Ghost, done: (g: Ghost) => void, cut: (g: Ghost) => void, since = performance.now()): void {
  const all = () => [...g.fades, ...g.slides];
  // The longest it can play: its fades and clocks, a glide as long as its card's height, a wait for the page's work, a second more.
  const by = since + Math.max(FADE_MS, ...all().map(lengthOf)) + glideMs((g.wrap ?? g.el).getBoundingClientRect().height) + SETTLE_MAX_MS + 1_000;
  const bound = setTimeout(() => { if (g.state !== 'done') cut(g); }, Math.max(0, by - performance.now()));
  // Its end (done, cut, stopped) clears the clock: nothing of it stays scheduled.
  g.stops.push(() => clearTimeout(bound));
  const check = (): void => {
    void Promise.allSettled(all().map((a) => a.finished)).then(() => {
      if (g.state === 'done') return;
      if (!all().some((a) => a.playState === 'running' || a.playState === 'paused')) { done(g); return; }
      if (document.hidden) setTimeout(check, 50); else requestAnimationFrame(check);
    });
  };
  check();
}
/**
 * Its hold never outlasts its plan (the close-up's time, a wait for the page's work and a second
 * more): a clock that never runs out (one paused for good) cuts it short through `cut`, so neither
 * its grey box nor a row of his waiting unseen beside it (leave-own-rows.ts) is left standing.
 */
export function boundHold(g: Ghost, cut: (g: Ghost) => void): void {
  if (!g.plan) return;
  const by = g.at + g.plan.coverMs + SETTLE_MAX_MS + 1_000;
  const bound = setTimeout(() => { if (g.state === 'fade' || g.state === 'new') cut(g); }, Math.max(0, by - performance.now()));
  g.stops.push(() => clearTimeout(bound));
}
const lengthOf = (a: Animation): number => {
  const t = (a.effect as AnimationEffect | null)?.getTiming?.();
  return Number(t?.delay ?? 0) + (typeof t?.duration === 'number' ? t.duration : 0);
};

/** What the motion did, said once (leave-motion-report.ts), by the phases as they played; its frame count stops. */
export function reportClose(g: Ghost, surface: boolean): void {
  const count = g.count;
  g.count = null;
  if (!count || !g.plan) { reportLeave(g.ids, { played: false, why: g.why ?? 'ended before it began' }, !!g.entry); return; }
  const waited = waitedMs(g);
  const frames = count({ greyEnd: g.at + GREY_MS, fadeAt: g.at + g.plan.fadeAtMs + waited, coverAt: g.coverAt });
  reportLeave(g.ids, {
    played: true, kind: g.kind!, ...(g.entry ? { part: 'entry' as const } : {}), ms: Math.round(performance.now() - g.countAt), ...frames,
    holdMs: Math.round(g.plan.holdMs + waited), mode: motionMode(), surface, ended: g.cut ? 'cut short' : 'done',
  }, !!g.entry);
}

/** Its frames are counted no longer, nothing said (the run that takes it over counts its own). */
export function stopCount(g: Ghost): void {
  g.count?.({ greyEnd: 0, fadeAt: 0, coverAt: null });
  g.count = null;
}

/**
 * It goes with the root (leave-motion.ts handoff): left where it stands, its grey box and words fading
 * on (the run that takes it over fades the root as a whole instead), its run's holds let go. What it
 * held unseen or kept as it stood goes with the root as it stands: shown there, the root's copy would
 * grow under the rows below (surfaces spec, a task row's card: 23 px).
 */
export function goWithRoot(g: Ghost): void {
  g.state = 'done';
  for (const a of [g.timer, g.boxFade, ...g.slides]) a?.cancel();
  for (const s of g.stops.splice(0)) s();
  stopCount(g);
  dropHolds(g);
  (g.wrap ?? g.el).removeAttribute(COVERS_ATTR);
  if (g.lifted) dropParent(g.lifted);
}

/**
 * His answer's copy still holding (before it leaves the flow): when he acted, else null. Its card
 * leaving meanwhile (the server's answer took it, a fact the card did not show: thread-left.ts
 * answersTakeCard reads the ones it shows at his click) is one close, timed from that click
 * (takeClock): one grey hold of about 3 s from his click, one report row, the card's.
 */
export const heldFrom = (g: Ghost): number | null => (g.entry && g.own && (g.state === 'new' || g.state === 'fade') ? g.at : null);
/**
 * The card's close, put back as its answer of his held (`at`: heldFrom), runs from that click and is
 * his; a close of the card he made himself since (its own Acknowledge) runs from that newer click.
 */
export function takeClock(g: Ghost, at: number | undefined): void {
  if (at === undefined || leftByHimAt(g.ids) !== null) return;
  g.at = Math.min(g.at, at);
  g.own = g.acted = true;
}
