/**
 * A connection reset or refused is asked once more at once when the server takes the call twice as
 * once: a read, or a write with its op id (src/web/middleware/op-id.ts answers a repeated id with its
 * first answer). The member that made it: a restart by handover on macOS's all-interfaces bind resets a
 * connection still queued at the old server's listener when it closes (src/web/handover/front.ts).
 * Only with the experiment restart_handover on: off, a reset is the call's, as before.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { apiGet, apiPost, resendAfterResetWhen } from '../../web/src/api/client';
import { OP_ID_HEADER } from '../../web/src/api/op-id';

describe('one resend after a reset', () => {
  let calls: Array<{ method: string; opId?: string }>;
  let failures: number;

  let on = true;
  beforeEach(() => {
    calls = [];
    failures = 1;
    on = true;
    resendAfterResetWhen(() => on);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      calls.push({ method: String(init.method), opId: (init.headers as Record<string, string>)[OP_ID_HEADER] });
      if (failures-- > 0) throw new TypeError('Failed to fetch');
      return new Response('{"ok":true}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); resendAfterResetWhen(() => false); });

  it('a write is sent again once, with the same op id, and its answer is the second one', async () => {
    await expect(apiPost('/api/tasks', { title: 'Acme' })).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.opId).toBeTruthy();
    expect(calls[1]!.opId).toBe(calls[0]!.opId);
  });

  it('with restarts by handover off, a reset is the call\'s: nothing is asked again', async () => {
    on = false;
    await expect(apiGet('/api/tasks')).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('a read is asked again once', async () => {
    await expect(apiGet('/api/tasks')).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it('only once: a second failure is the call\'s', async () => {
    failures = 5;
    await expect(apiPost('/api/tasks', { title: 'Acme' })).rejects.toBeTruthy();
    expect(calls).toHaveLength(2);
  });

  it('an answer that came is never asked again', async () => {
    failures = 0;
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      calls.push({ method: String(init.method) });
      return new Response('{"error":"nope"}', { status: 500, headers: { 'Content-Type': 'application/json' } });
    }));
    await expect(apiPost('/api/tasks', { title: 'Acme' })).rejects.toBeTruthy();
    expect(calls).toHaveLength(1);
  });
});
