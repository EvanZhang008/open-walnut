/**
 * callFastModel's route (src/core/fast-model-call.ts, cheap-model.ts fastCallRoute):
 *   - a Claude Code CLI main provider with a direct route: the call rides the direct route first,
 *     never a `claude -p` spawn;
 *   - the direct call failing (no credentials) goes on through the CLI with the time left, and the
 *     next calls skip the direct route for DIRECT_ROUTE_RETRY_MS;
 *   - the direct call running out of its own time throws (no CLI after it);
 *   - a CLI-only setup, a direct-API main provider and a local model server are unchanged.
 * Fake: sendMessage, getConfig. Real: the routing and budgets.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const sendMessageMock = vi.fn();
vi.mock('../../src/model/model.js', () => ({
  sendMessage: (...args: unknown[]) => sendMessageMock(...args),
}));
const config: { agent: Record<string, unknown>; providers?: Record<string, object> } = { agent: {}, providers: {} };
vi.mock('../../src/core/config-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/config-manager.js')>()),
  getConfig: async () => config,
}));
vi.mock('../../src/core/cheap-model.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/cheap-model.js')>()),
  backgroundAiDisabled: () => false,
}));

import { callFastModel } from '../../src/core/fast-model-call.js';
import { DIRECT_ROUTE_RETRY_MS, FastCallTimeoutError, directFastRoute, fastCallRoute, noteDirectRouteFailed, resetDirectRouteMemory } from '../../src/core/cheap-model.js';
import type { Config } from '../../src/core/types.js';

const text = (t: string) => ({ content: [{ type: 'text', text: t }], stopReason: 'end_turn' });
const call = () => callFastModel({ system: 's', input: 'i', source: 'thread-audit', directMs: 4_000, capMs: 6_000 });
const providerOf = (n: number) => (sendMessageMock.mock.calls[n]![0] as { config: { provider?: string } }).config.provider;

beforeEach(() => {
  sendMessageMock.mockReset();
  resetDirectRouteMemory();
  config.agent = { main_provider: 'claude_cli' };
  config.providers = { claude_cli: {}, bedrock: {} };
});

describe('callFastModel takes the direct route when the CLI is the main provider', () => {
  it('rides the direct route first, with its model', async () => {
    sendMessageMock.mockResolvedValue(text('SAME: 1'));
    const route = directFastRoute(config as unknown as Config)!;
    expect(route.provider).toBe('bedrock');
    expect((await call()).text).toBe('SAME: 1');
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    const sent = sendMessageMock.mock.calls[0]![0] as { config: { provider?: string; model?: string }; purpose: string };
    expect(sent.config).toMatchObject({ provider: 'bedrock', model: route.model });
    expect(sent.purpose).toBe('background');
  });

  it('a direct failure goes on through the CLI, and the next calls skip the direct route', async () => {
    sendMessageMock.mockRejectedValueOnce(new Error('no credentials')).mockResolvedValue(text('NONE'));
    expect((await call()).text).toBe('NONE');
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
    expect(providerOf(0)).toBe('bedrock');
    expect(providerOf(1)).toBeUndefined();
    expect(fastCallRoute(config as unknown as Config)).toBeUndefined();
    expect((await call()).text).toBe('NONE');
    expect(sendMessageMock).toHaveBeenCalledTimes(3);
    expect(providerOf(2)).toBeUndefined();
  });

  it('the remembered failure ends after DIRECT_ROUTE_RETRY_MS, and is kept for that provider only', () => {
    const now = Date.now();
    noteDirectRouteFailed('bedrock', now);
    expect(fastCallRoute(config as unknown as Config, now + DIRECT_ROUTE_RETRY_MS - 1)).toBeUndefined();
    expect(fastCallRoute(config as unknown as Config, now + DIRECT_ROUTE_RETRY_MS)?.provider).toBe('bedrock');
    noteDirectRouteFailed('another', now);
    expect(fastCallRoute(config as unknown as Config, now)?.provider).toBe('bedrock');
  });

  it('a direct call out of its own time throws, with no CLI attempt after it', async () => {
    sendMessageMock.mockResolvedValue({ content: [], aborted: true });
    await expect(call()).rejects.toBeInstanceOf(FastCallTimeoutError);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(fastCallRoute(config as unknown as Config)?.provider).toBe('bedrock');
  });
});

describe('setups with no direct route are unchanged', () => {
  it('a CLI-only setup calls the CLI once, with no provider named', async () => {
    config.providers = { claude_cli: {} };
    sendMessageMock.mockResolvedValue(text('NONE'));
    await call();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(providerOf(0)).toBeUndefined();
  });

  it('a direct-API main provider and a local model server ride their own path', async () => {
    sendMessageMock.mockResolvedValue(text('NONE'));
    config.agent = { main_provider: 'bedrock' };
    await call();
    config.agent = { main_provider: 'local' };
    config.providers = { local: { api: 'ollama', base_url: 'http://127.0.0.1:11434' } };
    await call();
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
    expect(providerOf(0)).toBeUndefined();
    expect(providerOf(1)).toBeUndefined();
  });
});
