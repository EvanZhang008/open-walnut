import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
const mocks = vi.hoisted(() => ({ read: vi.fn(), cache: vi.fn(), keep: vi.fn(), record: vi.fn() }));
vi.mock('../../web/src/api/sessions', () => ({ fetchSession: mocks.record, peekSessionRecord: () => null, fetchSessionHistory: mocks.read, HISTORY_TAIL_LIMIT: 400 }));
vi.mock('../../web/src/cache/session-cache', () => ({ getHistoryCache: mocks.cache, setHistoryCache: mocks.keep }));
import { primeSessionOpenHistory, takeSessionOpenHistory, warmSessionOpen } from '../../web/src/api/session-open-prime';

afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });
describe('the conversation of a session that takes another\'s place in an open panel', () => {
  it('is held before the panel goes on to it, so the panel never stands empty', async () => {
    mocks.cache.mockReturnValue(undefined);
    mocks.read.mockResolvedValue({ messages: [{ role: 'user', text: 'Water the ferns.' }], cursor: 3 });
    let held!: () => void;
    mocks.record.mockReturnValueOnce(new Promise<void>((r) => { held = r; }));
    let ready = false;
    const warm = warmSessionOpen('new-sid').then(() => { ready = true; });
    await Promise.resolve();
    // Its record too: it says what came before it, which stands over an empty conversation.
    expect(ready).toBe(false);
    held();
    await warm;
    expect(mocks.keep).toHaveBeenCalledWith('new-sid', expect.objectContaining({ msgCount: 3, baseOffset: 2 }));
  });

  it('one whose host does not answer holds the panel a few seconds, never longer, and a failed read never throws', async () => {
    vi.useFakeTimers();
    mocks.cache.mockReturnValue(undefined);
    mocks.read.mockReturnValueOnce(new Promise(() => {}));
    let went = false;
    mocks.record.mockResolvedValue(null);
    void warmSessionOpen('slow-sid').then(() => { went = true; });
    await vi.advanceTimersByTimeAsync(5_900);
    expect(went).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(went).toBe(true);
    mocks.read.mockRejectedValueOnce(new Error('host down'));
    await warmSessionOpen('down-sid');
    expect(mocks.keep).not.toHaveBeenCalled();
  });
});

describe('history started at the open click', () => {
  it('starts before mount and both consumers take the same response', async () => {
    vi.useFakeTimers();
    mocks.cache.mockReturnValue(null);
    const rows = Promise.resolve({ messages: [{ role: 'assistant', text: 'Latest answer' }] });
    mocks.read.mockReturnValue(rows);
    primeSessionOpenHistory('click-prime');
    primeSessionOpenHistory('click-prime');
    expect(mocks.read).toHaveBeenCalledTimes(1);
    const a = takeSessionOpenHistory('click-prime');
    const b = takeSessionOpenHistory('click-prime');
    expect(a).toBe(rows); expect(b).toBe(rows);
    await Promise.resolve();
    expect(takeSessionOpenHistory('click-prime')).toBeNull();
  });

  it('a failed first read stays handled and a later open can read again', async () => {
    vi.useFakeTimers();
    mocks.cache.mockReturnValue(null);
    mocks.read.mockReturnValueOnce(Promise.reject(new Error('host down'))).mockReturnValueOnce(Promise.resolve({ messages: [] }));
    primeSessionOpenHistory('retry-prime');
    await expect(takeSessionOpenHistory('retry-prime')).rejects.toThrow('host down');
    await Promise.resolve();
    primeSessionOpenHistory('retry-prime');
    expect(mocks.read).toHaveBeenCalledTimes(2);
    expect(await takeSessionOpenHistory('retry-prime')).toEqual({ messages: [] });
  });

  it('a cached reopen starts no extra preview and another session never takes its read', async () => {
    vi.useFakeTimers();
    mocks.cache.mockReturnValue({ messages: [] });
    primeSessionOpenHistory('cached-prime');
    expect(mocks.read).not.toHaveBeenCalled();
    mocks.cache.mockReturnValue(null);
    mocks.read.mockReturnValue(Promise.resolve({ messages: [] }));
    primeSessionOpenHistory('other-prime');
    expect(takeSessionOpenHistory('wrong-prime')).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(takeSessionOpenHistory('other-prime')).toBeNull();
  });

  // 2026-11-16 22:06Z: a chat's first-screen read waited 1.25 s in the browser's connection queue
  // behind draft saves and remote reads. The read the click starts takes the connection kept for it.
  it("the click's read takes the connection kept for a chat's first screen", () => {
    mocks.cache.mockReturnValue(null);
    mocks.read.mockReturnValue(Promise.resolve({ messages: [] }));
    primeSessionOpenHistory('kept-slot-prime');
    expect(mocks.read).toHaveBeenCalledWith('kept-slot-prime', expect.objectContaining({ source: 'streams', interactive: true }));
  });

  it("a shown chat's own first-screen read (no click began one) takes it too", () => {
    const hook = fs.readFileSync(path.join(__dirname, '..', '..', 'web/src/hooks/useSessionHistory.ts'), 'utf8');
    expect(hook).toMatch(/const startFirstScreen = \(\) => firstScreenRead\s*\?\?= fetchSessionHistory\(sessionId, \{[^}]*source: 'streams'[^}]*interactive: shown\(\)[^}]*\}\)/);
  });
});
