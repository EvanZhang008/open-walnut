/**
 * The running turn's messages so far, for a reader outside the hooks (the check before the turn's
 * end, org/reply-card-stop.ts): the dispatcher's own window (derive/session.ts peekTurnReplies, read
 * and never taken), registered when the dispatcher is set (index.ts setSessionHookDispatcher). Kept
 * apart and import-free so that reader never loads the hooks themselves. None registered: no messages.
 */
let peek: ((sessionId: string) => string[]) | null = null;

/** The dispatcher's window, or none (a server with no hooks, a test). */
export function setTurnWindow(fn: ((sessionId: string) => string[]) | null): void {
  peek = fn;
}

/** The messages of `sessionId`'s running turn so far, oldest first; none when no window is registered. */
export function turnMessagesSoFar(sessionId: string): string[] {
  return peek?.(sessionId) ?? [];
}
