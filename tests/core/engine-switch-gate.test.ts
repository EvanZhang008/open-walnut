/**
 * Engines that run only while their own experimental switch is on (src/core/agents/engine-switch-gate.ts).
 * 2026-11-29: Google's forum staff named "wrapping agy -p / agy acp inside external agent harnesses"
 * as a trigger for Antigravity and Gemini CLI account suspensions, which is how Walnut runs Antigravity. Every Walnut
 * path that starts the engine's CLI must ask the gate; the last test finds each one from the source,
 * so a new path that starts `agy acp` without asking fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ENGINE_OFF_PREFIX, ENGINE_SWITCHES, EngineSwitchedOffError, engineOffReason } from '../../src/core/agents/engine-switch-gate.js'
import { EXPERIMENTAL_FEATURES, EVERY_EXPERIMENT, experimentalEnabled, keepsOwnSwitch } from '../../src/core/experimental.js'
import { ENGINE_OFF_WORDS, engineLockReason, engineRunsHere, hostEngineLockReason, shortLockReason, type EngineCatalogEntry } from '../../web/src/utils/engines.js'
import { setupLiftsLock } from '../../web/src/components/sessions/LockedEngineNote.js'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('the switch an engine runs behind', () => {
  it('Antigravity is on until its own switch is turned off; "Every experiment on" does not change it', () => {
    // On by default since 2026-11-29.
    expect(ENGINE_SWITCHES.antigravity).toBe('antigravity_engine')
    expect(EXPERIMENTAL_FEATURES.some((f) => f.id === 'antigravity_engine' && f.default === true)).toBe(true)
    expect(keepsOwnSwitch('antigravity_engine')).toBe(true)
    expect(engineOffReason('antigravity', undefined)).toBeNull()
    expect(engineOffReason('antigravity', { antigravity_engine: false })).toBe(ENGINE_OFF_PREFIX)
    expect(engineOffReason('antigravity', { [EVERY_EXPERIMENT]: true, antigravity_engine: false })).not.toBeNull()
    expect(engineOffReason('antigravity', { antigravity_engine: true })).toBeNull()
    expect(experimentalEnabled({ [EVERY_EXPERIMENT]: true }, 'antigravity_engine')).toBe(true)
  })

  it('an engine with no switch is never off', () => {
    for (const engine of ['claude', 'codex', 'opencode', 'pi', 'gemini', 'goose']) expect(engineOffReason(engine, undefined)).toBeNull()
  })

  it('the refusal is a 409 naming the engine', () => {
    const e = new EngineSwitchedOffError('antigravity', engineOffReason('antigravity', { antigravity_engine: false })!)
    expect(e.status).toBe(409)
    expect(e.code).toBe('engine_off')
  })

  it('the browser locks it on every host with the same words, offers no setup and lists it as not runnable', () => {
    expect(ENGINE_OFF_WORDS).toBe(ENGINE_OFF_PREFIX)
    const off = engineOffReason('antigravity', { antigravity_engine: false })!
    const entry: EngineCatalogEntry = {
      id: 'antigravity', displayName: 'Antigravity', runtimeKind: 'acp', isDefault: false, localOnly: false, off,
      capabilities: { rewind: false, fork: false, modelCatalog: 'provider-advertised', modeControl: 'config-options', idProvisioning: 'provider-issued', settings: false },
      availability: { installed: true, version: '1.5.17', reason: null },
    }
    expect(engineLockReason(entry, undefined)).toBe(off)
    expect(hostEngineLockReason(entry, '__local__', null)).toBe(off)
    expect(hostEngineLockReason(entry, 'devbox', { antigravity: { installed: true, version: '1', reason: null } })).toBe(off)
    expect(shortLockReason(off)).toBe(ENGINE_OFF_WORDS)
    expect(setupLiftsLock({ engine: 'antigravity', why: shortLockReason(off) })).toBe(false)
    expect(engineRunsHere(entry)).toBe(false)
    expect(engineRunsHere({ ...entry, off: undefined })).toBe(true)
  })
})

describe('every path that starts an engine CLI asks the gate', () => {
  // The places that spawn an ACP engine's CLI for Walnut: a session's worker start, the model
  // list probe, and the sign-in steps that run it on a host (start, finish, status).
  it('the session worker start, the model probe and the sign-in steps', () => {
    expect(read('src/providers/acp-session.ts')).toMatch(/private async establishProviderSession\(\): Promise<string> \{\n(?:\s*\/\/.*\n)*\s*await \(await import\('\.\.\/core\/agents\/engine-switch-gate\.js'\)\)\.assertEngineOn\(this\.engineId\)/)
    expect(read('src/providers/engine-model-probe.ts')).toMatch(/assertEngineOn\(engine\)/)
    const signIn = read('src/core/agents/engine-sign-in.ts')
    for (const fn of ['startEngineSignIn', 'finishEngineSignIn']) {
      const body = signIn.slice(signIn.indexOf(`export async function ${fn}(`)).split('\nexport ')[0]!
      expect(body, fn).toMatch(/await refuseWhileOff\(engine\)/)
    }
    const status = signIn.slice(signIn.indexOf('export async function engineSignInStatus(')).split('\nexport ')[0]!
    expect(status.indexOf('engineOffNow(engine)')).toBeGreaterThan(-1)
    expect(status.indexOf('engineOffNow(engine)')).toBeLessThan(status.indexOf("ask(host, 'status'"))
  })

  it('every daemon command that starts an ACP engine is sent from a gated place', () => {
    // The commands a daemon answers by starting an engine's CLI: a worker start and a new provider
    // session (acp-daemon.ts), the model probe's own spawn, and the sign-in ops that run the CLI
    // there (acp-engine-sign-in.ts: status, start, finish, logout). Every file in src/ that sends one
    // is listed with the gate it passes; a new sender fails here until it is gated and listed.
    const SENDERS: Record<string, RegExp> = {
      'src/providers/acp-session.ts': /assertEngineOn\(this\.engineId\)/,
      'src/providers/engine-model-probe.ts': /assertEngineOn\(engine\)/,
    }
    const found: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) walk(rel)
        else if (/\.tsx?$/.test(e.name) && !/^src\/providers\/(acp-daemon|acp-daemon-|daemon-|acp-worker\/|acp-engine-)/.test(rel)) {
          const text = read(rel)
          if (/['"](acpStart|acpNewSession)['"]/.test(text) || /\bprobeAdapterModels\(/.test(text.replace(/export function probeAdapterModels\(/, ''))) found.push(rel)
        }
      }
    }
    // Files that only name the commands, never send one: the command map AcpSession sends through,
    // and two daemon-side admission lists (a revoked or held runtime refuses them).
    const NAMES_ONLY = new Set(['src/providers/agent-command-map.ts', 'src/providers/ephemeral-session-gate.ts', 'src/providers/service-set-hold.ts'])
    walk('src')
    expect(found.filter((f) => !NAMES_ONLY.has(f)).sort()).toEqual(Object.keys(SENDERS).sort())
    for (const [file, gate] of Object.entries(SENDERS)) expect(read(file), file).toMatch(gate)
    // The sign-in ops: each that runs the CLI on the host is asked only after the gate.
    const signIn = read('src/core/agents/engine-sign-in.ts')
    const asked = [...signIn.matchAll(/ask\(host, '([A-Za-z-]+)'/g)].map((m) => m[1]!)
    const RUNS_CLI = new Set(['status', 'start', 'finish', 'logout'])
    for (const op of asked.filter((o) => RUNS_CLI.has(o))) {
      const at = signIn.indexOf(`ask(host, '${op}'`)
      const fnStart = signIn.lastIndexOf('\nexport async function ', at)
      const body = signIn.slice(fnStart, at)
      expect(body, `the ${op} op`).toMatch(/refuseWhileOff\(engine\)|engineOffNow\(engine\)/)
    }
    // A new op that runs the CLI joins RUNS_CLI; the others (cancel, install, installStatus) do not run agy acp.
    expect(asked.filter((o) => !RUNS_CLI.has(o)).sort()).toEqual(['cancel', 'install', 'installStatus'])
  })

  it('a session already running stops taking turns once its switch is off', () => {
    const src = read('src/providers/acp-session.ts')
    const send = src.slice(src.indexOf('  private async sendUnderWay('), src.indexOf('  private async sendUnderWay(') + 900)
    expect(src.slice(src.indexOf('  async sendAccepted('), src.indexOf('  private async sendUnderWay('))).toMatch(/return await this\.sendUnderWay\(/)
    expect(send).toMatch(/engineOffNow\(this\.engineId\)/)
    expect(send).toMatch(/this\.kill\(\)/)
    const steer = src.slice(src.indexOf('  async steer('), src.indexOf('  async steer(') + 500)
    expect(steer).toMatch(/engineOffNow\(this\.engineId\)/)
  })

  it('the default engine and the fallback engine give way while it is off', () => {
    expect(read('src/core/agents/default-engine.ts')).toMatch(/engineOffReason\(configured, config\?\.experimental\)/)
    expect(read('src/core/agents/fallback-engine.ts')).toMatch(/engineOffNow\(engine\)\) return false/)
  })
})

describe('Settings lists of engines a start may use read engineRunsHere', () => {
  it('no component reads availability.installed alone', () => {
    // Allowed: the catalog's own parsing and helpers, and the project row's note about a server
    // without the engine (its words say what the server does then, a different rule).
    const allowed = new Set(['web/src/utils/engines.ts', 'web/src/hooks/useEngineCatalog.ts', 'web/src/components/tasks/ProjectLaunchDefaults.tsx'])
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name)
        if (e.isDirectory()) walk(rel)
        else if (/\.tsx?$/.test(e.name) && /availability\??\.installed/.test(read(rel)) && !allowed.has(rel)) hits.push(rel)
      }
    }
    walk('web/src')
    expect(hits).toEqual([])
  })
})
