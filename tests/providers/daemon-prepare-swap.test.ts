/**
 * What a runtime does when the version started beside it asks it to let go (prepareSwap in
 * daemon-standalone.ts, asked by web/handover/door.ts), compiled from the runtime's own source with the real
 * command drain: how long it refuses commands, what it waits for, and that every way out but `commit` leaves
 * it serving, a stop that began meanwhile excepted.
 *
 * MACHINE SAFETY: source text and a drain in memory, fake timers; nothing runs.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDaemonCommandDrain } from '../../src/providers/daemon-command-drain.js'
import { SWAP_AHEAD_EVENT, passesUpdatePause } from '../../src/providers/daemon-repeatable-commands.js'
import type { PreparedSwap } from '../../src/providers/daemon-runtime-types.js'
import { compileExtracted, extractNamed } from '../helpers/extracted-free-names.js'

const source = fs.readFileSync(path.resolve(__dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
const NAMES = ['tellSwapAhead', 'pauseForSwap', 'endUnadoptedWork', 'endForcedOver', 'prepareSwap']

function runtime(o: { force?: boolean; adopts?: string[]; endForUpdate?: () => void; persist?: () => Promise<void> } = {}) {
  const daemonCommands = createDaemonCommandDrain({ passes: passesUpdatePause })
  const events: string[] = []
  const logs: Array<{ msg: string; holding?: string[]; why?: string }> = []
  const text = `let swapTold = false; let handoverPrepared = false; let serviceUpdateRequested = false; let hostFixWork; let unadoptedEnding = null;
    const ARMED_SWAP_MS = 900000; let armedSwap = { force: ${o.force === true}, adopts: new Set(${JSON.stringify(o.adopts ?? ['host-exec-detach-v1', 'acp-survive-v1'])}), at: Date.now() };
    ${NAMES.map((n) => extractNamed(source, n)).join('\n')}`
  const r = compileExtracted<{ prepareSwap(a: { busyMs: number; wanted(): boolean }): Promise<PreparedSwap>; flags(): { prepared: boolean; updating: boolean; ending: Promise<void> | null } }>(
    `${text}; return { prepareSwap, flags: () => ({ prepared: handoverPrepared, updating: serviceUpdateRequested, ending: unadoptedEnding }) };`, {
      SWAP_AHEAD_EVENT, wsClients: new Set(['leader', 'bridge']), isServerClient: (c: string) => c !== 'bridge',
      sendEvent: (c: string, ev: string) => { events.push(`${ev}>${c}`) },
      daemonCommands, setTimeout, clearTimeout, swapHeldBy: () => null, hostFix: {},
      logMsg: (_level: string, msg: string, data: { holding?: string[]; why?: string } = {}) => { logs.push({ msg, holding: data.holding, why: data.why }) },
      noteRestarting: () => { events.push('mark') }, clearRestartMark: () => { events.push('unmark') },
      cronRuntime: { pause: () => ({ drained: Promise.resolve(), resume: () => { events.push('cronResume') } }), close: async () => { events.push('cronClose') } },
      persistRegistryDurable: o.persist ?? (async () => { events.push('persist') }),
      hostExec: { running: () => 1, scripts: () => 0, endForUpdate: o.endForUpdate ?? (() => { events.push('endForUpdate') }), endForRollback: () => { events.push('execRollback') } },
      acp: { endForRollback: async () => { events.push('acpRollback') } },
    }, { text })
  return { ...r, daemonCommands, events, logs }
}
const never = () => new Promise<void>(() => {})
function answerOf<T>(p: Promise<T>): { value: T | null } {
  const out: { value: T | null } = { value: null }
  void p.then((v) => { out.value = v })
  return out
}
const ready = (s: PreparedSwap | null) => { if (!s || 'refused' in s) throw new Error(`not prepared: ${JSON.stringify(s)}`); return s }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('a runtime asked to let go for the version beside it', () => {
  it('a drain that runs out of time refuses at once: commands are not refused for a second one', async () => {
    const r = runtime()
    // Session work that never settles: it refuses no pause, and holds its drain.
    void r.daemonCommands.run(never)
    const got = answerOf(r.prepareSwap({ busyMs: 20_000, wanted: () => true }))
    await vi.advanceTimersByTimeAsync(14_999)
    expect(r.daemonCommands.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(got.value).toMatchObject({ refused: expect.stringMatching(/timed out/) })
    expect(r.daemonCommands.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(r.events).toEqual(['mark', 'cronResume', 'unmark'])
  })

  it('open work is waited for with every command still taken; what held it is logged once when it is given up', async () => {
    const r = runtime()
    void r.daemonCommands.admit(never, 'mcp.call')
    const got = answerOf(r.prepareSwap({ busyMs: 20_000, wanted: () => true }))
    await vi.advanceTimersByTimeAsync(19_000)
    expect(got.value).toBeNull()
    expect(r.daemonCommands.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(got.value).toMatchObject({ refused: expect.stringMatching(/active operations/) })
    expect(r.events).toEqual([])
    expect(r.logs).toEqual([{ msg: expect.stringMatching(/was refused/), holding: ['mcp.call'], why: expect.stringMatching(/active operations/) }])
  })

  it('open work that ends in time: drained, saved, and handed over by commit, which waits for nothing', async () => {
    const r = runtime({ force: false, adopts: [] })
    let end: () => void = () => {}
    void r.daemonCommands.admit(() => new Promise<void>((resolve) => { end = resolve }), 'mcp.call')
    const got = answerOf(r.prepareSwap({ busyMs: 20_000, wanted: () => true }))
    await vi.advanceTimersByTimeAsync(1_000)
    end()
    await vi.advanceTimersByTimeAsync(400)
    const swap = ready(got.value)
    expect(r.events).toEqual(['mark', 'persist'])
    expect(r.flags()).toMatchObject({ prepared: false, updating: false })
    expect(swap.commit()).toBeUndefined()
    expect(r.flags()).toMatchObject({ prepared: true, updating: true })
    await r.flags().ending
    // The servers linked here hear it first; what an older version cannot adopt ends only once the stop has begun.
    expect(r.events).toEqual(['mark', 'persist', 'swap-ahead>leader', 'execRollback', 'acpRollback'])
  })

  it('a commit whose own steps fail does not throw: the stop has begun, and it is an update\'s', async () => {
    const r = runtime({ force: true, endForUpdate: () => { throw new Error('a group is gone') } })
    const got = answerOf(r.prepareSwap({ busyMs: 1_000, wanted: () => true }))
    await vi.advanceTimersByTimeAsync(1)
    const swap = ready(got.value)
    expect(() => swap.commit()).not.toThrow()
    expect(r.flags()).toMatchObject({ prepared: true, updating: true })
  })

  it('a disk that does not answer holds the refusals up for a second at most', async () => {
    const r = runtime({ persist: never })
    const got = answerOf(r.prepareSwap({ busyMs: 1_000, wanted: () => true }))
    await vi.advanceTimersByTimeAsync(1_001)
    ready(got.value).undo()
    expect(r.daemonCommands.closed).toBe(false)
  })

  it('undo takes commands again', async () => {
    const r = runtime()
    const got = answerOf(r.prepareSwap({ busyMs: 1_000, wanted: () => true }))
    await vi.advanceTimersByTimeAsync(1)
    ready(got.value).undo()
    expect(r.daemonCommands.closed).toBe(false)
    expect(r.events).toEqual(['mark', 'persist', 'cronResume', 'unmark'])
  })

  it('undo while a stop of this server goes on leaves the stop its restart mark and its closed cron recovery', async () => {
    const r = runtime()
    const got = answerOf(r.prepareSwap({ busyMs: 1_000, wanted: () => true }))
    await vi.advanceTimersByTimeAsync(1)
    void r.daemonCommands.close()
    ready(got.value).undo()
    expect(r.events).toEqual(['mark', 'persist'])
    expect(r.daemonCommands.closed).toBe(true)
  })

  it('a stop that begins while it drains is left alone too', async () => {
    const r = runtime()
    void r.daemonCommands.run(never)
    const got = answerOf(r.prepareSwap({ busyMs: 20_000, wanted: () => true }))
    await vi.advanceTimersByTimeAsync(1_000)
    void r.daemonCommands.close()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(got.value).toHaveProperty('refused')
    expect(r.events).toEqual(['mark'])
  })
})
