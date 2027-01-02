/**
 * The sweep of a Threads list (experiment threads_sweep): the count at its top, the jump to the next
 * card that needs attention, to read or to decide, in the list's own order, and the keys on
 * the card that has the sweep's focus. One hook for the list
 * (OrgThreads.tsx), so its three hosts read the same; the bar that shows it is ThreadSweepBar.tsx,
 * the rules are thread-sweep-page-model.ts and src/core/org/thread-sweep.ts.
 *
 * The jump is this list's own, never a request to every view of the node (thread-focus.ts
 * askThreadFocus is one: the card above a chat would switch to the thread and ring it too, the Org
 * page would open its side panel, another list of the node would scroll). The list makes the card
 * show (`reveal`: its group opens, a card waiting behind a dot lands), a card folded to one line is
 * unfolded by its own Show, its top comes to the top of the view below the bar (scrollCardToTop, on
 * this list's root), and the DOM focus goes to the card's frame once it is drawn, marked as the
 * sweep's (thread-sweep-frame.tsx SWEEP_AT) until the focus leaves it.
 *
 * Keys are read on the list's root, and only when the frame itself is the target: a key pressed in a
 * button, a field or an option inside the card keeps its own meaning. Enter clicks the Acknowledge
 * the card drew, a number clicks that option, and either moves the focus to the next card that
 * needs attention (one rule: `press`); Escape hands the focus to the bar's key; Space is the
 * browser's. Neither Enter nor a number acts on
 * a card there has been no time to look at: not while the key is held (a repeat), not before the card
 * was drawn with the sweep on it and a moment more (SWEEP_SETTLE_MS, by the time the key was pressed:
 * utils/input-time.ts; the card says when that is over, thread-sweep-frame.tsx SWEEP_KEYS),
 * not before the card's end was in view once, and a number only while the option it presses is in view.
 * On a lighter card a key of its bar brought him to one answer, and marked it: the keys act on that one alone, and go on to
 * the next as that key would (light-bar-land.ts Landing).
 *
 * A press that does not go is said on the card (an Acknowledge the server refused:
 * thread-write-failure.tsx; a decision's answer that was not sent: the card's own "Not sent" line);
 * the sweep has moved on by then, so the bar says it too, with a key back to that card (`refused`),
 * one path for Enter and for a number.
 * Off: nothing is read, nothing is drawn, the root gets no handler.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { experimentalEnabled } from '@open-walnut/core';
import type { ThreadGroup } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { useExperimentalFlags } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { viewOf } from '@/utils/clip-ancestors';
import { isImeKey } from '@/utils/ime-key';
import { inputPressedAt } from '@/utils/input-time';
import { typingGoesOn } from '@/utils/typing-goes-on';
import { countDrawn, goesOnFrom, type TimeNeeds } from './time-needs';
import { SWEEP_ID, sweepWords, type SweepWords } from '../../../../src/core/org/thread-sweep';
import type { AckStays } from './ack-stay';
import { useSweepSince } from './sweep-since';
import { landOn, type Landing, type LightSweep } from './light-bar-land';
import { barEndOf, listBarOf, scrollCardEndIntoView, scrollCardToTop } from './thread-focus';
import { serverShows } from './thread-group-folds';
import { LIGHT_CARD } from './light-card';
import { SWEEP_LIST, allInView, dropSweepRooms, inViewNow, markFirst, markSweepFrame, markedIn, pressable, saySweepKeys, sweepAckOf, sweepEndOf, sweepFoldedShowOf, sweepFrameOf, sweepOptionsOf, sweepRunKeyOf, unmarkSweepFrame, unopenedLeft, unseenLeft, watchSweepFrame } from './thread-sweep-frame';
import { MARK_FIRST, NOTHING_TO_ACK, NO_SWEEP, OPEN_FIRST, OPTIONS_FIRST, READ_FIRST, REFUSED_WATCH_MS, SWEEP_SETTLE_MS, failedPress, heldBy, nextSweepCard, pageSweep, sweepDay, sweepKeyOf, sweepKeysArmed, sweepShownIn, type SweepPress } from './thread-sweep-page-model';
import { boxSeen, sweepBoxOf, sweepPullsBack, type BoxSeen } from './thread-sweep-pull-back';
import type { WriteFailure } from './thread-write-failure';
import { dropFocus } from '@/utils/composer-caret-keep';

/** What the list hands the sweep: its own rows and how it draws them. */
export interface ThreadSweepList {
  /** The node whose Threads these are; none: no sweep. */
  node: string | undefined;
  root: RefObject<HTMLElement | null>;
  /** The node's rows with his presses on them, before the list draws its held cards as they stood (useAckStay's `given`). */
  rows: readonly OrgThread[] | null;
  /** The groups as drawn; null where the list is not drawn in groups (no sweep there). */
  groups: Record<ThreadGroup, readonly OrgThread[]> | null;
  /** The cards his presses hold in place (useAckStay `greyed`). */
  stays: AckStays['stays'];
  /** The cards his view lists (useThreadLists `listedIds`): the server shows him those. */
  listed: ReadonlySet<string>;
  /** The cards drawn in Pending triage. */
  triage: ReadonlySet<string>;
  shared: ReadonlySet<string>;
  now: number;
  /** By conversation: what of its list needs him (time-needs.ts), so the number and its key go by what is drawn. */
  time?: TimeNeeds | null;
  /** While he looks at a part of the list alone (useThreadPlaces.ts): how many need him in all of it, and the part's name where nothing else on the page says it whole. */
  part?: { all: number; where: string | null } | null;
  /** The list's own way to make a card show: its group or its list opens, a card waiting behind a dot lands. `stop`: which of its conversations, By conversation. */
  reveal: (t: OrgThread, stop: string) => void;
  /** His last write on a card that did not go, and a call when one comes or goes (the node's thread store). */
  failureOf?: ((id: string) => WriteFailure | null) | undefined;
  subscribeFailures?: ((fn: () => void) => () => void) | undefined;
}

export interface ThreadSweep {
  /** The switch is on and this list has a sweep. */
  on: boolean;
  node: string | undefined;
  /** The head's words (sweepWords): the count key's, or what it says in its place. */
  words: SweepWords;
  /** The cards unseen from before the switch came on. */
  older: number;
  /** The day the switch came on, as the product writes a date; '' until it is known. */
  day: string;
  /** What the bar says about the focused card ("Read to the end first"), or null. */
  note: string | null;
  /** The part of the list he looks at, by name. */
  where?: string | null;
  /** The card the sweep pressed on and left, whose write then did not go (`press`: its Acknowledge, or an option of its decision), or null. */
  refused: { id: string; thread: string; title: string; press: SweepPress } | null;
  /** By conversation: how many conversations the number counts. */
  talks?: number;
  /** Back to that card. */
  back: () => void;
  /** He closed the bar's line about it (the card's own line stays). */
  dismissRefused: () => void;
  /** The count key's press: to the next card that needs him. */
  next: () => void;
  /** What the lighter bar's two keys count and go by (useLightBar.ts): the count as drawn, the rows and his presses it is of, and the jump to one answer of a card. */
  light: LightSweep | null;
  /** Spread on the list's root: its mark and the keys. Empty with the sweep off. */
  rootProps: { [SWEEP_LIST]?: ''; onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void };
}

/** How long the jump waits for a card to be drawn (frames): a folded group opens and a card past the list's first ones draws a few frames later (cards-soon.tsx). */
const WAIT_FRAMES = 240;
/** How long the jump that lands on a card holds it in place (thread-focus.ts SETTLE_MS), with a margin. */
const JUMP_HOLD_MS = 1_500;
/** What he does that can move the list himself: once one came, a card that leaves the view left it by his hand. */
const HIS_MOVES = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;

const NO_WORDS: SweepWords = { key: null, said: null };
const OFF: ThreadSweep = { on: false, node: undefined, words: NO_WORDS, older: 0, day: '', note: null, refused: null, back: () => {}, dismissRefused: () => {}, next: () => {}, light: null, rootProps: {} };

/** The page height the list's bar ends at: a card under it is not on screen (thread-sweep-frame.tsx inViewNow). */
const barFloorOf = (root: HTMLElement | null): number | undefined => (root ? barEndOf(root) : undefined);

/**
 * The frame that has the sweep's focus: since when it is on screen
 * (`shown`: the first frame, from the second after the sweep landed on it, that found it on screen, Infinity until then; the clock
 * of its keys' settle time, on the timeline of when a key was pressed: utils/input-time.ts), whether its end
 * was in view once, whether it is out of the view now (`away`: he scrolled it away after its keys came on;
 * they are off until it is back), and what watches it. `on`: the answer of it the jump was for.
 */
interface Held { id: string; on: Landing | null; thread: string; frame: HTMLElement; shown: number; endSeen: boolean; away: boolean; returned: boolean; back: () => void; stop: () => void }
/** The jump that landed here was to one answer of the card, not to the card (thread-sweep-frame.tsx keysAt). */
const brought = ({ on, frame }: Pick<Held, 'on' | 'frame'>): boolean => !!on?.at && on.at !== frame;

export function useThreadSweep(list: ThreadSweepList): ThreadSweep {
  const { node, root, rows, groups, stays, listed, triage, shared, now, time, part, reveal, failureOf, subscribeFailures } = list;
  // The flags as one object: the moment the switch came on rides the same read (useExperimental.ts experimentOnAt).
  const switchOn = experimentalEnabled(useExperimentalFlags(), SWEEP_ID);
  const on = switchOn && !!node && !!groups;
  const since = useSweepSince(on, switchOn);
  const cards = useMemo(() => {
    if (!on || !rows || !groups) return NO_SWEEP;
    return pageSweep({ groups, rows, held: heldBy(stays), shown: (t) => serverShows(t, listed.has(t.id)), shared, triage }, since, now);
  }, [on, rows, groups, stays, listed, triage, shared, since, now]);
  const sweep = useMemo((): ReturnType<typeof countDrawn> => (on ? countDrawn(cards, time) : cards), [on, cards, time]);
  const words = on && rows ? sweepWords(sweep.count.needs.length, sweep.of && sweep.count.needs.length ? undefined : part?.all) : NO_WORDS;

  const [note, setNote] = useState<string | null>(null);
  const [refused, setRefused] = useState<ThreadSweep['refused']>(null);
  const held = useRef<Held | null>(null);
  // The card the sweep was on last, kept after the focus left it (a click on the count key takes the focus first).
  const last = useRef<{ id: string; thread: string } | null>(null);
  const jump = useRef(0);
  // The hold of the card the last jump brought to the top (scrollCardToTop's stop).
  const scroll = useRef<(() => void) | null>(null);
  // The answer of a lighter card the last jump was for (light-bar-land.ts); null: a card.
  const landing = useRef<Landing | null>(null);
  // The cards the sweep pressed on, what it pressed and when: watched a while for the write that did not go.
  const pressed = useRef(new Map<string, { press: SweepPress; at: number; thread: string }>());
  const latest = useRef({ sweep, rows });
  latest.current = { sweep, rows };

  const release = useLeanCallback(() => {
    held.current?.stop();
    held.current = null;
    setNote(null);
  }, []);
  useEffect(() => () => { release(); scroll.current?.(); scroll.current = null; }, [release]);
  // Another node's list in this place: nothing of the last one is kept.
  useEffect(() => { last.current = null; jump.current += 1; pressed.current.clear(); setRefused(null); release(); }, [node, release]);

  const hold = useLeanCallback((id: string, frame: HTMLElement) => {
    // The same card again (the focus was taken from it and is handed back): its clock and what he read of it stay.
    // Another answer of the same card is as new to him as another card is.
    const was = held.current?.id === id && held.current.frame === frame && held.current.on === landing.current ? held.current : null;
    release();
    markSweepFrame(frame, brought({ on: landing.current, frame }));
    frame.focus({ preventScroll: true });
    if (frame.ownerDocument.activeElement !== frame) { unmarkSweepFrame(frame); return; }
    const shownWas = was && Number.isFinite(was.shown) ? was.shown : null;
    const at: Held = { id, on: landing.current, thread: frame.dataset.threadId ?? id, frame, shown: shownWas ?? Number.POSITIVE_INFINITY, endSeen: was?.endSeen ?? false, away: false, returned: false, back: () => {}, stop: () => {} };
    // Its keys wait until the card is on screen with the sweep on it, then the settle time: a press
    // made before that was made for the card before, however late the page gets to it. On screen is
    // read at a frame, from the second after the landing on (sweepShownIn): the jump that brought him
    // here puts the card in place in its own second frame (thread-focus.ts scrollToTop, asked for
    // before these). Keys that came on a frame sooner met a card still out of view: Enter said "read
    // to the end first" and the card never came, any key of his ending the jump (scroll-jump.ts
    // untilHisInput; seen once in Linux WebKit, 2026-12-16). A card that is not there yet is looked at
    // again each frame while it is drawn at all: its keys stay off, and a press of his brings it (onKeyDown).
    // The card says when they act (saySweepKeys), by the same clock, read again by a timer of its own:
    // where frames come slowly the ring and the hint are on screen a good while before the keys are.
    let arm = 0;
    const armed = () => {
      // Out of the view since: it says nothing until it is back (at.back starts this again).
      if (at.away) { arm = 0; return; }
      const left = at.shown + SWEEP_SETTLE_MS - performance.now();
      if (left > 0) { arm = window.setTimeout(armed, left + 1); return; }
      arm = 0;
      markSweepFrame(frame, brought(at));
      saySweepKeys(frame, 'armed');
    };
    saySweepKeys(frame, 'arming');
    let frames = 0;
    let nth = 0;
    // Each frame while the jump may still bring the card (WAIT_FRAMES); after that only when something
    // moved (`moved` below), so a card he scrolled away from before it arrived costs no measure every
    // frame for as long as it holds the focus.
    const drawn = (t: number) => {
      frames = 0;
      if (!frame.isConnected) return;
      if (!sweepShownIn(++nth, inViewNow(frame, barFloorOf(root.current)))) {
        if (nth < WAIT_FRAMES) frames = requestAnimationFrame(drawn);
        return;
      }
      at.shown = t;
      armed();
    };
    if (shownWas !== null) armed();
    else frames = requestAnimationFrame(drawn);
    // Back in the view: its keys come on a settle time from now.
    at.back = () => { at.away = false; at.returned = true; at.shown = performance.now(); window.clearTimeout(arm); armed(); };
    // The card where it is after something moved (a scroll of any box of the page, the window's size,
    // the bar's height, the list's own height: cards drawn above it move it with no scroll), read once
    // a frame later: before its keys first came on, a look again once the
    // frames above are over; after, a card wholly out of the view below the bar has its keys off (a
    // press meant for what he sees must not act on a card he cannot see, 2026-12-18 walk), and they come
    // on again a settle time after it is back, as on a landing. The press itself reads where the card
    // is at that moment (onKeyDown): this only keeps what the card says true in between. A card the
    // page moved away before he moved anything himself (cards drawn above it as the list fills, seen
    // in Linux WebKit beside a chat) is brought back instead: he never took it out of his view.
    let his = false;
    const landed = performance.now();
    const mine = () => { his = true; };
    // The card's box as read when the card was last on screen: a scroll of it since that the page did
    // not mark as its own is his (thread-sweep-pull-back.ts). The box is read once: a list still filling
    // has no range, and the box picked by its range then is not the one that scrolls once it fills.
    const box = sweepBoxOf(frame);
    let seen: BoxSeen | null = null;
    let looking = 0;
    const look = () => {
      looking = 0;
      if (!frame.isConnected || held.current !== at) return;
      // While the jump that landed here still holds the card, it is the one that brings it.
      if (!Number.isFinite(at.shown) && performance.now() - landed < JUMP_HOLD_MS) return;
      const onScreen = inViewNow(frame, barFloorOf(root.current));
      const now = boxSeen(box);
      if (onScreen) seen = now;
      else if (!his && !sweepPullsBack(seen, now)) his = true;
      if (!onScreen && !his) { align(at.id); return; }
      if (!Number.isFinite(at.shown)) { if (!frames) frames = requestAnimationFrame(drawn); return; }
      if (!onScreen && !at.away) { at.away = true; window.clearTimeout(arm); saySweepKeys(frame, 'arming'); }
      else if (onScreen && at.away) at.back();
    };
    const moved = () => { if (!looking) looking = requestAnimationFrame(look); };
    const doc = frame.ownerDocument;
    const win = doc.defaultView ?? window;
    doc.addEventListener('scroll', moved, { capture: true, passive: true });
    for (const kind of HIS_MOVES) doc.addEventListener(kind, mine, { capture: true, passive: true });
    // Once the jump's hold is over, one look whatever moved: a card it left out of the view is brought back.
    const holdOver = window.setTimeout(moved, JUMP_HOLD_MS);
    win.addEventListener('resize', moved);
    const listEl = root.current;
    const barEl = listEl ? listBarOf(listEl) : null;
    const grew = listEl && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(moved) : null;
    if (listEl) grew?.observe(listEl);
    if (barEl) grew?.observe(barEl);
    // The options his number keys press, as drawn: when they change under the focus (a new answer, the
    // recommended one moved to the top), a number pressed for the options before would press another
    // one, so the settle time starts again from the change.
    const optionsSaid = () => sweepOptionsOf(frame, brought(at)).map((b) => b.textContent ?? '').join('\u0000');
    let options = optionsSaid(), marked = markedIn(frame);
    // The card's end: its bottom edge (thread-sweep-frame.tsx ThreadSweepFoot).
    const end = sweepEndOf(frame);
    const io = end && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      at.endSeen = true;
      setNote(null);
    }) : null;
    if (end) io?.observe(end);
    // What the keys would press may come or go while the card has the focus (his press, a new answer, its options drawn).
    const unwatch = watchSweepFrame(frame, () => {
      markSweepFrame(frame, brought(at));
      const now = optionsSaid(), mark = markedIn(frame);
      if (now === options && mark === marked) return;
      options = now;
      marked = mark;
      if (!Number.isFinite(at.shown)) return;
      at.shown = performance.now();
      window.clearTimeout(arm);
      saySweepKeys(frame, 'arming');
      armed();
    });
    // The window losing the focus is not the card losing it: the mark stays for when he comes back.
    // The focus leaving at his press elsewhere: the frame keeps its mark until that press is over and a
    // task later. (The room of its lines outlives the mark: thread-sweep-frame.tsx SWEEP_ROOM.) A mouse moves the focus at pointerdown, in the middle
    // of the press; a tap at its compatibility mousedown, after pointerup and in the same task as its
    // click: the release a task later comes after the click either way. A press whose end never comes
    // (a context menu, a drag, the window left) ends with those.
    let pressing = false;
    let afterPress = 0;
    const letGo = () => { afterPress = 0; if (held.current === at && frame.ownerDocument.activeElement !== frame) release(); };
    const later = () => { if (!afterPress || afterPress === -1) afterPress = window.setTimeout(letGo, 0); };
    const down = () => { pressing = true; };
    const up = () => { pressing = false; if (afterPress === -1) later(); };
    const onBlur = () => {
      if (!frame.ownerDocument.hasFocus() || held.current !== at) return;
      if (pressing) afterPress = -1;
      else later();
    };
    const ENDS = ['pointerup', 'pointercancel', 'contextmenu', 'dragstart'] as const;
    doc.addEventListener('pointerdown', down, { capture: true, passive: true });
    for (const kind of ENDS) doc.addEventListener(kind, up, { capture: true, passive: true });
    win.addEventListener('blur', up);
    frame.addEventListener('blur', onBlur);
    at.stop = () => { if (afterPress > 0) window.clearTimeout(afterPress); afterPress = 0; doc.removeEventListener('pointerdown', down, { capture: true }); for (const kind of ENDS) doc.removeEventListener(kind, up, { capture: true }); win.removeEventListener('blur', up); if (frames) cancelAnimationFrame(frames); if (looking) cancelAnimationFrame(looking); doc.removeEventListener('scroll', moved, { capture: true }); for (const kind of HIS_MOVES) doc.removeEventListener(kind, mine, { capture: true }); win.removeEventListener('resize', moved); grew?.disconnect(); window.clearTimeout(arm); window.clearTimeout(holdOver); io?.disconnect(); unwatch(); frame.removeEventListener('blur', onBlur); unmarkSweepFrame(frame); };
    held.current = at;
    last.current = { id, thread: at.thread };
    // He is on the card whose refusal the bar said: its own line says it from here.
    setRefused((r) => (r?.id === id ? null : r));
  }, [release, root]);

  // The card's top to the top of the view below the bar, held there while the list settles (scrollCardToTop), in place of the last jump's hold.
  // The lighter bar jumps to one answer of it: then that, never the card's top (light-bar-land.ts).
  const align = useLeanCallback((id: string) => {
    scroll.current?.();
    const on = landing.current?.id === id ? landing.current : null;
    scroll.current = !root.current ? null : on ? landOn(root.current, on) : scrollCardToTop(root.current, id, true);
  }, [root]);

  // A card wholly out of the view, back where he reads it: one he scrolled past (above the view, its
  // bottom at or over the bar) shows its end, where he left it, for a long card's top is pages back
  // up (a page of Space can carry a card's end over a short view below a tall bar: the Org page's
  // Threads on a phone, 2026-12-18 walk); one below the view, its top, as a landing does.
  const bringBack = useLeanCallback((at: Held, floor: number | undefined) => {
    const el = root.current;
    if (!el || at.frame.getBoundingClientRect().bottom > Math.max(floor ?? Number.NEGATIVE_INFINITY, viewOf(at.frame).top)) { align(at.id); return; }
    scroll.current?.();
    scroll.current = null;
    scrollCardEndIntoView(el, at.id, floor);
  }, [root, align]);

  const go = useLeanCallback((id: string, on?: Landing) => {
    const thread = latest.current.sweep.of?.[id] ?? id, t = latest.current.rows?.find((x) => x.id === thread);
    if (!node || !t) return;
    const turn = ++jump.current;
    landing.current?.end();
    landing.current = on ?? null;
    last.current = { id, thread };
    if (root.current) dropSweepRooms(root.current, id);
    reveal(t, id);
    align(id);
    let frames = 0;
    let shown = false;
    const look = () => {
      if (turn !== jump.current) return;
      const el = root.current;
      const frame = el ? sweepFrameOf(el, id) : null;
      if (frame) { hold(id, frame); return; }
      // Folded to one line: its own Show, pressed once, draws the card.
      const show = el && !shown ? sweepFoldedShowOf(el, id) : null;
      if (show) { shown = true; show.click(); }
      if (++frames < WAIT_FRAMES) requestAnimationFrame(look);
    };
    look();
  }, [node, root, hold, reveal, align]);

  // A press of the bar's key: to the next card that needs him after the one the sweep was on last, going round.
  const next = useLeanCallback(() => {
    const { sweep: s } = latest.current, id = nextSweepCard(s, goesOnFrom(s, last.current));
    if (id) go(id);
  }, [go]);

  // Back to the card a press did not go on.
  const back = useLeanCallback(() => { const id = goesOnFrom(latest.current.sweep, refused); if (id) go(id); }, [go, refused]);
  const dismissRefused = useLeanCallback(() => setRefused(null), []);

  // A press the sweep made on a card it then left that did not go: the Acknowledge the server refused,
  // the answer of a decision that was not sent (the card's own line says it there).
  useEffect(() => {
    if (!on || !failureOf || !subscribeFailures) return undefined;
    return subscribeFailures(() => {
      const at = Date.now();
      for (const [id, made] of pressed.current) {
        if (at - made.at > REFUSED_WATCH_MS) { pressed.current.delete(id); continue; }
        const failed = failureOf(made.thread);
        // Kept while the server is away (`said`): it goes by itself, nothing failed.
        if (!failed || failed.said || !failedPress(made.press, failed.how)) continue;
        pressed.current.delete(id);
        if (held.current?.id === id) continue;
        setRefused({ id, thread: made.thread, title: latest.current.rows?.find((t) => t.id === made.thread)?.title ?? '', press: made.press });
      }
      // His next act on that card took its failure away: the bar's line goes with it.
      setRefused((r) => (r && !failureOf(r.thread) ? null : r));
    });
  }, [on, failureOf, subscribeFailures]);

  // His press of `keys` on the focused card (its Acknowledge, every box's own on a card with none of
  // its own, or an option): on to the next card that needs him, unless none is
  // left. Then the focus stays on this frame: the list's own rule may have moved it with the press
  // (ack-stay-focus.ts focusOnward, to the card's own label), so it is taken back.
  const press = useLeanCallback((at: Held, keys: readonly HTMLButtonElement[]) => {
    const on = markedIn(at.frame) && at.on;
    for (const key of keys) key.click();
    if (on && on.next?.()) return;
    const to = nextSweepCard(latest.current.sweep, at.id, at.id);
    if (to) { go(to); return; }
    if (at.frame.isConnected && at.frame.ownerDocument.activeElement !== at.frame) hold(at.id, at.frame);
    // By conversation a choice can leave the thread's next question as one of its own: the list says so once it has drawn his press.
    if (!latest.current.sweep.of) return;
    const turn = jump.current;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const other = turn === jump.current && held.current?.frame === at.frame ? nextSweepCard(latest.current.sweep, at.id, at.id) : null;
      if (other) go(other);
    }));
  }, [go, hold, root]);

  const onKeyDown = useLeanCallback((e: KeyboardEvent<HTMLElement>) => {
    const at = held.current;
    if (!at || e.target !== at.frame || isImeKey(e.nativeEvent)) return;
    // A held key says nothing new: whatever its first press did or said stands.
    if (e.repeat) { if (e.key === 'Enter') e.preventDefault(); return; }
    const key = sweepKeyOf(e);
    if (!e.altKey && !e.ctrlKey && !e.metaKey) setNote(null);
    if (!key) return;
    if (key.kind === 'leave') {
      e.preventDefault();
      e.stopPropagation();
      // To the bar's key when it draws one (the next press of it goes on from this card), else the focus is let go.
      const runKey = root.current ? sweepRunKeyOf(root.current) : null;
      if (runKey) runKey.focus({ preventScroll: true }); else dropFocus(at.frame);
      return;
    }
    // Enter is the sweep's on a focused frame whatever the card offers: it never falls through to the page.
    if (key.kind === 'ack') e.preventDefault();
    // Words typed on after a send closed their box answer no card.
    if (typingGoesOn(e.nativeEvent)) return;
    const target = key.kind === 'ack' ? sweepAckOf(at.frame, brought(at)) : null;
    const option = key.kind === 'option' ? sweepOptionsOf(at.frame, brought(at))[key.n - 1] ?? null : null;
    // Nothing on the card for this key: said, never a press that does nothing he can see. One made for the card before (below) is no press on
    // this one: an answer he has not had on his screen gives it no key yet, and the press that only said so ended the jump that brings it up.
    if (!target && (!option || !pressable(option))) {
      const unmarked = markFirst(at.frame, brought(at));
      // The mark of the answer he was brought to went as he scrolled on: no jump is on its way, and the page stays where he took it.
      if (!(unmarked && brought(at)) && !at.away && !at.returned && !sweepKeysArmed(at.shown, inputPressedAt(e.nativeEvent))) { align(at.id); return; }
      if (unmarked) setNote(MARK_FIRST); else if (key.kind === 'ack') setNote(unopenedLeft(at.frame) ? OPEN_FIRST : unseenLeft(at.frame) ? READ_FIRST : NOTHING_TO_ACK);
      return;
    }
    e.preventDefault();
    // Out of the view (he scrolled it away): the press brings it back (bringBack) and acts on nothing,
    // read now, not by the observer's last word, which comes a frame late.
    const floor = barFloorOf(root.current);
    if (!inViewNow(at.frame, floor)) {
      if (Number.isFinite(at.shown) && !at.away) { at.away = true; saySweepKeys(at.frame, 'arming'); }
      bringBack(at, floor);
      return;
    }
    // On screen again before the observer said so: its keys come on from now, this press does nothing.
    if (at.away) { at.back(); return; }
    // Landed a moment ago: a press made for the card before does nothing here. By the time the key
    // was pressed (the event's own), never the time the page got to it: a press waiting behind a busy
    // page is as old as when he made it.
    // Such a press must not undo the jump either: any key of his ends the hold that brings the card
    // to the top (scroll-jump.ts untilHisInput), and this one came before the card got there.
    // Back in the view a moment ago (at.back): it stands where it came back, by its top or its end, so
    // an early press only does nothing; a jump to its top would undo a card brought back by its end.
    if (!sweepKeysArmed(at.shown, inputPressedAt(e.nativeEvent))) { if (!at.returned) align(at.id); return; }
    const end = sweepEndOf(at.frame);
    // On a lighter card one answer is read to its own end, where its key stands, in the view now.
    const own = target && at.frame.classList.contains(LIGHT_CARD) ? target.keys[0]! : null;
    if (own && !inViewNow(own, floor)) { setNote(READ_FIRST); return; }
    // An end not yet seen may hold what the key would act on unread. On the lighter card a question's options stand whole under what explains
    // it, and what comes after them is another message: with all of them in the view a number picks, since a note to read on would be wrong there.
    const chooses = !!option && at.frame.classList.contains(LIGHT_CARD) && allInView(sweepOptionsOf(at.frame), floor);
    if (!own && !chooses && !at.endSeen && end && !inViewNow(end, floor)) { setNote(READ_FIRST); return; }
    if (option && !inViewNow(option, floor)) { setNote(OPTIONS_FIRST); return; }
    const pressedKeys = target?.keys ?? (option ? [option] : []);
    if (!pressedKeys.length) return;
    // Watched from here: the sweep moves on with the press, before the server says whether it went.
    const when = Date.now();
    for (const [id, made] of pressed.current) if (when - made.at > REFUSED_WATCH_MS) pressed.current.delete(id);
    pressed.current.set(at.id, { press: target ? 'ack' : 'option', at: when, thread: at.thread });
    press(at, pressedKeys);
  }, [press, root, align, bringBack]);

  if (!on) return OFF;
  return { on: rows !== null, node, words, where: part?.where ?? null, ...(sweep.of ? { talks: sweep.count.needs.length } : {}), older: sweep.count.older.length, day: sweepDay(since, now), note, refused, back, dismissRefused, next, light: rows ? { sweep, rows, stays, now, root, go } : null, rootProps: { [SWEEP_LIST]: '', onKeyDown } };
}
