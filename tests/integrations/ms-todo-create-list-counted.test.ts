/**
 * The To-Do module's own list create (microsoft-todo.ts createList) is one counted send of the
 * plugin (ms-todo/counted.ts), under an id of its own call. Review round 2 (2026-11-29, N3): a push's
 * list lookup (placed-push.ts -> detectListMigration -> resolveListIdImpl) made a list with a POST
 * that no send counted, on the machine that runs To-Do for its leader and on the leader alike. The id
 * is the call's: its retries keep it, and a list deleted and made again under the same name later is
 * a new send (the lookup finds a list by name first, so one name never makes two lists by itself).
 * Fake account and fake Graph answers only.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';

const mockHttpsRequest = vi.fn();
vi.mock('node:https', () => ({
  default: { request: (...args: unknown[]) => mockHttpsRequest(...args) },
  request: (...args: unknown[]) => mockHttpsRequest(...args),
}));

vi.mock('@azure/msal-node', () => ({
  PublicClientApplication: vi.fn().mockImplementation(() => ({
    acquireTokenSilent: vi.fn().mockResolvedValue({ accessToken: 'fake-token' }),
    acquireTokenByDeviceCode: vi.fn(),
    getTokenCache: () => ({
      getAllAccounts: vi.fn().mockResolvedValue([{ username: 'someone@example.invalid' }]),
      serialize: vi.fn().mockReturnValue('{}'),
      deserialize: vi.fn(),
    }),
  })),
}));

vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: vi.fn().mockResolvedValue({
    version: 1, user: {}, defaults: { priority: 'none', project: 'personal' }, provider: { type: 'claude-code' },
    plugins: { 'ms-todo': { client_id: 'fake-client-id', list_mapping: {} } },
  }),
}));

vi.mock('../../src/utils/fs.js', () => ({
  readJsonFile: vi.fn(async (p: string, fallback: unknown) => (String(p).includes('tokens')
    ? { accessToken: 'fake-token', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), msalCache: '{}' }
    : fallback)),
  writeJsonFile: vi.fn().mockResolvedValue(undefined),
  ensureDir: vi.fn().mockResolvedValue(undefined),
}));

// Each counted send, recorded on its way through the real one (which, with no sender installed, is the send).
const counted: Array<{ sendId: string; pluginId?: string }> = [];
vi.mock('../../src/core/plugins/outward-send.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/plugins/outward-send.js')>();
  return {
    ...real,
    withOutwardSend: (sendId: string, send: () => Promise<unknown>, opts?: { pluginId?: string }) => {
      counted.push({ sendId, pluginId: opts?.pluginId });
      return real.withOutwardSend(sendId, send, opts as never);
    },
  };
});

const { createList } = await import('../../src/integrations/microsoft-todo.js');

function graphAnswers(bodies: unknown[]): void {
  let i = 0;
  mockHttpsRequest.mockImplementation((_options: unknown, callback: (res: EventEmitter & { statusCode: number }) => void) => {
    const body = bodies[i++] ?? {};
    const res = new EventEmitter() as EventEmitter & { statusCode: number };
    res.statusCode = 200;
    process.nextTick(() => { callback(res); res.emit('data', Buffer.from(JSON.stringify(body))); res.emit('end'); });
    return { on: vi.fn(), write: vi.fn(), end: vi.fn(), setTimeout: vi.fn(), destroy: vi.fn() };
  });
}

beforeEach(() => { counted.length = 0; mockHttpsRequest.mockReset(); });

describe('createList is one counted send of To-Do', () => {
  it('its POST goes inside a counted send of the plugin, under an id of its own call', async () => {
    graphAnswers([{ id: 'list-1', displayName: 'Garden' }]);
    const list = await createList('Garden');
    expect(list.id).toBe('list-1');
    expect(counted).toHaveLength(1);
    expect(counted[0]!.pluginId).toBe('ms-todo');
    expect(counted[0]!.sendId).toMatch(/^ms-todo-create-list:[0-9a-f]{24}$/);
    const options = mockHttpsRequest.mock.calls[0]![0] as { method: string; path: string };
    expect(options.method).toBe('POST');
    expect(options.path).toContain('/me/todo/lists');
  });

  it('a list deleted and made again under the same name later is a new send, never refused as the first one', async () => {
    graphAnswers([{ id: 'list-1', displayName: 'Garden' }, { id: 'list-2', displayName: 'Garden' }]);
    await createList('Garden');
    await createList('Garden');
    expect(counted).toHaveLength(2);
    expect(counted[0]!.sendId).not.toBe(counted[1]!.sendId);
  });
});
