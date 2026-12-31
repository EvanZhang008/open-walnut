/**
 * Who a message waits for that a session's own machine did not write (engine-direct.ts REFUSAL_WAITS). A message the
 * table gives to the primary is sent again by the primary, so for each of those the engine must never have been handed a word.
 */
import { expect, it } from 'vitest'
import { REFUSAL_WAITS, createEngineDirect, type EngineRefusal, type EngineStartRefusal } from '../../src/providers/engine-direct.js'

const ROW = { home: '/fixture/home', sid: '40000000-0000-4000-8000-0000000000c4', runtimeId: 'acp-painter' }
/** A machine whose worker is live or not, and which refuses its start or its op as said. */
function machine(o: { live: boolean; start?: EngineStartRefusal; op?: string }) {
  const ops: string[] = []
  const engines = createEngineDirect({
    engineOf: () => ROW, stopWorker: async () => {}, heldBy: () => (o.live ? { pid: 7 } : null), lastStop: () => undefined,
    startOf: () => null, bootId: () => undefined, marks: { noteStop: () => {}, stopOf: () => null },
    turnOf: () => (o.live ? { active: false, control: false, ended: 0, leftRunning: false } : null),
    startAgain: async () => (o.start ? { ok: false, error: 'no', errorKind: o.start } : { ok: true }),
    runOp: async (_cmd, op) => {
      ops.push(op)
      if (op === 'getState') return { ok: true, result: { turnActive: false, pendingPermissions: [], capabilities: {} } }
      return o.op ? { ok: false, error: 'no', errorKind: o.op } : { ok: true, result: {} }
    },
    taken: async () => ({ found: [], complete: true, size: 0, scanned: 0 }),
    gate: (_id, run) => run(), sleep: async () => {}, now: () => 0, log: () => {},
  })
  return { ops, say: () => engines.deliver(ROW, 'count the lamps', 'qm-lamps-1', { start: true, stopFence: null }) }
}
const primary = (Object.keys(REFUSAL_WAITS) as EngineRefusal[]).filter((r) => REFUSAL_WAITS[r] === 'primary')

it('what only the primary can put right is the primary\'s', () => {
  expect(primary).toEqual(expect.arrayContaining(['no_start_kept', 'load_failed', 'setting_refused', 'folder_gone', 'mode_changed', 'no_session']))
  expect((Object.keys(REFUSAL_WAITS) as EngineRefusal[]).filter((r) => REFUSAL_WAITS[r] === 'final')).toEqual(['session_stopped'])
})

it.each(primary)('a start refused with %s: no worker was handed the message, and the answer says so', async (reason) => {
  const m = machine({ live: false, start: reason as EngineStartRefusal })
  const r = await m.say()
  expect(r).toEqual({ ok: false, reason, error: 'no' })
  expect(m.ops).toEqual([])
})

it('an op the worker failed at is never one of the primary\'s: it may be in the engine, whatever the reason was called', async () => {
  for (const op of primary.filter((r) => r !== 'no_session')) {
    expect(await machine({ live: true, op }).say(), op).toMatchObject({ ok: false, reason: op, written: 'line' })
  }
  // The one the worker answers before it looks at the message: it has no conversation.
  expect(await machine({ live: true, op: 'no_session' }).say()).toEqual({ ok: false, reason: 'no_session', error: 'no' })
})
