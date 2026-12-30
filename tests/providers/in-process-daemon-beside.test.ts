/**
 * Two runtimes in one server process (in-process-daemon.ts seats): the main one and one beside it,
 * another Walnut's sessions on this machine (the cloud companion's, for the paired Mac). Each has its
 * own dir, start and stop; the server's own stop ends both. A fake runtime module stands in
 * (provideDaemonRuntime); nothing is spawned. The real pair: tests/e2e/cloud-box-one-service-e2e.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { IN_PROCESS_DAEMON_URL, InProcessDaemonClosedError, ensureInProcessDaemon, inProcessDaemonRunning, inProcessDaemonRuntime, provideDaemonRuntime, reopenInProcessDaemon, startInProcessDaemon, stopInProcessDaemon } from '../../src/providers/in-process-daemon.js'
import { sumDaemonMemory } from '../../src/providers/in-process-daemon-memory.js'

const MAIN = '/fixture/main'
const BESIDE = '/fixture/beside'

interface Made { dir: string; stopped: string[]; end(code: number): void }
/** Each runtime made, with what it was asked; its port is its door's. */
function fakeRuntimes(): Made[] {
  const made: Made[] = []
  provideDaemonRuntime(async () => ({
    createDaemonRuntime: async (o: { env: NodeJS.ProcessEnv; exit(code: number): void }) => {
      const mine: Made = { dir: o.env.DIR!, stopped: [], end: o.exit }
      made.push(mine)
      return {
        dir: mine.dir, version: 'v', instanceId: mine.dir,
        start: async () => ({ kind: 'started' as const, port: 4000 + made.length }),
        stop: async (why: string) => { mine.stopped.push(why); return 0 },
        saveNow: () => {},
      }
    },
  }) as never)
  return made
}
const start = (dir: string, beside = false) => startInProcessDaemon({ dir, env: { DIR: dir }, ...(beside ? { beside } : {}) })
const ensure = (dir: string, beside = false) => ensureInProcessDaemon({
  dir, ...(beside ? { beside } : {}), readPort: () => null, alive: async () => false, stopProgram: async () => {}, env: async () => ({ DIR: dir }), otherService: async () => null,
})

describe('a runtime beside the main one', () => {
  afterEach(async () => {
    await stopInProcessDaemon('test end', undefined, { forGood: true })
    reopenInProcessDaemon()
    provideDaemonRuntime(null as never)
  })

  it('both run; the main one stays the one every caller without a dir means', async () => {
    const made = fakeRuntimes()
    expect(await ensure(MAIN)).toEqual({ kind: 'in-process', url: IN_PROCESS_DAEMON_URL })
    // Beside: dialled on its own door, asked twice it is the same one.
    expect(await ensure(BESIDE, true)).toEqual({ kind: 'in-process', url: 'ws://localhost:4002' })
    expect(await ensure(BESIDE, true)).toEqual({ kind: 'in-process', url: 'ws://localhost:4002' })
    expect(made.map((m) => m.dir)).toEqual([MAIN, BESIDE])
    expect(inProcessDaemonRuntime()?.dir).toBe(MAIN)
    expect([inProcessDaemonRunning(), inProcessDaemonRunning(BESIDE), inProcessDaemonRunning('/fixture/none')]).toEqual([true, true, false])
  })

  it('one alone is not the other: with only the one beside running, no main one runs', async () => {
    fakeRuntimes()
    await start(BESIDE, true)
    expect(inProcessDaemonRunning()).toBe(false)
    expect(inProcessDaemonRuntime()).toBeNull()
  })

  it('never two on one dir, whichever came first', async () => {
    fakeRuntimes()
    await start(MAIN)
    await expect(start(MAIN, true)).rejects.toThrow(/already serves \/fixture\/main/)
    await start(BESIDE, true)
    await stopInProcessDaemon('main only')
    await expect(start(BESIDE)).rejects.toThrow(/already serves \/fixture\/beside/)
  })

  it('stopping or ending one leaves the other; the server\'s stop ends both and nothing starts after it', async () => {
    const made = fakeRuntimes()
    await start(MAIN)
    await start(BESIDE, true)
    made[1]!.end(0)
    expect([inProcessDaemonRunning(), inProcessDaemonRunning(BESIDE)]).toEqual([true, false])
    await start(BESIDE, true)
    await stopInProcessDaemon('owner stop', undefined, { beside: BESIDE })
    expect(made.map((m) => m.stopped)).toEqual([[], [], ['owner stop']])
    await start(BESIDE, true)
    expect(await stopInProcessDaemon('server stop', 500, { forGood: true })).toBe(0)
    expect([made[0]!.stopped, made[3]!.stopped]).toEqual([['server stop'], ['server stop']])
    await expect(start(BESIDE, true)).rejects.toBeInstanceOf(InProcessDaemonClosedError)
  })
})

describe('the memory ledger reads every runtime of the process', () => {
  it('adds their rows and sessions by name', () => {
    const one = (n: number) => ({ cliSessions: n, cliRunning: 1, rows: [{ name: 'daemon.sessions', entries: n, objects: n, bytes: 10 * n }] })
    expect(sumDaemonMemory([null, null])).toBeNull()
    expect(sumDaemonMemory([one(2), null])).toEqual(one(2))
    expect(sumDaemonMemory([one(2), one(3)])).toEqual({ cliSessions: 5, cliRunning: 2, rows: [{ name: 'daemon.sessions', entries: 5, objects: 5, bytes: 50 }] })
  })
})
