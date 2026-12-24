/**
 * callFastModel's route (src/core/fast-model-call.ts, cheap-model.ts fastCallRoute):
 *   - a Claude Code CLI main provider with a direct route: the call rides the direct route first,
 *     never a `claude -p` spawn;
 *   - the direct call failing (no credentials) goes on through the CLI with the time left, and the
 *     next calls skip the direct route for DIRECT_ROUTE_RETRY_MS;
 *   - the API's own refusal of one call (a throttle) goes on through the CLI too, and the route stays;
 *   - the direct call running out of its own time goes on through the CLI when time for a CLI turn
 *     is left, else throws; two such timeouts in a row of a fair budget leave the route alone, a
 *     cut-short one or one before an answer never does;
 *   - a CLI-only setup, a direct-API main provider and a local model server are unchanged.
 * Fake: sendMessage, getConfig. Real: the routing and budgets.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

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

import { callFastModel, CLI_FALLBACK_MIN_MS, CUT_LOG, FAIR_DIRECT_TRY_MS, FAST_READ_MIN_TOKENS, fastReadSpawns } from '../../src/core/fast-model-call.js';
import { DIRECT_ROUTE_RETRY_MS, DIRECT_TIMEOUT_SKIP_MS, DIRECT_TIMEOUTS_TO_SKIP, FastCallTimeoutError, directFastRoute, directRouteBroken, fastCallRoute, noteDirectRouteFailed, noteDirectRouteTimedOut, resetDirectRouteMemory } from '../../src/core/cheap-model.js';
import type { Config } from '../../src/core/types.js';

const text = (t: string) => ({ content: [{ type: 'text', text: t }], stopReason: 'end_turn' });
const call = () => callFastModel({ system: 's', input: 'i', source: 'thread-audit', directMs: 4_000, capMs: 6_000 });
const providerOf = (n: number) => (sendMessageMock.mock.calls[n]![0] as { config: { provider?: string } }).config.provider;
/** A background read with no cap: 20 s on the direct route, a minute on the CLI. */
const uncapped = () => callFastModel({ system: 's', input: 'i', source: 'thread-audit', directMs: 20_000 });
const timedOut = { content: [], aborted: true };
const routeOn = () => fastCallRoute(config as unknown as Config)?.provider === 'bedrock';
/** The clock moved on by this much, so a call that "took" time needs no real wait. */
let skew = 0;
let clock: { mockRestore: () => void } | undefined;
afterEach(() => { clock?.mockRestore(); });

beforeEach(() => {
  skew = 0;
  const realNow = Date.now.bind(Date);
  clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
  sendMessageMock.mockReset();
  resetDirectRouteMemory();
  config.agent = { main_provider: 'claude_cli' };
  config.providers = { claude_cli: {}, bedrock: {} };
});

describe('a read has room for the model\'s thinking, and an answer cut at its cap is seen', () => {
  const capOf = (n: number) => (sendMessageMock.mock.calls[n]![0] as { config: { maxTokens?: number } }).config.maxTokens;
  const read = (maxTokens?: number) => callFastModel({ system: 's', input: 'i', source: 'thread-audit', read: 'propose', taskId: 'task-garden', directMs: 4_000, capMs: 6_000, ...(maxTokens ? { maxTokens } : {}) });

  it('a caller\'s smaller cap is raised to the floor, a larger one is kept', async () => {
    sendMessageMock.mockResolvedValue(text('NONE'));
    await read(64);
    await read(1024);
    await read();
    await read(6000);
    expect([0, 1, 2, 3].map(capOf)).toEqual([FAST_READ_MIN_TOKENS, FAST_READ_MIN_TOKENS, FAST_READ_MIN_TOKENS, 6000]);
  });

  it('says whether a read here starts a CLI process: only with the CLI as main provider and no direct route standing', async () => {
    expect(await fastReadSpawns()).toBe(false);
    // The direct route found broken: reads go through the CLI until it is tried again.
    noteDirectRouteFailed('bedrock');
    expect(await fastReadSpawns()).toBe(true);
    resetDirectRouteMemory();
    // No direct route set up at all.
    config.providers = { claude_cli: {} };
    expect(await fastReadSpawns()).toBe(true);
    // A direct API as the main provider: every read is an API call.
    config.agent = { main_provider: 'bedrock' };
    config.providers = { bedrock: {} };
    expect(await fastReadSpawns()).toBe(false);
  });

  it('an answer the model stopped at its cap is logged in numbers, whole or empty; one that ended by itself is not', async () => {
    const { log } = await import('../../src/logging/index.js');
    const info = vi.spyOn(log.task, 'info');
    const cuts = () => info.mock.calls.filter((c) => c[0] === CUT_LOG).map((c) => c[1] as Record<string, unknown>);
    try {
      sendMessageMock.mockResolvedValueOnce(text('1 SAME: both are the pear trees'));
      expect((await read()).text).toBe('1 SAME: both are the pear trees');
      expect(cuts()).toEqual([]);
      // Cut mid-answer: the caller still gets what was written.
      sendMessageMock.mockResolvedValueOnce({ content: [{ type: 'text', text: '1 SAME: both are the pear trees\n2 DIFF' }], stopReason: 'max_tokens' });
      expect((await read(6000)).text).toBe('1 SAME: both are the pear trees\n2 DIFF');
      // Cut while still thinking: no text at all.
      sendMessageMock.mockResolvedValueOnce({ content: [{ type: 'thinking', thinking: 'the cards are about pruning' }], stopReason: 'max_tokens' });
      expect((await read()).text).toBe('');
      expect(cuts()).toMatchObject([
        { source: 'thread-audit', read: 'propose', taskId: 'task-garden', provider: 'bedrock', maxTokens: 6000, textChars: 38 },
        { source: 'thread-audit', read: 'propose', taskId: 'task-garden', provider: 'bedrock', maxTokens: FAST_READ_MIN_TOKENS, textChars: 0 },
      ]);
      // Numbers only: no word of the answer or of the model's thinking.
      expect(JSON.stringify(cuts())).not.toMatch(/pear|pruning/);
    } finally { info.mockRestore(); }
  });
});

describe('callFastModel takes the direct route when the CLI is the main provider', () => {
  // 2026-11-30: on the direct route a read of 1024 tokens or fewer had its thinking turned off
  // (model.ts), and every judge that reads a card then read wrong most of the time.
  it('every read keeps the model thinking, on the direct route and through the CLI', async () => {
    const keeps = (n: number) => (sendMessageMock.mock.calls[n]![0] as { config: { keepThinking?: boolean; maxTokens?: number } }).config;
    sendMessageMock.mockResolvedValue(text('SAME: 1'));
    await call();
    expect(providerOf(0)).toBe('bedrock');
    expect(keeps(0)).toMatchObject({ keepThinking: true, maxTokens: FAST_READ_MIN_TOKENS });
    // The direct call fails: the same read through the CLI keeps it too.
    sendMessageMock.mockReset();
    sendMessageMock.mockRejectedValueOnce(Object.assign(new Error('throttled'), { status: 429 })).mockResolvedValue(text('SAME: 1'));
    await uncapped();
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
    expect(providerOf(1)).toBeUndefined();
    expect(keeps(1)).toMatchObject({ keepThinking: true });
    // A setup with no direct route.
    sendMessageMock.mockReset();
    sendMessageMock.mockResolvedValue(text('SAME: 1'));
    config.providers = { claude_cli: {} };
    await call();
    expect(keeps(0)).toMatchObject({ keepThinking: true });
  });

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

  it('the API\'s own refusal of one call goes on through the CLI, and the route stays', async () => {
    sendMessageMock.mockRejectedValueOnce(Object.assign(new Error('throttled'), { status: 429 })).mockResolvedValue(text('NONE'));
    expect((await call()).text).toBe('NONE');
    expect(providerOf(0)).toBe('bedrock');
    expect(providerOf(1)).toBeUndefined();
    expect(routeOn()).toBe(true);
  });

  it('only a failure that says the route does not work here is remembered', () => {
    expect(directRouteBroken(new Error('Could not load credentials from any providers'))).toBe(true);
    expect(directRouteBroken(Object.assign(new Error('forbidden'), { status: 403 }))).toBe(true);
    expect(directRouteBroken(Object.assign(new Error('unauthorized'), { status: 401 }))).toBe(true);
    for (const status of [400, 404, 429, 500, 503, 529]) expect(directRouteBroken(Object.assign(new Error('x'), { status }))).toBe(false);
  });

  it('a direct call out of its own time goes on through the CLI when time for a CLI turn is left', async () => {
    sendMessageMock.mockImplementationOnce(async () => { skew += 20_000; return timedOut; }).mockResolvedValue(text('NONE'));
    expect((await uncapped()).text).toBe('NONE');
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
    expect(providerOf(0)).toBe('bedrock');
    expect(providerOf(1)).toBeUndefined();
    // One slow answer says nothing about the route.
    expect(routeOn()).toBe(true);
  });

  it('a direct call out of its own time throws when no time for a CLI turn is left', async () => {
    // The capped read: 4 s of its 6 s went to the direct call, under CLI_FALLBACK_MIN_MS is left.
    expect(6_000 - 4_000).toBeLessThan(CLI_FALLBACK_MIN_MS);
    sendMessageMock.mockImplementation(async () => { skew += 4_000; return timedOut; });
    await expect(call()).rejects.toBeInstanceOf(FastCallTimeoutError);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
  });

  it('timeouts in a row of a fair budget leave the route alone; the next call rides the CLI only', async () => {
    sendMessageMock.mockImplementation(async (m: { config: { provider?: string } }) => {
      if (m.config.provider) { skew += 20_000; return timedOut; }
      return text('NONE');
    });
    for (let i = 0; i < DIRECT_TIMEOUTS_TO_SKIP; i += 1) {
      expect(routeOn()).toBe(true);
      await uncapped();
    }
    expect(routeOn()).toBe(false);
    sendMessageMock.mockClear();
    await uncapped();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
    expect(providerOf(0)).toBeUndefined();
  });

  it('a route left alone for its timeouts is tried again after DIRECT_TIMEOUT_SKIP_MS, sooner than a broken one', async () => {
    expect(DIRECT_TIMEOUT_SKIP_MS).toBeLessThan(DIRECT_ROUTE_RETRY_MS);
    sendMessageMock.mockImplementation(async (m: { config: { provider?: string } }) => {
      if (m.config.provider) { skew += 20_000; return timedOut; }
      return text('NONE');
    });
    for (let i = 0; i < DIRECT_TIMEOUTS_TO_SKIP; i += 1) await uncapped();
    const now = Date.now();
    // A second of slack: the skip is counted from the timeout itself, a moment before `now` was read.
    expect(fastCallRoute(config as unknown as Config, now + DIRECT_TIMEOUT_SKIP_MS - 1_000)).toBeUndefined();
    expect(fastCallRoute(config as unknown as Config, now + DIRECT_TIMEOUT_SKIP_MS)?.provider).toBe('bedrock');
  });

  it('two reads in flight that time out together are one slow moment, not two in a row', () => {
    const t = Date.now();
    expect(noteDirectRouteTimedOut('bedrock', t, t + 20_000)).toBe(false);
    // Started before the first one ended: the same slow moment.
    expect(noteDirectRouteTimedOut('bedrock', t + 5, t + 20_001)).toBe(false);
    expect(routeOn()).toBe(true);
    // Started after it: the second in a row.
    expect(noteDirectRouteTimedOut('bedrock', t + 20_002, t + 40_000)).toBe(true);
    expect(routeOn()).toBe(false);
  });

  it('an answer between two timeouts keeps the route', async () => {
    const slow = async () => { skew += 20_000; return timedOut; };
    sendMessageMock.mockImplementationOnce(slow).mockResolvedValueOnce(text('NONE'))   // times out, the CLI answers
      .mockResolvedValueOnce(text('SAME: 1'))                                            // the direct route answers
      .mockImplementationOnce(slow).mockResolvedValueOnce(text('NONE'));                 // times out again
    await uncapped();
    await uncapped();
    await uncapped();
    expect(routeOn()).toBe(true);
  });

  it('a timeout of a cut-short try says nothing about the route', async () => {
    // The capped read's direct try is 4 s: under FAIR_DIRECT_TRY_MS, however often it runs out.
    expect(4_000).toBeLessThan(FAIR_DIRECT_TRY_MS);
    sendMessageMock.mockImplementation(async () => { skew += 4_000; return timedOut; });
    for (let i = 0; i < DIRECT_TIMEOUTS_TO_SKIP + 1; i += 1) await expect(call()).rejects.toBeInstanceOf(FastCallTimeoutError);
    expect(routeOn()).toBe(true);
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

describe('a read on a model someone chose', () => {
  const CHOSEN = 'global.anthropic.claude-opus-5-6';
  const chosen = () => callFastModel({ system: 's', input: 'i', source: 'thread-audit', directMs: 20_000, model: CHOSEN });

  it('rides the direct route with that model', async () => {
    sendMessageMock.mockResolvedValue(text('ok'));
    expect((await chosen()).text).toBe('ok');
    expect((sendMessageMock.mock.calls[0]![0] as { config: object }).config).toMatchObject({ provider: 'bedrock', model: CHOSEN });
  });

  it('never goes on through the CLI, which would answer with its own default model, and leaves the fast route standing', async () => {
    sendMessageMock.mockResolvedValue(timedOut);
    for (let i = 0; i < DIRECT_TIMEOUTS_TO_SKIP + 1; i++) await expect(chosen()).rejects.toThrow();
    sendMessageMock.mockRejectedValue(Object.assign(new Error('no credentials'), { name: 'CredentialsProviderError' }));
    await expect(chosen()).rejects.toThrow();
    expect(sendMessageMock).toHaveBeenCalledTimes(DIRECT_TIMEOUTS_TO_SKIP + 2);
    expect(routeOn()).toBe(true);
  });

  it('with no route that serves it, says so and asks nobody', async () => {
    config.providers = { claude_cli: {} };
    await expect(chosen()).rejects.toThrow(/no route here serves/);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });
});
