/** The earlier note under a card's summary: its label, and the summary as its own words and that note. A leaf, for every reader of those words. Pure. */

/** The label of the earlier note a card keeps under newer words (thread-one-matter.ts withEarlier, the reply's own: cardView). */
export const EARLIER_LABEL = { en: '**Earlier on this card:**', zh: '**\u8fd9\u5f20\u5361\u4e4b\u524d\uff1a**' } as const;
/** The label in the card's own language. Pure. */
export const earlierHeadFor = (main: string, before: string): string => (/[\u4e00-\u9fff]/.test(`${main}${before}`) ? EARLIER_LABEL.zh : EARLIER_LABEL.en);
const escaped = (s: string): string => s.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
/** An earlier note's head (EARLIER_LABEL) with the blank line above it and the white space after it, a space as Walnut writes it or a line break as a node may: built from the label, so the readers cannot drift from the writer. */
const EARLIER_HEAD = `\\n\\n(?:${Object.values(EARLIER_LABEL).map(escaped).join('|')})(?:\\s+|$)`;
/** The note an earlier write left at a summary's end, either language, to the end (the one pattern: thread-one-matter.ts reads it too). */
export const EARLIER_NOTE = new RegExp(`${EARLIER_HEAD}[\\s\\S]*$`);
/** Every earlier note's head in a summary (a note may hold an older one). */
export const EARLIER_HEADS = new RegExp(EARLIER_HEAD, 'g');
/** The earlier notes at a summary's end, each whole and without its head, the newest first: a note is one message, its paragraphs together. Pure. */
export const notesIn = (summary: string): string[] => (EARLIER_NOTE.exec(summary)?.[0].split(EARLIER_HEADS) ?? []).map((x) => x.trim()).filter(Boolean);
/**
 * A summary as its own words and the earlier note written into its end (a card written by the
 * older writers keeps the note inside `reply`): `note` its words, the heads taken off; none when it
 * holds no note. Pure.
 */
export function splitEarlier(summary: string): { head: string; note?: string } {
  const m = EARLIER_NOTE.exec(summary);
  if (!m) return { head: summary.trim() };
  const note = m[0].replace(EARLIER_HEADS, '\n\n').trim();
  return { head: summary.slice(0, m.index).trim(), ...(note ? { note } : {}) };
}
