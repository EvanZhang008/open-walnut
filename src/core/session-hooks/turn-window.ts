/**
 * The running turn's messages so far, for a reader outside the hooks (the check before the turn's
 * end, org/reply-card-stop.ts): the dispatcher's own window (derive/session.ts peekTurnWindow, read
 * and never taken), registered when the dispatcher is set (index.ts setSessionHookDispatcher). Kept
 * apart and import-free so that reader never loads the hooks themselves. None registered: no messages.
 */

/** A line the CLI took during the turn (derive/turn-marks.ts): the queue rows it carried, its place in the turn's order, and when (ms). */
export interface TurnTake { rowIds: readonly string[]; seq: number; at: number }

export interface TurnWindow {
  /** The turn's messages so far, oldest first, each with its place in the turn's order (0: unknown, read as before every take). */
  messages: ReadonlyArray<{ text: string; seq: number }>;
  /** The lines the CLI took since the window opened, oldest first. */
  takes: readonly TurnTake[];
  /** The queue rows of the line that began the turn (written before anything of it was seen); none when unknown. */
  opening: readonly string[];
}

export const NO_TURN_WINDOW: TurnWindow = { messages: [], takes: [], opening: [] };

let peek: ((sessionId: string) => TurnWindow) | null = null;

/** The dispatcher's window, or none (a server with no hooks, a test). */
export function setTurnWindow(fn: ((sessionId: string) => TurnWindow) | null): void {
  peek = fn;
}

/** `sessionId`'s running turn so far; an empty one when no window is registered. */
export function turnWindowOf(sessionId: string): TurnWindow {
  return peek?.(sessionId) ?? NO_TURN_WINDOW;
}
