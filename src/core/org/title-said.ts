/**
 * Whether two texts a card draws are one and the same: the one rule by which a title, its question, its one line and a box
 * are not drawn twice (web thread-tldr.ts, thread-decision-words.ts; request-groups.ts, which the phone is served from).
 * Character for character as drawn: Markdown's heading and emphasis marks and the spacing at a line break are no words.
 * What a longer or reworded text means is never read: a line that may only repeat another is shown, since a repeat costs a
 * glance and a hidden word is lost. Pure, browser-safe.
 */
const flat = (s: string): string => s.replace(/^[ \t]*#{1,6}[ \t]+/gm, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
export const sameWords = (a: string | null | undefined, b: string | null | undefined): boolean => !!a?.trim() && !!b?.trim() && flat(a) === flat(b);
