import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';
import type { AdapterCallOptions, ProtocolAdapter } from '../../src/model/providers/types.js';
import { EXTENDED_CACHE_TTL_BETA, BETA_CONTEXT_1M, INTERLEAVED_THINKING_BETA } from '../../src/model/providers/defaults.js';

vi.mock('../../src/constants.js', () => createMockConstants());

// Capture the AdapterCallOptions that model.ts hands to the resolved adapter, so we
// can assert which beta headers resolveForCall() assembled for a given provider/model.
let lastOpts: AdapterCallOptions | undefined;

const capturingAdapter: ProtocolAdapter = {
  sendMessage: vi.fn(async (opts: AdapterCallOptions) => {
    lastOpts = opts;
    return { content: [{ type: 'text', text: 'ok' }], stopReason: 'end_turn' } as never;
  }),
  sendMessageStream: vi.fn(async (opts: AdapterCallOptions) => {
    lastOpts = opts;
    return { content: [{ type: 'text', text: 'ok' }], stopReason: 'end_turn' } as never;
  }),
  resetClient: vi.fn(),
};

// Intercept the registry so this test observes provider calls without network access.
vi.mock('../../src/model/providers/registry.js', () => ({
  resolveProvider: vi.fn((providerName: string) => ({
    config: { api: providerName, region: 'us-east-1' },
    adapter: capturingAdapter,
  })),
  buildProviderMap: vi.fn(() => ({})),
  synthesizeFromLegacy: vi.fn(() => ({})),
  resetAllAdapters: vi.fn(),
}));

// Keep config minimal/deterministic.
vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: vi.fn(async () => ({
    version: 1,
    user: {},
    agent: { main_provider: 'bedrock' },
    providers: { bedrock: { api: 'bedrock' } },
  })),
}));

import { sendMessage } from '../../src/model/model.js';

beforeEach(() => {
  lastOpts = undefined;
  vi.clearAllMocks();
});

describe('beta header assembly (Thing 1: Bedrock 1h extended cache TTL)', () => {
  // ⚠️ REGRESSION GUARD: the extended-cache-ttl flag must NEVER be sent to Bedrock.
  // Real-Bedrock e2e (skill-e2e) returns `400 invalid beta flag` if we do. The 1h TTL
  // is GA and carried by cache_control alone — no header needed. These tests lock that in.
  it('does NOT send the extended-cache-ttl beta on Bedrock (it 400s there)', async () => {
    await sendMessage({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      config: { provider: 'bedrock', model: 'global.anthropic.claude-opus-4-8' },
    });
    expect(lastOpts?.betas ?? []).not.toContain(EXTENDED_CACHE_TTL_BETA);
  });

  it('does NOT send the extended-cache-ttl beta on the anthropic provider either', async () => {
    await sendMessage({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      config: { provider: 'anthropic', model: 'claude-opus-4-8' },
    });
    expect(lastOpts?.betas ?? []).not.toContain(EXTENDED_CACHE_TTL_BETA);
  });

  it('still sends the 1M-context beta for a 1M model, without the cache-ttl flag', async () => {
    await sendMessage({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      config: { provider: 'bedrock', model: 'global.anthropic.claude-opus-4-8-1m' },
    });
    expect(lastOpts?.betas).toContain(BETA_CONTEXT_1M);
    expect(lastOpts?.betas ?? []).not.toContain(EXTENDED_CACHE_TTL_BETA);
  });

  it('does NOT send the 1M-context beta for natively-1M models (Opus 5)', async () => {
    await sendMessage({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      config: { provider: 'bedrock', model: 'global.anthropic.claude-opus-5' },
    });
    // Opus 5's 1M window is the default and only size — no beta header needed.
    expect(lastOpts?.betas ?? []).not.toContain(BETA_CONTEXT_1M);
    expect(lastOpts?.model).toBe('global.anthropic.claude-opus-5');
  });

  it('does NOT add the cache-ttl beta for non-Anthropic providers (e.g. openrouter)', async () => {
    await sendMessage({
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      config: { provider: 'openrouter', model: 'some/model' },
    });
    expect(lastOpts?.betas ?? []).not.toContain(EXTENDED_CACHE_TTL_BETA);
  });
});

describe('a short call on a model that thinks by default', () => {
  it('turns thinking off explicitly (Haiku 5.5, under the smallest thinking budget)', async () => {
    await sendMessage({
      system: 'sys', messages: [{ role: 'user', content: 'hi' }],
      config: { provider: 'bedrock', model: 'global.anthropic.claude-haiku-5-5', maxTokens: 256 },
    });
    expect(lastOpts?.thinking).toEqual({ type: 'disabled' });
    expect(lastOpts?.betas ?? []).not.toContain(INTERLEAVED_THINKING_BETA);
  });

  it('leaves a longer call to the model', async () => {
    await sendMessage({
      system: 'sys', messages: [{ role: 'user', content: 'hi' }],
      config: { provider: 'anthropic', model: 'claude-haiku-5-5', maxTokens: 4096 },
    });
    expect(lastOpts?.thinking).toBeUndefined();
  });

  // 2026-11-30: the fast reads that judge a card (1024 tokens) went to the direct API, which turned
  // their thinking off; the same prompt on the same cards then read wrong 86 times in 130, against 2.
  it('a short call that judges keeps the model thinking: no thinking field is sent (keepThinking)', async () => {
    const config = { provider: 'bedrock', model: 'global.anthropic.claude-haiku-5-5', maxTokens: 1024 };
    await sendMessage({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], config: { ...config, keepThinking: true } });
    expect(lastOpts?.thinking).toBeUndefined();
    // The same call without it is told not to think, as a title or a summary wants.
    await sendMessage({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], config });
    expect(lastOpts?.thinking).toEqual({ type: 'disabled' });
  });

  it('never sends disabled to a model that rejects it (Opus 5.5 keeps adaptive)', async () => {
    await sendMessage({
      system: 'sys', messages: [{ role: 'user', content: 'hi' }],
      config: { provider: 'bedrock', model: 'global.anthropic.claude-opus-5-5', maxTokens: 256 },
    });
    expect(lastOpts?.thinking).toMatchObject({ type: 'adaptive' });
  });
});
