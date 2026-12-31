/**
 * A stopped session of another engine started again by its own machine while the server is away
 * (daemon-acp-sessions.ts startAgain): with the settings it last ran with, read off the worker itself, never
 * with a wider permission mode than the last known one, and not at all when they are not known.
 * Real: the start, op and settings code. Faked: the engine's worker, which holds its settings and can refuse one.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createDaemonAcpSessions, settingsOf } from '../../src/providers/daemon-acp-sessions.js'

const SID = 'acp-painter'
const CONV = '40000000-0000-4000-8000-0000000000c4'
let cwd = ''
/** What a new worker runs with, what the live one runs with, what it refuses, and what was asked of it. */
let worker: { fresh: Record<string, string>; now: Record<string, string> | null; refuses: string[]; mute: boolean; deaf?: boolean; adopting?: boolean; starts: number; stops: number }
const state = () => (worker.mute ? {} : { configOptions: Object.entries(worker.now!).map(([id, currentValue]) => ({ id, name: id, type: 'select', currentValue, options: [] })), models: { availableModels: [] } })
const acp = {
  acpStart: async () => {
    if (worker.adopting) return { ok: false, errorKind: 'worker_adopting', error: 'still being recovered' }
    const alive = worker.now !== null
    if (!alive) { worker.starts++; worker.now = { ...worker.fresh } }
    return { ok: true, result: { alive, state: state() } }
  },
  acpOp: async (_sid: string, op: string, p: { configId?: string; value?: string } = {}) => {
    if (!worker.now) return { ok: false, error: { kind: 'no_worker', message: 'none' } }
    if (op === 'setConfigOption' && worker.refuses.includes(p.configId!)) return { ok: false, error: { kind: 'protocol', message: 'refused' } }
    if (op === 'setConfigOption' && !worker.deaf) worker.now[p.configId!] = p.value!
    return { ok: true, result: op === 'getState' ? state() : {} }
  },
  acpStop: async () => { worker.stops++; worker.now = null },
}
function manager() {
  const answers: Array<Record<string, unknown>> = []
  const env = () => ({})
  const m = createDaemonAcpSessions({
    daemonEnv: {}, DAEMON_DIR: cwd, TASK_DIR_ROOT: cwd, GATEWAY_SOCK_PATH: '', SECRETS_ROOT: () => '', sessions: new Map(), acp,
    usageBudget: { bindRuntime: async () => {}, allowRuntime: async () => 'ok' }, budgetGate: () => 'ok', sessionStartGate: { run: (_sid: string, run: () => unknown) => run() },
    demoQuiesce: { fenced: false }, hostCallTokens: { envFor: env }, recordAcpRuntime: async () => {}, isJournalSid: () => false, walnutThroughGateway: () => false,
    sessionPathWithShim: () => '', sessionPathDirs: () => '', sessionWalnutApiUrl: () => undefined, secretsSessionEnv: env, pwSilenceFile: async () => null, pwSilenceAcpOptions: env, killGuardOf: env,
    logMsg: () => {}, sendOk: (_ws: unknown, _id: number, r: Record<string, unknown>) => { answers.push(r) }, sendError: () => {}, sendFrame: (_ws: unknown, r: Record<string, unknown>) => { answers.push(r) },
  } as unknown as Parameters<typeof createDaemonAcpSessions<object>>[0])
  const ws = {}
  return {
    ...m,
    /** The server starts it, or takes it back alive. */
    server: () => m.cmdAcpStart(ws, 1, { sid: SID, cwd, providerSessionId: CONV }),
    set: (configId: string, value: string) => m.runOp({ sid: SID, configId, value }, 'setConfigOption'),
    prompt: () => m.runOp({ sid: SID, text: 'hello' }, 'prompt'),
    again: () => m.startAgain(SID, CONV),
  }
}
const stopped = () => { worker.now = null }

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'start-again-'))
  worker = { fresh: { model: 'best', mode: 'full-access' }, now: null, refuses: [], mute: false, starts: 0, stops: 0 }
})
afterEach(() => { vi.useRealTimers(); fs.rmSync(cwd, { recursive: true, force: true }) })

it('a live worker taken back after a restart here: its settings are read from it, and its next start has them', async () => {
  worker.now = { model: 'fast', mode: 'read-only' }
  const m = manager()
  await m.server()
  stopped()
  expect(await m.again()).toEqual({ ok: true })
  expect(worker.now).toEqual({ model: 'fast', mode: 'read-only' })
})

it('a live worker that does not say what it runs with keeps no start', async () => {
  worker.now = { mode: 'read-only' }; worker.mute = true
  const m = manager()
  await m.server()
  stopped(); worker.mute = false
  expect(await m.again()).toMatchObject({ ok: false, errorKind: 'no_start_kept' })
  expect(worker.starts).toBe(0)
})

it('a mode the server set, and one the engine moved to itself, are the last known ones', async () => {
  const m = manager()
  await m.server(); await m.set('mode', 'ask'); await m.prompt()
  worker.now!.mode = 'plan'
  await m.settingsChanged(SID)
  stopped()
  expect(await m.again()).toEqual({ ok: true })
  expect(worker.now).toMatchObject({ mode: 'plan' })
})

it('a worker whose server was still setting its mode, or whose mode was refused, is not started here', async () => {
  const m = manager()
  await m.server()
  stopped()
  expect(await m.again()).toMatchObject({ errorKind: 'no_start_kept' })
  await m.server(); await m.prompt(); worker.refuses = ['mode']
  await m.set('mode', 'ask')
  stopped()
  expect(await m.again()).toMatchObject({ errorKind: 'no_start_kept' })
})

it('an engine that does not take the mode back is stopped before a word, rests, and never forgets the mode it had', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const m = manager()
  await m.server(); await m.set('mode', 'read-only'); await m.prompt()
  stopped(); worker.refuses = ['mode']
  expect(await m.again()).toMatchObject({ ok: false, errorKind: 'setting_refused' })
  expect([worker.now, worker.starts, worker.stops]).toEqual([null, 2, 1])
  expect(await m.again()).toMatchObject({ ok: false, errorKind: 'setting_refused' })
  expect(worker.starts).toBe(2)
  vi.setSystemTime(Date.now() + 11 * 60_000)
  worker.refuses = []
  expect(await m.again()).toEqual({ ok: true })
  expect(worker.now).toEqual({ model: 'best', mode: 'read-only' })
})

it('an engine that says yes and keeps its own mode is stopped before a word too', async () => {
  const m = manager()
  await m.server(); await m.set('mode', 'read-only'); await m.prompt()
  stopped(); worker.deaf = true
  expect(await m.again()).toMatchObject({ ok: false, errorKind: 'setting_refused' })
  expect([worker.now, worker.stops]).toEqual([null, 1])
})

it('a worker it did not start is neither set nor stopped: one still being recovered, one its server started meanwhile', async () => {
  const m = manager()
  await m.server(); await m.set('mode', 'read-only'); await m.prompt()
  worker.adopting = true
  expect(await m.again()).toMatchObject({ ok: false, errorKind: 'worker_adopting' })
  worker.adopting = false
  worker.now = { model: 'fast', mode: 'ask' }
  expect(await m.again()).toMatchObject({ ok: false, errorKind: 'worker_adopting' })
  expect([worker.now, worker.stops]).toEqual([{ model: 'fast', mode: 'ask' }, 0])
  stopped()
  expect(await m.again()).toEqual({ ok: true })
})

it('its server gave it a new conversation after a failed start here: started again at once, with the settings of that one', async () => {
  const m = manager()
  await m.server(); await m.set('mode', 'read-only'); await m.prompt()
  stopped(); worker.refuses = ['mode']
  expect(await m.again()).toMatchObject({ ok: false, errorKind: 'setting_refused' })
  worker.refuses = []
  worker.now = { model: 'fast', mode: 'ask' }
  await m.runOp({ sid: SID, cwd }, 'newSession')
  stopped()
  expect(await m.again()).toEqual({ ok: true })
  expect(worker.now).toEqual({ model: 'fast', mode: 'ask' })
})

it('the mode the companion names is not the one its settings were for: not started, until its server said that one', async () => {
  const m = manager()
  await m.server(); await m.runOp({ sid: SID, text: 'hello', walnutMode: 'default' }, 'prompt')
  m.modesSaid({ [CONV]: 'plan' }, true)
  stopped()
  expect(await m.again()).toMatchObject({ ok: false, errorKind: 'mode_changed' })
  m.modesSaid({ [CONV]: 'default' })
  expect(await m.again()).toEqual({ ok: true })
  stopped(); m.modesSaid({}, true)
  expect(await m.again(), 'a companion that names none holds nothing back').toEqual({ ok: true })
})

it('reads a model or a mode an engine names outside its controls, the model first', () => {
  expect([...settingsOf({ configOptions: [{ id: 'effort', currentValue: 'high' }, { id: 'llm', category: 'model', currentValue: 'best' }] })!]).toEqual([['llm', 'best'], ['effort', 'high']])
  expect(Object.fromEntries(settingsOf({ configOptions: [], models: { currentModelId: 'fast' }, sessionResponse: { modes: { currentModeId: 'ask' } } })!)).toEqual({ model: 'fast', mode: 'ask' })
  expect(settingsOf(undefined)).toBeNull()
})
