/** What a surface's run of the leave motion (leave-motion.ts) offers, and the options it takes. */
import type { Removed } from './leave-motion-parts';
import type { WentOf } from './leave-motion-stay';

export interface LeaveMotion {
  readonly root: HTMLElement;
  /** Put back what React just removed: called in the owner's commit, ahead of its scroll keeper. */
  flush(): void;
  /** A copy of a card that went is still drawn here (its close or its stay plays on). */
  busy(): boolean;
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
 * once its close is over (`onIdle`; a list's run tells it too, as its last copy goes). `order`: when a card leaves the flow (LeaveOrder); a surface's
 * run is always 'at-cover'.
 */
export interface LeaveOptions { surface?: boolean; onIdle?: () => void; order?: LeaveOrder; went?: WentOf }
/**
 * 'early': as its fade starts, the cards below held where they stand by a transform until
 * their glide (leave-motion-run.ts armFlip); 'at-cover': once its fade made it faint, the cards below
 * gliding at once. Every caller names its own (tests/web/thread-close-motion-guard.test.ts).
 */
export type LeaveOrder = 'early' | 'at-cover';
