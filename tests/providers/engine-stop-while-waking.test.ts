/**
 * A Stop of the running turn of an engine session its own machine runs (engine-direct.ts interrupt), pressed while the
 * message it is meant for still waits for the worker to start: the message starts no turn, in this worker or the next.
 */
import { expect, it, vi } from 'vitest'
import { createEngineDirect } from '../../src/providers/engine-direct.js'
import { createSessionActs } from '../../src/providers/session-act-core.js'

const ROW = { home: '/fixture/home', sid: '40000000-0000-4000-8000-0000000000c9', runtimeId: 'acp-painter' }

function machine(o: { up: boolean; prompt?: () => Promise<Record<string, unknown>> }) {
  const m = { up: o.up, ops: [] as string[], starting: false, start: () => {} }
  const engines = createEngineDirect({
    engineOf: () => ROW, gate: (_id: string, run: () => Promise<unknown>) => run(), log: () => {}, now: () => 1, lastStop: () => undefined,
    taken: async () => ({ found: [], complete: true, size: 0, scanned: 0 }), heldBy: () => (m.up ? { pid: 11 } : null),
    turnOf: () => (m.up ? { active: false, control: false, ended: 0, leftRunning: false } : null),
    startAgain: () => new Promise((resolve) => { m.starting = true; m.start = () => { m.up = true; resolve({ ok: true }) } }),
    runOp: async (_cmd: unknown, op: string) => {
      if (op === 'getState') return { ok: true, result: { turnActive: false, capabilities: {} } }
      m.ops.push(op)
      if (op === 'cancel') return m.up ? { ok: true, result: {} } : { ok: false, errorKind: 'no_worker', error: 'none' }
      return o.prompt ? o.prompt() : { ok: true, result: {} }
    },
  } as never)
  return Object.assign(m, { engines, send: () => engines.deliver(ROW as never, 'Name one bird.', 'qm-1', { start: true }), stop: () => engines.interrupt(ROW as never) })
}
type Machine = ReturnType<typeof machine>
const starts = (m: Machine) => vi.waitFor(() => expect(m.starting).toBe(true))
const prompted = (m: Machine) => vi.waitFor(() => expect(m.ops).toContain('prompt'))
const STOPPED = { ok: false, reason: 'session_stopped' }

it('while the worker starts: it is never prompted', async () => {
  const m = machine({ up: false })
  const sent = m.send()
  await starts(m)
  await m.stop()
  m.start()
  expect(await sent).toMatchObject(STOPPED)
  expect(m.ops).toEqual(['cancel'])
  // The next message is a new one: it goes.
  expect(await m.send()).toMatchObject({ ok: true })
})

it('as the stop ends the worker under its prompt: no new worker gets it', async () => {
  let cut!: () => void
  const m = machine({ up: true, prompt: () => new Promise((r) => { cut = () => r({ ok: false, errorKind: 'no_worker', error: 'gone' }) }) })
  const sent = m.send()
  await prompted(m)
  await m.stop()
  cut()
  expect(await sent).toMatchObject(STOPPED)
  expect(m.ops).toEqual(['prompt', 'cancel'])
})

it('taken only after the stop: its turn is ended too', async () => {
  let accept!: () => void
  const m = machine({ up: true, prompt: () => new Promise((r) => { accept = () => r({ ok: true, result: {} }) }) })
  const sent = m.send()
  await prompted(m)
  await m.stop()
  accept()
  expect(await sent).toMatchObject({ ok: true })
  expect(m.ops).toEqual(['prompt', 'cancel', 'cancel'])
})

it('the person\'s Stop through the companion gets there too, though no turn shows while the worker starts', async () => {
  const m = machine({ up: false })
  const acts = createSessionActs({
    now: () => Date.now(), sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)), log: () => {},
    ask: () => m.engines.interrupt(ROW as never), turnOf: () => m.engines.turnToEnd(ROW as never),
    taken: () => true, journal: () => true, pending: () => [], lost: () => null, idsOfLines: async () => [], markersOf: async () => ({ found: [], complete: true }),
  } as never)
  const press = () => acts.interrupt(ROW.home, ROW.sid, { actId: crypto.randomUUID(), requestedAt: '2026-10-10T10:00:00.000Z', person: true })
  // Nothing on its way: nothing is asked of the engine.
  await press()
  expect(m.ops).toEqual([])
  const sent = acts.around(ROW.sid, ['qm-1'], () => m.send())
  await starts(m)
  expect(await press()).toMatchObject({ ok: true })
  m.start()
  expect(await sent).toMatchObject(STOPPED)
  expect(m.ops).toEqual(['cancel'])
})
