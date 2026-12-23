/**
 * A deploy's restart may fall on the moment a dictation stops (production waits at most three minutes for
 * a dictation, scripts/lib/deploy-queue.sh): the clip is sent again once Walnut answers.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SttTranscribeError, transcribeAudio } from '../../web/src/api/stt.js';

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

  it('has its whole minute after an upload that took longer than that to fail', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { pathname: '/' });
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      if (++calls > 1) return answer(200, { text: 'kept', durationMs: 1 });
      await new Promise((r) => setTimeout(r, 70_000));
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const done = transcribeAudio(new Blob(['x']), 'webm').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(80_000);
    expect(await done).toMatchObject({ text: 'kept' });
  });

  /** A server that answers after `ms`, and a fetch that ends with its signal, as a browser's does. */
  const after = (ms: number, end: () => Response, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
    setTimeout(() => { try { resolve(end()); } catch (e) { reject(e as Error); } }, ms);
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason as Error), { once: true });
  });

  it('gives each try its whole deadline: a first one that failed late takes nothing from the next', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { pathname: '/' });
    let calls = 0;
    globalThis.fetch = vi.fn((_url: unknown, init?: RequestInit) => (++calls === 1
      ? after(125_000, () => { throw new TypeError('Failed to fetch'); }, init)
      : after(20_000, () => answer(200, { text: 'kept', durationMs: 1 }), init))) as unknown as typeof fetch;
    const done = transcribeAudio(new Blob(['x']), 'webm').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(160_000);
    expect(await done).toMatchObject({ text: 'kept' });
  });

  it('a try its deadline ended is said as a timeout, and not sent again', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { pathname: '/' });
    const slow = vi.fn((_url: unknown, init?: RequestInit) => after(900_000, () => answer(200, {}), init));
    globalThis.fetch = slow as unknown as typeof fetch;
    const gone = transcribeAudio(new Blob(['x']), 'webm').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await gone).toMatchObject({ name: 'TimeoutError' });
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it.each([502, 503, 504])('is sent again on a %s, and past the minute fails with that answer', async (status) => {
    vi.useFakeTimers();
    vi.stubGlobal('location', { pathname: '/' });
    let calls = 0;
    globalThis.fetch = vi.fn(async () => (++calls === 1 ? answer(status, {}) : answer(200, { text: 'kept', durationMs: 1 }))) as unknown as typeof fetch;
    const done = transcribeAudio(new Blob(['x']), 'webm').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toMatchObject({ text: 'kept' });
    globalThis.fetch = vi.fn(async () => answer(status, { error: 'restarting', recordingId: 'rec-1' })) as unknown as typeof fetch;
    const gone = transcribeAudio(new Blob(['x']), 'webm').catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(90_000);
    const err = await gone;
    expect(err).toBeInstanceOf(SttTranscribeError);
    expect(err).toMatchObject({ message: 'restarting', recordingId: 'rec-1' });
  });

  it.each([400, 408, 413, 429, 500])('is sent once on a %s', async (status) => {
    vi.stubGlobal('location', { pathname: '/' });
    const refuse = vi.fn(async () => answer(status, { error: 'no' }));
    globalThis.fetch = refuse as unknown as typeof fetch;
    await expect(transcribeAudio(new Blob(['x']), 'webm')).rejects.toThrow('no');
    expect(refuse).toHaveBeenCalledTimes(1);
  });
});
