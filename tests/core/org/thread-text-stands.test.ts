/**
 * A card compares each of its texts with every other one: the words no reply records with every reply, a summary with every answer.
 * Reading both texts whole for each pair held the server for a quarter of a second in one write of a thread (2026-12-27). So a
 * comparison rules a pair out before it reads it, and says what the whole reading says.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { says, standsIn } from '../../../src/core/org/thread-text-stands.js';
import { statusItemsOf, type Status5Thread } from '../../../src/core/org/thread-status5.js';
import { unrecordedOf } from '../../../src/core/org/thread-unrecorded.js';
import { clipTo, CUT_MARK, STORE_CUT_CAPS } from '../../../src/core/org/thread-answer-max.js';

afterEach(() => vi.restoreAllMocks());

/** `n` texts of one card, each its own words, about 2,000 characters of them. */
const text = (kind: string, i: number): string =>
  `${kind} ${i} is about bed ${i * 7}.\n\n` + Array.from({ length: 40 }, (_, k) => `The ${kind} for plot ${i}-${k} says the soil was turned.`).join('\n');
const at = (i: number): string => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();

/** A card of `n` requests, each with an answer kept on his message that no reply of the card records, and a reply of other words. */
const card = (n: number): Status5Thread => ({
  id: 'th-000000000001', title: 'Beds', state: 'wip', createdAt: at(0), updatedAt: at(3 * n),
  messages: Array.from({ length: n }, (_, i) => ({
    id: `tm-${String(i).padStart(12, '0')}`, at: at(3 * i), text: `How is bed ${i}?`, req: i + 1,
    answer: { text: text('answer', i), at: at(3 * i + 1) },
    replies: [{ id: `rp-${String(i).padStart(12, '0')}`, name: `rp-${String(i).padStart(12, '0')}`, kind: 'update', from: 'summary', at: at(3 * i + 2), filedAt: at(3 * i + 2), text: text('reply', i) }],
  })),
} as unknown as Status5Thread);

/** The characters every replace() was given while `run` ran: what reading a text whole costs. */
function charactersRead(run: () => unknown): number {
  let read = 0;
  const real = String.prototype.replace;
  const spy = vi.spyOn(String.prototype, 'replace').mockImplementation(function (this: string, ...a: unknown[]) {
    read += this.length;
    return (real as (...x: unknown[]) => string).apply(this, a);
  } as typeof real);
  run();
  spy.mockRestore();
  return read;
}

describe('comparing the texts of a card', () => {
  it('finds the words no reply records, one for each request', () => {
    expect(unrecordedOf(card(6) as Parameters<typeof unrecordedOf>[0])).toHaveLength(6);
  });

  it('reads each text a few times at most, however many others the card holds', () => {
    const n = 60, whole = n * (text('answer', 1).length + text('reply', 1).length);
    // Reading both texts of every pair gives several hundred times all the words of this card.
    expect(charactersRead(() => statusItemsOf(card(n)))).toBeLessThan(4 * whole);
  });

  it('reads neither text of a pair that shares no words', () => {
    const [a, b] = [text('answer', 1), text('reply', 2)];
    expect(charactersRead(() => [standsIn(a, b), says(a, b)])).toBe(0);
  });
});

describe('a pair ruled out early is one the whole reading rules out', () => {
  const whole = 'The bed is dry.\n\n- Water it at dawn.\n- Do **not** dig.  It is\tcold. \u82b1\u5df2\u7ecf\u6d47\u6c34\u3002\u660e\u5929\u518d\u770b\u3002';
  it.each([
    ['the same words', whole, true],
    ['the same words, spaced another way', ` ${whole.replace(/\s+/g, ' \n ')}\u00a0`, true],
    ['a sentence', 'The bed is dry.', true],
    ['a bullet', 'Water it at dawn.', true],
    ['two lines of it', 'Water it at dawn. - Do **not** dig.', true],
    ['a sentence whose spaces are others there', 'It is cold.', true],
    ['a Chinese sentence', '\u660e\u5929\u518d\u770b\u3002', true],
    ['a part of a sentence', 'is dry', false],
    ['a part of a word', 'dry. Wat', false],
    ['other words', 'The bed is wet.', false],
    ['nothing', '', false],
    ['only spaces', ' \n ', false],
  ])('%s', (_name, part, stands) => { expect(standsIn(part, whole)).toBe(stands); });

  it('knows a text by the store\u2019s own cut of it, one unbroken run of characters too', () => {
    const cap = Math.min(...STORE_CUT_CAPS);
    for (const long of [text('answer', 3).repeat(4), '\u6c34'.repeat(cap + 500)]) {
      const cut = clipTo(long, cap);
      expect(cut.endsWith(CUT_MARK)).toBe(true);
      expect([says(long, cut), standsIn(cut, long), standsIn(`${cut} \n`, long)]).toEqual([true, true, true]);
      expect(standsIn(cut.replace(/^./, 'x'), long)).toBe(false);
    }
  });
});
