/**
 * An evaluation that vi.resetModules invalidated, and that ends while the module's next evaluation
 * runs, does not mark the module loaded.
 *
 * vitest's resetModules invalidates each cached module in place (vite-node's invalidateModule
 * deletes the entry's promise and evaluated flag), so an import of the module after it starts a
 * second evaluation on the same entry. vite-node 3.2.4 marked the entry evaluated in the finally of
 * every call that awaited a module, so the first evaluation ending marked the second one done while
 * it still ran. The runner's cycle checks then took the module for loaded (patches/vite-node@3.2.4.patch
 * waitsOnImporter stops at a loaded module; an import of a loaded module skips the checks), and
 * vi.dynamicImportSettled, which waits for every module still being evaluated, skipped it. Now only
 * the end of the evaluation the entry holds marks it loaded.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

type Turn = { reached: () => void; opened: Promise<void> }
const g = globalThis as { __resetHeldTurns?: Turn[] }

function turn() {
  let reached!: () => void
  let open!: () => void
  const isReached = new Promise<void>((r) => { reached = r })
  const opened = new Promise<void>((r) => { open = r })
  return { turn: { reached, opened }, isReached, open }
}

afterEach(() => {
  delete g.__resetHeldTurns
})

describe('an evaluation invalidated by vi.resetModules', () => {
  // Before: the second evaluation read as loaded once the first ended, and dynamicImportSettled answered 'settled' at once.
  it('ending while the next evaluation runs leaves that one counted as still being evaluated', async () => {
    const first = turn()
    const second = turn()
    g.__resetHeldTurns = [first.turn, second.turn]
    try {
      const one = import('../fixtures/import-cycle-held/reset-held.js')
      await first.isReached
      vi.resetModules()
      const two = import('../fixtures/import-cycle-held/reset-held.js')
      await second.isReached
      first.open()
      expect((await one).evaluated).toBe('yes')

      let timer: ReturnType<typeof setTimeout> | undefined
      const settling = vi.dynamicImportSettled()
      const whileHeld = await Promise.race([
        settling.then(() => 'settled'),
        new Promise<string>((resolve) => { timer = setTimeout(() => resolve('pending'), 300) }),
      ])
      clearTimeout(timer)
      expect(whileHeld).toBe('pending')

      second.open()
      expect((await two).evaluated).toBe('yes')
      await settling
    } finally {
      first.open()
      second.open()
    }
  })
})
