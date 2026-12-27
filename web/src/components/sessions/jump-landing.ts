/**
 * A jump to a row of a session chat, from the press until the row stands where the jump puts it.
 *
 * The jump scrolls smoothly, over tens of thousands of px in a long chat, and any write of the box's
 * offset on the way stops it there: rows that a pass already on its way draws above (the render
 * window's step, a slow history read) are made up for by such a write. So once the box is still, the
 * jump looks: a row that is not where it was sent is gone to at once. Once, never again after that:
 * what grows late around a row that landed is the reader's place to hold (reader-anchor.ts).
 *
 * The reader's own act ends it, from the press on: his wheel or finger on the chat, a key, a press
 * anywhere on the page. The chat is his then, and the jump moves it no more.
 */
import { onReaderInput } from '@/utils/reader-hold-input';
import { chatRoom, jumpBlock, roomMiddleShift } from '@/utils/chat-room';
import { READER_SCROLL_EVENT } from './phone-session-layer';

/** The box is still once no scroll came for this long. */
export const JUMP_QUIET_MS = 150;
/** Off its place by no more than this, a row has landed (the box scrolls in whole px). */
const LANDED_PX = 2;

/**
 * The box is a jump's: whatever keeps a chat at its end hears it, as it hears the find bar and the phone's title tap.
 * Untold, the pin of a chat still loading (load-bottom-pin.ts) put the box back at its end in the next frame, and so did
 * the chase of a box just laid out (useLineAnchor.ts): the first press on an older message left the chat some 20,900 px
 * from the row it had marked (2026-12-27).
 */
export function tellJump(box: HTMLElement): void { box.dispatchEvent(new Event(READER_SCROLL_EVENT)); }

/** How far `box` still has to scroll for `row` to stand where a jump puts it, as far as the box can go. */
export function jumpShortBy(box: HTMLElement, row: Element): number {
  const room = chatRoom(box);
  const r = row.getBoundingClientRect();
  const by = jumpBlock(row, box) === 'start' ? r.top - room.top : roomMiddleShift(r, room);
  const to = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, box.scrollTop + by));
  return to - box.scrollTop;
}

export interface JumpLanding {
  /** Whether the jump may still move the chat: not once the reader acted, or another jump began. */
  wanted(): boolean;
  /** The jump scrolls to the row `find` gives, asked again as the box is still: drawn again, it is another element. */
  scrolling(find: () => Element | null): void;
  /** Over: nothing is watched any more. */
  end(): void;
}

/** Starts a jump in `box`, at the press. `gone`: the chat is somewhere else's to place by now (it follows its end again, its page is away). */
export function startJump(box: HTMLElement, gone: () => boolean): JumpLanding {
  const startedAt = performance.now();
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let find: (() => Element | null) | null = null;
  const end = () => {
    over = true;
    clearTimeout(timer);
    box.removeEventListener('scroll', onScroll);
    offBox();
    document.removeEventListener('pointerdown', onAct, true);
    document.removeEventListener('keydown', onAct, true);
  };
  const look = () => {
    const row = find?.();
    end();
    if (!row || gone() || Math.abs(jumpShortBy(box, row)) <= LANDED_PX) return;
    row.scrollIntoView({ behavior: 'auto', block: jumpBlock(row, box) });
  };
  const onScroll = () => { if (find) { clearTimeout(timer); timer = setTimeout(look, JUMP_QUIET_MS); } };
  // The press or key that asked for the jump is still being told (a listener added now can hear it).
  const onAct = (e: Event) => { if (e.timeStamp > startedAt) end(); };
  const offBox = onReaderInput(box, onAct);
  document.addEventListener('pointerdown', onAct, true);
  document.addEventListener('keydown', onAct, true);
  box.addEventListener('scroll', onScroll, { passive: true });
  return {
    wanted: () => !over,
    scrolling: (row) => { if (over) return; find = row; onScroll(); },
    end,
  };
}
