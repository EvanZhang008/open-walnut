/**
 * Trigger fires whose message was held for a moving task and has landed since (by message id): where
 * they are now. A move can end between the send and the write of the fire's record: the record then
 * reads it here, inside its own lock, in place of "held" that nobody would correct later.
 * In memory: the send and its record are one process's work.
 */
const MAX = 500;
const landed = new Map<string, string>();

export function noteFiresLanded(messageIds: readonly string[], sessionId: string): void {
  for (const id of messageIds) { landed.delete(id); landed.set(id, sessionId); }
  for (const id of landed.keys()) { if (landed.size <= MAX) break; landed.delete(id); }
}

export function landedIn(messageId: string | undefined): string | undefined {
  return messageId ? landed.get(messageId) : undefined;
}

/** What the record of a held fire says once it landed. */
export const landedSummary = (sessionId: string) => `sent to session ${sessionId} when its task's move ended`;
