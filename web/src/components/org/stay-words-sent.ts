/**
 * The words a decision held by his reply says beside his own words while it stays greyed
 * (stay-said.tsx): whether they went. English UI text.
 */

/** The server took his reply. */
export const SENT_WORD = 'Sent';
/** His reply is on its way to the server. */
export const SENDING_WORD = 'Sending';

/** How many pictures went with his words: "1 picture", "3 pictures". Pure. */
export function picturesWord(n: number): string {
  return `${n} picture${n === 1 ? '' : 's'}`;
}
