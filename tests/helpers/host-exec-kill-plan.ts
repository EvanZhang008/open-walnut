/**
 * The plans of the seeded random tests of a killed process manager: what a seed runs, the moment
 * its process manager is killed at, and what else happens to it. Used by
 * tests/providers/host-exec-kill-fuzz.test.ts (real process managers, the slow tier) and
 * tests/providers/host-exec-kill-model.test.ts (the same plans on a model with no process, the
 * quick tier).
 *
 * A seed is always the same plan. Its moment's kind is its place in a round of eight, so any run
 * of seeds 1 to N holds every window N/8 times: the six moments at which a kill once left a
 * command running with nothing on record of it, or a stop with no reason on disk (WINDOW_POINTS),
 * then a point outside them, then a kill between two of the plan's steps. What else happens is its
 * place in a round of five: one write breaks, the wall clock is stepped, a second process manager
 * is asked for the same script at once, and twice nothing. Eight and five share no factor: every
 * window meets every one of those within forty seeds.
 */

/** mulberry32: the same numbers for the same seed, on every runtime. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** How a run of the plan ends, when nothing kills its process manager first. */
export const KINDS = ['exits', 'deadline', 'stopped', 'detached', 'detached-stopped', 'script'] as const
export type Kind = typeof KINDS[number]
/**
 * The windows, each a point of tests/helpers/host-exec-core-proc.ts:
 *   meta-write, start   a detached script, before its folder is in its place
 *   pid-written         a detached script in its place, not told to go yet
 *   spawned-before      a detached host_exec run, before its pid is in the audit (its registry
 *                       entry may be on disk by then, and the run told to go on that alone)
 *   spawned-after       a detached host_exec run on record, as it is about to be told to go
 *   stop-line-before    a stop of a detached run, before its reason is on disk
 */
export const WINDOW_POINTS = ['meta-write', 'start', 'pid-written', 'spawned-before', 'spawned-after', 'stop-line-before'] as const
/** The other points inside the process manager's own writes. */
export const OTHER_POINTS = ['result-write', 'registry-write', 'start-line-after', 'end-line-before', 'end-line-answered', 'end-line-after'] as const
export type Point = typeof WINDOW_POINTS[number] | typeof OTHER_POINTS[number]
/**
 * A write the first process manager does not die of: the write of one script's pid fails, or
 * never comes back; neither record of one detached run's pid is made.
 */
export const FAULTS = ['pid-write-fails', 'pid-write-hangs', 'record-hangs'] as const
export type Fault = typeof FAULTS[number]
/** The points of a start, where the wall clock is stepped. */
const STEP_POINTS = ['meta-write', 'start', 'pid-written', 'registry-write', 'spawned-before', 'spawned-after', 'start-line-after'] as const

export interface Op { kind: Kind; id: string; code: number; lines: number; settle: boolean }
export interface Plan {
  seed: number
  ops: Op[]
  kill: { point: Point; nth: number } | { afterStep: number }
  fault?: { kind: Fault; id: string }
  /** The wall clock is stepped forward by `ms` when the first process manager comes to `at`; the next one starts after the step. */
  clock?: { ms: number; at: Point }
  /** A second process manager, alive beside the first, is asked for this script at the same moment. */
  twin?: string
}

const isDetached = (k: Kind): boolean => k === 'detached' || k === 'detached-stopped'

/** How many times a plan's work comes to a point at least: a point is picked only where the plan reaches it. */
export function reach(point: Point, kinds: Kind[]): number {
  const of = (...ks: Kind[]) => kinds.filter((k) => ks.includes(k)).length
  const scripts = of('script')
  if (point === 'meta-write' || point === 'start' || point === 'pid-written' || point === 'result-write') return scripts
  if (point === 'registry-write') return scripts + of('detached', 'detached-stopped')
  if (point === 'spawned-before' || point === 'spawned-after') return of('detached', 'detached-stopped')
  if (point === 'stop-line-before') return of('detached-stopped')
  return kinds.length - scripts // a start line and an end line per run
}

export function planOf(seed: number): Plan {
  const r = rng(seed)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
  const kinds: Kind[] = Array.from({ length: 3 + Math.floor(r() * 3) }, () => pick(KINDS))
  /** Makes one of the plan's runs this kind when it has none, never its only script. */
  const put = (...any: Kind[]): void => {
    if (kinds.some((k) => any.includes(k))) return
    const free = kinds.map((k, i) => i).filter((i) => kinds[i] !== 'script' || kinds.filter((k) => k === 'script').length > 1)
    kinds[pick(free)] = any[0]!
  }
  // Every plan has a script and a run; the moment's kind is the seed's place in a round of eight.
  put('script')
  if (kinds.every((k) => k === 'script')) kinds[0] = pick(KINDS.filter((k) => k !== 'script'))
  const slot = (((seed - 1) % 8) + 8) % 8
  const window = slot < WINDOW_POINTS.length ? WINDOW_POINTS[slot]! : null
  if (window === 'spawned-before' || window === 'spawned-after') put('detached', 'detached-stopped')
  if (window === 'stop-line-before') put('detached-stopped')
  const ops = kinds.map((kind, i): Op => ({
    kind, id: `${kind === 'script' ? 'hs' : 'hx'}-fz-${seed}-${i}`, code: 1 + Math.floor(r() * 6), lines: 2 + Math.floor(r() * 4), settle: r() < 0.5,
  }))
  const point: Point | null = window ?? (slot === 6 ? pick(OTHER_POINTS.filter((p) => reach(p, kinds) > 0)) : null)
  const kill: Plan['kill'] = point ? { point, nth: 1 + Math.floor(r() * Math.min(3, reach(point, kinds))) } : { afterStep: Math.floor(r() * ops.length) }
  const scripts = ops.filter((o) => o.kind === 'script')
  const detached = ops.filter((o) => isDetached(o.kind))
  // What else happens: the seed's place in a round of five.
  const more = (((seed - 1) % 5) + 5) % 5
  if (more === 0) {
    const kind = pick(FAULTS.filter((f) => f !== 'record-hangs' || detached.length > 0))
    return { seed, ops, kill, fault: { kind, id: pick(kind === 'record-hangs' ? detached : scripts).id } }
  }
  if (more === 1) return { seed, ops, kill, clock: { ms: 2_000 + Math.floor(r() * 7) * 1_000, at: pick(STEP_POINTS.filter((p) => reach(p, kinds) > 0)) } }
  if (more === 2) return { seed, ops, kill, twin: pick(scripts).id }
  return { seed, ops, kill }
}

/**
 * Why a plan's process manager may never come to its window, else null: such a seed may be killed
 * with its work over, and every other seed of a window must die in it (both tests hold that, so a
 * change of the write a point stands for cannot leave a window's seeds passing untested).
 *   - a script's window with a second process manager asked for a script at the same moment: that
 *     one may take the id first, and the first then starts nothing of it;
 *   - a write that breaks before the point: the script whose pid cannot be written is never put
 *     in its place (start, pid-written); the detached run with neither record made is never told
 *     (spawned-after) and never stopped (stop-line-before).
 * The plan's `nth` counts the runs that come to the point, so only too few of them left matters.
 */
export function pointMayNotCome(p: Plan): string | null {
  if (!('point' in p.kill)) return null
  const { point, nth } = p.kill
  const left = (kinds: Kind[]): number => {
    const ops = p.ops.filter((o) => kinds.includes(o.kind))
    return ops.length - (p.fault && ops.some((o) => o.id === p.fault!.id) ? 1 : 0)
  }
  const broken = p.fault ? `the ${p.fault.kind} of ${p.fault.id} leaves fewer than ${nth} to come to it` : ''
  if (point === 'meta-write' || point === 'start' || point === 'pid-written') {
    if (p.twin) return `a second process manager is asked for ${p.twin} at the same moment and may take it first`
    return point !== 'meta-write' && left(['script']) < nth ? broken : null
  }
  if (point === 'spawned-after') return left(['detached', 'detached-stopped']) < nth ? broken : null
  if (point === 'stop-line-before') return left(['detached-stopped']) < nth ? broken : null
  return null
}
/** Whether a plan's moment is one of the windows (WINDOW_POINTS). */
export const windowOf = (p: Plan): typeof WINDOW_POINTS[number] | null =>
  'point' in p.kill && (WINDOW_POINTS as readonly string[]).includes(p.kill.point) ? (p.kill.point as typeof WINDOW_POINTS[number]) : null

export const told = (p: Plan): string =>
  `seed ${p.seed} (HOST_EXEC_FUZZ_SEEDS=${p.seed} runs it again): ${p.ops.map((o) => `${o.id} ${o.kind}${o.settle ? ', waited for' : ''}`).join('; ')}; killed ${'point' in p.kill ? `at ${p.kill.point}:${p.kill.nth}` : `after step ${p.kill.afterStep}`}`
  + (p.fault ? `; ${p.fault.kind === 'record-hangs' ? `neither record of the pid of ${p.fault.id} is made` : `the write of the pid of ${p.fault.id} ${p.fault.kind === 'pid-write-fails' ? 'fails' : 'never comes back'}`}` : '')
  + (p.clock ? `; the wall clock is stepped ${p.clock.ms} ms at ${p.clock.at}` : '')
  + (p.twin ? `; a second process manager is asked for ${p.twin} at the same moment` : '')

/** How the plans of seeds 1 to `n` are spread: their moments, and what else happens in them. */
export function planCounts(n: number): { moments: Record<string, number>; faults: Record<string, number>; clock: number; twin: number } {
  const moments: Record<string, number> = {}
  const faults: Record<string, number> = {}
  let clock = 0
  let twin = 0
  for (let seed = 1; seed <= n; seed++) {
    const p = planOf(seed)
    const moment = 'point' in p.kill ? p.kill.point : 'between steps'
    moments[moment] = (moments[moment] ?? 0) + 1
    if (p.fault) faults[p.fault.kind] = (faults[p.fault.kind] ?? 0) + 1
    if (p.clock) clock++
    if (p.twin) twin++
  }
  return { moments, faults, clock, twin }
}
