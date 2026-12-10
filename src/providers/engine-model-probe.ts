/**
 * Draft-time engine model catalog. Codex uses the daemon's read-only model/list;
 * other adapters advertise models through an ACP session/new handshake.
 *
 * The live path discovers models the same way, but only after establish; a
 * draft has no session to ask, and "models are discovered at session start"
 * rendered as an empty picker (user report 2026-08-31). This probe is the
 * missing read: same adapter argv (resolveAcpArtifacts), same operator env
 * overlay (engines.<id>.env + mergeAcpSpawnEnv), so what it lists is exactly
 * what the launched session will offer.
 *
 * Request-path safety: the probe carries its own deadline and answers from a
 * cache (successes 10 min, failures 45 s) with in-flight dedupe — an open
 * picker can never stack adapter spawns or hang a route.
 */

import { spawn } from '../lib/spawn-off-thread.js'
import readline from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engineCaps, isAcpEngine } from '../core/agents/engine-registry.js'
import type { SessionEngine } from '../core/types.js'
import {
  resolveAcpArtifacts,
  resolveSystemCodexPath,
  resolveEngineExecutable,
  buildAcpAdapterEnv,
  engineEnvOverlayFromConfig,
} from './acp-session.js'
import {
  mergeAcpSpawnEnv,
  snapshotAcpModels,
  type AcpModelInfo,
} from './acp-worker/protocol.js'
import { ACP_AUTH_ENV, descriptorAdapterEnv, pickAcpAuthMethod } from './acp-worker/adapter-env.js'
import { log } from '../logging/index.js'
import { getLocalDaemonConnection } from './local-daemon-dial.js'
import { mapCodexCatalog, resolveCodexEngine } from './codex-engine-config.js'
import { endpointServedModels, keepServedModels, providerFromCodexConfig } from './codex-endpoint-models.js'
import { withPrivateTmp } from '../lib/cli-private-tmp.js'

export interface EngineModelCatalog {
  engine: SessionEngine
  models: AcpModelInfo[]
  currentModelId?: string
  fetchedAt: number
  source: 'probe' | 'mock'
}

// 15s: opencode's cold start measured 2-4s idle but >10s while the machine is
// under endpoint-agent load — a deadline that only holds on an idle box turns
// every busy-hour picker open into a cached failure + manual Retry.
const PROBE_TIMEOUT_MS = 15_000
const SUCCESS_TTL_MS = 10 * 60_000
/** Failures stay cached briefly: a misconfigured engine (no creds) must not
 *  re-spawn its adapter on every picker open, but must recover fast after the
 *  operator fixes the config. */
const FAILURE_TTL_MS = 45_000
/** Hard bound on concurrent adapter spawns across ALL keys — see the check
 *  in getEngineModelCatalog. */
const MAX_INFLIGHT_PROBES = 8

interface CacheEntry {
  at: number
  result?: EngineModelCatalog
  error?: string
}

const cache = new Map<string, CacheEntry>()
const inflight = new Map<string, Promise<EngineModelCatalog>>()

/** Test hook: drop all cached catalogs (mirrors engine-probe's reset). */
export function resetEngineModelCatalogCache(): void {
  cache.clear()
  inflight.clear()
}

/** Test hook: pin a cache entry (success or failure) so route tests can prove
 *  cache reads and refresh busting without timing games or real adapters.
 *  `at` backdates the entry so TTL expiry is testable too. */
export function _seedEngineModelCatalogCache(
  engine: SessionEngine,
  cwd: string | undefined,
  entry: { result?: EngineModelCatalog; error?: string },
  at: number = Date.now(),
): void {
  cache.set(`${engine}|${cwd ?? ''}`, { at, ...entry })
}

/** Same fixture switch as engine-probe: fixtures force-install every engine
 *  and have no real adapters, so the catalog answers for the mock adapter
 *  (tests/providers/mock-acp-agent.mjs). The two flat models match what that
 *  agent advertises (launchable end-to-end in fixtures); the 'mock-provider/*'
 *  rows exist ONLY to exercise the picker's grouped/effort UI — the mock agent
 *  does not advertise them, so a fixture launch must not pick one. */
function mockCatalog(engine: SessionEngine): EngineModelCatalog {
  return {
    engine,
    models: [
      { modelId: 'mock-gpt-best', name: 'Mock GPT Best', description: 'Best mock model' },
      { modelId: 'mock-gpt-fast', name: 'Mock GPT Fast', description: 'Fast mock model' },
      { modelId: 'mock-provider/deep-thinker/medium', name: 'Mock Provider/Deep Thinker (medium)', description: 'Grouped mock model, medium effort' },
      { modelId: 'mock-provider/deep-thinker/high', name: 'Mock Provider/Deep Thinker (high)', description: 'Grouped mock model, high effort' },
      { modelId: 'mock-provider/quick-drafter', name: 'Mock Provider/Quick Drafter', description: 'Grouped mock model, no effort variants' },
    ],
    currentModelId: 'mock-gpt-best',
    fetchedAt: Date.now(),
    source: 'mock',
  }
}

export interface ProbeAdapterOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs?: number
}

/**
 * Speak just enough ACP to read the model catalog out of session/new, then
 * kill the adapter. Exported for tests (they point adapterCmd at the mock
 * agent); production goes through getEngineModelCatalog.
 */
export function probeAdapterModels(
  adapterCmd: string[],
  options: ProbeAdapterOptions = {},
): Promise<{ models: AcpModelInfo[]; currentModelId?: string }> {
  const [cmd, ...args] = adapterCmd
  if (!cmd) return Promise.reject(new Error('empty adapter command'))
  const cwd = options.cwd ?? os.homedir()
  const timeoutMs = options.timeoutMs ?? PROBE_TIMEOUT_MS
  // A private TMPDIR: a bun-compiled adapter (opencode) leaves a native library there per start.
  return withPrivateTmp(options.env ?? process.env, (env) => new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let settled = false
    let stderrTail = ''
    const finish = (err: Error | null, result?: { models: AcpModelInfo[]; currentModelId?: string }) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      // Adapter processes double-fork nothing; a plain SIGTERM with a SIGKILL
      // chaser is enough, and both timers must not hold the event loop open.
      try { child.kill() } catch { /* already gone */ }
      const chaser = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* gone */ } }, 2_000)
      chaser.unref()
      if (err) reject(err)
      else resolve(result!)
    }
    const timer = setTimeout(() => {
      finish(new Error(`adapter did not answer session/new within ${Math.round(timeoutMs / 1000)}s${stderrTail ? ` — ${stderrTail}` : ''}`))
    }, timeoutMs)
    child.once('error', (e) => finish(new Error(`adapter spawn failed: ${e.message}`)))
    // 'close' not 'exit': close fires after the stdio streams flushed, so the
    // stderr tail is actually populated when the error message is built.
    child.once('close', (code) => {
      finish(new Error(`adapter exited (code ${code}) before answering${stderrTail ? ` — ${stderrTail}` : ''}`))
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = `${stderrTail}${chunk.toString()}`.slice(-400).replace(/\s+/g, ' ').trim()
    })
    // EPIPE arrives as an async 'error' EVENT (the write() try/catch only sees
    // sync throws) — an adapter that dies right after initialize would
    // otherwise turn a picker open into an uncaughtException on the server.
    child.stdin.on('error', () => { /* close handler reports the death */ })
    child.stdout.on('error', () => {})
    child.stderr?.on('error', () => {})

    const send = (msg: Record<string, unknown>) => {
      try { child.stdin.write(`${JSON.stringify(msg)}\n`) } catch { /* close handler reports */ }
    }
    const rl = readline.createInterface({ input: child.stdout })
    rl.on('error', () => {})
    rl.on('line', (line) => {
      let msg: Record<string, unknown>
      try { msg = JSON.parse(line) as Record<string, unknown> } catch { return }
      // The adapter may ask things mid-handshake (fs reads, permissions) — a
      // probe grants nothing, but it must ANSWER or the adapter hangs on us.
      if (typeof msg.method === 'string' && msg.id !== undefined) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not supported by the model probe' } })
        return
      }
      const newSession = () => send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd, mcpServers: [] } })
      if (msg.id === 1) {
        if (msg.error) {
          finish(new Error(`initialize failed: ${describeRpcError(msg.error)}`))
          return
        }
        // The descriptor's sign-in plan, as the session's worker follows it (acp-worker/adapter-env.ts).
        const methodId = pickAcpAuthMethod(env[ACP_AUTH_ENV], env, msg.result)
        if (methodId) send({ jsonrpc: '2.0', id: 3, method: 'authenticate', params: { methodId } })
        else newSession()
        return
      }
      if (msg.id === 3) {
        if (msg.error) {
          finish(new Error(`authenticate failed: ${describeRpcError(msg.error)}`))
          return
        }
        newSession()
        return
      }
      if (msg.id === 2) {
        if (msg.error) {
          finish(new Error(`session/new failed: ${describeRpcError(msg.error)}`))
          return
        }
        const snapshot = snapshotAcpModels(msg.result)
        finish(null, { models: snapshot.availableModels, currentModelId: snapshot.currentModelId })
      }
    })
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
      },
    })
  }))
}

function describeRpcError(error: unknown): string {
  if (error && typeof error === 'object') {
    const { message, code } = error as { message?: unknown; code?: unknown }
    if (typeof message === 'string' && message) return message
    if (code !== undefined) return `rpc error ${String(code)}`
  }
  return 'unknown rpc error'
}

/** argv for engines whose adapter comes from walnut config (source 'config') —
 *  same read AcpSession does on the establish path. */
async function configuredAdapterCmd(engine: SessionEngine): Promise<string[] | undefined> {
  if (engineCaps(engine).acpAdapter?.source !== 'config') return undefined
  try {
    const { getConfig } = await import('../core/config-manager.js')
    const config = await getConfig()
    const raw = (config as { engines?: Record<string, { adapter_cmd?: unknown } | undefined> })
      .engines?.[engine]?.adapter_cmd
    if (!Array.isArray(raw)) return undefined
    return raw.filter((arg): arg is string => typeof arg === 'string' && arg !== '')
  } catch {
    return undefined
  }
}

async function probeEngine(engine: SessionEngine, cwd?: string): Promise<EngineModelCatalog> {
  // A draft can point at a folder that doesn't exist yet ("Create folder &
  // start") — probe from $HOME then instead of failing the spawn on ENOENT.
  const probeCwd = cwd && path.isAbsolute(cwd) && await fs.promises.stat(cwd).then((stat) => stat.isDirectory(), () => false) ? cwd : undefined
  const { adapterCmd } = resolveAcpArtifacts(engine, {
    configuredAdapterCmd: await configuredAdapterCmd(engine),
  })
  // Same env contract as a real launch: operator overlay ('' = unset) under
  // walnut's managed keys. Codex additionally needs CODEX_PATH — its adapter
  // is a bundled package that would silently fall back to its own vendored
  // codex without it.
  let overlay: Record<string, string> | undefined
  let walnutConfig: unknown
  try {
    const { getConfig } = await import('../core/config-manager.js')
    walnutConfig = await getConfig()
    overlay = engineEnvOverlayFromConfig(walnutConfig, engine)
  } catch { /* unreadable config = no overlay, same as the launch path */ }
  const configuredEnv = mergeAcpSpawnEnv(process.env, overlay)
  const codexPath = engine === 'codex' ? resolveSystemCodexPath({ env: configuredEnv, cwd: probeCwd }) : undefined
  // The probe lists through the provider the merged config names, with its prefix (codex-engine-config.ts).
  // Off the Mac its engine settings come from the Mac's copy (codex-engine-source.ts); the probe
  // runs on this machine, so it lists through this machine's provider (codexProviderForPlace).
  const codex = engine === 'codex'
    ? resolveCodexEngine(await (await import('./codex-engine-source.js')).codexWalnutConfig({ host: undefined }), configuredEnv.CODEX_CONFIG)
    : undefined
  const managed = engine === 'codex'
    ? buildAcpAdapterEnv(codexPath, { sessionId: `model-probe-${engine}`, baseConfig: codex!.baseConfig, codexModelPrefix: codex!.prefix })
    : buildAcpAdapterEnv(undefined, { sessionId: `model-probe-${engine}` })
  // With a provider model_prefix, the menu offers the ids that endpoint answers to, and only
  // the models it serves (codex-endpoint-models.ts).
  const served = codex ? await endpointServedModels(providerFromCodexConfig(codex.baseConfig), configuredEnv) : null
  const shown = <T extends { models: AcpModelInfo[]; currentModelId?: string }>(catalog: T): T => {
    if (!codex) return catalog
    const mapped = mapCodexCatalog(catalog, codex.settings)
    return { ...mapped, models: keepServedModels(mapped.models, served, (m) => m.modelId) }
  }
  const provider = engine === 'pi'
    ? { PI_ACP_PI_COMMAND: resolveEngineExecutable({ engine: 'pi', cwd: probeCwd, env: configuredEnv }) }
    : undefined
  // The descriptor's own variables and sign-in plan sit under the overlay, as on a launch (acp-session.ts buildAdapterEnv).
  const descriptor = descriptorAdapterEnv(engineCaps(engine).acpAdapter)
  const env = mergeAcpSpawnEnv(process.env, { ...(descriptor ?? {}), ...(overlay ?? {}), ...(provider ?? {}), ...(managed ?? {}) })
  if (codexPath) {
    const conn = await getLocalDaemonConnection()
    if (conn.hasCapability('acp-model-catalog-v1')) {
      const response = await conn.send('acpModelCatalog', { binary: codexPath, cwd: probeCwd, env: { ...(overlay ?? {}), ...(managed ?? {}) } })
      if (!response.ok) throw new Error(response.error || 'Codex model catalog failed')
      const result = shown(response as unknown as { models: AcpModelInfo[]; currentModelId?: string })
      return { engine, models: result.models, currentModelId: result.currentModelId, fetchedAt: Date.now(), source: 'probe' }
    }
  }
  const { models, currentModelId } = shown(await probeAdapterModels(adapterCmd, { env, cwd: probeCwd }))
  return { engine, models, currentModelId, fetchedAt: Date.now(), source: 'probe' }
}

/**
 * The engine's model catalog for DRAFT surfaces, cached + deduped. Throws for
 * non-ACP engines (claude's catalog has its own host-level pipeline) and when
 * the adapter can't answer (not installed / no credentials) — the route maps
 * that to an honest error body instead of an empty list.
 *
 * `cwd` should be the DRAFT's folder: opencode/goose resolve provider+model
 * config per project, so a $HOME probe could list a catalog the launch in
 * that folder won't offer. Cache is keyed per engine+cwd for the same reason.
 * `refresh` skips the cache READ (both halves — a cached failure must not
 * outlive an operator's "Retry" click after they fixed credentials/config);
 * the fresh answer still lands in the cache, and in-flight dedupe still holds.
 * `maxAgeMs` reads a cached answer only while it is younger than that.
 * `options.env` swaps ONLY the fixture-switch read (WALNUT_ENGINE_PROBE_ALL)
 * for tests — the adapter spawn always builds its env from real config.
 */
export async function getEngineModelCatalog(
  engine: SessionEngine,
  options: { env?: NodeJS.ProcessEnv; cwd?: string; refresh?: boolean; maxAgeMs?: number } = {},
): Promise<EngineModelCatalog> {
  if (!isAcpEngine(engine)) {
    throw new Error(`engine '${engine}' does not advertise a provider model catalog`)
  }
  // An engine behind its own switch is never spawned to list models while it is off (engine-switch-gate.ts).
  await (await import('../core/agents/engine-switch-gate.js')).assertEngineOn(engine)
  const probeEnv = options.env ?? process.env
  if (probeEnv.WALNUT_ENGINE_PROBE_ALL === '1') return mockCatalog(engine)
  const key = `${engine}|${options.cwd ?? ''}`
  const cached = options.refresh ? undefined : cache.get(key)
  if (cached) {
    const age = Date.now() - cached.at
    if (cached.result && age < Math.min(SUCCESS_TTL_MS, options.maxAgeMs ?? SUCCESS_TTL_MS)) return cached.result
    if (cached.error && age < FAILURE_TTL_MS) throw new Error(cached.error)
  }
  const running = inflight.get(key)
  if (running) return running
  // Global fan-out bound: dedupe and per-key caches are both keyed on the RAW
  // cwd, so a burst of distinct cwds (or refresh=1 calls) could otherwise
  // stack an adapter child per request. More engines than exist, but finite.
  if (inflight.size >= MAX_INFLIGHT_PROBES) {
    throw new Error(`too many engine model probes in flight (${inflight.size}) — retry shortly`)
  }
  let deadline: ReturnType<typeof setTimeout>
  const work = probeEngine(engine, options.cwd)
  const probe = Promise.race([
    work,
    new Promise<EngineModelCatalog>((_, reject) => {
      deadline = setTimeout(() => reject(new Error('engine model catalog timed out')), PROBE_TIMEOUT_MS + 5_000)
    }),
  ])
    .then((result) => {
      cache.set(key, { at: Date.now(), result })
      return result
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      cache.set(key, { at: Date.now(), error: message })
      log.session.warn('engine model probe failed', { engine, cwd: options.cwd, error: message })
      throw err instanceof Error ? err : new Error(message)
    })
    .finally(() => { clearTimeout(deadline) })
  inflight.set(key, probe)
  // A request deadline does not free a child that is still running.
  const release = () => { if (inflight.get(key) === probe) inflight.delete(key) }
  void work.then(release, release)
  return probe
}
