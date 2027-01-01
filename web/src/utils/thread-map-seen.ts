/**
 * Which chats had a question map when this device loaded them last.
 *
 * The map narrows the chat's text (a gutter beside the rows, or the rail's step), and what it is drawn from, the
 * chat's questions, comes with the chat's record, after the rows a page loaded anew draws from its own copy. Without
 * this the rows were drawn wide first and wrapped again when the record came, under the reader's eyes: a chat read a
 * little over its end was too short until then for the line to stand where it was read, and every line further up moved.
 * So the map's room is kept from the chat's first draw (useThreadMapLayout), by this alone; what the map shows is never
 * read from here. It is about a LOAD, not about the chat: one whose questions are all in rows older than a load brings
 * draws no map until he asks for those, and is not remembered for the map it has then. Remembered, it would be given an
 * empty strip at each load, and wrap again as the strip went.
 */
const KEY = 'walnut:thread-map-seen.v1';
/** Chats remembered, the one shown longest ago dropped first. */
const MAX = 200;

let held: string[] | null = null;
/** Null: storage is off. */
function stored(): string[] | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : [];
  } catch { return null; }
}

export function hadThreadMap(sessionId: string): boolean {
  held ??= stored() ?? [];
  return held.includes(sessionId);
}

/** The chat is loaded: whether it draws a map at its next load too. */
export function noteThreadMap(sessionId: string, has: boolean): void {
  if (hadThreadMap(sessionId) === has && (!has || held!.at(-1) === sessionId)) return;
  // Read again: another window writes here too.
  const others = (stored() ?? held!).filter((id) => id !== sessionId);
  held = has ? [...others, sessionId].slice(-MAX) : others;
  try { localStorage.setItem(KEY, JSON.stringify(held)); } catch { /* full or off: this page's own copy stands */ }
}

/** For tests: nothing read yet. */
export function forgetThreadMapsForTest(): void { held = null; }
