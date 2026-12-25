/**
 * The line that names a merged thread in the words saying what its merge left open: written by
 * thread-merge-left.ts, read by the next merge (thread-merge-carry.ts) and by the web card, which gives
 * every other merge a line of its own (web thread-merged-in-model.ts). Browser-safe and pure.
 */
export interface LeftFrom { id: string; title?: string }

/** The last line of those words: the thread they came from, its title a link. */
export const mergedFromLine = (from: LeftFrom): string =>
  `Merged in: [${(from.title?.replace(/\s+/g, ' ').trim() || from.id).replace(/[\\[\]]/g, '\\$&')}](thread:${from.id})`;

/** A line of `text` names `id` so, or as it was written before 2026-12-25 (`From "Title" (id)`). */
export const namesMerged = (text: string, id: string): boolean => text.split('\n').some((l) =>
  (l.startsWith('Merged in: [') && l.includes(`(thread:${id})`)) || (l.startsWith('From "') && l.includes(`(${id})`)));
