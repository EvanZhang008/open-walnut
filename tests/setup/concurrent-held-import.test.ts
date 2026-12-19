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
 */
import { describe, expect, it, vi } from 'vitest'

const gates = vi.hoisted(() => {
  const gate = () => {
    let reached!: () => void
    let open!: () => void
    const isReached = new Promise<void>((r) => { reached = r })
    const opened = new Promise<void>((r) => { open = r })
    return { reached, open, isReached, opened }
  }
  return { cycle: gate(), pair: gate(), far: gate() }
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
