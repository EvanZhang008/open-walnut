/**
 * Which chats had a question map, and which an open review column, when this device loaded them last.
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
const MAP_KEY = 'walnut:thread-map-seen.v1';
/**
 * The same for the review column of a chat in full screen (hooks/useReviewSidebar.ts), which takes 320 px beside the text.
 * It shows while a card of its is on the page, and it is what has the chat draw the older rows its cards stand beside. A
 * chat loaded anew draws its last rows only: with every question above those, no column, so no older rows, so no column.
 */
const REVIEW_KEY = 'walnut:thread-review-seen.v1';
/** Chats remembered, the one shown longest ago dropped first. */
const MAX = 200;

const all: Array<{ forget: () => void }> = [];
function chatsSeen(key: string) {
  let held: string[] | null = null;
  /** Null: storage is off. */
  const stored = (): string[] | null => {
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(kept) ? kept.filter((id): id is string => typeof id === 'string') : [];
    } catch { return null; }
  };
  const had = (sessionId: string): boolean => (held ??= stored() ?? []).includes(sessionId);
  const note = (sessionId: string, has: boolean): void => {
    if (had(sessionId) === has && (!has || held!.at(-1) === sessionId)) return;
    // Read again: another window writes here too.
    const others = (stored() ?? held!).filter((id) => id !== sessionId);
    held = has ? [...others, sessionId].slice(-MAX) : others;
    try { localStorage.setItem(key, JSON.stringify(held)); } catch { /* full or off: this page's own copy stands */ }
  };
  all.push({ forget: () => { held = null; } });
  return { had, note };
}

const maps = chatsSeen(MAP_KEY), reviews = chatsSeen(REVIEW_KEY);
export const hadThreadMap = maps.had;
/** The chat is loaded: whether it draws a map at its next load too. */
export const noteThreadMap = maps.note;
export const hadReviewColumn = reviews.had;
/** The chat is loaded and in full screen: whether its review column is open. */
export const noteReviewColumn = reviews.note;

/** For tests: nothing read yet. */
export function forgetThreadMapsForTest(): void { for (const x of all) x.forget(); }
