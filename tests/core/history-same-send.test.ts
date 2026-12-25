import { describe, it, expect } from 'vitest';
import { isSameSend, withoutHeldSends, olderNotHeld, rowIdentity, SAME_SEND_SKEW_MS } from '../../src/core/history-same-send.js';

const at = (ms: number) => new Date(Date.UTC(2026, 10, 17, 22, 2, 45) + ms).toISOString();
const send = (ms: number, text = 'show me the summary') => ({ msgId: `queue-${at(ms)}`, role: 'user', text, timestamp: at(ms) });

describe('isSameSend', () => {
  it('one send: queue rows of the same text within the skew', () => {
    expect(isSameSend(send(0), send(-3))).toBe(true);
    expect(isSameSend(send(0), send(SAME_SEND_SKEW_MS))).toBe(true);
  });
  it('not one send: another text, too far apart, not a queue row, not a user row', () => {
    expect(isSameSend(send(0), send(0, 'other'))).toBe(false);
    expect(isSameSend(send(0), send(SAME_SEND_SKEW_MS + 1))).toBe(false);
    expect(isSameSend(send(0), { ...send(0), msgId: 'u-1' })).toBe(false);
    expect(isSameSend(send(0), { ...send(0), role: 'assistant' })).toBe(false);
  });
});

describe('withoutHeldSends', () => {
  it('drops the older read\'s copy of a send the newer one holds, and nothing else', () => {
    const older = [{ msgId: 'a', role: 'assistant', text: 'x', timestamp: at(-9_000) }, send(0)];
    expect(withoutHeldSends(older, [send(-2)]).map((m) => m.msgId)).toEqual(['a']);
    expect(withoutHeldSends(older, [])).toBe(older);
  });
});

describe('rowIdentity', () => {
  it('is the id, the time and the role; a row with no id has none', () => {
    expect(rowIdentity({ msgId: 'a', role: 'assistant', timestamp: at(0) })).toBe(`a|${at(0)}|assistant`);
    expect(rowIdentity({ msgId: 'a' })).toBe('a||');
    expect(rowIdentity({ role: 'user', timestamp: at(0) })).toBeUndefined();
  });
});

describe('olderNotHeld', () => {
  const row = (id: string, ms: number, role = 'assistant') => ({ msgId: id, role, text: `words of ${id}`, timestamp: at(ms) });

  it('drops a row the newer read holds under the same identity: a line written again further down', () => {
    const older = [row('a', 0), row('b', 1_000), row('c', 2_000)];
    const newer = [row('x', 9_000), row('b', 1_000), row('c', 2_000), row('y', 10_000)];
    expect(olderNotHeld(older, newer).map((m) => m.msgId)).toEqual(['a']);
  });

  it('drops a send the newer read holds where it was taken, named a few ms apart', () => {
    const older = [row('a', 0), send(0), send(4_000, 'and one more')];
    const newer = [send(-1), { ...send(4_000, 'and one more') }, row('z', 9_000)];
    expect(olderNotHeld(older, newer).map((m) => m.msgId)).toEqual(['a']);
  });

  it('keeps the two halves of a message a read\'s start cut: one id, two times', () => {
    const older = [row('m', 0)];
    expect(olderNotHeld(older, [row('m', 700)])).toEqual(older);
  });

  it('keeps a row with no id, and a row of the same id in another role', () => {
    const noId = { role: 'user', text: 'no id', timestamp: at(0) };
    const older = [noId, row('a', 0, 'user')];
    expect(olderNotHeld(older, [{ ...noId }, row('a', 0, 'assistant')])).toEqual(older);
  });

  it('answers the older rows themselves when the newer read holds none of them', () => {
    const older = [row('a', 0), row('b', 1_000)];
    expect(olderNotHeld(older, [row('c', 2_000)])).toBe(older);
    expect(olderNotHeld(older, [])).toBe(older);
    expect(olderNotHeld([], [row('c', 2_000)])).toEqual([]);
  });
});
