/**
 * The running turn's messages so far, for a reader outside the hooks (the check before the turn's
 * end, org/reply-card-stop.ts): the dispatcher's own window (derive/session.ts peekTurnWindow, read
 * and never taken), registered when the dispatcher is set (index.ts setSessionHookDispatcher). Kept
 * apart and free of code imports so that reader never loads the hooks themselves. None registered: no messages.
 */

import type { TurnWindow } from './types.js';
export type { TurnTake, TurnWindow } from './types.js';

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
