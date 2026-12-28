/** What the node said on a card, asked through the one module that knows where the words are kept (src/core/org/thread-said.ts). */
import { describe, expect, it } from 'vitest';
import { answerTo, cardSays } from '../../../src/core/org/thread-said.js';

const AT = '2026-12-01T10:00:00.000Z';

describe('answerTo', () => {
  it('gives the kept answer: its words, time, session, whether it was cut, and the tasks it handed on to', () => {
    expect(answerTo({ answer: { text: 'It is fixed.', at: AT, sid: 's-1', clipped: true, handedTo: ['t-2'] } }))
      .toEqual({ text: 'It is fixed.', at: AT, sid: 's-1', clipped: true, handedTo: ['t-2'] });
  });
  it('is undefined when the node has not answered, and leaves out what the answer does not have', () => {
    expect(answerTo({})).toBeUndefined();
    expect(answerTo({ answer: { text: 'Yes.', at: AT } })).toEqual({ text: 'Yes.', at: AT });
  });
  it('reads a stored row nobody checked without throwing', () => {
    expect(answerTo({ answer: { text: 3 } } as never)).toBeUndefined();
    expect(answerTo({ answer: { text: 'Old.' } } as never)).toEqual({ text: 'Old.', at: '' });
  });
});

describe('cardSays', () => {
  it('gives the words the card stands on with their time and session', () => {
    expect(cardSays({ reply: 'The build is green.', replyAt: AT, reply_sid: 's-1' })).toEqual({ text: 'The build is green.', at: AT, sid: 's-1' });
  });
  it('is undefined on a card with no words, and has no time on a card from before summaries had one', () => {
    expect(cardSays({})).toBeUndefined();
    expect(cardSays({ reply: '' })).toBeUndefined();
    expect(cardSays({ reply: 'Old.' })).toEqual({ text: 'Old.', at: '' });
  });
});
