/**
 * The host status store's notify record (web/src/hooks/useHostStatus.ts): a page that sets
 * `globalThis.__hostStatusTrace = []` gets one note per notify, naming what caused it (a push,
 * a hydrate answer, a seed, a hydration state) and, for each host whose entry became a new
 * object, the fields whose values differ. It is how a browser run tells "the HTTP re-read
 * changed a host" from "the HTTP re-read only handed every host a new object" (cause 5 of the
 * wake typing work). Off unless a page asks: no array, no record, and nothing else changes.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { HostStatus } from '@/api/hosts';

const hostsApi = vi.hoisted(() => ({
  fetchHostStatus: vi.fn<() => Promise<HostStatus[]>>(),
  connectHost: vi.fn(),
  checkHostReadiness: vi.fn(),
}));
const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: unknown) => void>>();
  return {
    wsClient: {
      state: 'connected',
      onEvent(name: string, cb: (data: unknown) => void) { (handlers.get(name) ?? handlers.set(name, new Set()).get(name)!).add(cb); },
      offEvent(name: string, cb: (data: unknown) => void) { handlers.get(name)?.delete(cb); },
    },
    emit(name: string, data: unknown) { for (const cb of handlers.get(name) ?? []) cb(data); },
  };
});
vi.mock('@/api/hosts', () => hostsApi);
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }));

import {
  __resetHostStatusForTests, changedFields, hydrateHostStatus, seedHostStatus, subscribeHostStatus,
  type HostStatusNotifyNote,
} from '@/hooks/useHostStatus';

const T0 = 1_800_000_000_000;
const frame = (host: string, at: number, o: Partial<HostStatus> = {}): HostStatus => ({
  host, label: host, hostname: `${host}.example.com`, connected: true, phase: 'connected', phaseLabel: 'Connected',
  steps: [], phaseElapsedMs: 0, connectElapsedMs: 0, at, serverNow: at, ...o,
} as HostStatus);

const g = globalThis as { __hostStatusTrace?: HostStatusNotifyNote[] };
let off: () => void = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.resetAllMocks();
  delete g.__hostStatusTrace;
  __resetHostStatusForTests();
  hostsApi.fetchHostStatus.mockResolvedValue([]);
});
afterEach(() => { off(); delete g.__hostStatusTrace; vi.useRealTimers(); });

describe('host status notify record', () => {
  it('names the cause of each notify and the fields that changed per host', async () => {
    hostsApi.fetchHostStatus.mockResolvedValueOnce([frame('alpha', T0), frame('beta', T0)]);
    off = subscribeHostStatus(() => {});
    g.__hostStatusTrace = [];
    await vi.waitFor(() => expect(g.__hostStatusTrace!.some((n) => n.why === 'hydrate-answer')).toBe(true));
    ws.emit('host:status', frame('beta', T0 + 1, { connected: false, phase: 'failed', phaseLabel: 'Could not connect' }));
    seedHostStatus(frame('gamma', T0 + 2));
    const notes = g.__hostStatusTrace!.map(({ why, hosts }) => ({ why, hosts }));
    expect(notes).toEqual([
      { why: 'hydrate-answer', hosts: [{ host: 'alpha', changed: ['*'] }, { host: 'beta', changed: ['*'] }] },
      { why: 'hydration:done', hosts: undefined },
      { why: 'push', hosts: [{ host: 'beta', changed: ['at', 'connected', 'phase', 'phaseLabel', 'serverNow'] }] },
      { why: 'seed', hosts: [{ host: 'gamma', changed: ['*'] }] },
    ]);
  });

  it('records nothing while no page asked, and the store works the same', async () => {
    hostsApi.fetchHostStatus.mockResolvedValueOnce([frame('alpha', T0)]);
    let heard = 0;
    off = subscribeHostStatus(() => { heard += 1; });
    await hydrateHostStatus();
    await vi.waitFor(() => expect(heard).toBeGreaterThan(0));
    expect(g.__hostStatusTrace).toBeUndefined();
  });

  it('compares a field by its value, not by its object', () => {
    const a = frame('alpha', T0, { steps: [{ id: 'ssh', label: 'SSH', state: 'done' }] as HostStatus['steps'] });
    const b = frame('alpha', T0, { steps: [{ id: 'ssh', label: 'SSH', state: 'done' }] as HostStatus['steps'] });
    expect(changedFields(a, b)).toEqual([]);
    expect(changedFields(a, { ...b, at: T0 + 5 })).toEqual(['at']);
    expect(changedFields(undefined, b)).toEqual(['*']);
  });
});
