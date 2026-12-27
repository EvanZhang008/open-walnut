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
 * a pin on a message still to load took him away from the one he had pressed since).
 *
 * The jump scrolls smoothly, over tens of thousands of px in a long chat, and any write of the box's
 * offset on the way stops it there: rows that a pass already on its way draws above (the render
 * window's step, a slow history read) are made up for by such a write. So once the box is still, the
 * jump looks: a message or a passage that is not where it was sent is gone to at once. Once, never
 * again after that: what grows late around it once it landed is the reader's place to hold
 * (reader-anchor.ts).
 */
import { inputPressedAt } from '@/utils/input-time';
import { onReaderInput } from '@/utils/reader-hold-input';
import { chatRoom, jumpBlock, roomMiddleShift, type Edges } from '@/utils/chat-room';
import { READER_SCROLL_EVENT } from './phone-session-layer';

/** The box is still once no scroll came for this long. */
export const JUMP_QUIET_MS = 150;
/** Off its place by no more than this, it has landed (the box scrolls in whole px). */
const LANDED_PX = 2;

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
   * Scrolls the box by what `aim` says, asked again once a smooth scroll is still (a row drawn again is another
   * element). One that is not smooth is there at once, and the jump is over: what scrolls next (a question's card
   * coming into view beside its passage) stands. `once`: an offset he goes back to, which no row keeps: not asked again.
   */
  go(aim: JumpAim, behavior: ScrollBehavior, once?: boolean): void;
  /** Over: a scroll on its way stops where it is, and nothing is watched any more. */
  end(): void;
}

/** Starts a jump in `box`, at the press. `gone`: the chat is somewhere else's to place by now (it follows its end again, its page is away). */
export function startJump(box: HTMLElement, gone: () => boolean): JumpLanding {
  const startedAt = performance.now();
  let over = false;
  /** On its way, until the box is still. */
  let moving = false;
  let aim: JumpAim | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** As far as the box can go. */
  const short = (): number => {
    const by = aim?.() ?? 0;
    return Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + by)) - box.scrollTop;
  };
  const end = () => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    box.removeEventListener('scroll', onScroll);
    offBox();
    document.removeEventListener('pointerdown', onAct, true);
    document.removeEventListener('keydown', onAct, true);
    // A scroll to where the box is ends the smooth one under way, in every engine.
    if (moving) box.scrollTo({ top: box.scrollTop, behavior: 'instant' });
  };
  const look = () => {
    moving = false;
    const by = gone() ? 0 : short();
    end();
    if (Math.abs(by) > LANDED_PX) box.scrollTo({ top: box.scrollTop + by, behavior: 'instant' });
  };
  const onScroll = () => { if (moving) { clearTimeout(timer); timer = setTimeout(look, JUMP_QUIET_MS); } };
  // The press or key that asked for the jump is still being told (a listener added now can hear it).
  const onAct = (e: Event) => { if (inputPressedAt(e) > startedAt) end(); };
  const offBox = onReaderInput(box, onAct);
  document.addEventListener('pointerdown', onAct, true);
  document.addEventListener('keydown', onAct, true);
  box.addEventListener('scroll', onScroll, { passive: true });

  return {
    wanted: () => !over,
    go: (to, behavior, once) => {
      if (over) return;
      aim = to;
      box.scrollTo({ top: box.scrollTop + short(), behavior });
      if (behavior !== 'smooth') { end(); return; }
      moving = true;
      if (once) aim = null;
      onScroll();
    },
    end,
  };
}
