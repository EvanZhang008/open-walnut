/**
 * Two imports that enter one import cycle at different modules at the same time both finish.
 *
 * 2026-11-30: tests/core/sessions/queue-row-stage.test.ts hung in 2 of 9 runs on a loaded host
 * (and in CI), four tests at their timeout each. A mid-turn write imported the instruction
 * notice (sessions/instruction-notice.ts -> session-context -> org/thread-settle -> thread-ended
 * -> threads-model) while a person's enqueue saved its recent touch in the background
 * (recent-touch-history -> org/threads-store -> thread-one-reply -> threads-model), and
 * threads-model imports thread-settle: one cycle, entered from two ends by two chains.
 * vite-node's module runner (vitest 3) only treats an import as circular when the module is on
 * the importer's own chain, or is directly imported by one of its importers; here each chain
 * waited for a module the other chain was still evaluating, and neither promise ever settled.
 * Node and Bun load such a cycle fine (a module of a cycle sees the other's partial exports),
 * so only tests hung. The patch (patches/vite-node@3.2.4.patch) also treats an import as
 * circular when the module still being evaluated is among its importers' importers, as Vite's
 * own module runner does (isCircularImport), and hands back its partial exports.
 *
 * The fixture cycle is a -> b -> c -> a; one import starts at c, the other at a, in the same
 * tick: each chain reaches the other's first module while it is still being evaluated, so
 * without the patch both wait forever.
 */
import { describe, expect, it } from 'vitest'

describe('an import cycle entered at two modules at once', () => {
  it('both imports finish, and each module sees the other once loaded', async () => {
    const both = Promise.all([
      import('../fixtures/import-cycle/cycle-c.js'),
      import('../fixtures/import-cycle/cycle-a.js'),
    ])
    let timer: ReturnType<typeof setTimeout> | undefined
    const outcome = await Promise.race([
      both.then(() => 'loaded'),
      new Promise<string>((resolve) => { timer = setTimeout(() => resolve('deadlocked: each import waits for a module the other one is still evaluating'), 5_000) }),
    ]).finally(() => clearTimeout(timer))
    expect(outcome).toBe('loaded')
    const [c, a] = await both
    expect(a.walkFromA()).toBe('abc')
    expect(c.walkFromC()).toBe('ca')
  })
})
