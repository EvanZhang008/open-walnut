/**
 * An import of a module another import is still evaluating waits for it, unless that module waits
 * on the importer's own evaluation: only an import that would deadlock gets the partial exports.
 *
 * 2026-12-19: tests/e2e/send-turn-session-writes.test.ts saw session:send fail with "Cannot access
 * 'inFlight' before initialization" in 2 of about 25 runs. The send imports sessions/engine-switch.ts
 * (core/session-message-queue.ts sendMessageToSession) and calls movingFrom, which reads the
 * module's top-level `inFlight`. Fifteen seconds after its boot the server resumes engine switches
 * (web/server.ts -> sessions/engine-switch-watch.ts resumeSwitches), whose import of
 * engine-switch.ts was the process's first; the test's first send came while it was still being
 * evaluated, and vite-node handed the send the module's partial exports. Its rule for a cycle (a
 * module that imports one of its own importers, and the open-walnut patch's importers-of-importers
 * walk, patches/vite-node@3.2.4.patch) reads every import ever made, the imports functions made at
 * run time included, so in a long-running server it holds for most modules, whoever imports them.
 * Node and Bun never do that: an import from code that runs after its module loaded waits for the
 * module's evaluation, so production never threw.
 *
 * The patch now walks up from the importer through its importers still being evaluated: an import
 * the module being evaluated waits on that way gets its partial exports (the deadlock
 * tests/setup/concurrent-cycle-import.test.ts guards); one it cannot wait on (an importer already
 * loaded, or loaded only by such an import) waits for the evaluation. The old rule is asked only
 * when the walk meets a module the runner does not evaluate itself (a mock's entry).
 *
 * Each fixture cycle's first module waits at a gate (a factory mock that resolves when the test
 * says) after its cycle is entered, so the second import comes while it is being evaluated.
 *
 * A wait the patch cannot see (the evaluation waits on the waiting import through a mock's factory
 * or a top-level await) never ends, and nothing said why. Now a wait that outlasts a deadline (15 s,
 * stretched by the worker's load) logs which import waits for which module, and keeps waiting.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadScaled } from '../helpers/load-timeout-scale.js'

const gates = vi.hoisted(() => {
  const gate = () => {
    let reached!: () => void
    let open!: () => void
    const isReached = new Promise<void>((r) => { reached = r })
    const opened = new Promise<void>((r) => { open = r })
    return { reached, open, isReached, opened }
  }
  return { cycle: gate(), pair: gate(), far: gate(), long: gate(), short: gate() }
})

vi.mock('../fixtures/import-cycle-held/held-gate.js', async () => {
  gates.cycle.reached()
  await gates.cycle.opened
  return { heldGate: 'open' }
})
vi.mock('../fixtures/import-cycle-held/held-pair-gate.js', async () => {
  gates.pair.reached()
  await gates.pair.opened
  return { heldPairGate: 'open' }
})
vi.mock('../fixtures/import-cycle-held/held-far-gate.js', async () => {
  gates.far.reached()
  await gates.far.opened
  return { heldFarGate: 'open' }
})
vi.mock('../fixtures/import-cycle-held/held-wait-long-gate.js', async () => {
  gates.long.reached()
  await gates.long.opened
  return { heldWaitGate: 'open' }
})
vi.mock('../fixtures/import-cycle-held/held-wait-short-gate.js', async () => {
  gates.short.reached()
  await gates.short.opened
  return { heldWaitGate: 'open' }
})

/**
 * Holds `cycle`'s first module at its gate, then makes the later import (`later`) while it is held:
 * how that import ends within a second ('pending' is waiting for the module), then its answer
 * once the gate opened. The gate opens however the first check went, so no module stays half loaded.
 */
async function heldThenLater(gate: { isReached: Promise<void>; open: () => void }, first: () => Promise<unknown>, later: () => Promise<number>): Promise<{ whileHeld: string; after: number | string }> {
  const loading = first()
  await gate.isReached
  const call = later()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const whileHeld = await Promise.race([
      call.then((n) => `answered ${n}`, (err: unknown) => `threw: ${err instanceof Error ? err.message : String(err)}`),
      new Promise<string>((resolve) => { timer = setTimeout(() => resolve('pending'), 1_000) }),
    ])
    gate.open()
    await loading
    return { whileHeld, after: await call.catch((err: unknown) => `threw: ${err instanceof Error ? err.message : String(err)}`) }
  } finally {
    clearTimeout(timer)
    gate.open()
  }
}

describe('an import of a module of a cycle another import is still evaluating', () => {
  // Before: whileHeld was "threw: Cannot access 'inFlight' before initialization." within milliseconds.
  it('waits for it, and reads its state once its body ran (a three-module cycle)', async () => {
    const { countLater } = await import('../fixtures/import-cycle-held/later-user.js')
    expect(await heldThenLater(gates.cycle, () => import('../fixtures/import-cycle-held/held-a.js'), countLater)).toEqual({ whileHeld: 'pending', after: 1 })
  })

  it('waits for it, and reads its state once its body ran (a two-module cycle)', async () => {
    const { pairCountLater } = await import('../fixtures/import-cycle-held/later-user.js')
    expect(await heldThenLater(gates.pair, () => import('../fixtures/import-cycle-held/held-pair-a.js'), pairCountLater)).toEqual({ whileHeld: 'pending', after: 1 })
  })

  it('waits for it through a module the later import loads first, itself outside the cycle', async () => {
    const { farCountLater } = await import('../fixtures/import-cycle-held/later-user.js')
    expect(await heldThenLater(gates.far, () => import('../fixtures/import-cycle-held/held-far-a.js'), farCountLater)).toEqual({ whileHeld: 'pending', after: 1 })
  })
})

describe('an import still waiting for a module being evaluated after the deadline', () => {
  type Timer = ReturnType<typeof setTimeout>
  type Runner = { warnLongWait: (fsPath: string, importee: string | undefined, getStack: () => string) => Timer; realClearTimeout: (timer: Timer) => void }
  const g = globalThis as { __walnutImportWaitWarnMs?: number; __vitest_mocker__?: { executor: Runner } }
  const waitWarnings = (warn: { mock: { calls: unknown[][] } }, module: string): string[] =>
    warn.mock.calls.map((args) => String(args[0])).filter((line) => line.startsWith('[vite-node patch] import of') && line.includes(module))
  /**
   * Spies on the module runner (vitest's executor) that arms and clears the warning timers. A runner
   * without them (a patch from before the warning) gets none, so its tests fail on what they see.
   */
  const runnerSpies = () => {
    const runner = g.__vitest_mocker__!.executor
    const armed = typeof runner.warnLongWait === 'function' ? vi.spyOn(runner, 'warnLongWait') : undefined
    const cleared = typeof runner.realClearTimeout === 'function' ? vi.spyOn(runner, 'realClearTimeout') : vi.fn()
    /** The timers armed for waits on `module`. */
    const timersFor = (module: string): Timer[] =>
      (armed?.mock.calls ?? []).flatMap((args, i) => (String(args[0]).endsWith(module) ? [armed!.mock.results[i]!.value as Timer] : []))
    return { cleared, timersFor }
  }
  /** Resolves once later-user.ts's import of `module` reached the runner, which then waits for the module. */
  const untilWaiting = async (module: string): Promise<void> => {
    const cache = (globalThis as { __vitest_worker__?: { moduleCache: Map<string, { importers?: Set<string> }> } }).__vitest_worker__!.moduleCache
    const waiting = () => [...cache.entries()].some(([id, entry]) => id.endsWith(module) && [...(entry.importers ?? [])].some((importer) => importer.endsWith('later-user.ts')))
    while (!waiting()) await new Promise((resolve) => setTimeout(resolve, 5))
  }

  afterEach(() => {
    delete g.__walnutImportWaitWarnMs
    vi.restoreAllMocks()
  })

  // Before: no line at all, the wait was silent however long it took.
  it('logs which import waits for which module, with the import stack, and still gets the module', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { cleared, timersFor } = runnerSpies()
    const { waitLongLater } = await import('../fixtures/import-cycle-held/later-user.js')
    g.__walnutImportWaitWarnMs = 100
    const loading = import('../fixtures/import-cycle-held/held-wait-long.js')
    try {
      await gates.long.isReached
      const call = waitLongLater()
      await untilWaiting('held-wait-long.ts')
      await vi.waitFor(() => expect(waitWarnings(warn, 'held-wait-long.ts')).toHaveLength(1), { timeout: loadScaled(2_000), interval: 10 })
      const [line] = waitWarnings(warn, 'held-wait-long.ts')
      expect(line).toContain('later-user.ts')
      expect(line).toContain('has waited over 100 ms')
      expect(line).toMatch(/stack:\n {2}- \S*held-wait-long\.ts\n {2}- \S*later-user\.ts/)
      gates.long.open()
      await loading
      expect(await call).toBe(1)
      // One timer, which fires once; the end of the wait cleared it, so nothing more can come.
      expect(timersFor('held-wait-long.ts')).toHaveLength(1)
      expect(cleared).toHaveBeenCalledWith(timersFor('held-wait-long.ts')[0])
      expect(waitWarnings(warn, 'held-wait-long.ts')).toHaveLength(1)
    } finally {
      gates.long.open()
    }
  })

  it('clears the timer of a wait that ends before the deadline, so it never logs, and the timer keeps no process alive', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { cleared, timersFor } = runnerSpies()
    const { waitShortLater } = await import('../fixtures/import-cycle-held/later-user.js')
    const loading = import('../fixtures/import-cycle-held/held-wait-short.js')
    try {
      await gates.short.isReached
      const call = waitShortLater()
      await untilWaiting('held-wait-short.ts')
      const timers = timersFor('held-wait-short.ts')
      expect(timers).toHaveLength(1)
      expect(timers[0]!.hasRef()).toBe(false)
      expect(cleared).not.toHaveBeenCalledWith(timers[0])
      gates.short.open()
      await loading
      expect(await call).toBe(1)
      expect(cleared).toHaveBeenCalledWith(timers[0])
      expect(waitWarnings(warn, 'held-wait-short.ts')).toEqual([])
    } finally {
      gates.short.open()
    }
  })
})
