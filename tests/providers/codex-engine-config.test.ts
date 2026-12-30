/**
 * engines.codex (provider, default model and effort) reaches every Codex spawn
 * through resolveCodexAdapterConfig: a start on this machine, a start on another
 * host, and the codex-acp adapter's own app-server command line. Real functions
 * and a real AcpSession; only the daemon connection and the codex binary are fakes.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-codex-engine-config'))

// A start reads its host's own config.toml for the permission (codex-launch-mode.ts): these hosts have none.
vi.mock('../../src/core/daemon-file-reader.js', () => ({
  DaemonFileReader: class { async readFileBytes(): Promise<null> { return null } },
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { _resetForTesting } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { AcpSession } from '../../src/providers/acp-session.js'
import {
  CodexEngineConfigError,
  codexPickForProvider,
  codexEnvAtPlace,
  codexProviderForPlace,
  mapCodexCatalog,
  readCodexEngineSettings,
  resolveCodexAdapterConfig,
  resolveCodexEngine,
} from '../../src/providers/codex-engine-config.js'
import { classifyDeliveryFailure } from '../../src/providers/delivery-failure.js'
import { isLoopbackUrl } from '../../src/core/service-url.js'
import { guardedPath } from '../setup/exec-guard.js'

const ARTIFACTS = { workerCmd: ['worker'], adapterCmd: ['adapter'] }
const PROXY = { base_url: 'http://llm.example.test:9000/v1', name: 'my-proxy' }
const OVERRIDE = {
  model_provider: 'my-proxy',
  model_providers: { 'my-proxy': { name: 'my-proxy', base_url: 'http://llm.example.test:9000/v1', wire_api: 'responses', requires_openai_auth: false } },
}

beforeEach(async () => {
  _resetForTesting()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** Establish a codex session against a fake daemon and return the env acpStart carried. */
async function startEnv(options: { host?: string; acpConfig?: Record<string, string> } = {}): Promise<Record<string, string>> {
  const session = new AcpSession({
    taskId: '', project: '', cwd: '/tmp', mode: 'default', engine: 'codex',
    runtimeId: `acp-codex-${Math.random().toString(36).slice(2)}`, artifacts: ARTIFACTS,
    ...(options.host ? { host: options.host } : {}),
    ...(options.acpConfig ? { acpConfig: options.acpConfig } : {}),
  })
  const send = vi.fn(async (command: string) => command === 'acpStart'
    ? { ok: true, session: { sessionId: `thread-${Math.random().toString(36).slice(2)}` }, journalPath: '/tmp/x.acp.jsonl' }
    : { ok: true })
  Object.assign(session as object, { conn: { connected: true, send } })
  await session.establish()
  const start = send.mock.calls.find((call) => call[0] === 'acpStart')?.[1] as { env?: Record<string, string> }
  return start.env ?? {}
}

const codexConfigOf = (env: Record<string, string>) => (env.CODEX_CONFIG ? JSON.parse(env.CODEX_CONFIG) as Record<string, unknown> : undefined)

describe('resolveCodexAdapterConfig', () => {
  it('no engines.codex settings: a generic install gets no override, and an old CODEX_CONFIG passes through unchanged', () => {
    expect(resolveCodexAdapterConfig({}, undefined)).toBeUndefined()
    expect(resolveCodexAdapterConfig({ engines: { codex: { env: {} } } }, undefined)).toBeUndefined()
    const old = { ...OVERRIDE, model_context_window: 1000000 }
    expect(resolveCodexAdapterConfig({ engines: { codex: { env: { CODEX_CONFIG: JSON.stringify(old) } } } }, JSON.stringify(old))).toEqual(old)
    // A pick never rides the thread config without a provider: the adapter's own switch applies it.
    expect(resolveCodexAdapterConfig({}, undefined, { pick: { model: 'gpt-example' } })).toBeUndefined()
  })

  it('a provider becomes model_provider and its model_providers entry', () => {
    expect(resolveCodexAdapterConfig({ engines: { codex: { provider: PROXY } } }, undefined)).toEqual(OVERRIDE)
    const keyed = resolveCodexAdapterConfig({ engines: { codex: { provider: { base_url: 'https://llm.example.com/v1', env_key: 'MY_PROXY_KEY', wire_api: 'chat' } } } }, undefined)
    expect(keyed).toEqual({
      model_provider: 'walnut-provider',
      model_providers: { 'walnut-provider': { name: 'walnut-provider', base_url: 'https://llm.example.com/v1', wire_api: 'chat', env_key: 'MY_PROXY_KEY' } },
    })
  })

  it('explicit CODEX_CONFIG keys win, other providers and keys are kept', () => {
    const explicit = {
      model_provider: 'old-proxy',
      model_context_window: 1000000,
      model_providers: { 'old-proxy': { base_url: 'http://127.0.0.1:9001/v1' }, 'my-proxy': { base_url: 'http://127.0.0.1:9002/v1' } },
    }
    const merged = resolveCodexAdapterConfig({ engines: { codex: { provider: PROXY, model: 'gpt-example' } } }, JSON.stringify(explicit))
    expect(merged).toEqual({
      model_provider: 'old-proxy',
      model: 'gpt-example',
      model_context_window: 1000000,
      model_providers: { 'old-proxy': { base_url: 'http://127.0.0.1:9001/v1' }, 'my-proxy': { base_url: 'http://127.0.0.1:9002/v1' } },
    })
  })

  it('default model and effort apply only when the session names none', () => {
    const config = { engines: { codex: { model: 'gpt-example', effort: 'xhigh' } } }
    expect(resolveCodexAdapterConfig(config, undefined)).toEqual({ model: 'gpt-example', model_reasoning_effort: 'xhigh' })
    // A qualified default carries its effort.
    expect(resolveCodexAdapterConfig({ engines: { codex: { model: 'gpt-example[high]' } } }, undefined)).toEqual({ model: 'gpt-example', model_reasoning_effort: 'high' })
    // With a provider, a session's own pick replaces the default on the thread.
    const withProvider = { engines: { codex: { provider: PROXY, model: 'gpt-example', effort: 'xhigh' } } }
    expect(resolveCodexAdapterConfig(withProvider, undefined, { pick: { model: 'gpt-other', reasoning_effort: 'low' } }))
      .toMatchObject({ model: 'gpt-other', model_reasoning_effort: 'low' })
    expect(resolveCodexAdapterConfig(withProvider, undefined, { pick: { model: 'gpt-other[medium]' } }))
      .toMatchObject({ model: 'gpt-other', model_reasoning_effort: 'medium' })
    expect(resolveCodexAdapterConfig(withProvider, undefined, { pick: undefined }))
      .toMatchObject({ model: 'gpt-example', model_reasoning_effort: 'xhigh' })
  })

  it('a model_prefix maps bare ids, and leaves prefixed ones', () => {
    const config = { engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' }, model: 'gpt-example' } } }
    expect(resolveCodexAdapterConfig(config, undefined)).toMatchObject({ model: 'vendor.gpt-example' })
    const { settings } = resolveCodexEngine(config, undefined)
    expect(codexPickForProvider({ model: 'gpt-other[xhigh]' }, settings)).toEqual({ model: 'vendor.gpt-other', reasoning_effort: 'xhigh' })
    expect(codexPickForProvider({ model: 'vendor.gpt-other' }, settings)).toEqual({ model: 'vendor.gpt-other' })
  })

  it('the prefix follows the provider the thread goes to', () => {
    const prefixed = { ...PROXY, model_prefix: 'vendor.' }
    // A bare model the user's CODEX_CONFIG names, sent to this provider, gets its prefix.
    expect(resolveCodexAdapterConfig({ engines: { codex: { provider: prefixed } } }, JSON.stringify({ model: 'gpt-x' })))
      .toMatchObject({ model_provider: 'my-proxy', model: 'vendor.gpt-x' })
    // A CODEX_CONFIG that routes to another provider: that provider's ids, no prefix on the model or a pick.
    const other = JSON.stringify({ model_provider: 'other', model: 'gpt-x' })
    const config = { engines: { codex: { provider: prefixed, env: { CODEX_CONFIG: other } } } }
    expect(resolveCodexAdapterConfig(config, other, { pick: { model: 'gpt-y' } })).toMatchObject({ model_provider: 'other', model: 'gpt-y' })
    expect(codexPickForProvider({ model: 'gpt-y' }, resolveCodexEngine(config, other).settings)).toEqual({ model: 'gpt-y' })
  })

  it('one effective provider drives every use of the prefix, wherever the routing CODEX_CONFIG comes from', () => {
    // This server's own env selects provider `other` (engines.codex.env holds no CODEX_CONFIG).
    const config = { engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' }, model: 'gpt-x' } } }
    const other = JSON.stringify({ model_provider: 'other', model_providers: { other: { base_url: 'http://127.0.0.1:9003/v1' } } })
    const r = resolveCodexEngine(config, other, { pick: { model: 'gpt-y' } })
    expect(r.prefix).toBeUndefined()
    expect(r.baseConfig).toMatchObject({ model_provider: 'other', model: 'gpt-y' })
    expect(r.settings.provider?.model_prefix).toBeUndefined()
    // The menu and the replay read the same settings: no prefix for `other`.
    const menu = { models: [{ modelId: 'gpt-y[low]', name: 'Y' }], currentModelId: 'gpt-y[low]' }
    expect(mapCodexCatalog(menu, r.settings)).toBe(menu)
    expect(codexPickForProvider({ model: 'gpt-y' }, r.settings)).toEqual({ model: 'gpt-y' })
    // Without the routing CODEX_CONFIG everything takes the prefix.
    const ours = resolveCodexEngine(config, undefined, { pick: { model: 'gpt-y' } })
    expect([ours.prefix, ours.baseConfig?.model]).toEqual(['vendor.', 'vendor.gpt-y'])
    expect(resolveCodexEngine(config, undefined).baseConfig?.model).toBe('vendor.gpt-x')
  })

  it('a wrong setting fails loudly instead of routing to another provider', () => {
    const bad = (provider: unknown) => () => resolveCodexAdapterConfig({ engines: { codex: { provider } } }, undefined)
    expect(bad({})).toThrow(CodexEngineConfigError)
    expect(bad({ base_url: 'ftp://x' })).toThrow(/http/)
    expect(bad({ base_url: 'http://x/v1', name: 'my proxy' })).toThrow(/name/)
    expect(bad({ base_url: 'http://x/v1', name: 'openai' })).toThrow(/built-in/)
    expect(bad({ base_url: 'http://x/v1', wire_api: 'grpc' })).toThrow(/wire_api/)
    expect(bad({ base_url: 'http://x/v1', env_key: 'sk-not-a-name' })).toThrow(/NAME/)
    expect(() => resolveCodexAdapterConfig({ engines: { codex: { effort: 'Very High' } } }, undefined)).toThrow(/effort/)
  })
})

describe('mapCodexCatalog: the menu offers the ids the endpoint answers to', () => {
  const catalog = {
    models: [
      { modelId: 'gpt-example[low]', name: 'GPT Example (low)' },
      { modelId: 'gpt-example[xhigh]', name: 'GPT Example (xhigh)' },
      { modelId: 'vendor.gpt-example[low]', name: 'GPT Example (low)' },
    ],
    currentModelId: 'gpt-example[xhigh]',
  }
  it('prefixes bare ids, drops the duplicates that makes, and keeps names', () => {
    const mapped = mapCodexCatalog(catalog, resolveCodexEngine({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' } } } }, undefined).settings)
    expect(mapped.models).toEqual([
      { modelId: 'vendor.gpt-example[low]', name: 'GPT Example (low)' },
      { modelId: 'vendor.gpt-example[xhigh]', name: 'GPT Example (xhigh)' },
    ])
    expect(mapped.currentModelId).toBe('vendor.gpt-example[xhigh]')
  })
  it('without a prefix the catalog is untouched', () => {
    expect(mapCodexCatalog(catalog, readCodexEngineSettings({ engines: { codex: { provider: PROXY } } }))).toBe(catalog)
    expect(mapCodexCatalog(catalog, {})).toBe(catalog)
  })
})

describe('AcpSession: every Codex start carries the provider', () => {
  it('a start on this machine carries it in CODEX_CONFIG', async () => {
    await updateConfig({ engines: { codex: { provider: PROXY } } } as never)
    expect(codexConfigOf(await startEnv())).toMatchObject(OVERRIDE)
  })

  it('a start on another host carries it too (the server builds the env and sends it with acpStart)', async () => {
    await updateConfig({ engines: { codex: { provider: PROXY } } } as never)
    const env = await startEnv({ host: 'devbox' })
    expect(codexConfigOf(env)).toMatchObject(OVERRIDE)
    // This machine's paths stay home; the provider is not one of them.
    expect(env.CODEX_PATH).toBeUndefined()
  })

  it('no provider configured: the start carries no provider override', async () => {
    for (const host of [undefined, 'devbox']) {
      const env = await startEnv({ host })
      expect(env.WALNUT_CODEX_MODEL_PREFIX).toBeUndefined()
      const config = codexConfigOf(env)
      expect(config?.model_provider).toBeUndefined()
      expect(config?.model_providers).toBeUndefined()
    }
  })

  it('an old CODEX_CONFIG-only config reaches both starts unchanged', async () => {
    const old = { ...OVERRIDE, model_context_window: 1000000 }
    await updateConfig({ engines: { codex: { env: { CODEX_CONFIG: JSON.stringify(old), MODEL_PROVIDER: 'my-proxy' } } } } as never)
    for (const host of [undefined, 'devbox']) {
      const env = await startEnv({ host })
      expect(codexConfigOf(env)).toMatchObject(old)
      expect(env.MODEL_PROVIDER).toBe('my-proxy')
    }
  })

  it('default model and effort ride a start that names none; a pick wins and gets the endpoint prefix', async () => {
    await updateConfig({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' }, model: 'gpt-example', effort: 'xhigh' } } } as never)
    const local = await startEnv()
    expect(codexConfigOf(local)).toMatchObject({ model: 'vendor.gpt-example', model_reasoning_effort: 'xhigh' })
    // The patched adapter builds Codex a catalog under the prefixed ids from this.
    expect(local.WALNUT_CODEX_MODEL_PREFIX).toBe('vendor.')
    expect((await startEnv({ host: 'devbox' })).WALNUT_CODEX_MODEL_PREFIX).toBe('vendor.')
    // A bare pick (the id codex lists, which on this endpoint starts a session with no tools)
    // reaches the adapter as the prefixed id, here and on another host.
    for (const host of [undefined, 'devbox']) {
      const config = codexConfigOf(await startEnv({ host, acpConfig: { model: 'gpt-other', reasoning_effort: 'low' } }))
      expect(config).toMatchObject({ model: 'vendor.gpt-other', model_reasoning_effort: 'low', model_provider: 'my-proxy' })
    }
  })

  it('a CODEX_CONFIG in this server\'s own env that routes elsewhere turns the prefix off for the start', async () => {
    await updateConfig({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' } } } } as never)
    const saved = process.env.CODEX_CONFIG
    process.env.CODEX_CONFIG = JSON.stringify({ model_provider: 'other', model_providers: { other: { base_url: 'http://127.0.0.1:9003/v1' } } })
    try {
      const env = await startEnv({ acpConfig: { model: 'gpt-y' } })
      expect(env.WALNUT_CODEX_MODEL_PREFIX).toBeUndefined()
      expect(codexConfigOf(env)).toMatchObject({ model_provider: 'other', model: 'gpt-y' })
    } finally {
      if (saved === undefined) delete process.env.CODEX_CONFIG
      else process.env.CODEX_CONFIG = saved
    }
  })

  it('a stored bare pick is replayed as the id the thread started on, never switched back to the bare one', async () => {
    await updateConfig({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' } } } } as never)
    const session = new AcpSession({ taskId: '', project: '', cwd: '/tmp', mode: 'default', engine: 'codex', artifacts: ARTIFACTS })
    const asStarted = (session as unknown as { codexPickAsStarted(s: Record<string, string>): Promise<Record<string, string>> }).codexPickAsStarted.bind(session)
    expect(await asStarted({ model: 'gpt-other', mode: 'agent' })).toEqual({ model: 'vendor.gpt-other', mode: 'agent' })
    expect(await asStarted({ mode: 'agent' })).toEqual({ mode: 'agent' })
  })
})

/** A provider on this machine's own proxy: only the machine whose config it is can reach it. */
const LOOPBACK = { base_url: 'http://127.0.0.1:8402/openai/v1', name: 'local-proxy', wire_api: 'responses', model_prefix: 'openai.' }
/** A host's own proxy, at its own port. */
const HOST_OWN = { base_url: 'http://127.0.0.1:18402/v1', name: 'host-relay' }
/** A full engines.codex with a loopback provider: the env names that provider too, so both places must agree. */
const FULL_LOOPBACK_ENGINE = {
  provider: LOOPBACK, model: 'gpt-6.2-sol', effort: 'xhigh',
  env: { MODEL_PROVIDER: 'local-proxy', CODEX_CONFIG: '{"model_context_window": 1000000}', SOME_SETTING: 'kept' },
}

describe('codexProviderForPlace: the provider for the machine Codex runs on', () => {
  const codexOf = (out: { config: Record<string, unknown> }) =>
    ((out.config.engines as Record<string, Record<string, unknown>> | undefined)?.codex ?? {})
  const providerOf = (out: { config: Record<string, unknown> }) => codexOf(out).provider
  /** The error a start at that place gets, or null when it starts. */
  const refusalOf = (out: { config: Record<string, unknown> }): string | null => {
    try { resolveCodexEngine(out.config, undefined); return null } catch (err) { expect(err).toBeInstanceOf(CodexEngineConfigError); return (err as Error).message }
  }

  it('a host with its own provider gets it, over any global one', () => {
    const config = { engines: { codex: { provider: LOOPBACK, model: 'gpt-example' } }, hosts: { devbox: { hostname: 'devbox', engines: { codex: { provider: HOST_OWN } } } } }
    const out = codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false })
    expect(providerOf(out)).toEqual(HOST_OWN)
    expect(out.source).toEqual({ from: 'host', host: 'devbox' })
    expect(refusalOf(out)).toBeNull()
    // The rest of engines.codex stays: a default model still applies there.
    expect(codexOf(out).model).toBe('gpt-example')
    // Another host has none of its own: the global rule applies to it, a refusal.
    expect(refusalOf(codexProviderForPlace(config, { host: 'other', configIsThisMachine: false }))).toMatch(/hosts:\n {2}other:\n/)
  })

  it('a loopback global on another machine refuses the start, naming the host and the setting with an example', () => {
    for (const base_url of ['http://127.0.0.1:8402/v1', 'http://localhost:9000/v1', 'http://[::1]:9000/v1', 'http://127.1.2.3/v1', 'http://[::ffff:127.0.0.1]:9000/v1']) {
      const out = codexProviderForPlace({ engines: { codex: { provider: { ...LOOPBACK, base_url } } } }, { host: 'devbox', configIsThisMachine: false })
      expect(out.source).toEqual({ from: 'refused-loopback', host: 'devbox', name: 'local-proxy', base_url })
      const why = refusalOf(out)!
      expect(why).toContain('engines.codex: provider "local-proxy"')
      expect(why).toContain('host "devbox"')
      expect(why).toContain('hosts:\n  devbox:\n    engines:\n      codex:\n        provider:\n')
    }
  })

  it('the real-shaped config: on another host its MODEL_PROVIDER and CODEX_CONFIG entries for the loopback provider never go', () => {
    const config = { engines: { codex: FULL_LOOPBACK_ENGINE }, hosts: { devbox: { hostname: 'devbox', engines: { codex: { provider: HOST_OWN } } }, other: { hostname: 'other' } } }
    // The host's own provider: MODEL_PROVIDER named the global one, so it is gone; the rest stays.
    const own = codexOf(codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false }))
    expect(own.env).toEqual({ CODEX_CONFIG: '{"model_context_window":1000000}', SOME_SETTING: 'kept' })
    const resolved = resolveCodexEngine({ engines: { codex: own } }, (own.env as Record<string, string>).CODEX_CONFIG)
    expect(resolved.baseConfig).toMatchObject({ model_provider: 'host-relay', model: 'gpt-6.2-sol', model_context_window: 1000000 })
    expect(JSON.stringify(resolved.baseConfig)).not.toContain(LOOPBACK.base_url)
    // No provider of its own: refused, its env stripped all the same.
    const other = codexProviderForPlace(config, { host: 'other', configIsThisMachine: false })
    expect(refusalOf(other)).toContain('host "other"')
    expect((codexOf(other).env as Record<string, string>).MODEL_PROVIDER).toBeUndefined()
    // This machine keeps it all.
    expect(codexOf(codexProviderForPlace(config, { configIsThisMachine: true })).env).toEqual(FULL_LOOPBACK_ENGINE.env)
  })

  it('every env entry tied to the global provider is left out where it is not used, and nothing else', () => {
    const global = { ...LOOPBACK, env_key: 'LOCAL_PROXY_KEY' }
    const env = {
      MODEL_PROVIDER: 'local-proxy',
      LOCAL_PROXY_KEY: 'k-1',
      OPENAI_BASE_URL: 'http://127.0.0.1:8402/openai/v1',
      CODEX_CONFIG: JSON.stringify({
        model_provider: 'local-proxy', model_context_window: 1000000,
        model_providers: { 'local-proxy': { base_url: 'http://127.0.0.1:8402/openai/v1' }, 'same-url': { base_url: 'http://127.0.0.1:8402/openai/v1/' }, other: { base_url: 'https://other.example.com/v1' } },
      }),
      UNRELATED: 'stays',
    }
    const config = { engines: { codex: { provider: global, env } }, hosts: { devbox: { hostname: 'd', engines: { codex: { provider: HOST_OWN } } } } }
    const out = codexOf(codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false })).env as Record<string, string>
    expect(Object.keys(out).sort()).toEqual(['CODEX_CONFIG', 'UNRELATED'])
    expect(JSON.parse(out.CODEX_CONFIG)).toEqual({ model_context_window: 1000000, model_providers: { other: { base_url: 'https://other.example.com/v1' } } })
    // A host provider of the same name and key variable keeps both: they name the one used.
    const same = { ...config, hosts: { devbox: { hostname: 'd', engines: { codex: { provider: { ...HOST_OWN, name: 'local-proxy', env_key: 'LOCAL_PROXY_KEY' } } } } } }
    const kept = codexOf(codexProviderForPlace(same, { host: 'devbox', configIsThisMachine: false })).env as Record<string, string>
    expect(kept.MODEL_PROVIDER).toBe('local-proxy')
    expect(kept.LOCAL_PROXY_KEY).toBe('k-1')
  })

  it('an engine env overlay built elsewhere is stripped the same at a host, and kept where the global is used', () => {
    const config = { engines: { codex: FULL_LOOPBACK_ENGINE }, hosts: { devbox: { hostname: 'devbox', engines: { codex: { provider: HOST_OWN } } } } }
    const overlay = { MODEL_PROVIDER: 'local-proxy', CODEX_CONFIG: '{"model_context_window":1000000}', SOME_SETTING: 'kept' }
    const atHost = codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false }).config
    expect(codexEnvAtPlace(overlay, atHost)).toEqual({ CODEX_CONFIG: '{"model_context_window":1000000}', SOME_SETTING: 'kept' })
    const here = codexProviderForPlace(config, { configIsThisMachine: true }).config
    expect(codexEnvAtPlace(overlay, here)).toBe(overlay)
    expect(codexEnvAtPlace(undefined, atHost)).toBeUndefined()
  })

  it('a host provider that is the global one (its id, or its server) keeps the user\'s own CODEX_CONFIG and env for it', () => {
    // Every machine runs the same proxy at the same port: the host's provider repeats the global one.
    const userConfig = {
      model_context_window: 1000000,
      model_providers: { 'local-proxy': { base_url: 'http://127.0.0.1:8402/openai/v1', http_headers: { 'x-team': 'a' }, request_max_retries: 7 } },
    }
    const env = { MODEL_PROVIDER: 'local-proxy', OPENAI_BASE_URL: 'http://127.0.0.1:8402/openai/v1', CODEX_CONFIG: JSON.stringify(userConfig) }
    for (const own of [{ ...LOOPBACK }, { ...LOOPBACK, name: 'devbox-proxy' }]) {
      const config = { engines: { codex: { provider: LOOPBACK, env } }, hosts: { devbox: { hostname: 'd', engines: { codex: { provider: own } } } } }
      const out = codexOf(codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false })).env as Record<string, string>
      expect(out, own.name).toEqual(env)
    }
  })

  it('the user\'s CODEX_CONFIG entry of the used provider\'s id keeps its other keys, at the server it is at there', () => {
    const userConfig = { model_providers: { 'host-relay': { base_url: 'http://localhost:8402/openai/v1', http_headers: { 'x-team': 'a' } } } }
    const config = { engines: { codex: { provider: LOOPBACK, env: { CODEX_CONFIG: JSON.stringify(userConfig) } } }, hosts: { devbox: { hostname: 'd', engines: { codex: { provider: HOST_OWN } } } } }
    const own = codexOf(codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false }))
    const resolved = resolveCodexEngine({ engines: { codex: own } }, (own.env as Record<string, string>).CODEX_CONFIG)
    expect((resolved.baseConfig!.model_providers as Record<string, unknown>)['host-relay']).toEqual({ base_url: HOST_OWN.base_url, http_headers: { 'x-team': 'a' } })
  })

  it('an env sent to another machine loses every loopback provider but the one used there: any spelling, a profile, MODEL_PROVIDER, a URL value', () => {
    const userConfig = {
      model_provider: 'lp2', profile: 'lp',
      profiles: { lp: { model_provider: 'local-proxy', model: 'm' }, far: { model_provider: 'far' } },
      model_providers: { lp2: { base_url: 'http://localhost:8402/openai/v1' }, v6: { base_url: 'http://[::1]:8402/v1' }, far: { base_url: 'https://far.example.com/v1' }, mine: { base_url: 'http://127.0.0.1:18402/other' } },
    }
    const env = { MODEL_PROVIDER: 'v6', OPENAI_BASE_URL: 'http://localhost:8402/openai/v1', HOST_URL: 'http://127.0.0.1:18402/v1', CODEX_CONFIG: JSON.stringify(userConfig), PLAIN: 'kept' }
    const config = { engines: { codex: { provider: LOOPBACK, env } }, hosts: { devbox: { hostname: 'd', engines: { codex: { provider: HOST_OWN } } } } }
    const out = codexOf(codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false })).env as Record<string, string>
    expect(Object.keys(out).sort()).toEqual(['CODEX_CONFIG', 'HOST_URL', 'PLAIN'])
    expect(JSON.parse(out.CODEX_CONFIG)).toEqual({
      profile: 'lp',
      profiles: { lp: { model: 'm' }, far: { model_provider: 'far' } },
      // The host's own server (another path on its port) stays; the far one is not loopback.
      model_providers: { far: { base_url: 'https://far.example.com/v1' }, mine: { base_url: 'http://127.0.0.1:18402/other' } },
    })
    // This machine, and a follower reading its own env, keep all of it.
    expect(codexOf(codexProviderForPlace(config, { configIsThisMachine: true })).env).toEqual(env)
    expect(codexOf(codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false, follower: true })).env).toEqual(env)
  })

  it('guard: at another machine, no loopback endpoint but the used one is left, and every provider named is one defined', () => {
    // Every loopback spelling isLoopbackHostname knows, written in every place a provider can be named.
    const spellings = ['127.0.0.1', '127.9.9.9', 'localhost', 'a.localhost', '[::1]', '[::ffff:127.0.0.1]', '0.0.0.0', '[::]']
    for (const host of spellings) expect(isLoopbackUrl(`http://${host}:1/`), host).toBe(true)
    for (const spelling of spellings) {
      const at = `http://${spelling}:8402/v1`
      const userConfig = { model_provider: 'p', profiles: { x: { model_provider: 'p' } }, model_providers: { p: { base_url: at } } }
      const env = { MODEL_PROVIDER: 'p', SOME_URL: at, CODEX_CONFIG: JSON.stringify(userConfig) }
      for (const hostProvider of [HOST_OWN, undefined]) {
        for (const global of [LOOPBACK, PROXY]) {
          const config = { engines: { codex: { provider: global, env } }, hosts: { devbox: { hostname: 'd', ...(hostProvider ? { engines: { codex: { provider: hostProvider } } } : {}) } } }
          const out = codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false })
          const left = codexOf(out).env as Record<string, string>
          const usedUrl = hostProvider?.base_url ?? (global === PROXY ? PROXY.base_url : undefined)
          let resolved: Record<string, unknown> = {}
          try { resolved = resolveCodexEngine(out.config, left.CODEX_CONFIG).baseConfig ?? {} } catch { /* a refusal: only the env is judged */ }
          const text = JSON.stringify({ left, resolved })
          for (const url of text.match(/https?:\/\/[^\s"\\,]+/g) ?? []) {
            if (!isLoopbackUrl(url)) continue
            expect(usedUrl && new URL(url).port === new URL(usedUrl).port, `${spelling}: ${url} left`).toBeTruthy()
          }
          const defined = new Set(Object.keys((resolved.model_providers as Record<string, unknown> | undefined) ?? {}))
          const parsed = left.CODEX_CONFIG ? JSON.parse(left.CODEX_CONFIG) as Record<string, unknown> : {}
          const named = [left.MODEL_PROVIDER, parsed.model_provider, ...Object.values((parsed.profiles as Record<string, Record<string, unknown>> | undefined) ?? {}).map((p) => p.model_provider)]
          for (const id of named.filter((v): v is string => typeof v === 'string')) expect(defined.has(id), `${spelling}: ${id} named, not defined`).toBe(true)
        }
      }
    }
  })

  it('the refusal and the env rule are plain data: a deep copy of the resolved config still refuses and still strips', () => {
    const config = { engines: { codex: FULL_LOOPBACK_ENGINE } }
    const out = codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false })
    for (const copy of [structuredClone(out.config), JSON.parse(JSON.stringify(out.config)) as Record<string, unknown>]) {
      expect(refusalOf({ config: copy })).toContain('hosts.<name>.engines.codex.provider')
      expect(codexEnvAtPlace({ MODEL_PROVIDER: 'local-proxy', OTHER: 'x' }, copy)).toEqual({ OTHER: 'x' })
    }
  })

  it('a refusal is a setting: 422 with its code, and a permanent delivery failure that keeps its words', () => {
    const out = codexProviderForPlace({ engines: { codex: FULL_LOOPBACK_ENGINE } }, { host: 'devbox', configIsThisMachine: false })
    let caught: unknown
    try { resolveCodexEngine(out.config, undefined) } catch (err) { caught = err }
    expect(caught).toMatchObject({ status: 422, code: 'engine_config' })
    const verdict = classifyDeliveryFailure(caught)
    expect(verdict).toMatchObject({ kind: 'permanent', code: 'engine_config' })
    expect(verdict.reason).toContain('base_url: http://127.0.0.1:<port of the proxy on that host>/v1')
  })

  it('a non-loopback global reaches every host, with its env', () => {
    const config = { engines: { codex: { provider: PROXY, env: { MODEL_PROVIDER: 'my-proxy' } } } }
    const out = codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false })
    expect(codexOf(out).provider).toBe(PROXY)
    expect(codexOf(out).env).toEqual({ MODEL_PROVIDER: 'my-proxy' })
    expect(out.source).toEqual({ from: 'global' })
  })

  it('on the machine whose config it is, a loopback global is used as before', () => {
    const config = { engines: { codex: { provider: LOOPBACK } } }
    const out = codexProviderForPlace(config, { configIsThisMachine: true })
    expect(out.config).toBe(config)
    expect(out.source).toEqual({ from: 'global' })
  })

  it('a provider written under another name of the same machine is found (its aliases)', () => {
    const config = { engines: { codex: { provider: LOOPBACK } }, hosts: { 'devbox-ssh': { hostname: 'devbox', engines: { codex: { provider: HOST_OWN } } }, devbox: { hostname: 'devbox.walnut-net.invalid' } } }
    const out = codexProviderForPlace(config, { host: 'devbox', aliases: ['devbox-ssh'], configIsThisMachine: false })
    expect(providerOf(out)).toEqual(HOST_OWN)
    expect(out.source).toEqual({ from: 'host', host: 'devbox-ssh' })
    // Its own key wins over an alias's.
    const both = { ...config, hosts: { ...config.hosts, devbox: { hostname: 'x', engines: { codex: { provider: PROXY } } } } }
    expect(providerOf(codexProviderForPlace(both, { host: 'devbox', aliases: ['devbox-ssh'], configIsThisMachine: false }))).toEqual(PROXY)
    // No proven alias: not found, so refused.
    expect(codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false }).source.from).toBe('refused-loopback')
  })

  it('nothing set: nothing changes', () => {
    const config = { hosts: { devbox: { hostname: 'devbox' } } }
    const out = codexProviderForPlace(config, { host: 'devbox', configIsThisMachine: false })
    expect(out.source).toEqual({ from: 'none' })
    expect(readCodexEngineSettings(out.config)).toEqual({})
    // On this machine nothing changes at all.
    expect(codexProviderForPlace(config, { configIsThisMachine: true })).toEqual({ config, source: { from: 'none' } })
  })
})

describe('AcpSession: the provider is the one for the host the session runs on', () => {
  it('a loopback global reaches a start here; on another host with none of its own the start is refused and sends nothing', async () => {
    await updateConfig({ engines: { codex: FULL_LOOPBACK_ENGINE } } as never)
    expect(codexConfigOf(await startEnv())).toMatchObject({ model_provider: 'local-proxy' })
    await expect(startEnv({ host: 'devbox' })).rejects.toThrow(/hosts\.<name>|hosts:\n {2}devbox:/)
  })

  it('a host with its own provider starts on it, without the env that named the global one; this machine keeps the global one', async () => {
    await updateConfig({ engines: { codex: FULL_LOOPBACK_ENGINE }, hosts: { devbox: { hostname: 'devbox', engines: { codex: { provider: HOST_OWN } } } } } as never)
    const remote = await startEnv({ host: 'devbox' })
    expect(codexConfigOf(remote)).toMatchObject({
      model_provider: 'host-relay',
      model_providers: { 'host-relay': { base_url: 'http://127.0.0.1:18402/v1', wire_api: 'responses', requires_openai_auth: false } },
      model_context_window: 1000000,
    })
    expect(remote.MODEL_PROVIDER).toBeUndefined()
    expect(remote.SOME_SETTING).toBe('kept')
    expect(JSON.stringify(remote)).not.toContain(LOOPBACK.base_url)
    const local = await startEnv()
    expect(codexConfigOf(local)).toMatchObject({ model_provider: 'local-proxy' })
    expect(local.MODEL_PROVIDER).toBe('local-proxy')
  })

  it('another engine on a host reads no Codex provider: no refusal, no warn about one, its own env as written', async () => {
    await updateConfig({ engines: { codex: FULL_LOOPBACK_ENGINE, opencode: { env: { OPENCODE_SETTING: 'x' } } }, session: { tag_requests: true } } as never)
    const { log } = await import('../../src/logging/index.js')
    ;(await import('../../src/providers/codex-engine-source.js'))._resetCodexSourceNotesForTesting()
    const warn = vi.spyOn(log.session, 'warn')
    const session = new AcpSession({ taskId: 't-1', project: '', cwd: '/tmp', mode: 'default', engine: 'opencode', host: 'devbox', artifacts: ARTIFACTS })
    const env = await (session as unknown as { buildAdapterEnv: (p: string | undefined) => Promise<Record<string, string>> }).buildAdapterEnv(undefined)
    expect(env.OPENCODE_SETTING).toBe('x')
    // session.tag_requests still tags its requests.
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toBeTruthy()
    expect(warn.mock.calls.map((c) => String(c[0])).filter((m) => m.startsWith('codex:'))).toEqual([])
  })

  it('the host\'s own model_prefix applies to a pick there, the global one\'s here', async () => {
    await updateConfig({ engines: { codex: { provider: LOOPBACK } }, hosts: { devbox: { hostname: 'devbox', engines: { codex: { provider: { ...HOST_OWN, model_prefix: 'vendor.' } } } }, plain: { hostname: 'plain', engines: { codex: { provider: HOST_OWN } } } } } as never)
    expect(codexConfigOf(await startEnv({ host: 'devbox', acpConfig: { model: 'gpt-x' } }))).toMatchObject({ model: 'vendor.gpt-x', model_provider: 'host-relay' })
    expect(codexConfigOf(await startEnv({ acpConfig: { model: 'gpt-x' } }))).toMatchObject({ model: 'openai.gpt-x', model_provider: 'local-proxy' })
    // A host provider with no prefix of its own gets none (the global one's is that provider's).
    const plain = await startEnv({ host: 'plain', acpConfig: { model: 'gpt-x' } })
    expect(plain.WALNUT_CODEX_MODEL_PREFIX).toBeUndefined()
    expect(codexConfigOf(plain)).toMatchObject({ model: 'gpt-x', model_provider: 'host-relay' })
  })
})

describe('a running session never switches onto an id that has no tools on the endpoint', () => {
  it('with a model_prefix, a bare pick codex lists is refused instead of switched to', async () => {
    await updateConfig({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' } } } } as never)
    const session = new AcpSession({ taskId: '', project: '', cwd: '/tmp', mode: 'default', engine: 'codex', artifacts: ARTIFACTS })
    Object.assign(session as object, { _configOptions: [{ id: 'model', currentValue: 'gpt-x', options: [{ value: 'gpt-x' }, { value: 'gpt-y' }] }] })
    const setOption = vi.spyOn(session, 'setConfigOption').mockResolvedValue(true)
    expect(await session.setModel('gpt-y[high]')).toBe(false)
    expect(setOption).not.toHaveBeenCalled()
  })

  it('without a provider the switch goes through as before', async () => {
    const session = new AcpSession({ taskId: '', project: '', cwd: '/tmp', mode: 'default', engine: 'codex', artifacts: ARTIFACTS })
    Object.assign(session as object, { _configOptions: [{ id: 'model', currentValue: 'gpt-x', options: [{ value: 'gpt-x' }, { value: 'gpt-y' }] }] })
    const setOption = vi.spyOn(session, 'setConfigOption').mockResolvedValue(true)
    expect(await session.setModel('gpt-y[high]')).toBe(true)
    expect(setOption.mock.calls.map((c) => c.slice(0, 2))).toEqual([['model', 'gpt-y'], ['reasoning_effort', 'high']])
  })
})

describe('codex-acp puts the override on the app-server command line', () => {
  const adapterEntry = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../node_modules/@agentclientprotocol/codex-acp/dist/index.js')
  let dir: string
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-acp-argv-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  /** Run the real adapter against a stand-in codex; returns each codex argv (the app-server's last), its log and exit. */
  async function runAdapterFull(codexConfig: unknown, extraEnv: Record<string, string> = {}, opts: { configToml?: string; listFails?: boolean } = {}) {
    // A home whose config.toml names another provider, as a managed one would.
    const home = path.join(dir, 'home')
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true })
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), opts.configToml ?? 'model_provider = "managed"\n[model_providers.managed]\nbase_url = "https://managed.invalid/v1"\n')
    // A stand-in codex: logs its argv; `debug models` prints a catalog, `app-server` reads stdin until it closes.
    const log = path.join(dir, 'argv.jsonl')
    const logs = path.join(dir, 'logs')
    fs.rmSync(log, { force: true })
    fs.rmSync(logs, { recursive: true, force: true })
    const catalog = { models: [
      { slug: 'gpt-example', display_name: 'GPT Example', tool_mode: 'code_mode_only', use_responses_lite: true, apply_patch_tool_type: 'freeform', context_window: 272000, priority: 2, visibility: 'list' },
      { slug: 'vendor.gpt-other', display_name: 'GPT Other', priority: 1, visibility: 'list' },
      { slug: 'gpt-hidden', display_name: 'Hidden', priority: 0, visibility: 'hide' },
    ] }
    const codex = path.join(dir, 'codex')
    fs.writeFileSync(codex, `#!${process.execPath}
const fs = require('fs'); const argv = process.argv.slice(2)
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(argv) + '\\n')
if (argv.slice(-2).join(' ') === 'debug models') { if (${opts.listFails ? 'true' : 'false'}) process.exit(2); process.stdout.write(${JSON.stringify(JSON.stringify(catalog))}); process.exit(0) }
process.stdin.resume(); process.stdin.on('end', () => process.exit(0))
`, { mode: 0o755 })
    let stderr = ''
    const adapter = spawn(process.execPath, [adapterEntry], {
      env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: home, TMPDIR: dir, APP_SERVER_LOGS: logs, CODEX_PATH: codex, CODEX_CONFIG: JSON.stringify(codexConfig), ...extraEnv },
      stdio: ['pipe', 'ignore', 'pipe'],
    })
    adapter.stderr.on('data', (d: Buffer) => { stderr += d.toString() })
    let exitCode: number | null = null
    const exited = new Promise<void>((resolve) => adapter.once('exit', (code) => { exitCode = code; resolve() }))
    const read = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : [])
    try {
      const until = Date.now() + 15_000
      while (!read().some((a) => a.at(-1) === 'app-server') && exitCode === null && Date.now() < until) await new Promise((r) => setTimeout(r, 50))
    } finally {
      adapter.stdin.end()
      await Promise.race([exited, new Promise<void>((resolve) => setTimeout(() => { adapter.kill('SIGTERM'); resolve() }, 5_000))])
    }
    const appLog = fs.existsSync(path.join(logs, 'app-server.log')) ? fs.readFileSync(path.join(logs, 'app-server.log'), 'utf8') : ''
    return { runs: read(), exitCode, stderr, appLog }
  }
  const runAdapter = async (codexConfig: unknown, extraEnv: Record<string, string> = {}) => (await runAdapterFull(codexConfig, extraEnv)).runs
  /** The model the adapter put on its thread config, from its own log line. */
  const prefixedModelOf = (appLog: string) => /Walnut model for the prefixed provider \{"model":"([^"]+)"\}/.exec(appLog)?.[1]
  const appServer = (runs: string[][]) => runs.find((a) => a.at(-1) === 'app-server')!

  it('model_provider and model_providers.<id> reach codex as -c overrides, which rank above ~/.codex/config.toml', async () => {
    const argv = appServer(await runAdapter(resolveCodexAdapterConfig({ engines: { codex: { provider: { ...PROXY, env_key: 'MY_PROXY_KEY' } } } }, undefined)))
    expect(argv).toContain('model_provider="my-proxy"')
    expect(argv.find((a) => a.startsWith('model_providers.my-proxy='))).toContain('base_url = "http://llm.example.test:9000/v1"')
    expect(argv.find((a) => a.startsWith('model_providers.my-proxy='))).toContain('env_key = "MY_PROXY_KEY"')
    // No prefix and no catalog named: Codex's own catalog, untouched.
    expect(argv.some((a) => a.startsWith('model_catalog_json='))).toBe(false)
  }, 30_000)

  it('WALNUT_CODEX_CATALOG_DIR names where the catalog lives', async () => {
    const place = path.join(dir, 'catalogs')
    const argv = appServer(await runAdapter(resolveCodexAdapterConfig({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' } } } }, undefined), { WALNUT_CODEX_MODEL_PREFIX: 'vendor.', WALNUT_CODEX_CATALOG_DIR: place }))
    const file = JSON.parse(argv.find((a) => a.startsWith('model_catalog_json='))!.slice('model_catalog_json='.length)) as string
    expect(path.dirname(file)).toBe(place)
    expect(fs.existsSync(file)).toBe(true)
  }, 30_000)

  it('with a model prefix, Codex gets a catalog of its own models under the prefixed ids, so no fallback metadata', async () => {
    const runs = await runAdapter(resolveCodexAdapterConfig({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' } } } }, undefined), { WALNUT_CODEX_MODEL_PREFIX: 'vendor.' })
    // The catalog is read through the same provider the sessions use.
    const listing = runs.find((a) => a.slice(-2).join(' ') === 'debug models')!
    expect(listing).toContain('model_provider="my-proxy"')
    const argv = appServer(runs)
    const arg = argv.find((a) => a.startsWith('model_catalog_json='))!
    const file = JSON.parse(arg.slice('model_catalog_json='.length)) as string
    // A state dir, never the OS temp dir: the app-server rereads it on every turn, and macOS
    // purges its temp dir (2026-11-10: every Codex turn failed "failed to load configuration").
    expect(path.dirname(fs.realpathSync(file))).toBe(fs.realpathSync(path.join(dir, 'home', '.local', 'state', 'open-walnut', 'codex-models')))
    const written = JSON.parse(fs.readFileSync(file, 'utf8')) as { models: Array<Record<string, unknown>> }
    expect(written.models.map((m) => m.slug)).toEqual(['vendor.gpt-example', 'vendor.gpt-other', 'vendor.gpt-hidden'])
    // Tools sent as tools (no tool mode, no responses-lite), the rest of the metadata kept.
    expect(written.models[0]).toMatchObject({ use_responses_lite: false, apply_patch_tool_type: 'freeform', context_window: 272000 })
    expect(written.models[0]).not.toHaveProperty('tool_mode')
    // It was tried on this Codex before use: a catalog it cannot read would end its app-server.
    expect(runs.filter((a) => a.slice(-2).join(' ') === 'debug models').some((a) => a.some((x) => x.startsWith('model_catalog_json=')))).toBe(true)
  }, 30_000)

  it('a prefix with no model named takes the host config.toml model, prefixed, so a plain host model never stays', async () => {
    const config = resolveCodexAdapterConfig({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' } } } }, undefined)
    expect(config).not.toHaveProperty('model')
    const fromToml = await runAdapterFull(config, { WALNUT_CODEX_MODEL_PREFIX: 'vendor.' }, { configToml: 'model = "gpt-example"\nmodel_provider = "managed"\n[model_providers.managed]\nbase_url = "https://managed.invalid/v1"\n' })
    expect(prefixedModelOf(fromToml.appLog)).toBe('vendor.gpt-example')
    // No model in config.toml: the catalog's first listed model (by priority, hidden ones skipped).
    const fromCatalog = await runAdapterFull(config, { WALNUT_CODEX_MODEL_PREFIX: 'vendor.' })
    expect(prefixedModelOf(fromCatalog.appLog)).toBe('vendor.gpt-other')
    // A model the start names is left alone.
    const named = await runAdapterFull({ ...(config as object), model: 'vendor.gpt-x' }, { WALNUT_CODEX_MODEL_PREFIX: 'vendor.' })
    expect(prefixedModelOf(named.appLog)).toBeUndefined()
  }, 60_000)

  it('a prefix with no model to be found stops the adapter with the reason, before any app-server', async () => {
    const config = resolveCodexAdapterConfig({ engines: { codex: { provider: { ...PROXY, model_prefix: 'vendor.' } } } }, undefined)
    const run = await runAdapterFull(config, { WALNUT_CODEX_MODEL_PREFIX: 'vendor.' }, { listFails: true })
    expect(run.exitCode).toBe(1)
    expect(run.stderr).toContain('engines.codex.model')
    expect(run.runs.some((a) => a.at(-1) === 'app-server')).toBe(false)
  }, 30_000)

  it('a catalog CODEX_CONFIG names goes on the command line, the one place Codex reads it', async () => {
    const argv = appServer(await runAdapter({ ...OVERRIDE, model_catalog_json: '/opt/catalog.json' }))
    expect(argv).toContain('model_catalog_json="/opt/catalog.json"')
  }, 30_000)
})
