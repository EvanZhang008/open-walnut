/**
 * The state updates a page holds and has not rendered, read in the page from the trees React
 * committed (the browser's twin of tests/web/helpers/queued-updates.ts, which says why they cost:
 * a state set to the value it already holds starts no render, yet React keeps the call in the
 * hook's queue, and the component's next draw in another lane runs once more for it alone).
 *
 * React calls a page's `__REACT_DEVTOOLS_GLOBAL_HOOK__` at every commit, in the production bundle
 * too. `watchHeldQueues` sets one before the app loads (or hears the one another reader set) and
 * keeps every root it commits; `heldQueues` walks them as they stand. A component is named as the
 * bundle names it; one the bundle left a letter or two is said with three words of its own source.
 *
 * A render under way has moved the calls it is working through into its hooks' base queues, where
 * they would read as held: `heldQueues` first waits until no root has work pending (a call that
 * changes nothing marks no work on its root, so the wait never hides what is read here). A root
 * that does not come to rest in five seconds is read as it stands and said `busy`.
 *
 * tests/e2e/browser/page-switch-working-draws.ts reads the same inside its own lab (its reader
 * shares the lab's commit hook, so it is not this one).
 */
import type { Page } from '@playwright/test'

/**
 * Hook queues with an update React has not rendered, the updates in them, and both by component
 * and hook place (`Name#place`: the queues, the updates, and what the updates would set, in a word
 * each, to find the state by: `false`, `null`, `a function`).
 */
export interface HeldQueues { queues: number; updates: number; by: Record<string, [number, number, string]>; busy?: boolean }

/** Before the page's app loads: hear every commit React makes from then on. */
export async function watchHeldQueues(page: Page): Promise<void> {
  await page.addInitScript(() => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const w = window as any
    const roots = new Set<any>()
    const named = new Map<unknown, string>()
    const nameOf = (type: any): string => {
      const known = named.get(type)
      if (known !== undefined) return known
      // The function the component is: `body`, its source read for its words.
      const body = typeof type === 'function' ? type : type?.render
      let name = typeof body === 'function' ? String(body.displayName || body.name || '') : ''
      if (name.length <= 3 && typeof body === 'function') {
        const words = [...new Set((String(body).match(/"[a-z][a-z0-9]*(?:-[a-z0-9]+)+"/g) ?? []).map((q) => q.slice(1, -1)))].slice(0, 3)
        name = `${name || '?'}(${words.join(' ')})`
      }
      named.set(type, name)
      return name
    }
    // The updates of one of React's rings that it has not rendered (it keeps the last one, whose
    // `next` is the first). Lane 0 is its copy of an update it rendered, kept behind one it passed
    // over so that one can be worked in before it later: rendered, so not counted.
    const ringOf = (last: any, sets: Set<string>): number => {
      if (!last) return 0
      let n = 0
      for (let u = last.next, seen = 0; u && seen < 10_000; u = u.next, seen++) { if (u.lane !== 0) { n++; sets.add(said(u.action)) } if (u === last) break }
      return n
    }
    // What an update would set, in a word.
    const said = (action: any): string => {
      if (typeof action === 'function') return 'a function'
      if (action === null || action === undefined || typeof action === 'boolean' || typeof action === 'number') return String(action)
      if (typeof action === 'string') return JSON.stringify(action.slice(0, 24))
      return Array.isArray(action) ? `a list of ${action.length}` : 'an object'
    }
    // No root has work pending: nothing is being rendered, and nothing waits to be.
    w.__heldQueuesAtRest = (): boolean => [...roots].every((root) => !root.pendingLanes)
    w.__heldQueues = (): { queues: number; updates: number; by: Record<string, [number, number, string]>; busy?: boolean } | null => {
      if (!roots.size) return null
      const out: { queues: number; updates: number; by: Record<string, [number, number, string]>; busy?: boolean } = { queues: 0, updates: 0, by: {} }
      if (!w.__heldQueuesAtRest()) out.busy = true
      for (const root of roots) {
        const stack: any[] = [root.current]
        for (let i = 0; stack.length && i < 2_000_000; i++) {
          const fiber = stack.pop()
          if (!fiber) continue
          // A function, a forwardRef, a memo without a compare: the fibers that carry hooks.
          if (fiber.tag === 0 || fiber.tag === 11 || fiber.tag === 15) {
            let place = 0
            for (let hook = fiber.memoizedState; hook && place < 10_000; hook = hook.next, place++) {
              const queue = hook.queue
              if (!queue || typeof queue !== 'object' || !('pending' in queue)) continue
              const sets = new Set<string>()
              const updates = ringOf(queue.pending, sets) + ringOf(hook.baseQueue, sets)
              if (!updates) continue
              const key = `${nameOf(fiber.type)}#${place}`
              const was = out.by[key] ?? [0, 0, '']
              for (const word of was[2] ? was[2].split(', ') : []) sets.add(word)
              out.by[key] = [was[0] + 1, was[1] + updates, [...sets].slice(0, 4).join(', ')]
              out.queues++
              out.updates += updates
            }
          }
          if (fiber.sibling) stack.push(fiber.sibling)
          if (fiber.child) stack.push(fiber.child)
        }
      }
      return out
    }
    // The hook React looks for as it loads: this one, or whichever another reader sets, heard too.
    const hear = (v: any): any => {
      if (!v || v.__heldQueuesHear) return v
      const inner = v.onCommitFiberRoot
      v.onCommitFiberRoot = (id: number, root: any, ...more: any[]) => { roots.add(root); return typeof inner === 'function' ? inner.call(v, id, root, ...more) : undefined }
      v.__heldQueuesHear = true
      return v
    }
    let hook = hear(w.__REACT_DEVTOOLS_GLOBAL_HOOK__ ?? {
      supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE: () => {}, onScheduleFiberRoot: () => {},
      onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {}, setStrictMode: () => {},
    })
    Object.defineProperty(window, '__REACT_DEVTOOLS_GLOBAL_HOOK__', { configurable: true, get: () => hook, set: (v: any) => { hook = hear(v) } })
    /* eslint-enable @typescript-eslint/no-explicit-any */
  })
}

/** What the page holds once React has no work pending (waited for five seconds at most). Null: no commit was heard to read a tree from. */
export async function heldQueues(page: Page): Promise<HeldQueues | null> {
  await page.waitForFunction(() => (window as unknown as { __heldQueuesAtRest: () => boolean }).__heldQueuesAtRest(), null, { timeout: 5_000 }).catch(() => { /* read as it stands, said busy */ })
  return page.evaluate(() => (window as unknown as { __heldQueues: () => HeldQueues | null }).__heldQueues())
}
