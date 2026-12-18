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
 *  - while `traceDrawers(true)`, every component that read a hook at all (`drawers`): which
 *    children drew when the watched bodies did not.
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

export interface HookRead {
  kind: string
  /** The hooks between the component and the React hook, outermost first, with the line each calls from. */
  chain: string
  /** The same without line numbers, plus this read's place among the reads of the same chain: stable across edits. */
  name: string
  value: unknown
  /** For useContext: the context object read. */
  context?: unknown
}

interface DrawRecord { component: string; hooks: HookRead[] }
interface Instance { component: string; draws: DrawRecord[] }

const probe = {
  watch: null as RegExp | null,
  frame: null as RegExp | null,
  /** The draw being recorded, per component name. */
  open: new Map<string, DrawRecord>(),
  /** The first hook read of a component's body: seeing it again starts a new draw. */
  firstChain: new Map<string, string>(),
  instances: new Map<object, Instance>(),
  /** A draw whose instance is not known yet (its first useRef has not run). */
  pending: new Map<DrawRecord, true>(),
  keyOf: new Map<DrawRecord, object>(),
  props: [] as Array<{ component: string; changed: string[] }>,
  seq: 0,
  marks: new Map<DrawRecord, number>(),
  /** Each context made through the wrapped React: the file that made it and its place among that file's. */
  made: new Map<unknown, string>(),
  madeIn: new Map<string, number>(),
  /** While on: every component that read a hook, by name. */
  trace: null as Map<string, number> | null,
  /** While on: every memo answers "changed", so a draw of the root runs every body under it. */
  force: false,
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

/** Start or stop noting every component that reads a hook (a state, a ref, a context: nearly every one that draws). */
export function traceDrawers(on: boolean): void {
  probe.trace = on ? new Map() : null
}

/** The components noted since `traceDrawers(true)`, with how many hook reads each made. */
export function drawers(): Record<string, number> {
  return Object.fromEntries(probe.trace ?? [])
}

/** The nearest component above a hook read: the first frame whose function is named as a component is. */
function noteDrawer(): void {
  const stack = new Error().stack ?? ''
  for (const line of stack.split('\n').slice(1)) {
    const m = /at (?:async )?([\w$.]+) \(/.exec(line)
    if (!m) continue
    const fn = m[1]!.replace(/^Object\./, '').replace(/\d+$/, '')
    if (/^[A-Z][A-Za-z0-9]*$/.test(fn) && !/^(Object|Module|Function|Array|Promise|Error)$/.test(fn)) { probe.trace!.set(fn, (probe.trace!.get(fn) ?? 0) + 1); return }
  }
}

/** Start watching the components whose function name matches. Clears what was recorded. */
export function watchDraws(components: RegExp): void {
  probe.watch = components
  probe.frame = new RegExp(`\\n\\s*at (${components.source.replace(/^\^|\$$/g, '')}) \\(`)
  resetDraws()
  ;(Error as unknown as { stackTraceLimit: number }).stackTraceLimit = 80
}

export function stopWatchingDraws(): void {
  probe.watch = null
  probe.frame = null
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

function note(kind: string, value: unknown, context?: unknown): void {
  if (probe.trace) noteDrawer()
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
    draw = { component, hooks: [] }
    probe.open.set(component, draw)
    probe.marks.set(draw, ++probe.seq)
    probe.pending.set(draw, true)
  }
  const base = `${component}>${names}`
  const nth = draw.hooks.filter((h) => h.name.startsWith(`${base}#`)).length
  draw.hooks.push({ kind, chain: at, name: `${base}#${nth}`, value, ...(context !== undefined ? { context } : {}) })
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
  const pass = (kind: string, pick: (ret: unknown) => unknown, ctx = false) => ((...args: unknown[]) => {
    const ret = (R[kind] as (...a: unknown[]) => unknown)(...args)
    if (probe.frame || probe.trace) note(kind, pick(ret), ctx ? args[0] : undefined)
    return ret
  }) as AnyFn
  const first = (ret: unknown) => (ret as unknown[])[0]
  const self = (ret: unknown) => ret
  const over: Record<string, AnyFn> = {
    useState: pass('useState', first),
    useReducer: pass('useReducer', first),
    useContext: pass('useContext', self, true),
    useSyncExternalStore: pass('useSyncExternalStore', self),
    useDeferredValue: pass('useDeferredValue', self),
    useTransition: pass('useTransition', first),
    useRef: pass('useRef', self),
    // `use(Context)`: the same read as useContext, made on a branch. A promise is passed through.
    use: ((usable: unknown) => {
      const ret = (R.use as (u: unknown) => unknown)(usable)
      if ((probe.frame || probe.trace) && isContext(usable)) note('useContext', ret, usable)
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
  if (typeof v === 'string') return JSON.stringify(v.length > 40 ? `${v.slice(0, 40)}…` : v)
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
export function causesSince(mark: number): Array<{ component: string; changed: string[] }> {
  const out: Array<{ component: string; changed: string[] }> = []
  for (const inst of probe.instances.values()) {
    for (let i = 1; i < inst.draws.length; i++) {
      const cur = inst.draws[i]!
      if ((probe.marks.get(cur) ?? 0) <= mark) continue
      // By name, not by place: a read made on a branch (`use`) moves the ones after it.
      const before = new Map(inst.draws[i - 1]!.hooks.map((h) => [h.name, h]))
      const changed: string[] = []
      for (const b of cur.hooks) {
        if (!LISTENS.has(b.kind)) continue
        const a = before.get(b.name)
        if (!a) changed.push(`${b.kind} @ ${b.chain}: (not read before) -> ${show(b.value)}`)
        else if (!Object.is(a.value, b.value)) changed.push(`${b.kind} @ ${b.chain}: ${show(a.value)} -> ${show(b.value)}`)
      }
      out.push({ component: inst.component, changed })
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
 * on a branch counts once it was made in any draw.
 */
export function readsOf(component: string): { contexts: Record<string, number>; stores: Record<string, number> } {
  const contexts: Record<string, number> = {}
  const stores: Record<string, number> = {}
  const most = (into: Record<string, number>, one: Map<string, number>) => { for (const [k, n] of one) into[k] = Math.max(into[k] ?? 0, n) }
  for (const inst of probe.instances.values()) {
    if (inst.component !== component) continue
    for (const draw of inst.draws) {
      const c = new Map<string, number>()
      const s = new Map<string, number>()
      for (const h of draw.hooks) {
        if (h.kind === 'useContext') { const k = contextName(h.context); c.set(k, (c.get(k) ?? 0) + 1) }
        if (h.kind === 'useSyncExternalStore') { const k = h.name.replace(/#\d+$/, '').replace(/^[^>]*>/, '') || '(body)'; s.set(k, (s.get(k) ?? 0) + 1) }
      }
      most(contexts, c)
      most(stores, s)
    }
  }
  return { contexts, stores }
}

/** Tests of this helper only: forget everything. */
export function forgetDraws(): void {
  probe.open.clear()
  probe.firstChain.clear()
  probe.instances.clear()
  probe.pending.clear()
  probe.keyOf.clear()
  probe.marks.clear()
  probe.props.length = 0
  probe.seq = 0
}
