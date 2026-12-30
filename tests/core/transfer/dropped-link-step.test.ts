/** A move's own step on a host (making the task directory) waits out a link that is down, within its bound (link-wait.ts overDroppedLink). */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('dropped-link-step'));

import { overDroppedLink, withLinkWait, __setLinkWaitPollForTesting } from '../../../src/core/transfer/link-wait.js';
import { HostReconnectingError } from '../../../src/core/hosts/remote-read-bound.js';
import { markLinkFailure } from '../../../src/providers/link-failure.js';
import { markServerStopping, resetServerStopping } from '../../../src/core/server-stopping.js';

const errors = { stopping: () => new Error('this server stops'), away: () => new Error('devbox could not be reached') };
/** Fails `times` times with `err`, then answers. */
const step = (times: number, err: () => Error) => {
  const run = vi.fn(async () => { if (run.mock.calls.length <= times) throw err(); return 'made'; });
  return run;
};
const down = () => new HostReconnectingError('devbox', 'devbox');

afterEach(() => { __setLinkWaitPollForTesting(null); resetServerStopping(); });

describe('overDroppedLink', () => {
  it('goes on once the link is back, for a bounded read and for a tagged link failure', async () => {
    __setLinkWaitPollForTesting(1);
    for (const err of [down, () => markLinkFailure(new Error('no link'), 'no-link')]) {
      const run = step(3, err);
      expect(await withLinkWait(60_000, () => overDroppedLink('devbox', 60_000, run, errors))).toBe('made');
      expect(run).toHaveBeenCalledTimes(4);
    }
  });

  it('gives up at its bound with words of its own, never "Reconnecting"', async () => {
    __setLinkWaitPollForTesting(1);
    await expect(withLinkWait(60_000, () => overDroppedLink('devbox', 5, step(1e9, down), errors))).rejects.toThrow('could not be reached');
  });

  it('any other failure, and a step outside a link wait, is tried once', async () => {
    const full = step(1e9, () => new Error('disk full'));
    await expect(withLinkWait(60_000, () => overDroppedLink('devbox', 60_000, full, errors))).rejects.toThrow('disk full');
    const outside = step(1e9, down);
    await expect(overDroppedLink('devbox', 60_000, outside, errors)).rejects.toThrow('Reconnecting to devbox');
    expect([full.mock.calls.length, outside.mock.calls.length]).toEqual([1, 1]);
  });

  it('ends at once when this server stops, as that stop', async () => {
    markServerStopping();
    await expect(withLinkWait(60_000, () => overDroppedLink('devbox', 60_000, step(1e9, down), errors))).rejects.toThrow('this server stops');
  });
});
