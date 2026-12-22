/**
 * The state updates React holds and has not rendered, read from the trees it committed.
 *
 * A state set to the value it already holds starts no render, yet React keeps the call in the
 * hook's queue, with the priority it was made at. The component's next render at another priority
 * passes over it, and React then runs the component once more for that call alone (read at
 * react-dom's source: dispatchSetStateInternal queues the update even when it is equal, and
 * updateReducerImpl marks the fiber with the lane of every update it passes over; the same rule is
 * noted at web/src/hooks/useSlashCommands.ts and web/src/hooks/useSetOnChange.ts). So a heavy
 * component with such calls left in its queues pays one run of its body at a later key, click or
 * page switch, and nothing at the moment of the call shows it. A count of bodies cannot see them
 * coming; this reads them where they wait.
 *
 * `watchQueuedUpdates` must be called before react-dom is imported (commit-read.ts hearCommits).
 */
import { ANONYMOUS, hearCommits, nameOfType, type Fiber } from './commit-read'

/** One hook of one mounted component that holds updates React has not rendered. */
export interface Queued {
  /** The component, by name (a trailing number a bundler adds is dropped). */
  component: string
  /** The instance it is or sits in, as `instanceOf` named it. */
  within?: string
  /** The hook's place among the component's hooks, from 0. */
  hook: number
  /** The lane of each update held, in the order they were made: set and not yet taken by a render, then passed over by one. */
  lanes: number[]
}

interface Update { lane: number; next: Update | null }
interface Hook { next: Hook | null; queue?: { pending?: Update | null } | null; baseQueue?: Update | null }

/** The fibers that carry hooks: a function, a forwardRef, a memo without a compare. */
const HOOK_TAGS = new Set([0, 11, 15])

/** The updates of one of React's rings that it has not rendered (it keeps the last one, whose `next` is the first). */
function lanesOf(last: Update | null | undefined): number[] {
  const lanes: number[] = []
  if (!last) return lanes
  let update = last.next
  for (let n = 0; update && n < 10_000; n++) {
    // Lane 0 is React's copy of an update it rendered, kept behind one it passed over so that one
    // can be worked in before it later (updateReducerImpl): rendered, so not held.
    if (update.lane !== 0) lanes.push(update.lane)
    if (update === last) break
    update = update.next
  }
  return lanes
}

/**
 * Watch the roots React commits from now on. `read()` walks every tree as it stands and lists the
 * hooks that hold an update; `instanceOf` names the instance a component is, from its props, and
 * every component under it is listed in that instance. `stop()` ends the listening.
 */
export function watchQueuedUpdates(instanceOf: (name: string, props: Record<string, unknown>) => string | undefined = () => undefined): { read: () => Queued[]; stop: () => void } {
  const roots = new Set<{ current: Fiber }>()
  const stop = hearCommits((root) => { roots.add(root) })
  const read = (): Queued[] => {
    const out: Queued[] = []
    for (const root of roots) {
      const stack: Array<[Fiber, string | undefined]> = [[root.current, undefined]]
      while (stack.length) {
        const [fiber, above] = stack.pop()!
        let of = above
        if (HOOK_TAGS.has(fiber.tag)) {
          const component = nameOfType(fiber.type)?.replace(/\d+$/, '') || ANONYMOUS
          of = instanceOf(component, fiber.memoizedProps ?? {}) ?? above
          let i = 0
          for (let hook = fiber.memoizedState as Hook | null; hook && i < 10_000; hook = hook.next, i++) {
            const queue = hook.queue
            if (!queue || typeof queue !== 'object' || !('pending' in queue)) continue
            const lanes = [...lanesOf(queue.pending), ...lanesOf(hook.baseQueue)]
            if (lanes.length) out.push({ component, ...(of === undefined ? {} : { within: of }), hook: i, lanes })
          }
        }
        if (fiber.sibling) stack.push([fiber.sibling, above])
        if (fiber.child) stack.push([fiber.child, of])
      }
    }
    return out
  }
  return { read, stop }
}

/** How many updates are held, by component (`Name@<instance>` for one in an instance): what a failed count is read with. */
export function queuedByComponent(queued: Queued[]): Record<string, number> {
  const by: Record<string, number> = {}
  for (const q of queued) {
    const key = q.within === undefined ? q.component : `${q.component}@${q.within}`
    by[key] = (by[key] ?? 0) + q.lanes.length
  }
  return by
}

/**
 * The hook queues that hold an update, by component and the hook's place (`Name#<place>`): how
 * many queues (one for each instance), and the most updates one of them holds.
 */
export function queuesByPlace(queued: Queued[]): Record<string, { queues: number; most: number }> {
  const by: Record<string, { queues: number; most: number }> = {}
  for (const q of queued) {
    const was = by[`${q.component}#${q.hook}`] ?? { queues: 0, most: 0 }
    by[`${q.component}#${q.hook}`] = { queues: was.queues + 1, most: Math.max(was.most, q.lanes.length) }
  }
  return by
}
