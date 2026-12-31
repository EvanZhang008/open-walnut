/**
 * The `cards` of a chat row (src/lib/reply-card-places.ts): which part of the row's own `text` is which
 * thread's, in UTF-16 offsets. Each case strips the reply as the history parse does and reads the words
 * back by the offsets, so a wrong unit or a shifted line shows as wrong words.
 */
import { describe, expect, it } from 'vitest';
import { cardOpenLine } from '../../src/lib/card-tag.js';
import { splitInternalLines } from '../../src/lib/internal-lines.js';
import { replyCardPlaces } from '../../src/lib/reply-card-places.js';

const A = 'th-a1b2c3d4e5f6';
const B = 'th-0f1e2d3c4b5a';
const end = (id: string, state = 'answered') => `<walnut-card thread="${id}" state="${state}" latest="Seeds are in"/>`;
const reply = (...lines: string[]) => lines.join('\n');

/** The row's text of `written`, and each card's words cut out of it. */
function read(written: string, text = splitInternalLines(written).text) {
  const cards = replyCardPlaces(written, text);
  return { text, cards, words: cards?.map((c) => [c.thread, ...[c, ...(c.also ?? [])].map((r) => text.slice(r.from, r.to))]) };
}

describe('replyCardPlaces', () => {
  it('two parts, and the words outside them are in no card', () => {
    const r = read(reply('Two things.', '', cardOpenLine(A), 'The beds are dug.', '', '- north', '- south', end(A), '', cardOpenLine(B), 'The gate is oiled.', end(B), '', 'That is all.'));
    expect(r.words).toEqual([[A, 'The beds are dug.\n\n- north\n- south'], [B, 'The gate is oiled.']]);
    expect(r.text).not.toContain('walnut-card');
  });

  it('one part with no opening line is the words above its line', () => {
    const r = read(reply('The beds are dug.', '', 'Water them tonight.', '', end(A)));
    expect(r.cards).toEqual([{ thread: A, from: 0, to: r.text.length }]);
  });

  it('a part whose closing line never came is a card from its opening on', () => {
    expect(read(reply('First.', '', cardOpenLine(A), 'The beds are dug.')).words).toEqual([[A, 'The beds are dug.']]);
  });

  it('offsets are UTF-16 units, with Chinese words and an emoji before the part', () => {
    const before = '\u5148\u8bf4\u4e00\u53e5 \u{1F331}';
    const part = '\u82b1\u575b\u6316\u597d\u4e86\u3002';
    const r = read(reply(before, '', cardOpenLine(A), part, end(A)));
    expect(r.words).toEqual([[A, part]]);
    expect(r.cards![0]!.from).toBe(before.length + r.text.slice(before.length).indexOf(part));
  });

  it('the same line in both parts is found in each, in order', () => {
    const r = read(reply(cardOpenLine(A), 'Done.', end(A), '', cardOpenLine(B), 'Done.', end(B)));
    expect(r.words).toEqual([[A, 'Done.'], [B, 'Done.']]);
    expect(r.cards![1]!.from).toBeGreaterThan(r.cards![0]!.to);
  });

  it('a thread written about twice is one card, its later words in `also` past the other thread', () => {
    const r = read(reply(cardOpenLine(A), 'The beds are dug.', end(A), '', cardOpenLine(B), 'The gate is oiled.', end(B), '', cardOpenLine(A), 'And watered.', end(A)));
    expect(r.words).toEqual([[A, 'The beds are dug.', 'And watered.'], [B, 'The gate is oiled.']]);
  });

  it('a text cut by the clip keeps the parts it still holds, and ends the last at the cut', () => {
    const written = reply(cardOpenLine(A), 'The beds are dug.', end(A), '', cardOpenLine(B), 'The gate is oiled and painted.', end(B));
    expect(read(written, 'The beds are dug.\n\nThe gate is\u2026').words).toEqual([[A, 'The beds are dug.'], [B, 'The gate is\u2026']]);
    expect(read(written, 'The beds are\u2026').words).toEqual([[A, 'The beds are\u2026']]);
  });

  // The phone draws a saved row by these cuts: a line the server files without its wrong part is a card here too, so its words are not plain in the chat beside the card.
  it('a line with a wrong part is its card without that part, and a line nothing can be read of is none', () => {
    const stray = `<walnut-card thread="${A}" state="done" latest="Seeds are in" colour="green"/>`;
    expect(read(reply('The beds are dug.', stray)).words).toEqual([[A, 'The beds are dug.']]);
    expect(read(reply('The beds are dug.', `<walnut-card thread="${A}" state="finished" latest="Seeds are in"/>`)).words).toEqual([[A, 'The beds are dug.']]);
    expect(read(reply('The beds are dug.', `<walnut-card thread="${A}" state="done latest="Seeds are in"/>`)).cards).toBeUndefined();
  });

  it('says nothing for a reply with no card line, and for a text that is not this reply', () => {
    expect(replyCardPlaces('The beds are dug.', 'The beds are dug.')).toBeUndefined();
    expect(replyCardPlaces(undefined, 'The beds are dug.')).toBeUndefined();
    expect(replyCardPlaces(reply('The beds are dug.', end(A)), 'Other words.')).toBeUndefined();
    // A line that only moves a state has no words of its own.
    expect(replyCardPlaces(end(A), '')).toBeUndefined();
  });
});
