/**
 * A jump in a session chat, from the press until what he asked for stands where the jump puts it.
 *
 * One owner for the whole way, the older history it may have to load first included
 * (SessionChatHistory.tsx pendingJump): only it scrolls the box for a jump, and it alone says whether
 * the jump may still do so.
 *
 * The reader's own act ends it, from the press on: his wheel or finger on the chat, a key, a press
 * anywhere on the page. The chat is his then: a scroll on its way stops where it is, and history that
 * lands later takes him nowhere (2026-12-27: a key typed on the way, and the chat ran on for 9,404 px;
 * a pin on a message still to load took him away from the one he had pressed since). "From the press on" is by when he
 * pressed, not by when the page got to it (`pressToldAt`): a page busy for a second with his press tells it a key of his
 * late, and that key came after the press (2026-12-27: the chat still went 9,428 px). A chat that is not on screen yet
 * (under the Threads on a phone) is waited for by the jump too (`whenDrawn`). The second click of a double click is no act
 * of its own but the rest of the press that asked for the jump, there by then or not (`asked`; of the mouse only: a finger
 * tells no count, and may be about to scroll).
 *
 * The jump scrolls smoothly, over tens of thousands of px in a long chat, and any write of the box's
 * offset on the way stops it there: rows that a pass already on its way draws above (the render
 * window's step, a slow history read) are made up for by such a write. So once the box is still, the
 * jump looks: a message or a passage that is not where it was sent is gone to at once. Once, never
 * again after that: what grows late around it once it landed is the reader's place to hold
 * (reader-anchor.ts).
 *
 * He is at what he asked for, or he is told why not: a jump that nothing of his ended has no third end. What it waits
 * for is looked for in every frame (`when`), never after a number of frames taken to be enough: the row to go to was
 * looked for once, two frames after it was asked to be drawn, and on a page just loaded those two can pass before the
 * page draws anything (2026-12-27, 2 first presses of 20: the chat came, stood at its end, and said nothing). When it
 * never comes, `missing` hears so.
 */
import { inputPressedAt } from '@/utils/input-time';
import { log } from '@/utils/log';
import { onReaderInput } from '@/utils/reader-hold-input';
import { chatRoom, jumpBlock, roomMiddleShift, type Edges } from '@/utils/chat-room';
import type { RowMissing } from '@/utils/chat-row-jump';
import { READER_SCROLL_EVENT } from './phone-session-layer';

/** The box is still once no scroll came for this long. */
export const JUMP_QUIET_MS = 150;
/** Frames a chat or a row asked for has to be drawn in: far more than the page's switch or its next commit takes. */
const DRAWN_WITHIN_FRAMES = 120;
/** Off its place by no more than this, it has landed (the box scrolls in whole px). */
const LANDED_PX = 2;
/** Writes a jump finishes with, at most: past these something else holds the box, and it is left there. */
const FINISH_WRITES = 4;

/** When he made the press or key the page was told of last. */
let toldAt: number | null = null;
/** What it was on, by a weak reference: a last press outlives its chat, and an element held here keeps a closed column's whole DOM. */
let toldOn: WeakRef<EventTarget> | null = null;
/** The press a jump was asked with, until his next one begins. */
let asked: { at: number; on: WeakRef<EventTarget> | null } | null = null;
/** His presses, counted: the clicks of one double click are one press. */
let presses = 0;
const pressedAnew = () => { asked = null; presses += 1; };
if (typeof window !== 'undefined') {
  // His own only: a click the page makes itself is stamped when it is made, late.
  const told = (e: Event) => {
    if (!e.isTrusted) return;
    toldAt = inputPressedAt(e);
    toldOn = e.target ? new WeakRef(e.target) : null;
    // A key and a finger begin a press of their own; of the mouse, the mousedown says (below).
    // A key held down goes on with its own.
    if (e.type === 'keydown' ? !(e as KeyboardEvent).repeat : e.type === 'pointerdown' && (e as PointerEvent).pointerType !== 'mouse') pressedAnew();
  };
  for (const t of ['pointerdown', 'click', 'keydown']) window.addEventListener(t, told, { capture: true, passive: true });
  // A list that asks for a jump shuts on the press, so the second click of a double click lands on the chat: on its way, or
  // there already. It was not meant for what has come under the pointer since: no word is selected there, and nothing
  // pressed (2026-12-27: a full stop selected; on a fold's line it would have opened). The browser counts the clicks
  // (`detail`), by the system's own setting of how soon and how near makes a double click.
  window.addEventListener('mousedown', (e) => {
    if (!e.isTrusted) return;
    if (e.detail < 2) { pressedAnew(); return; }
    if (!asked || inputPressedAt(e) <= asked.at) return;
    if (e.target && e.target === asked.on?.deref()) return;
    e.preventDefault();
    document.addEventListener('click', (click) => { if (click.detail >= 2) { click.preventDefault(); click.stopPropagation(); } }, { capture: true, once: true });
  }, { capture: true });
}
/** Which press of his the page was told of last. A list that stays open asks for its jump on both clicks of a double click: one press. */
export const pressNumber = (): number => presses;
/** When he made the press a jump begun now answers: the last one told, for whoever asks for the jump is called from it. */
const pressToldAt = (): number => toldAt ?? performance.now();

/**
 * The box is a jump's: whatever keeps a chat at its end hears it, as it hears the find bar and the phone's title tap.
 * Untold, the pin of a chat still loading (load-bottom-pin.ts) put the box back at its end in the next frame, and so did
 * the chase of a box just laid out (useLineAnchor.ts): the first press on an older message left the chat some 20,900 px
 * from the row it had marked (2026-12-27).
 */
export function tellJump(box: HTMLElement): void { box.dispatchEvent(new Event(READER_SCROLL_EVENT)); }

/** How far `box` scrolls for `row` to stand where a jump puts it: the room's middle, or its start at the room's top. */
export function rowBy(box: HTMLElement, row: Element): number {
  const room = chatRoom(box);
  const r = row.getBoundingClientRect();
  return jumpBlock(row, box) === 'start' ? r.top - room.top : roomMiddleShift(r, room);
}

/** The same for a passage at `rect`, to the room's middle. Null when it is not drawn. */
export function passageBy(box: HTMLElement, rect: (Edges & { width: number; height: number }) | null): number | null {
  return rect && (rect.width || rect.height) ? roomMiddleShift(rect, chatRoom(box)) : null;
}

/** How far the box still has to scroll for what the jump goes to; null when that is not drawn. */
export type JumpAim = () => number | null;

export interface JumpLanding {
  /** Whether the jump may still move the chat: not once the reader acted, or another jump began. */
  wanted(): boolean;
  /**
   * Runs `then` with what `look` finds: at once, else in the frame that draws it. Never once the jump is over, nor when it
   * does not come (`missing` hears that): `instead` runs then.
   */
  when<T>(look: () => T | null, then: (found: T) => void, instead?: () => void): void;
  /** The same for the box itself. */
  whenDrawn(then: () => void): void;
  /** The box is the jump's from here on, and whatever keeps it at its end is told (`tellJump`). */
  take(): void;
  /** The box is the jump's and not where it goes yet: the end of the chat it still stands at is no place he came to. */
  onWay(): boolean;
  /**
   * Scrolls the box by what `aim` says, asked again once a smooth scroll is still (a row drawn again is another
   * element). One that is not smooth is there at once, and the jump is over: what scrolls next (a question's card
   * coming into view beside its passage) stands.
   */
  go(aim: JumpAim, behavior: ScrollBehavior): void;
  /** Over: a scroll on its way stops where it is, and nothing is watched any more. */
  end(): void;
  /** Over, for it cannot go there: `missing` hears why. Nothing when it was over already. */
  miss(why: RowMissing): void;
}

/**
 * Starts a jump in `box`, from the press that asks for it. `gone`: the chat is somewhere else's to place by now (it follows
 * its end again, its page is away). `missing`: told why when it cannot go where he asked.
 */
export function startJump(box: HTMLElement, gone: () => boolean, missing: (why: RowMissing) => void): JumpLanding {
  const pressedAt = pressToldAt();
  asked = { at: pressedAt, on: toldOn };
  let over = false;
  /** On its way, until the box is still. */
  let moving = false;
  let taken = false;
  let aim: JumpAim | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let mousePress: ReturnType<typeof setTimeout> | undefined;

  /** As far as the box can go. */
  const short = (): number => {
    const by = aim?.() ?? 0;
    return Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + by)) - box.scrollTop;
  };
  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    clearTimeout(mousePress);
    box.removeEventListener('scroll', onScroll);
    offBox();
    document.removeEventListener('pointerdown', onAct, true);
    document.removeEventListener('mousedown', onMouseDown, true);
    document.removeEventListener('keydown', onAct, true);
    // A scroll to where the box is ends the smooth one under way, in every engine.
    if (moving) box.scrollTo({ top: box.scrollTop, behavior: 'instant' });
  };
  const look = () => {
    moving = false;
    if (gone() || Math.abs(short()) <= LANDED_PX) { end(); return; }
    // No scroll heard of is not no scroll under way: while a slow frame holds the page up, the browser scrolls on without
    // it, and adds the way it went to whatever is written meanwhile, some frames late. The box went to its aim and past
    // it by as much (2026-12-27: up to the end of the chat, which then followed its end). So the scroll is ended first,
    // what is left is measured once the box stands where it stood a frame ago, and it is over once it stands at its aim.
    box.scrollTo({ top: box.scrollTop, behavior: 'instant' });
    let stood = NaN;
    let writes = 0;
    const finish = () => {
      if (over) return;
      if (box.scrollTop === stood) {
        const by = gone() ? 0 : short();
        if (Math.abs(by) <= LANDED_PX || writes === FINISH_WRITES) { end(); return; }
        writes += 1;
        box.scrollTo({ top: box.scrollTop + by, behavior: 'instant' });
      }
      stood = box.scrollTop;
      requestAnimationFrame(finish);
    };
    requestAnimationFrame(finish);
  };
  const onScroll = () => { if (moving) { clearTimeout(timer); timer = setTimeout(look, JUMP_QUIET_MS); } };
  // The press or key that asked for the jump is still being told (a listener added now can hear it).
  const onAct = (e: Event) => {
    if (inputPressedAt(e) <= pressedAt) return;
    // Which click of a double click it is, only the mousedown says: it comes in this same task, or never (a press that
    // something prevented), and then this was an act of his.
    if (e.type === 'pointerdown' && (e as PointerEvent).pointerType === 'mouse') { clearTimeout(mousePress); mousePress = setTimeout(end); return; }
    end();
  };
  // A first click is always an act of his, so a later one met here goes on from the press that asked for the jump: taken
  // for an act too, it stopped the jump wherever it had come to (2026-12-27).
  const onMouseDown = (e: MouseEvent) => {
    if (inputPressedAt(e) <= pressedAt) return;
    if (e.detail < 2) { end(); return; }
    clearTimeout(mousePress);
  };
  const offBox = onReaderInput(box, onAct);
  document.addEventListener('pointerdown', onAct, true);
  document.addEventListener('mousedown', onMouseDown, true);
  document.addEventListener('keydown', onAct, true);
  box.addEventListener('scroll', onScroll, { passive: true });

  const miss = (why: RowMissing) => {
    if (over) return;
    end();
    missing(why);
  };
  const when = <T,>(look: () => T | null, then: (found: T) => void, instead?: () => void, frames = DRAWN_WITHIN_FRAMES) => {
    const found = over ? null : look();
    if (found !== null) { then(found); return; }
    if (!over && frames > 0) { requestAnimationFrame(() => when(look, then, instead, frames - 1)); return; }
    if (!over) log.warn('session', 'jump: what was asked for was never drawn', { chatDrawn: box.getClientRects().length > 0 });
    miss('undrawn');
    instead?.();
  };

  return {
    wanted: () => !over,
    when: (look, then, instead) => when(look, then, instead),
    whenDrawn: (then) => when(() => (box.getClientRects().length > 0 ? true : null), then),
    take: () => { taken = true; tellJump(box); },
    onWay: () => taken && !over && (!aim || Math.abs(short()) > LANDED_PX),
    go: (to, behavior) => {
      if (over) return;
      aim = to;
      box.scrollTo({ top: box.scrollTop + short(), behavior });
      if (behavior !== 'smooth') { end(); return; }
      moving = true;
      onScroll();
    },
    end,
    miss,
  };
}
