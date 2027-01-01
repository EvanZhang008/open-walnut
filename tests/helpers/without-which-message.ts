/**
 * A made-up card, or anything that holds one, without the record of which stored message its words are (src/core/org/which-message.ts). Every write and
 * every read of the store says it, so a test of anything else compares two cards without it.
 */
export const withoutWhichMessage = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x), (k, v) => (k === 'whichMessage' ? undefined : v)))
