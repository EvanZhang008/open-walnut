/**
 * A deploy's restart may fall on the moment a dictation stops (production waits at most three minutes for
 * a dictation, scripts/lib/deploy-queue.sh): the clip is sent again once Walnut answers.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { transcribeAudio } from '../../web/src/api/stt.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; vi.useRealTimers(); vi.unstubAllGlobals(); });

const answer = (status: number, body: unknown) => ({ ok: status < 300, status, statusText: '', json: async () => body }) as unknown as Response;

describe('a clip whose stop meets a restart', () => {
  it('is sent again, whole, until Walnut answers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { pathname: '/' });
    const calls: unknown[] = [];
    globalThis.fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls.push(init?.body);
      if (calls.length === 1) throw new TypeError('Failed to fetch');   // Chromium: nobody listens
      if (calls.length === 2) throw new TypeError('Load failed');       // WebKit
      return answer(200, { text: 'kept', durationMs: 1 });
    }) as unknown as typeof fetch;
    const clip = new Blob(['sound']);
    const done = transcribeAudio(clip, 'webm', undefined, undefined, { take: 'take-1234' });
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await done).text).toBe('kept');
    expect(calls).toEqual([clip, clip, clip]);
  });

  it('fails with Retry after a minute without Walnut, and at once on an answer', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { pathname: '/' });
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    const gone = transcribeAudio(new Blob(['x']), 'webm').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(await gone).toBeInstanceOf(TypeError);
    const refuse = vi.fn(async () => answer(500, { error: 'the engine failed' }));
    globalThis.fetch = refuse as unknown as typeof fetch;
    await expect(transcribeAudio(new Blob(['x']), 'webm')).rejects.toThrow('the engine failed');
    expect(refuse).toHaveBeenCalledTimes(1);
  });
});
