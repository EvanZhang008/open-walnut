/**
 * What a test window puts on the wire: every request frame carries its label (web/src/api/test-run.ts)
 * beside the payload, and the payload goes out as the caller gave it. Spread into the payload, the
 * label turned an array into an object and could not ride with a string (2026-12-25 review). The
 * server's half: tests/web/ws/ws-call-test-run.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

let socket: { readyState: number; onopen: (() => void) | null; send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
let client: typeof import('../../web/src/api/ws')['wsClient'];

async function open(search: string): Promise<void> {
  vi.resetModules();
  const Fake = function () {
    socket = { readyState: 0, onopen: null, send: vi.fn(), close: vi.fn() };
    return socket;
  } as unknown as typeof WebSocket;
  (Fake as unknown as { OPEN: number }).OPEN = 1;
  const none = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  vi.stubGlobal('WebSocket', Fake);
  vi.stubGlobal('window', {
    location: { protocol: 'http:', host: 'localhost:3000', hostname: 'localhost', port: '3000', href: `http://localhost:3000/${search}` },
    sessionStorage: none, localStorage: none,
  });
  vi.stubGlobal('localStorage', none);
  client = (await import('../../web/src/api/ws')).wsClient;
}
/** One frame sent before the socket opened (it waits) and one after. */
async function framesOf(payload: unknown): Promise<Array<Record<string, unknown>>> {
  client.connect();
  const early = client.sendRpc('probe:early', payload).catch(() => undefined);
  socket.readyState = 1;
  socket.onopen!();
  const late = client.sendRpc('probe:late', payload).catch(() => undefined);
  const frames = socket.send.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>).filter((f) => String(f.method).startsWith('probe:'));
  client.disconnect();
  await Promise.all([early, late]);
  return frames;
}

afterEach(() => { client.disconnect(); vi.unstubAllGlobals(); });

describe('a request frame of a test window', () => {
  it.each([[['a', { b: 1 }]], ['plain words'], [{ a: 1 }]])('names the test run beside the payload, which goes out as given: %j', async (payload) => {
    await open('?walnut-test-run=garden-check');
    const frames = await framesOf(payload);
    expect(frames.map((f) => [f.method, f.testRun, f.payload])).toEqual([
      ['probe:early', 'garden-check', payload],
      ['probe:late', 'garden-check', payload],
    ]);
  });

  it('the person\'s own window names none', async () => {
    await open('');
    const frames = await framesOf({ a: 1 });
    expect(frames).toHaveLength(2);
    for (const f of frames) expect(f).not.toHaveProperty('testRun');
  });
});
