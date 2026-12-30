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
 *    that failed and brought it back), or its thread drawn in another look (a parent card's row, a
 *    parent card of its own: drawnAs) is no close: the copy goes at once, as before;
 *  - a card the node took from where he reads it stays in place, greyed, saying where it went, then
 *    leaves as a close does (leave-motion-stay.ts); one his greyed list let go fades wherever else its
 *    thread is drawn now (ack-stay-release.ts);
 *  - a close: the card fades where it stands, keeping its room (a redraw his action brings waits for
 *    it: leave-motion-settle.ts). Once faint, it leaves the flow, drawn where it stands under the cards
 *    that close up over it; they are drawn where they were and glide to their
 *    places (transform only). The scroll keeper stands down meanwhile (SCROLL_HELD_ATTR), and when
 *    the list gets shorter than the scroll needs, that room stays at the list's bottom until his own
 *    scroll takes it back: the cards above and the scroll never move. Unless he reads below it (the
 *    row under his pointer or his focus, or no row while its top is above the view: readsBelow): then
 *    the scroll takes the gap where it can, what he reads keeps its place, and the cards above come
 *    down into its place the same way (leave-motion-run.ts closeUp);
 *  - a card another card takes the place of in the same batch (the one card above a chat stepping on
 *    to the next thread) holds and fades over the new one, which nothing moves and which takes no
 *    click while the copy covers it;
 *  - one answer of a card he acknowledged alone (ENTRY_ROWS, the card stays) plays the same close
 *    inside its card: the rest of the card, and the cards below, close up once it is faint. When its
 *    card leaves meanwhile, the card's close plays alone, the answer going with it as it stands;
 *  - a card closed above the one under his pointer, not by him (the agent's close, a read): it
 *    holds and fades in place and keeps its room until the pointer leaves the list, he scrolls, the
 *    focus leaves the list or the page is hidden, so the card he reads stays where it is; past
 *    HELD_MS from the close it goes too unless his pointer still rests on that card (a pointer gone
 *    with no leave: a touch, a window that lost it). Both clocks hold it: it closes up at the later of
 *    its plan's close-up and that let-go, never before it is faint;
 *  - a focus that was in it goes, at the start, to the nearest button of another card that is in
 *    view both now and once the cards are at rest (never when he was typing: his next key would
 *    press it; the list's own keeper of the focus then runs as before);
 *  - what React draws beside it meanwhile (the ask's line in its place, the next thread above a chat
 *    a frame after his action) waits unseen until it leaves the flow, and so does what his own leave
 *    draws or takes away below it (leave-own-rows.ts);
 *  - a root that goes whole with its card (the chat's top, a task row) hands the close to a run on
 *    the box that stays (leave-handover.ts: `surface`), which plays it the same way.
 *
 * Not a close: a card removed with others (several at once: a filter, another node shown), a list
 * holding more than one card removed whole (a fold), or a removal right after a click outside every
 * card (his own change of the view: a fold, a filter, the top's arrows). Motion off (automation)
 * or a hidden page: nothing plays here. And a change of the view is never put back around a copy
 * (viewChange: what React removed still holds a live card, or follows that click): a copy inside it,
 * fading or staying, goes with it at once, so a group he folds, a view he leaves or a filter takes its
 * room with it. Only what React removes around a copy and nothing else (its group, empty once its
 * last card left) is put back with it. Another node shown in the root ends the run itself, and every
 * copy it kept goes with it (useLeaveMotion's key).
 */
import { closePlan } from './close-motion';
import { backInPlace, stayInPlace, wentFor, type Went } from './leave-motion-stay';
import type { Handoff, LeaveMotion, LeaveOptions } from './leave-motion-types';
import { bottomUp, goesStill, isRelease, ownEntry, ownLineAfter, releasedAt, releasedBoxAt } from './ack-stay-release';
import { motionMode } from '@/utils/motion';
import { putBackEvent, roomBelow } from '@/hooks/scroll-anchor';
import { CARD_ROWS, COVERS_ATTR, COVER_LIST_ATTR, LEAVING_ATTR, MAX_AT_ONCE, answersLeftByHimAt, besideOf, cardsIn, drawnAs, dropParent, entryDrawnAs, entryLeftByHimAt, focusKeeper, focusNearest, gapOf,
  HELD_AGAIN_MS, HELD_MS, followersOf, leftByHimAt, markLeaving, nearView, pointerBelow, recordsOf, whenVisibilityChanges, reinsert, showAgain, hisViewChange, viewChange, watchInput, type Removed } from './leave-motion-parts';
import { forgetDrift, healStay, holdShrunkLines, lineFrom, stayBox } from './leave-scroll';
import { holdCarrier, letCarrierGo } from './leave-carry';
import { keepPlaceAgainstGrowth } from './leave-grow';
import { adopt, armFlip, boundHold, closeUp, dropHolds, fade, giveWayToCard, goWithRoot, heldFrom, hide, keepsOwnLines, leftFlow, place, newGhost, reportClose, settle as settleOf, stopCount, takeClock, wrapFades, type Ghost } from './leave-motion-run';
import { countFrames, reportSkipped } from './leave-motion-report';
import { drawnByHisLeave, keepTaken, takeUnseen, waitForGlides } from './leave-own-rows';
import { guardFade, waitedMs, waitsWith } from './leave-motion-settle';
import { edgeRoom } from '@/hooks/useScrollAnchor';
import { isProgrammaticScroll } from '@/utils/programmatic-scroll';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { isTypingField } from '@/utils/focus-unless-typing';
import '@/styles/thread-close-motion.css';

/** A card gone this soon after his action went in its frame (threads_leave_at_once): its motion starts at the action. */
const ACTION_FRAME_MS = 200;

/** `list` carries COVER_LIST_ATTR from here on. Written only where it is missing: a list drawn with it is not touched. */
function markCoverList(list: Element | null): void {
  if (list && !list.hasAttribute(COVER_LIST_ATTR)) list.setAttribute(COVER_LIST_ATTR, '');
}

export { CARD_ROWS, LEAVING_ATTR, LEFT_FLOW_EVENT, noteOwnLeave, type Removed } from './leave-motion-parts';

// ---------- one root ----------

export type { Handoff, LeaveMotion, LeaveOptions, LeaveOrder } from './leave-motion-types';

export function attachLeaveMotion(root: HTMLElement, opts: LeaveOptions = {}): LeaveMotion {
  watchInput();
  const surface = !!opts.surface;
  const early = !surface && (opts.order ?? 'early') === 'early';
  const ghosts = new Set<Ghost>();
  const lets = new WeakSet<Ghost>(); // greyed cards their list's timer let go (ack-stay-release.ts): one close of them all
  const room = edgeRoom('paddingBottom');
  // Read at its first close, never at the mount (a task list mounts one run per row with an ask).
  let box: HTMLElement | null = null;
  // While its closes hold the box, a card above the one he reads that grows is taken by the scroll (leave-grow.ts).
  let growth: { box: HTMLElement; stop: () => void } | null = null;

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

  const live = (sel: string): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>(sel)).filter((el) => !el.closest(`[${LEAVING_ATTR}]`));
  /** Where it is drawn in this list still: a card's thread as a card or one of its lines (drawnAs), an answer in its card (a write refused). */
  const drawnOf = (g: Ghost): HTMLElement[] => g.entry
    ? live(entryDrawnAs(CSS.escape(g.entry.threadId), CSS.escape(g.entry.ackId)))
    : g.ids.flatMap((id) => live(drawnAs(CSS.escape(id))));
  const drawnAgain = (g: Ghost): boolean => drawnOf(g).length > 0;
  /** Drawn again only as lines his own leave drew: they wait unseen, the copy plays (leave-motion-run.ts keepsOwnLines). */
  const ownLines = (g: Ghost): boolean => keepsOwnLines(g, g.own && !g.entry ? drawnOf(g) : []);

  function putBack(r: Removed, card: HTMLElement, arrivals: ReadonlySet<Node>, entry: Ghost['entry'] = null): Ghost | null {
    const { node } = r;
    // Only a focus gone with it (to nothing): one still on the page stays where it is.
    const active = document.activeElement;
    const was = !active || active === document.body ? keeper.lost() : null;
    const focus = was && node.contains(was) ? was : null;
    if (!reinsert(r, root)) return null;
    return track(node, card, focus, !!node.nextSibling && arrivals.has(node.nextSibling), undefined, entry);
  }

  /**
   * Put back in its place, a row can still have moved the box: WebKit pulls it up as a row goes out
   * and in again (2026-12-02, macOS: 21px at a card answered near the end of the list). Its scroll
   * keeper puts that back before the frame is drawn (useScrollAnchor, putBackEvent).
   */
  function putBackTold(gs: readonly Ghost[]): void {
    const b = gs.length ? boxNow() : null;
    if (!b) return;
    // Not taken: no keeper holds the box. A copy that shrank to its line keeps it in view here (holdShrunkLines).
    holdShrunkLines(gs, !b.dispatchEvent(putBackEvent(gs.some((g) => !!g.entry || leftByHimAt(g.ids) !== null))));
  }

  /** A node put back on its way out: hidden from every query, its close timed from his action when it was his. */
  function track(node: HTMLElement, card: HTMLElement, focus: Element | null, takesPlace: boolean, from?: Handoff, entry: Ghost['entry'] = null): Ghost {
    const marked = markLeaving(node, entry ? 'thread-entry-leaving' : undefined);
    const ids = entry ? [entry.threadId] : from?.ids.length ? from.ids : marked;
    const now = performance.now();
    const freed = entry ? releasedBoxAt(entry.threadId, entry.ackId) : releasedAt(ids);
    // Let go and drawn again right after as its own line (its x fold): no swap, the line waits unseen (ownLineAfter).
    const line = takesPlace && freed !== null && !entry ? ownLineAfter(node, ids) : null;
    const swap = takesPlace && !line;
    const his = entry ? entryLeftByHimAt(entry.threadId, entry.ackId) ?? freed : leftByHimAt(ids) ?? answersLeftByHimAt(ids) ?? freed;
    const g = newGhost({
      el: node, card, ids, acted: his !== null || !!focus, own: his !== null, focus, typing: !!focus && isTypingField(focus), swap, entry,
      // Gone in the frame of his action: the motion runs from his action, however long its commit took
      // (or on from where the close it takes over had come). Never in the future: a fade started there would wait, a copy left standing.
      at: Math.min(now, from?.at ?? (his !== null && now - his < ACTION_FRAME_MS ? his : now)), goesOn: !!from,
    });
    ghosts.add(g);
    if (freed !== null) lets.add(g);
    if (line) hide(g, line);
    return g;
  }

  function process(records: MutationRecord[], late: boolean): void {
    if (!records.length) return;
    if (surface) {
      const added = records.flatMap((rec) => Array.from(rec.addedNodes)).filter((n): n is HTMLElement => n instanceof HTMLElement && !n.hasAttribute(LEAVING_ATTR));
      // Its card drawn again (a write refused, news on it): the copy goes at once and the card shows as it was.
      for (const g of [...ghosts]) if (g.state !== 'done' && added.some((n) => cardsIn(n).some((c) => g.ids.includes(c.dataset.threadId ?? '')))) cancel(g);
      // A surface's box: what is drawn beside its copy (the chat's top again, the row in its new place) waits.
      holdBeside(added);
      return;
    }
    const { taken, arrivals, others } = recordsOf(records);
    // What a copy held unseen goes as it is: no copy of its own (leave-own-rows.ts takeUnseen).
    const removed = takeUnseen(ghosts, taken).filter((r) => !goesStill(r)); // One whose minute was over goes as it is.
    // A card drawn again (a write that failed brings it back, or news on it), or its thread in another look, takes its copy away at once.
    if (arrivals.size || others.length) for (const g of [...ghosts]) if (g.state !== 'new' && !lets.has(g) && (g.state === 'stay' ? backInPlace(g, drawnOf(g)) : drawnAgain(g) && !ownLines(g))) cancel(g);
    // A card drawn beside one already holding (the next thread above a chat, a frame after his action) waits unseen too.
    holdBeside([...arrivals] as HTMLElement[], true);
    const release = removed.length > 0 && isRelease(removed);
    // A hidden page plays nothing: its frames never come, so the card leaves as with the switch off; nor greyed cards let go with Reduce Motion.
    if (!removed.length || motionMode() === 'off' || document.hidden) {
      if (removed.length) reportSkipped(removed, motionMode() === 'off' ? 'motion off' : 'page hidden');
      holdBeside(others);
      return;
    }
    // Every row put back, told to the box's keeper once all of this commit is in place.
    const back: Ghost[] = [];
    // His answer still holding when its card goes: the card's close is timed from his click (heldFrom).
    const since = new Map<Node, number>();
    for (const r of removed) {
      if (r.node.isConnected) continue;
      // An answer on its way out goes with what React removed around it (its card): one close, the card's.
      for (const g of [...ghosts]) if (g.entry && r.node.contains(g.el)) { if (heldFrom(g) !== null) since.set(r.node, g.at); finish(g, true); }
      const inside = [...ghosts].filter((g) => g.state !== 'done' && r.node !== g.el && r.node.contains(g.el));
      // A change of the view (viewChange) is held nowhere in the page: every copy in it goes with it, at once.
      if (viewChange(r)) { for (const g of inside) { g.why = 'went with a change of the view'; cancel(g); } continue; }
      const held = inside.filter((g) => g.state !== 'out');
      if (held.length && adopt(r, held, root)) back.push(...held);
    }
    const closes = removed.map((r) => ({ r, cards: r.node.isConnected ? [] : cardsIn(r.node) })).filter((x) => x.cards.length === 1 || (release && x.cards.length > 1));
    const entries = removed.filter((r) => !r.node.isConnected && !cardsIn(r.node).length).map((r) => ({ r, entry: ownEntry(r, root) })).filter((x) => x.entry);
    const count = closes.length + entries.length;
    if (!count || (!release && (count > MAX_AT_ONCE || hisViewChange()))) {
      reportSkipped(removed, count > MAX_AT_ONCE ? 'several cards at once' : count ? 'his click changed the view' : 'no one card in what went');
      back.push(...keepTaken(ghosts, removed, root));
      holdBeside(others);
      putBackTold(back);
      return;
    }
    for (const x of closes) { const g = putBack(x.r, x.cards[0]!, arrivals); if (g) { takeClock(g, since.get(x.r.node)); back.push(g); } }
    for (const x of entries) { const g = putBack(x.r, x.r.node, arrivals, x.entry); if (g) back.push(g); }
    back.push(...keepTaken(ghosts, removed, root));
    holdBeside(others);
    putBackTold(back);
    if (late) decide(); else queueMicrotask(decide);
  }

  /**
   * What React draws right beside a card on its way out while the card still holds its room (the ask's
   * one line in place of its card, until the server has his answer) waits unseen until the card leaves
   * the flow: the rows below never take its room twice, and it shows as they glide. So does a row (no
   * card) his own leave drew below it (`begun` false: leave-own-rows.ts drawnByHisLeave), or, once it left the flow, until its glides end (waitForGlides).
   */
  function holdBeside(added: readonly HTMLElement[], begun = false): void {
    for (const n of added) {
      const g = [...ghosts].find((x) => ((!begun && x.state === 'new') || x.state === 'fade' || x.state === 'held') && besideOf(x.wrap ?? x.el, n))
        ?? (begun || surface ? undefined : [...ghosts].find((x) => drawnByHisLeave(x, n, root)));
      if (g) hide(g, n); else if (!surface) waitForGlides(ghosts, n, root);
    }
  }

  function decide(): void {
    for (const g of [...ghosts]) {
      if (g.state !== 'new') continue;
      if (!(g.wrap ?? g.el).isConnected) { g.why = 'gone before it began'; finish(g); continue; }
      // Greyed copies his list let go fade wherever their thread is drawn now (its live card elsewhere, a box's new words).
      if (lets.has(g)) { begin(g); continue; }
      // The node took it from where he reads it: it stays, saying where it went (leave-motion-stay.ts).
      const went = wentFor(g, surface, opts.went);
      if (went) { stay(g, went); continue; }
      const again = !surface && drawnAgain(g) && !ownLines(g);
      if (again) {
        // His own card's other copy (Watching) follows a frame later: look once more then.
        if (g.acted && !g.deferred) { g.deferred = true; requestAnimationFrame(decide); continue; }
        g.why = 'still drawn';
        finish(g);
        continue;
      }
      begin(g);
    }
  }

  /**
   * At the stay's end the leave as a release (one plain fade, wherever its thread is drawn now); seen
   * late, at once. A frame on: the end a page shown again brings must not be cut short by that same
   * change of visibility, which ends every close still playing (2026-12-07: gone at 0.98, unfaded).
   */
  function stay(g: Ghost, went: Went): void {
    // Where the card stood before it shrinks to its line, for a box no keeper holds (putBackTold).
    const b = boxNow();
    g.shrunk = b ? lineFrom(b, g.wrap ?? g.el) : null;
    stayInPlace(g, went, (late) => {
      if (late) { g.why = 'its stay ended out of sight'; finish(g); return; }
      requestAnimationFrame(() => {
        if (g.state !== 'stay') return;
        lets.add(g);
        g.at = performance.now();
        g.state = 'new';
        begin(g);
        if (ghosts.has(g)) wrapFades(g);
      });
    });
    // The copy shrank to its line outside any render: the engine's clamp of the box's scroll by what it
    // lost, read as his scroll, moved it 138 px at 800 px (2026-12-11). Its keeper puts that pull back.
    putBackTold([g]);
  }

  function begin(g: Ghost): void {
    const mode = motionMode();
    const held = !surface && !g.acted && !g.swap && pointerBelow(root, g.el);
    g.plan = closePlan(1, mode);
    if (!g.plan) { g.why = `motion ${mode}`; finish(g); return; }
    // Nothing moves the copy from here to its end: a leave's release waits for it (SCROLL_STAY_ATTR).
    g.stay = stayBox(boxNow());
    // His only by his own action: a focus left in the card is not one (2026-12-07: a card the node moved was logged as his).
    g.kind = g.own ? 'his' : g.swap ? 'swap' : held ? 'held' : 'agent';
    // A held card counts its frames from its closing up: a hold for his pointer draws nothing that moves.
    if (held) g.why = 'held, let go before it closed up';
    else { g.countAt = g.at; g.count = countFrames(g.at); }
    if (g.focus && !g.typing) focusNear(g);
    // What it covers (the card that took its place, whatever React draws there meanwhile) takes no click under it: COVERS_ATTR.
    // Its list carries COVER_LIST_ATTR by then: the rule asks the children of such a list only. A list of
    // thread cards is drawn with it; any other is marked here, before the copy's own mark.
    if (g.swap) { const out = g.wrap ?? g.el; markCoverList(out.parentElement); out.setAttribute(COVERS_ATTR, ''); place(g, 1, surface); showAgain(g.hid); }
    fade(g, g.plan);
    if (g.swap) { guardFade(g); g.state = 'out'; settle(g); return; }
    if (held) { guardFade(g); hold(g); return; }
    g.state = 'fade';
    holdCarrier(g, root, ghosts);
    boundHold(g, (d) => cancel(d));
    g.timer = g.el.animate([], { duration: g.plan.coverMs });
    g.timer.startTime = g.at;
    g.timer.finished.then(() => (lets.has(g) ? letGo() : collapse(g)), () => {});
    // Greyed cards let go leave the flow all at once (letGo); any other at once (armFlip) with a row of its list below it; the
    // last keeps its room to its fade's end, so a surface taking its list (the chat's top) glides what is below (2026-12-08: 226 px in a frame).
    if (!lets.has(g) && early && mode === 'full' && followersOf(g.wrap ?? g.el, root, nearView()).length) armFlip(g, (left) => collapse(g, left));
    // Work out at the leave holds its fade and its clocks, the card still in the flow (leave-motion-settle.ts);
    // not a greyed card let go: its fade comes minutes after his action, and its cards leave together.
    if (!lets.has(g)) guardFade(g);
  }

  /** The faded card leaves the flow and the rows after it glide up over its place, `delay` ms from now. */
  function collapse(g: Ghost, delay = 0): void {
    if (g.state === 'out' || g.state === 'done') return;
    if (!(g.wrap ?? g.el).isConnected) { finish(g); return; }
    g.state = 'out';
    g.coverAt = performance.now() + delay;
    if (!g.count) { g.countAt = g.coverAt; g.count = countFrames(g.countAt); }
    closeUp(g, root, room, boxNow(), surface, delay);
    letCarrierGo(g);
    if (g.box && growth?.box !== g.box) { growth?.stop(); growth = { box: g.box, stop: keepPlaceAgainstGrowth(g.box, root, liveCards) }; }
    settle(g);
  }

  /** Every greyed card let go leaves the flow in this task, the lowest first: none is drawn where a copy above it left room. */
  function letGo(): void {
    for (const x of bottomUp([...ghosts].filter((g) => lets.has(g) && g.state === 'fade').map((g) => ({ el: g.wrap ?? g.el, g })))) collapse(x.g);
  }

  /** Done once its fade and every glide it started ended, never past the longest it can play (leave-motion-run.ts). */
  function settle(g: Ghost): void { settleOf(g, (d) => finish(d), (d) => cancel(d)); }

  /**
   * Closed above the card under his pointer: it keeps its room while he reads there, and no longer
   * once the pointer or the focus leaves the list or he scrolls. HELD_MS is for a pointer gone with no
   * leave (a lifted finger, a window that lost it): then it looks whether the pointer still rests there.
   */
  function hold(g: Ghost): void {
    g.state = 'held';
    watchLeave();
    // His scroll lets it go too: the list's box, read now if no close before this one read it.
    boxNow();
    holdFor(g, HELD_MS);
  }
  /** Then, while his pointer still rests on the card he reads, it looks again; else it lets go. */
  function holdFor(g: Ghost, ms: number): void {
    g.timer = g.el.animate([], { duration: ms });
    g.timer.finished.then(() => {
      if (g.state !== 'held') return;
      if (pointerBelow(root, g.el, true)) holdFor(g, HELD_AGAIN_MS); else release(g);
    }, () => {});
  }

  /** A held card (`only`, else every one) closes up once he leaves the list or scrolls himself, never before it is faint. */
  function release(only?: Ghost): void {
    for (const g of [...ghosts]) {
      if (g.state !== 'held' || (only && g !== only)) continue;
      g.timer?.cancel();
      // On the close's own clock (its fades: a wait for the page's work holds it too).
      const at = Number(g.fades[0]?.currentTime ?? Infinity);
      const wait = (g.plan?.coverMs ?? 0) - at;
      if (wait > 0) {
        g.state = 'fade';
        g.timer = g.el.animate([], { duration: wait });
        waitsWith(g, g.timer);
        g.timer.finished.then(() => collapse(g), () => {});
      } else collapse(g);
    }
  }

  /** Its close is over (or cut short): said once, its clocks stopped, its copy gone. `keep`: an answer that goes with its card, left as it stands. */
  function finish(g: Ghost, keep = false): void {
    if (g.state === 'done') return;
    if (keep) { g.cut = true; giveWayToCard(g); }
    g.state = 'done';
    g.timer?.cancel();
    for (const s of g.stops.splice(0)) s();
    // An answer that goes with its card says nothing: the card's close is the one row.
    if (keep) stopCount(g); else reportClose(g, surface);
    showAgain(g.hid);
    if (!keep) {
      leftFlow(g);
      (g.wrap ?? g.el).remove();
    }
    if (g.lifted) dropParent(g.lifted);
    dropHolds(g);
    letCarrierGo(g);
    ghosts.delete(g);
    if (growth && ![...ghosts].some((x) => x.box === growth!.box)) { growth.stop(); growth = null; }
    healStay(box);
    // The last copy gone: a surface's run ends; a list's tells its owner (a section kept drawn for it).
    if (!ghosts.size) { if (surface) stop(); opts.onIdle?.(); }
  }

  function cancel(g: Ghost): void {
    g.cut = true;
    for (const a of [...g.slides, ...g.fades]) a.cancel();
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
    if (room.px <= 0) return;
    const b = boxNow();
    if (!b) return;
    room.set(root, Math.min(room.px, roomBelow(b.scrollTop, b.scrollHeight - b.clientHeight - room.px)));
  }

  // ---------- listeners ----------

  function onScroll(): void {
    if (isProgrammaticScroll()) return;
    if (box) forgetDrift(box);
    trimRoom();
    release();
  }
  // The pointer is followed for the whole page once (watchInput); a list listens for it leaving only
  // while a card of it is held.
  const onLeave = () => release();
  // A key works the list (or anything) by the keyboard: the pointer resting on a card reads nothing then.
  const onKey = () => release();
  const onFocusAway = () => release();
  let leaveWatched = false;
  function watchLeave(): void {
    if (leaveWatched) return;
    leaveWatched = true;
    root.addEventListener('pointerleave', onLeave, { passive: true });
    document.addEventListener('keydown', onKey, true);
  }
  const listen = !surface;
  const keeper = focusKeeper(root, listen, onFocusAway);
  // Hidden, or shown again: what it still plays ends at once (its copies go, the rows are in place). A
  // copy that stays keeps its own clock, which reads the page shown again (stay-clock.ts).
  const unwatchVisibility = whenVisibilityChanges(() => { for (const g of [...ghosts]) if (g.state !== 'stay') cancel(g); });
  const mo = new MutationObserver((records) => process(records, true));
  // A surface's box: its own children only (the chat's body holds the whole timeline).
  mo.observe(root, { childList: true, subtree: !surface });
  let stopped = false;

  function stop(keep = false): void {
    if (stopped) return;
    stopped = true;
    mo.disconnect();
    unwatchVisibility();
    if (leaveWatched) { root.removeEventListener('pointerleave', onLeave); document.removeEventListener('keydown', onKey, true); }
    keeper.stop();
    box?.removeEventListener('scroll', onScroll);
    for (const g of [...ghosts]) {
      if (!keep) { cancel(g); continue; }
      goWithRoot(g);
      ghosts.delete(g);
    }
    healStay(box);
    growth?.stop(); growth = null;
    room.set(root, 0);
  }

  return {
    root,
    flush: () => process(mo.takeRecords(), false),
    busy: () => ghosts.size > 0,
    stop: () => stop(),
    handoff: () => {
      // An answer on its way out goes with its card.
      const going = [...ghosts].filter((g) => g.state !== 'done' && !g.entry && root.contains(g.el));
      const live = liveCards();
      let h: Handoff | null = null;
      if (going.length === 1 && !live.length) {
        const g = going[0]!;
        // Its clock goes on as it played: what its fade waited for the page's work counts.
        h = { card: g.card, ids: g.ids, at: g.at + waitedMs(g), focus: g.focus ?? keeper.lost(), copy: g.wrap ?? g.el };
      } else if (!going.length && live.length === 1) {
        // His answer of it still holding (and no close of the card of his since): the card's close goes on from his click.
        const held = leftByHimAt([live[0]!.dataset.threadId!]) === null ? [...ghosts].find((g) => g.entry?.threadId === live[0]!.dataset.threadId && heldFrom(g) !== null) : undefined;
        h = { card: live[0]!, ids: [live[0]!.dataset.threadId!], at: held ? held.at : null, focus: keeper.lost(), copy: null };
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
          putBackTold([g]);
        } else r.node.remove();
      }
      if (!ghosts.size) { stop(); opts.onIdle?.(); return; }
      decide();
    },
  };
}
