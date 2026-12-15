/**
 * stopServer gives an in-process daemon's stop a budget inside the signal bail (review S4,
 * 2026-11-21): a program had 45 s to drain; the server exits at 7 s. When the drain is still
 * running at the budget, what a stop saves last (the registry, the fold checkpoints) is saved
 * then, synchronously, so the next boot never re-folds from older checkpoints.
 * A fake runtime module stands in (provideDaemonRuntime); nothing is spawned.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { ensureInProcessDaemon, InProcessDaemonClosedError, provideDaemonRuntime, reopenInProcessDaemon, startInProcessDaemon, stopInProcessDaemon } from '../../src/providers/in-process-daemon.js'

function fakeRuntime(stopMs: number) {
  const calls: string[] = []
  const runtime = {
    dir: '/fixture/d', version: 'v', instanceId: 'd-1',
    start: async () => ({ kind: 'started' as const, port: 0 }),
    stop: () => new Promise<number>((r) => { calls.push('stop'); setTimeout(() => { calls.push('stopped'); r(0) }, stopMs) }),
    saveNow: () => { calls.push('saveNow') },
    requestStop: () => false,
    connect: () => ({ request: async () => ({}), close() {} }),
  }
  provideDaemonRuntime(async () => ({ createDaemonRuntime: async () => runtime }) as never)
  return calls
}

describe('stopInProcessDaemon with a budget', () => {
  afterEach(() => provideDaemonRuntime(null as never))

  it('a stop that finishes in time returns its code and saves nothing extra', async () => {
    const calls = fakeRuntime(10)
    await startInProcessDaemon({ dir: '/fixture/d', env: {} })
    expect(await stopInProcessDaemon('test', 500)).toBe(0)
    expect(calls).toEqual(['stop', 'stopped'])
  })

  it('a stop still draining at the budget saves now and returns', async () => {
    // The drain takes ten minutes, longer than the test may run: only the 100 ms budget can return.
    const calls = fakeRuntime(600_000)
    await startInProcessDaemon({ dir: '/fixture/d', env: {} })
    expect(await stopInProcessDaemon('test', 100)).toBeNull()
    expect(calls).toEqual(['stop', 'saveNow'])
  })

  // Review R2-S4 (2026-11-21): a request still served while the server stops must not start a new
  // runtime (never stopped again, its isolated agents leaked), nor a daemon program in its place.
  it('after the server stop, nothing starts until the server boots again', async () => {
    fakeRuntime(1)
    await startInProcessDaemon({ dir: '/fixture/d', env: {} })
    await stopInProcessDaemon('server stop', 500, { forGood: true })
    await expect(startInProcessDaemon({ dir: '/fixture/d', env: {} })).rejects.toBeInstanceOf(InProcessDaemonClosedError)
    let programStopped = false
    await expect(ensureInProcessDaemon({
      dir: '/fixture/d', readPort: () => null, alive: async () => false,
      stopProgram: async () => { programStopped = true }, env: async () => ({}),
    })).rejects.toBeInstanceOf(InProcessDaemonClosedError)
    expect(programStopped).toBe(false)
    reopenInProcessDaemon()
    await expect(startInProcessDaemon({ dir: '/fixture/d', env: {} })).resolves.toEqual({ kind: 'started', dir: '/fixture/d' })
    await stopInProcessDaemon('test')
  })
})

// The runtime's exit flushes (in-process-daemon.ts exitFlushes) are on the process's 'exit' only
// while it runs: a stopped runtime, one whose start threw, or one whose building threw leaves none.
describe('the exit flushes of a runtime inside a server', () => {
  afterEach(() => provideDaemonRuntime(null as never))

  function runtimeThat(opts: { buildThrows?: boolean; startThrows?: boolean }) {
    const flushed: string[] = []
    provideDaemonRuntime(async () => ({
      createDaemonRuntime: async (o: { onExitFlush?: (f: () => void) => void }) => {
        o.onExitFlush?.(() => { flushed.push('log') })
        if (opts.buildThrows) throw new Error('module body failed')
        return {
          dir: '/fixture/d', version: 'v', instanceId: 'd-1',
          start: async () => { if (opts.startThrows) throw new Error('start failed'); return { kind: 'started' as const, port: 0 } },
          stop: async () => 0, saveNow: () => {}, requestStop: () => false,
          connect: () => ({ request: async () => ({}), close() {} }),
        }
      },
    }) as never)
    return flushed
  }

  it('are on exit while it runs, and gone once it stopped', async () => {
    const before = process.listenerCount('exit')
    const flushed = runtimeThat({})
    await startInProcessDaemon({ dir: '/fixture/d', env: {} })
    expect(process.listenerCount('exit')).toBe(before + 1)
    process.listeners('exit').at(-1)!.call(process, 0)
    expect(flushed).toEqual(['log'])
    await stopInProcessDaemon('test')
    expect(process.listenerCount('exit')).toBe(before)
  })

  it.each([['its building', { buildThrows: true }], ['its start', { startThrows: true }]] as const)('are gone when %s throws', async (_what, opts) => {
    const before = process.listenerCount('exit')
    runtimeThat(opts)
    await expect(startInProcessDaemon({ dir: '/fixture/d', env: {} })).rejects.toThrow(/failed/)
    expect(process.listenerCount('exit')).toBe(before)
  })
})
