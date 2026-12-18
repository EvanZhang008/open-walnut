/**
 * Why a component's body ran again, for a test that counts draws on a DOM (real React).
 *
 * A draw count alone says a body ran, never what made it run. This wraps the hooks through which
 * a function component hears anything (`useState`, `useReducer`, `useContext` and `use` of a
 * context, `useSyncExternalStore`, `useDeferredValue`, `useTransition`) and `memo`, so a test can name:
 *  - every context and store a watched component reads, by the chain of hooks that reads it
 *    (`contextsRead`, `storesRead`): the full list of what can make it draw;
 *  - for a draw, the hook values that differ from the previous draw of the same instance, and the
 *    props a memo saw change (`causesSince`);
 *  - a context by the file that made it (`contextName`: `RouteShownContext.ts#0`, the first
 *    `createContext` of that file), since most contexts carry no name of their own;
 *  - while `traceDrawers(true)`, every component that started a draw (`drawers`): which children
 *    drew when the watched bodies did not. Read from the tree React commits, not from hook calls.
 *
 * Use, in the test file (the factory runs before the web modules load React):
 *
 *   vi.mock('../../web/node_modules/react/index.js', async (orig) =>
 *     (await import('./helpers/draw-cause')).wrapReact(await orig()))
 *
 * and `watchDraws(/^(SessionPanelBody|SessionChatHistory)\d*$/)` before the mount. A hook read is
 * tied to its component by the call stack (the component's function name is a frame of it), so
 * only the watched components pay for a stack; everything else costs one flag read.
 *
 * It never changes what a hook returns. `memo` gets a compare function that answers as React's
 * own shallow compare does (or the component's own compare) and notes the props that differ.
 */

type AnyFn = (...args: never[]) => unknown

/** As much of a React fiber as this reads (react-dom's own record of one mounted component). */
interface Fiber {
  tag: number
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
interface ContextRead { context: { _currentValue: unknown }; memoizedValue: unknown; next: ContextRead | null }

const PROFILER = 12
const PROVIDER = 10
/** The fibers whose body React runs: a function, a class, a forwardRef, a memo with or without a compare. */
const BODY_TAGS = new Set([0, 1, 11, 14, 15])
/** The flag React leaves on a fiber whose body it ran (its developer tools read the same). */
const PERFORMED_WORK = 1

/** React's own handle on the component it is rendering: set by `wrapReact`, there in a development build only. */
let internals: { A?: { getOwner?: () => Fiber | null } | null } | null = null

/** The fiber React is rendering now, or null outside a render (or in a production build). */
const fiberNow = (): Fiber | null => internals?.A?.getOwner?.() ?? null

/** A component's name from its fiber's type: a function, or a forwardRef's render function. */
const nameOfType = (type: unknown): string | null => {
  const t = type as { displayName?: string; name?: string; render?: { displayName?: string; name?: string } } | null
  if (typeof type === 'function') return t!.displayName || t!.name || null
  if (t && typeof t === 'object' && typeof t.render === 'function') return t.displayName || t.render.displayName || t.render.name || null
  return null
}

export interface HookRead {
  kind: string
  /** What a draw's read is matched by against the draw before: the chain, the kind (a context by its name) and its place among those. */
  key: string
  /** The hooks between the component and the React hook, outermost first, with the line each calls from. */
  chain: string
  /** The same without line numbers, plus this read's place among the reads of the same chain: stable across edits. */
  name: string
  value: unknown
  /** For useContext: the context object read. */
  context?: unknown
}

interface DrawRecord { component: string; hooks: HookRead[]; via?: string }
interface Instance { component: string; draws: DrawRecord[] }

const probe = {
  watch: null as RegExp | null,
  frame: null as RegExp | null,
  /** The draw being recorded, per component name. */
  open: new Map<string, DrawRecord>(),
  /** The first hook read of a component's body: seeing it again starts a new draw. */
  firstChain: new Map<string, string>(),
  instances: new Map<object, Instance>(),
  /** Every draw recorded of a component, by its name: a body that makes no ref has no instance to keep them under. */
  drawn: new Map<string, DrawRecord[]>(),
  /** A draw whose instance is not known yet (its first useRef has not run). */
  pending: new Map<DrawRecord, true>(),
  keyOf: new Map<DrawRecord, object>(),
  props: [] as Array<{ component: string; changed: string[] }>,
  seq: 0,
  marks: new Map<DrawRecord, number>(),
  /** Each context made through the wrapped React: the file that made it and its place among that file's. */
  made: new Map<unknown, string>(),
  madeIn: new Map<string, number>(),
  /** While on: every component that started a draw, by the Profiler it sits under ('' for none) and by name. */
  trace: null as Map<string, Map<string, number>> | null,
  /** While `trace` is on: every component whose body ran, whoever started the draw, the same way (`takeRan`). */
  all: new Map<string, Map<string, number>>(),
  /** While `trace` is on: what React worked through with no component to run, by Profiler and by kind (`takePasses`). */
  passes: new Map<string, Map<string, number>>(),
  /** While `trace` is on: the fibers whose body called a hook since the last commit. */
  ran: new Set<Fiber>(),
  /** While `sets` is on: what React held against a watched fiber as its body began to run (`askOf`). */
  asks: new WeakMap<Fiber, string>(),
  /** While on: every memo answers "changed", so a draw of the root runs every body under it. */
  force: false,
  /** While on: every call of a state setter of a watched component (`traceSets`). */
  sets: null as Array<{ where: string; same: boolean | 'fn'; from: string }> | null,
}

/**
 * While on, no memo holds a draw back: drawing the root again runs every component under it, as a
 * page with no memo at all would. What the page shows must not change for it: a body that was
 * rightly spared a draw draws the same again.
 */
export function forceEveryDraw(on: boolean): void {
  probe.force = on
}

/** A context's name: the file that made it and its place among that file's contexts; a library's own by its displayName. */
export function contextName(context: unknown): string {
  return probe.made.get(context) ?? (context as { displayName?: string } | null)?.displayName ?? '(unnamed)'
}

/** Start or stop noting every component that starts a draw (`drawers`). */
export function traceDrawers(on: boolean): void {
  probe.trace = on ? new Map() : null
  probe.all.clear()
  probe.passes.clear()
  probe.ran.clear()
}

/**
 * The components that started a draw since `traceDrawers(true)`, with how often, by the React
 * Profiler each sits under (its id; '' for a component under none). Two kinds:
 *  - a component whose body ran with the props it had: no parent handed it new ones, so it heard
 *    something itself (a state, a store, a context). What runs under it with new props runs
 *    because it did, and is not listed. Whether it calls a hook or not, a function or a class:
 *    the commit is read.
 *  - a component React was asked to run and that changed nothing (React ran its body to find
 *    that out, then kept what it had): listed as `Name (ran for nothing)`. A state set to the
 *    value it holds does that, at once or at the component's next draw; so does a context that
 *    changed above a nearer provider of the same context (React asks every reader below the one
 *    that changed, react-dom's propagateContextChanges). React leaves no trace of such a run in
 *    the tree it commits, so this kind is noted from the hooks: a body that called one and has
 *    no work to show. A component of a library that calls React's hooks through its own import
 *    (not this wrapped one) is not seen running for nothing.
 */
export function drawers(): Record<string, Record<string, number>> {
  return Object.fromEntries([...(probe.trace ?? [])].map(([scope, names]) => [scope, Object.fromEntries(names)]))
}

/** The same, and the note starts again from nothing: what ran since the last call. */
export function takeDrawers(): Record<string, Record<string, number>> {
  const out = drawers()
  probe.trace?.clear()
  return out
}

/**
 * Every component whose body ran since the last call, with how often, by the React Profiler it
 * sits under: those that started a draw (`drawers`) and all that ran because a parent did (with
 * new props, or mounting). This is what a step is judged by: a part allowed to draw for a change
 * is allowed by name and by count, and so is each part it draws in turn. A component with no
 * name (an arrow handed straight to `memo` or `forwardRef`) is listed as `(anonymous)`.
 */
export function takeRan(): Record<string, Record<string, number>> {
  const out = Object.fromEntries([...probe.all].map(([scope, names]) => [scope, Object.fromEntries(names)]))
  probe.all.clear()
  return out
}

/**
 * What React worked through since the last call with no component to run, by Profiler and by
 * kind (a Suspense boundary trying again, a hidden part put off): a commit that is no draw. To
 * read, not to judge.
 */
export function takePasses(): Record<string, Record<string, number>> {
  const out = Object.fromEntries([...probe.passes].map(([scope, kinds]) => [scope, Object.fromEntries(kinds)]))
  probe.passes.clear()
  return out
}

/**
 * Start or stop noting every call of a state setter (`useState`) that a watched component holds:
 * which state, whether the value given is the one it holds, and where the call was made from. A
 * body that runs with no hook value changed was asked by such a call (React runs the body once
 * more before it can tell the value is the same). Turn it on before the components mount, after
 * `watchDraws`: a watched component's setters are handed out wrapped from then on.
 */
export function traceSets(on: boolean): void {
  probe.sets = on ? [] : null
}

/** The setter calls noted since the last `resetSets`. */
export function setsMade(): Array<{ where: string; same: boolean | 'fn'; from: string }> {
  return probe.sets?.slice() ?? []
}

export function resetSets(): void {
  if (probe.sets) probe.sets.length = 0
}

/** The frames a call came through, nearest first, this module's own left out. */
function callerOf(stack: string): string {
  const out: string[] = []
  for (const line of stack.split('\n').slice(1)) {
    const m = /at (?:async )?([\w$.<>]+)? ?\(?([^()\s]+):(\d+):\d+\)?\s*$/.exec(line)
    if (!m || /draw-cause\.ts$/.test(m[2]!) || /node_modules/.test(m[2]!)) continue
    out.push(`${m[1] ?? '?'} (${baseName(m[2]!)}:${m[3]})`)
    if (out.length === 4) break
  }
  return out.join(' < ')
}

interface WatchedSetter { wrapped: AnyFn; where: string; latest: unknown }
const setters = new WeakMap<object, WatchedSetter>()

/** A watched component's state setter, wrapped once for its life; any other is handed back as it is. */
function watchedSetter(value: unknown, set: AnyFn): AnyFn {
  let rec = setters.get(set)
  if (!rec) {
    const stack = new Error().stack ?? ''
    const m = probe.frame?.exec(stack)
    if (!m) rec = { wrapped: set, where: '', latest: value }
    else {
      const own = /\(?([^()\s]+):(\d+):\d+\)?/.exec(stack.slice(m.index + m[0].length - 1))
      const where = `${m[1]!.replace(/\d+$/, '')}:${own ? own[2] : '?'} > ${chainOf(stack, m.index).chain}`
      const made: WatchedSetter = { where, latest: value, wrapped: set }
      made.wrapped = ((next: unknown) => {
        probe.sets?.push({ where, same: typeof next === 'function' ? 'fn' : Object.is(next, made.latest), from: callerOf(new Error().stack ?? '') })
        return (set as unknown as (n: unknown) => unknown)(next)
      }) as AnyFn
      rec = made
    }
    setters.set(set, rec)
  }
  rec.latest = value
  return rec.wrapped
}

interface WatchedStore { wrapped: AnyFn; get: () => unknown; value: unknown }
const stores = new WeakMap<object, Map<string, WatchedStore>>()

/**
 * A watched component's store subscription, wrapped so each word from the store is noted with
 * whether the store's answer differs from the one the body last drew with (`traceSets`): a store
 * that says something else and then the same again asks for a draw that changes nothing.
 */
function watchedStore(subscribe: AnyFn, getSnapshot: () => unknown): WatchedStore | null {
  const stack = new Error().stack ?? ''
  const m = probe.frame?.exec(stack)
  if (!m) return null
  const own = /\(?([^()\s]+):(\d+):\d+\)?/.exec(stack.slice(m.index + m[0].length - 1))
  const where = `${m[1]!.replace(/\d+$/, '')}:${own ? own[2] : '?'} > ${chainOf(stack, m.index).chain}`
  let byWhere = stores.get(subscribe)
  if (!byWhere) { byWhere = new Map(); stores.set(subscribe, byWhere) }
  let rec = byWhere.get(where)
  if (!rec) {
    const made: WatchedStore = { get: getSnapshot, value: undefined, wrapped: subscribe }
    made.wrapped = ((listener: () => void) => (subscribe as unknown as (l: () => void) => unknown)(() => {
      let same: boolean | 'fn' = 'fn'
      try { same = Object.is(made.get(), made.value) } catch { /* a store read that throws is not this probe's to judge */ }
      probe.sets?.push({ where: `store ${where}`, same, from: callerOf(new Error().stack ?? '') })
      listener()
    })) as AnyFn
    rec = made
    byWhere.set(where, rec)
  }
  rec.get = getSnapshot
  return rec
}

/** How `drawers` names a component whose body ran and changed nothing. */
export const RAN_FOR_NOTHING = ' (ran for nothing)'

function noteIn(into: Map<string, Map<string, number>>, scope: string, name: string): void {
  let names = into.get(scope)
  if (!names) into.set(scope, (names = new Map()))
  names.set(name, (names.get(name) ?? 0) + 1)
}
const noteName = (scope: string, name: string) => noteIn(probe.trace!, scope, name)
/** How a component with no name of its own is listed. */
const ANONYMOUS = '(anonymous)'
/** A memo with a compare of its own: its fiber has no name, and the component it wraps is the fiber under it. */
const MEMO = 14

/** The React Profiler a fiber sits under, by its id ('' under none). */
function scopeOf(fiber: Fiber): string {
  for (let p = fiber.return; p; p = p.return) if (p.tag === PROFILER && typeof p.memoizedProps?.id === 'string') return p.memoizedProps.id
  return ''
}

const HOST_ROOT = 3
const KINDS: Record<number, string> = { 5: 'an element', 9: 'Context.Consumer', 10: 'a context provider', 12: 'Profiler', 13: 'Suspense', 16: 'a lazy component', 22: 'a hidden part (Offscreen)', 31: 'Activity' }

/**
 * One commit, read from the tree React committed, as its developer tools read it: a fiber is
 * reached only through a parent React worked on in this commit (a parent it passed over keeps the
 * very child it had), so each fiber seen was made or cloned for this commit. It carries the
 * "performed work" flag when its body ran and changed something.
 *  - It started a draw when it ran with the props it had: no parent handed it new ones, so it
 *    heard something itself. One that ran with new props (or mounted) ran because its parent did,
 *    and is listed only when no component above it under the same Profiler ran (`above`): what
 *    handed it the props is outside that Profiler then.
 *  - What is no component, held lanes before the commit and has worked them off was passed
 *    through (`takePasses`): a boundary trying again, a hidden part put off.
 */
function noteCommit(fiber: Fiber, scope: string, above: boolean): void {
  if (fiber.tag === PROFILER && typeof fiber.memoizedProps?.id === 'string') { scope = fiber.memoizedProps.id; above = false }
  const before = fiber.alternate
  const body = BODY_TAGS.has(fiber.tag) && fiber.tag !== MEMO
  const name = body ? nameOfType(fiber.type)?.replace(/\d+$/, '') || ANONYMOUS : undefined
  const ran = !!name && (fiber.flags & PERFORMED_WORK) !== 0
  if (ran) {
    noteIn(probe.all, scope, name!)
    if ((before && before.memoizedProps === fiber.memoizedProps) || !above) noteName(scope, name!)
  } else if (!BODY_TAGS.has(fiber.tag) && before && (before.lanes & ~fiber.lanes) !== 0 && fiber.tag !== HOST_ROOT) {
    const kind = KINDS[fiber.tag] ?? `fiber tag ${fiber.tag}`
    let kinds = probe.passes.get(scope)
    if (!kinds) probe.passes.set(scope, (kinds = new Map()))
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
  }
  if (before && before.child === fiber.child) return
  for (let child = fiber.child; child; child = child.sibling) noteCommit(child, scope, above || ran)
}

interface CommitHook { onCommitFiberRoot?: (id: number, root: { current: Fiber }, ...rest: unknown[]) => void; drawCause?: boolean }

/**
 * Hear every commit, through the hook react-dom looks for once, as it loads (the one React's
 * developer tools install): so this runs from `wrapReact`, before react-dom is imported. Each
 * call points the hook at this module's own record, so a second test file in the same process
 * (its own copy of this module) is heard by its own.
 */
function watchCommits(): void {
  const g = globalThis as { __REACT_DEVTOOLS_GLOBAL_HOOK__?: CommitHook & Record<string, unknown> }
  const heard = (_id: number, root: { current: Fiber }) => {
    if (!probe.trace) return
    noteCommit(root.current, '', false)
    // A body that called a hook and has no work to show ran for nothing (React takes the lanes
    // it was asked in off both of its fibers as it bails out, so the tree does not tell).
    for (const fiber of probe.ran) {
      const name = (fiber.flags & PERFORMED_WORK) === 0 ? nameOfType(fiber.type)?.replace(/\d+$/, '') : undefined
      if (name) { const scope = scopeOf(fiber); noteName(scope, `${name}${RAN_FOR_NOTHING}`); noteIn(probe.all, scope, `${name}${RAN_FOR_NOTHING}`) }
    }
    probe.ran.clear()
  }
  const there = g.__REACT_DEVTOOLS_GLOBAL_HOOK__
  if (there?.drawCause) { there.onCommitFiberRoot = heard; return }
  if (there) {
    // Another tool's hook: it keeps hearing, and so does this.
    const theirs = there.onCommitFiberRoot
    there.onCommitFiberRoot = (id, root, ...rest) => { theirs?.call(there, id, root, ...rest); heard(id, root) }
    return
  }
  g.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    drawCause: true, isDisabled: false, supportsFiber: true, checkDCE: () => {}, inject: () => 1,
    onScheduleFiberRoot: () => {}, onCommitFiberUnmount: () => {}, onPostCommitFiberRoot: () => {}, setStrictMode: () => {},
    onCommitFiberRoot: heard,
  }
}

/**
 * What React held against a fiber as its body begins to run again: the lanes pending on it, the
 * hooks with an update waiting, each context it read whose value is another now, each provider
 * above it whose value changed in this render, and whether its props are a new object. A body that
 * runs with none of these was reached by a mark left on it earlier (a lane never rendered).
 */
function askOf(fiber: Fiber): string {
  const cur = fiber.alternate
  if (!cur) return 'mount'
  const out: string[] = [`lanes ${cur.lanes.toString(2)}`]
  const waiting: number[] = []
  let i = 0
  for (let h = cur.memoizedState; h; h = h.next as typeof h, i++) if (h.queue && h.queue.pending) waiting.push(i)
  if (waiting.length) out.push(`updates wait on hooks ${waiting.join(',')}`)
  for (let d = cur.dependencies?.firstContext ?? null; d; d = d.next) {
    if (!Object.is(d.context._currentValue, d.memoizedValue)) out.push(`context ${contextName(d.context)}: ${show(d.memoizedValue)} -> ${show(d.context._currentValue)}`)
  }
  for (let p = fiber.return; p; p = p.return) {
    if (p.tag === PROVIDER && p.alternate?.memoizedProps && !Object.is(p.alternate.memoizedProps.value, p.pendingProps?.value)) out.push(`provider of ${contextName(p.type)} changed above`)
  }
  if (cur.memoizedProps !== fiber.pendingProps) out.push('new props')
  return out.join('; ')
}

/**
 * Before a wrapped hook runs: the component whose body it runs in is noted as having run
 * (`traceDrawers`), and the first hook of a watched body (of any kind: no hook has run yet) notes
 * what React held against its fiber.
 */
function peek(): void {
  if (probe.trace) { const running = fiberNow(); if (running) probe.ran.add(running) }
  if (!probe.sets || !probe.watch) return
  const fiber = fiberNow()
  if (!fiber || fiber.memoizedState !== null) return
  const name = nameOfType(fiber.type)
  if (name && probe.watch.test(name)) probe.asks.set(fiber, askOf(fiber))
}

/** Start watching the components whose function name matches. Clears what was recorded. */
export function watchDraws(components: RegExp): void {
  probe.watch = components
  probe.frame = new RegExp(`\\n\\s*at (${components.source.replace(/^\^|\$$/g, '')}) \\(`)
  resetDraws()
  // A body's hooks sit deep under the test's own frames: the stack must reach the component.
  const E = Error as unknown as { stackTraceLimit: number }
  if (stackLimitBefore === null) stackLimitBefore = E.stackTraceLimit
  E.stackTraceLimit = 80
}

let stackLimitBefore: number | null = null

export function stopWatchingDraws(): void {
  probe.watch = null
  probe.frame = null
  if (stackLimitBefore !== null) { (Error as unknown as { stackTraceLimit: number }).stackTraceLimit = stackLimitBefore; stackLimitBefore = null }
}

/** Forget every recorded draw (the instances stay known, so a later draw still has a previous one to compare with). */
export function resetDraws(): void {
  probe.props.length = 0
}

const baseName = (file: string) => file.replace(/^.*\//, '')

function chainOf(stack: string, upTo: number): { chain: string; names: string } {
  // Frames above the component: [0] "Error", [1] this module's reader, [2] the wrapped hook, then the custom hooks.
  const frames = stack.slice(0, upTo).split('\n').slice(1)
  const parts: string[] = []
  const names: string[] = []
  for (const f of frames) {
    const m = /at (?:async )?([\w$.<>]+)? ?\(?([^()\s]+):(\d+):\d+\)?\s*$/.exec(f)
    if (!m) continue
    const fn = (m[1] ?? '').replace(/\d+$/, '')
    if (/draw-cause\.ts$/.test(m[2]!)) continue
    parts.push(`${fn || '?'} (${baseName(m[2]!)}:${m[3]})`)
    names.push(fn || '?')
  }
  parts.reverse()
  names.reverse()
  return { chain: parts.join(' > '), names: names.join('>') }
}

/**
 * How React came to run a body: the functions below the component's own frame, nearest first,
 * with React's per-fiber steps left out. It tells a draw made inside the click's own flush from one
 * made after a commit (its effects), after a store's word, or in a later task.
 */
function viaOf(below: string): string {
  const skip = /^(renderWithHooks|updateFunctionComponent|updateSimpleMemoComponent|updateMemoComponent|beginWork|runWithFiberInDEV|performUnitOfWork|workLoopSync|workLoopConcurrent|workLoopConcurrentByScheduler|Object\.react_stack_bottom_frame|react_stack_bottom_frame|react-stack-bottom-frame)$/
  const out: string[] = []
  for (const line of below.split('\n').slice(1)) {
    const m = /at (?:async )?([\w$.<> -]+?) \(/.exec(line)
    const fn = m ? m[1]!.replace(/^Object\./, '') : '?'
    if (skip.test(fn) || out[out.length - 1] === fn) continue
    out.push(fn)
    if (out.length === 16) break
  }
  return out.join(' < ')
}

function note(kind: string, value: unknown, context?: unknown): void {
  const frame = probe.frame
  if (!frame) return
  const stack = new Error().stack ?? ''
  const m = frame.exec(stack)
  if (!m) return
  const component = m[1]!.replace(/\d+$/, '')
  // The component's own frame carries the line of the body the hook (or its custom hook) is called from.
  const own = /\(?([^()\s]+):(\d+):\d+\)?/.exec(stack.slice(m.index + m[0].length - 1)) ?? null
  const { chain, names } = chainOf(stack, m.index)
  const at = `${component}:${own ? own[2] : '?'} > ${chain}`
  let draw = probe.open.get(component)
  const first = probe.firstChain.get(component)
  if (first === undefined) probe.firstChain.set(component, at)
  if (!draw || at === (first ?? at)) {
    const fiber = probe.sets ? fiberNow() : null
    const ask = fiber ? probe.asks.get(fiber) : undefined
    draw = { component, hooks: [], ...(probe.sets ? { via: `${viaOf(stack.slice(m.index))}${ask ? `\n      held: ${ask}` : ''}` } : {}) }
    probe.open.set(component, draw)
    probe.marks.set(draw, ++probe.seq)
    probe.pending.set(draw, true)
    const drawn = probe.drawn.get(component)
    if (drawn) drawn.push(draw); else probe.drawn.set(component, [draw])
  }
  const base = `${component}>${names}`
  const nth = draw.hooks.filter((h) => h.name.startsWith(`${base}#`)).length
  // Matched against the draw before by kind too (a context by its name): a read made on a branch
  // (`use`) then moves no other read's match.
  const mine = `${base}/${context !== undefined ? `context ${contextName(context)}` : kind}#`
  const key = `${mine}${draw.hooks.filter((h) => h.key.startsWith(mine)).length}`
  draw.hooks.push({ kind, key, chain: at, name: `${base}#${nth}`, value, ...(context !== undefined ? { context } : {}) })
  // The first ref a body makes is one object for the instance's life: its identity.
  if (kind === 'useRef' && probe.pending.has(draw) && value && typeof value === 'object') {
    probe.pending.delete(draw)
    const key = value as object
    let inst = probe.instances.get(key)
    if (!inst) { inst = { component, draws: [] }; probe.instances.set(key, inst) }
    inst.draws.push(draw)
    probe.keyOf.set(draw, key)
  }
}

const CONTEXT = Symbol.for('react.context')
const isContext = (v: unknown): boolean => !!v && typeof v === 'object' && (v as { $$typeof?: symbol }).$$typeof === CONTEXT

function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (Object.is(a, b)) return true
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  if (ka.length !== kb.length) return false
  for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is(a[k], b[k])) return false
  return true
}

/** React with the listening hooks and `memo` wrapped. Pass the real module; returns the one to export. */
export function wrapReact<T extends Record<string, unknown>>(real: T): T {
  const R = real as unknown as Record<string, AnyFn>
  internals = (real as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: typeof internals }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE ?? null
  watchCommits()
  const pass = (kind: string, pick: (ret: unknown) => unknown, ctx = false) => ((...args: unknown[]) => {
    peek()
    const ret = (R[kind] as (...a: unknown[]) => unknown)(...args)
    if (probe.frame) note(kind, pick(ret), ctx ? args[0] : undefined)
    return ret
  }) as AnyFn
  const first = (ret: unknown) => (ret as unknown[])[0]
  const self = (ret: unknown) => ret
  // A hook through which a component hears nothing: wrapped only so the first hook of a watched body, of any kind, can note what React held against it (`peek`).
  const seen = (kind: string) => ((...args: unknown[]) => {
    peek()
    return (R[kind] as (...a: unknown[]) => unknown)(...args)
  }) as AnyFn
  const quiet = Object.fromEntries(['useMemo', 'useCallback', 'useEffect', 'useLayoutEffect', 'useInsertionEffect', 'useImperativeHandle', 'useId', 'useOptimistic', 'useActionState', 'useEffectEvent']
    .filter((kind) => typeof R[kind] === 'function').map((kind) => [kind, seen(kind)]))
  const over: Record<string, AnyFn> = {
    ...quiet,
    useState: ((...args: unknown[]) => {
      peek()
      const ret = (R.useState as (...a: unknown[]) => [unknown, AnyFn])(...args)
      if (probe.frame) note('useState', ret[0])
      if (!probe.sets) return ret
      const set = watchedSetter(ret[0], ret[1])
      return set === ret[1] ? ret : [ret[0], set]
    }) as AnyFn,
    useReducer: ((...args: unknown[]) => {
      peek()
      const ret = (R.useReducer as (...a: unknown[]) => [unknown, AnyFn])(...args)
      if (probe.frame) note('useReducer', ret[0])
      if (!probe.sets) return ret
      // A dispatch is a state set by another name: noted the same way (the reducer decides the value).
      const dispatch = watchedSetter(ret[0], ret[1])
      return dispatch === ret[1] ? ret : [ret[0], dispatch]
    }) as AnyFn,
    useContext: pass('useContext', self, true),
    useSyncExternalStore: ((subscribe: AnyFn, getSnapshot: () => unknown, getServerSnapshot?: () => unknown) => {
      peek()
      const rec = probe.sets ? watchedStore(subscribe, getSnapshot) : null
      const ret = (R.useSyncExternalStore as (...a: unknown[]) => unknown)(rec ? rec.wrapped : subscribe, getSnapshot, getServerSnapshot)
      if (rec) rec.value = ret
      if (probe.frame) note('useSyncExternalStore', ret)
      return ret
    }) as AnyFn,
    useDeferredValue: pass('useDeferredValue', self),
    useTransition: pass('useTransition', first),
    useRef: pass('useRef', self),
    // `use(Context)`: the same read as useContext, made on a branch. A promise is passed through.
    use: ((usable: unknown) => {
      peek()
      const ret = (R.use as (u: unknown) => unknown)(usable)
      if (probe.frame && isContext(usable)) note('useContext', ret, usable)
      return ret
    }) as AnyFn,
    createContext: ((...args: unknown[]) => {
      const context = (R.createContext as (...a: unknown[]) => unknown)(...args)
      // The frame above this one is the module that makes the context.
      const at = /\(?([^()\s]+):\d+:\d+\)?\s*$/.exec((new Error().stack ?? '').split('\n')[2] ?? '')
      const file = at ? baseName(at[1]!).replace(/\?.*$/, '') : '(unknown)'
      const n = probe.madeIn.get(file) ?? 0
      probe.madeIn.set(file, n + 1)
      probe.made.set(context, `${file}#${n}`)
      return context
    }) as AnyFn,
    memo: ((component: AnyFn & { displayName?: string }, compare?: (a: unknown, b: unknown) => boolean) => {
      const name = (component.displayName || component.name || '').replace(/\d+$/, '')
      return (R.memo as (...a: unknown[]) => unknown)(component, (prev: Record<string, unknown>, next: Record<string, unknown>) => {
        if (probe.force) return false
        const same = compare ? compare(prev, next) : shallowEqual(prev, next)
        if (!same && probe.watch) {
          const changed = [...new Set([...Object.keys(prev), ...Object.keys(next)])].filter((k) => !Object.is(prev[k], next[k]))
          probe.props.push({ component: name, changed })
        }
        return same
      })
    }) as AnyFn,
  }
  const def = (real as { default?: Record<string, unknown> }).default
  return { ...real, ...over, ...(def ? { default: { ...def, ...over } } : {}) } as T
}

const LISTENS = new Set(['useState', 'useReducer', 'useContext', 'useSyncExternalStore', 'useDeferredValue', 'useTransition'])

const show = (v: unknown): string => {
  if (v === null || v === undefined || typeof v === 'boolean' || typeof v === 'number') return String(v)
  if (typeof v === 'string') return JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}...` : v)
  if (typeof v === 'function') return 'fn'
  if (Array.isArray(v)) return `array(${v.length})`
  return 'object'
}

/** A mark to pass to `causesSince`: draws recorded from now on. */
export function drawMark(): number {
  return probe.seq
}

/**
 * For every draw of a watched component since `mark` that has an earlier draw of the same instance:
 * the listening hooks whose value differs from that earlier draw. A draw with none listed was asked
 * for by its parent (see `propsChangedSince`) or by a state set that changed nothing it returns.
 */
export function causesSince(mark: number): Array<{ component: string; changed: string[]; via?: string }> {
  const out: Array<{ component: string; changed: string[]; via?: string }> = []
  for (const inst of probe.instances.values()) {
    for (let i = 1; i < inst.draws.length; i++) {
      const cur = inst.draws[i]!
      if ((probe.marks.get(cur) ?? 0) <= mark) continue
      // By key, not by place: a read made on a branch (`use`) moves the ones after it.
      const before = new Map(inst.draws[i - 1]!.hooks.map((h) => [h.key, h]))
      const changed: string[] = []
      for (const b of cur.hooks) {
        if (!LISTENS.has(b.kind)) continue
        const a = before.get(b.key)
        if (!a) changed.push(`${b.kind} @ ${b.chain}: (not read before) -> ${show(b.value)}`)
        else if (!Object.is(a.value, b.value)) changed.push(`${b.kind} @ ${b.chain}: ${show(a.value)} -> ${show(b.value)}`)
      }
      out.push({ component: inst.component, changed, ...(cur.via ? { via: cur.via } : {}) })
    }
  }
  return out
}

/** The props a memo saw change since the last `resetDraws`, by component name. */
export function propsChanged(): Array<{ component: string; changed: string[] }> {
  return probe.props.slice()
}

/** Every context a watched component's body reads (its own hooks included), from its latest draw. */
export function contextsRead(component: string): Array<{ name: string; chain: string; context: unknown }> {
  const out = new Map<string, { name: string; chain: string; context: unknown }>()
  for (const inst of probe.instances.values()) {
    if (inst.component !== component) continue
    const last = inst.draws[inst.draws.length - 1]
    for (const h of last?.hooks ?? []) if (h.kind === 'useContext') out.set(h.name, { name: h.name, chain: h.chain, context: h.context })
  }
  return [...out.values()]
}

/** Every external store read (`useSyncExternalStore`) of a watched component's body, from its latest draw. */
export function storesRead(component: string): Array<{ name: string; chain: string }> {
  const out = new Map<string, { name: string; chain: string }>()
  for (const inst of probe.instances.values()) {
    if (inst.component !== component) continue
    const last = inst.draws[inst.draws.length - 1]
    for (const h of last?.hooks ?? []) if (h.kind === 'useSyncExternalStore') out.set(h.name, { name: h.name, chain: h.chain })
  }
  return [...out.values()]
}

/**
 * What a watched component's body listens to, over every draw of every instance so far: each
 * context by its name (`contextName`) and each external store by the hooks that read it (`(body)`
 * for one the body reads itself), with how many reads of it one draw makes at most. A read made
 * on a branch counts once it was made in any draw. Read from the draws by the component's name,
 * so a body that makes no ref (and so has no instance here) is read as any other.
 */
export function readsOf(component: string): { contexts: Record<string, number>; stores: Record<string, number> } {
  const contexts: Record<string, number> = {}
  const stores: Record<string, number> = {}
  const most = (into: Record<string, number>, one: Map<string, number>) => { for (const [k, n] of one) into[k] = Math.max(into[k] ?? 0, n) }
  for (const draw of probe.drawn.get(component) ?? []) {
    const c = new Map<string, number>()
    const s = new Map<string, number>()
    for (const h of draw.hooks) {
      if (h.kind === 'useContext') { const k = contextName(h.context); c.set(k, (c.get(k) ?? 0) + 1) }
      if (h.kind === 'useSyncExternalStore') { const k = h.name.replace(/#\d+$/, '').replace(/^[^>]*>/, '') || '(body)'; s.set(k, (s.get(k) ?? 0) + 1) }
    }
    most(contexts, c)
    most(stores, s)
  }
  return { contexts, stores }
}

/** Tests of this helper only: forget everything. */
export function forgetDraws(): void {
  probe.open.clear()
  probe.firstChain.clear()
  probe.instances.clear()
  probe.drawn.clear()
  probe.pending.clear()
  probe.keyOf.clear()
  probe.marks.clear()
  probe.props.length = 0
  probe.seq = 0
}
