/**
 * Unit test: peer-throttle — hub-side rate limiting for peers.send.
 *
 * Covers (plan §8):
 * - the 11th send in the rolling window is refused with a correct retryAfterMs
 * - the window sliding past old sends frees slots again
 * - one send tried twice: the same message id, or, with no id, the same bytes seconds apart;
 *   the same words under a new id are a new message, held only by the window's cap
 * - different senders do not affect each other
 */
import { describe, it, expect } from 'vitest';
import {
  PeerThrottle,
  PEER_SEND_WINDOW_MS,
  PEER_SEND_MAX_PER_WINDOW,
  PEER_DUP_WINDOW_MS,
  PEER_PENDING_CAP,
} from '../../../src/core/peers/peer-throttle.js';
import { RETRY_WINDOW_MS } from '../../../src/core/send-retry.js';

function makeThrottle(start = 1_000_000): { throttle: PeerThrottle; tick: (ms: number) => void } {
  let now = start;
  const throttle = new PeerThrottle(() => now);
  return { throttle, tick: (ms) => { now += ms; } };
}

describe('PeerThrottle — per-sender rolling window', () => {
  it('admits up to the cap and refuses the next send', () => {
    const { throttle, tick } = makeThrottle();
    for (let i = 0; i < PEER_SEND_MAX_PER_WINDOW; i++) {
      expect(throttle.admit('sender', `target-${i}`, `msg ${i}`).allowed).toBe(true);
      tick(100);
    }
    const refused = throttle.admit('sender', 'target-x', 'one too many');
    expect(refused.allowed).toBe(false);
  });

  it('reports retryAfterMs as the time until the oldest send leaves the window', () => {
    const { throttle, tick } = makeThrottle();
    // First send at t0, then 9 more spread over 900ms.
    for (let i = 0; i < PEER_SEND_MAX_PER_WINDOW; i++) {
      throttle.admit('sender', `target-${i}`, `msg ${i}`);
      tick(100);
    }
    // now = t0 + 1000; oldest send (t0) frees its slot at t0 + WINDOW.
    const refused = throttle.admit('sender', 'target-x', 'extra');
    expect(refused.allowed).toBe(false);
    if (!refused.allowed) {
      expect(refused.retryAfterMs).toBe(PEER_SEND_WINDOW_MS - 1000);
      // The sender's rate, not a repeat.
      expect(refused.repeat).toBeUndefined();
      expect(refused.duplicate).toBeUndefined();
    }
  });

  it('frees slots once the window slides past old sends', () => {
    const { throttle, tick } = makeThrottle();
    for (let i = 0; i < PEER_SEND_MAX_PER_WINDOW; i++) {
      throttle.admit('sender', `target-${i}`, `msg ${i}`);
    }
    expect(throttle.admit('sender', 'target-x', 'still capped').allowed).toBe(false);
    tick(PEER_SEND_WINDOW_MS + 1);
    expect(throttle.admit('sender', 'target-x', 'window slid').allowed).toBe(true);
  });

  it('does not count a refused send against the window', () => {
    const { throttle, tick } = makeThrottle();
    for (let i = 0; i < PEER_SEND_MAX_PER_WINDOW; i++) {
      throttle.admit('sender', `target-${i}`, `msg ${i}`);
      tick(1);
    }
    // Hammering while capped must not extend the lockout.
    for (let i = 0; i < 20; i++) {
      expect(throttle.admit('sender', 'target-x', `retry ${i}`).allowed).toBe(false);
      tick(1);
    }
    tick(PEER_SEND_WINDOW_MS);
    expect(throttle.admit('sender', 'target-x', 'after window').allowed).toBe(true);
  });

  it('isolates senders from each other', () => {
    const { throttle } = makeThrottle();
    for (let i = 0; i < PEER_SEND_MAX_PER_WINDOW; i++) {
      throttle.admit('sender-a', `target-${i}`, `msg ${i}`);
    }
    expect(throttle.admit('sender-a', 'target-x', 'capped').allowed).toBe(false);
    expect(throttle.admit('sender-b', 'target-x', 'unaffected').allowed).toBe(true);
  });
});

describe('PeerThrottle — one send tried twice', () => {
  it('with no id, the same bytes within seconds are a retry; later they are a new message', () => {
    const { throttle, tick } = makeThrottle();
    expect(throttle.admit('sender', 'target', 'same note').allowed).toBe(true);
    tick(1000);
    const dup = throttle.admit('sender', 'target', 'same note');
    // A repeat, apart from a refusal for the sender's rate; with no id, never "the very message".
    expect(dup).toEqual({ allowed: false, retryAfterMs: RETRY_WINDOW_MS - 1000, repeat: true });
    expect(throttle.admit('sender', 'target', 'Same note.').allowed).toBe(true);
    tick(RETRY_WINDOW_MS);
    expect(throttle.admit('sender', 'target', 'same note').allowed).toBe(true);
  });

  it('the same id is the very message; the same words under another id are a second message', () => {
    const { throttle, tick } = makeThrottle();
    expect(throttle.admit('sender', 'target', 'go on', 'qm-1').allowed).toBe(true);
    tick(RETRY_WINDOW_MS + 1);
    expect(throttle.admit('sender', 'target', 'go on', 'qm-1')).toMatchObject({ allowed: false, repeat: true, duplicate: true });
    expect(throttle.admit('sender', 'target', 'go on', 'qm-2').allowed).toBe(true);
    expect(throttle.admit('sender', 'target', 'go on').allowed).toBe(true);
    // Remembered for its window, whatever went after it.
    expect(throttle.admit('sender', 'target', 'go on', 'qm-1')).toMatchObject({ allowed: false, duplicate: true });
    tick(PEER_DUP_WINDOW_MS);
    expect(throttle.admit('sender', 'target', 'go on', 'qm-1').allowed).toBe(true);
  });

  it('other words under an id already used are a new message, which must go under a new id', () => {
    const { throttle } = makeThrottle();
    expect(throttle.admit('sender', 'target', 'water the beans', 'note-1')).not.toHaveProperty('idTaken');
    expect(throttle.admit('sender', 'target', 'water the peas', 'note-1')).toMatchObject({ allowed: true, idTaken: true });
    for (const words of ['water the beans', 'water the peas']) {
      expect(throttle.admit('sender', 'target', words, 'note-1')).toMatchObject({ allowed: false, duplicate: true });
    }
  });

  it('a loop of the same words, each under a new id, stops at the cap', () => {
    const { throttle } = makeThrottle();
    const said = Array.from({ length: PEER_SEND_MAX_PER_WINDOW + 5 }, (_, i) => throttle.admit('sender', 'target', 'go on', `qm-${i}`));
    expect(said.filter((d) => d.allowed).length).toBe(PEER_SEND_MAX_PER_WINDOW);
    expect(said.at(-1)).toMatchObject({ allowed: false, retryAfterMs: PEER_SEND_WINDOW_MS });
  });

  it('a repeat is refused as a repeat even when the sender\'s window is full, and takes no slot', () => {
    const { throttle, tick } = makeThrottle();
    for (let i = 0; i < PEER_SEND_MAX_PER_WINDOW; i++) { throttle.admit('sender', `target-${i}`, `msg ${i}`, `qm-${i}`); tick(10); }
    expect(throttle.admit('sender', 'target-0', 'msg 0', 'qm-0')).toMatchObject({ allowed: false, repeat: true, duplicate: true });
    expect(throttle.admit('sender', 'target-x', 'new words')).toMatchObject({ allowed: false });
    expect((throttle.admit('sender', 'target-x', 'new words') as { repeat?: true }).repeat).toBeUndefined();
  });

  it('another target or another sender is another message', () => {
    const { throttle } = makeThrottle();
    expect(throttle.admit('sender-a', 'target-a', 'note').allowed).toBe(true);
    expect(throttle.admit('sender-a', 'target-b', 'note').allowed).toBe(true);
    expect(throttle.admit('sender-b', 'target-a', 'note').allowed).toBe(true);
  });
});

describe('PeerThrottle — a send that was never delivered', () => {
  // A failed send must stay retryable, or its message would be lost: it is taken back.
  const undoOf = (d: ReturnType<PeerThrottle['admit']>) => { if (!d.allowed) throw new Error('refused'); return d.undo; };

  it('taken back, the same send goes again and its slot is free', () => {
    const { throttle } = makeThrottle();
    undoOf(throttle.admit('sender', 'target', 'note'))();
    undoOf(throttle.admit('sender', 'target', 'note', 'qm-1'))();
    expect(throttle.admit('sender', 'target', 'note').allowed).toBe(true);
    expect(throttle.admit('sender', 'target', 'note', 'qm-1').allowed).toBe(true);
    for (let i = 0; i < PEER_SEND_MAX_PER_WINDOW - 2; i++) expect(throttle.admit('sender', 'target', `n${i}`).allowed).toBe(true);
    expect(throttle.admit('sender', 'target', 'one more').allowed).toBe(false);
  });

  it('a late undo never takes back a newer identical send that was delivered', () => {
    const { throttle, tick } = makeThrottle();
    const undo = undoOf(throttle.admit('sender', 'target', 'note'));
    tick(RETRY_WINDOW_MS + 1);
    expect(throttle.admit('sender', 'target', 'note').allowed).toBe(true);
    undo(); undo();
    expect(throttle.admit('sender', 'target', 'note').allowed).toBe(false);
  });
});

describe('constants', () => {
  it('exports the plan §7 values', () => {
    expect(PEER_SEND_WINDOW_MS).toBe(60_000);
    expect(PEER_SEND_MAX_PER_WINDOW).toBe(10);
    expect(PEER_DUP_WINDOW_MS).toBe(300_000);
    expect(PEER_PENDING_CAP).toBe(50);
  });
});
