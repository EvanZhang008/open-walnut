/**
 * A React commit read from the tree React committed, as its developer tools read it: which
 * components' bodies ran. For tests that count draws on a DOM with real React.
 *
 * React calls a hook it finds on the window as it loads (the one its developer tools install) at
 * every commit. The tree it hands over tells which bodies ran: a fiber made or cloned for this
 * commit carries the "performed work" flag when its body ran and changed something. So any
 * component can be counted, by name and by instance, with no counter of its own in the app:
 *  - `countBodyRuns` is that count (tests/web/row-fanout-draws-ratchet.test.ts);
 *  - tests/web/helpers/draw-cause.ts reads the same tree to say who started a draw and why.
 * What the tree does not tell: a body React ran to find that nothing changed (a state set to the
 * value it holds) leaves no flag; draw-cause.ts notes those from the hooks.
 *
 * Call `hearCommits` (or `countBodyRuns`) before react-dom is imported: it looks for the hook once.
 */

export interface ContextRead { context: { _currentValue: unknown }; memoizedValue: unknown; next: ContextRead | null }

/** As much of a React fiber as these helpers read (react-dom's own record of one mounted component). */
export interface Fiber {
  tag: number
  key: string | null
  type: unknown
  return: Fiber | null
  child: Fiber | null
  sibling: Fiber | null
  alternate: Fiber | null
  flags: number
  lanes: number
  memoizedState: { next: unknown; queue?: { pending?: unknown } | null } | null
  memoizedProps: Record<string, unknown> | null
  pendingProps: Record<string, unknown> | null
  dependencies: { firstContext: ContextRead | null } | null
}

/** The fibers whose body React runs: a function, a class, a forwardRef, a memo with or without a compare. */
export const BODY_TAGS = new Set([0, 1, 11, 14, 15])
/** A memo with a compare of its own: its fiber has no name, and the component it wraps is the fiber under it. */
export const MEMO = 14
/** The flag React leaves on a fiber whose body it ran (its developer tools read the same). */
export const PERFORMED_WORK = 1
/** How a component with no name of its own is listed. */
export const ANONYMOUS = '(anonymous)'

/** A component's name from its fiber's type: a function, or a forwardRef's render function. */
export const nameOfType = (type: unknown): string | null => {
  const t = type as { displayName?: string; name?: string; render?: { displayName?: string; name?: string } } | null
  if (typeof type === 'function') return t!.displayName || t!.name || null
  if (t && typeof t === 'object' && typeof t.render === 'function') return t.displayName || t.render.displayName || t.render.name || null
  return null
}

/**
 * Every fiber React made or cloned for one commit, parents first. A fiber is reached only through
 * a parent React worked on in this commit (a parent it passed over keeps the very child it had), so
 * each fiber seen was made or cloned for it. `visit` returns what the fiber's children are handed.
 */
export function walkCommit<C>(fiber: Fiber, given: C, visit: (fiber: Fiber, given: C) => C): void {
  const below = visit(fiber, given)
  if (fiber.alternate && fiber.alternate.child === fiber.child) return
  for (let child = fiber.child; child; child = child.sibling) walkCommit(child, below, visit)
}

type Heard = (root: { current: Fiber }) => void
interface CommitHook { onCommitFiberRoot?: (id: number, root: { current: Fiber }, ...rest: unknown[]) => void; commitRead?: Heard }

/** The listeners of this copy of the module (a test file has its own copy). */
const listeners = new Set<Heard>()
const tell: Heard = (root) => { for (const heard of [...listeners]) heard(root) }

/**
 * Hear every commit, through the hook react-dom looks for once, as it loads. Every listener given
 * in one test file hears (a count of bodies and the draw cause can both listen), until the function
 * handed back is called. The hook is pointed at this copy's listeners at each call, so a second
 * test file in the same process (its own copy of this module) is heard by its own, and the first
 * file's listeners hear no more. Another tool's hook keeps hearing, and so do these.
 */
export function hearCommits(heard: Heard): () => void {
  listeners.add(heard)
  const g = globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: CommitHook & Record<string, unknown> }
  const there = g.__REACT_DEVTOOLS_GLOBAL_HOOK__
  if (there?.commitRead) there.commitRead = tell
  else if (there) {
    const theirs = there.onCommitFiberRoot
    there.commitRead = tell
    there.onCommitFiberRoot = (id, root, ...rest) => { theirs?.call(there, id, root, ...rest); there.commitRead!(root) }
  } else {
    const hook: CommitHook & Record<string, unknown> = {
      commitRead: tell, isDisabled: false, supportsFiber: true, checkDCE: () => {}, inject: () => 1,
      onScheduleFiberRoot: () => {}, onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {}, setStrictMode: () => {},
      onCommitFiberRoot: (_id, root) => hook.commitRead!(root),
    }
    g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook
  }
  return () => { listeners.delete(heard) }
}

/** The bodies that ran since the last `take()`. */
export interface BodyRuns {
  /** Every body that ran, by component name. */
  all: Record<string, number>
  /**
   * Those that ran in an instance: the component `instanceOf` named an instance of, and every
   * component under it. By instance, then by component name.
   */
  within: Record<string, Record<string, number>>
  /** Those that ran under no instance, by component name. */
  apart: Record<string, number>
  /** The bodies of each commit in the order React ran them, `Name@<instance>` for one in an instance (what a failed count is read with). */
  commits: string[][]
}

/**
 * Count the bodies that run from now on. `instanceOf` names the instance a component is, from its
 * props (a row's key, a task's id): that component and every component under it are counted in
 * the instance, whether or not the instance's own body ran (a memo'd row that React passed over
 * still owns the avatar under it that drew). `take()` hands over the counts since the last call;
 * `stop()` ends the listening. A mount counts: the body ran.
 */
export function countBodyRuns(instanceOf: (name: string, props: Record<string, unknown>) => string | undefined = () => undefined): { take: () => BodyRuns; stop: () => void } {
  const fresh = (): BodyRuns => ({ all: {}, within: {}, apart: {}, commits: [] })
  let runs = fresh()
  const add = (into: Record<string, number>, name: string) => { into[name] = (into[name] ?? 0) + 1 }
  const stop = hearCommits((root) => {
    const ran: string[] = []
    walkCommit<string | undefined>(root.current, undefined, (fiber, above) => {
      if (!BODY_TAGS.has(fiber.tag) || fiber.tag === MEMO) return above
      const name = nameOfType(fiber.type)?.replace(/\d+$/, '') || ANONYMOUS
      const of = instanceOf(name, fiber.memoizedProps ?? {}) ?? above
      if ((fiber.flags & PERFORMED_WORK) === 0) return of
      add(runs.all, name)
      add(of === undefined ? runs.apart : (runs.within[of] ??= {}), name)
      ran.push(of === undefined ? name : `${name}@${of}`)
      return of
    })
    if (ran.length) runs.commits.push(ran)
  })
  return { take: () => { const out = runs; runs = fresh(); return out }, stop }
}
