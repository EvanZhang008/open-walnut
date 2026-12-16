/**
 * A diagnosis of a loop guard's long turns, for tests only and only when asked (a guard passes
 * `on` from its own environment switch): a sampling CPU profile of the whole run (the inspector's
 * Profiler), and at each turn its thread CPU, its wall time, what the kernel says of this thread
 * (/proc/thread-self/schedstat: time on a CPU, time waiting to run, slices), the process's
 * involuntary context switches, and whether a collection ran (a WeakRef made at the turn before,
 * empty at its end). The JS engine here reports no collection events (perf_hooks `gc` gave none,
 * bun 1.4.4), so a collection's own time is not known: the heap's fall and the sentinel are what
 * there is.
 *
 * Off, it costs one boolean test a tick. On, it is a measurement of its own (a profile sample every
 * 100 microseconds, a file read a tick): its runs say what fills a long turn, never whether a
 * build is within its budget.
 */
import fs from 'node:fs'
import inspector from 'node:inspector'

interface Frame { functionName: string; url: string; lineNumber: number }
interface ProfileNode { id: number; callFrame: Frame; children?: number[] }
interface Profile { nodes: ProfileNode[]; startTime: number; endTime: number; samples: number[]; timeDeltas: number[] }

interface Turn { from: number; to: number; cpuMs: number; runMs: number; waitMs: number; slices: number; invCs: number; collected: boolean; heap: string }

/** This thread's [ns on a CPU, ns waiting to run, slices] (Linux), or null. */
function schedstat(): [number, number, number] | null {
  try {
    const [a, b, c] = fs.readFileSync('/proc/thread-self/schedstat', 'utf8').trim().split(/\s+/).map(Number)
    return [a!, b!, c!]
  } catch { return null }
}

export interface TurnDiag {
  /** At each tick of the probe: closes the turn that ended (`cpuMs` its thread CPU, `heap` its heap line) and opens the next. */
  tick(cpuMs: number, heap: string): void
  /** The run is over: the turns past `overMs`, each with its numbers and the profile's frames in it. */
  report(overMs: number): Promise<string>
}

const OFF: TurnDiag = { tick: () => {}, report: async () => '' }

export function turnDiag(on: boolean): TurnDiag {
  if (!on) return OFF
  const session = new inspector.Session()
  session.connect()
  const post = (method: string, params?: object) => new Promise<any>((resolve, reject) => {
    session.post(method, params ?? {}, (err: Error | null, res: unknown) => (err ? reject(err) : resolve(res)))
  })
  const started = (async () => {
    await post('Profiler.enable')
    await post('Profiler.setSamplingInterval', { interval: 100 })
    await post('Profiler.start')
    return performance.now()
  })()
  const turns: Turn[] = []
  let from = performance.now()
  let s0 = schedstat()
  let cs0 = process.resourceUsage().involuntaryContextSwitches
  let sentinel = new WeakRef({})
  return {
    tick(cpuMs, heap) {
      const to = performance.now()
      const s1 = schedstat()
      const cs1 = process.resourceUsage().involuntaryContextSwitches
      turns.push({
        from, to, cpuMs, heap, collected: sentinel.deref() === undefined, invCs: cs1 - cs0,
        runMs: s0 && s1 ? (s1[0] - s0[0]) / 1e6 : NaN, waitMs: s0 && s1 ? (s1[1] - s0[1]) / 1e6 : NaN, slices: s0 && s1 ? s1[2] - s0[2] : NaN,
      })
      from = performance.now()
      s0 = schedstat()
      cs0 = process.resourceUsage().involuntaryContextSwitches
      sentinel = new WeakRef({})
    },
    async report(overMs) {
      const perfAt = await started
      const { profile } = await post('Profiler.stop') as { profile: Profile }
      session.disconnect()
      const long = turns.filter((t) => t.cpuMs > overMs)
      if (long.length === 0) return `no turn past ${overMs} ms (${turns.length} turns)`
      const byId = new Map(profile.nodes.map((n) => [n.id, n]))
      const parent = new Map<number, number>()
      for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id)
      const name = (id: number) => {
        const f = byId.get(id)!.callFrame
        return `${f.functionName || '(anonymous)'} ${f.url.replace(/^.*\/(src|tests|node_modules)\//, '$1/')}:${f.lineNumber + 1}`
      }
      // Each sample's time on performance.now()'s clock: the profile's own clock from its start.
      const at: number[] = []
      let t = profile.startTime
      for (const d of profile.timeDeltas) { t += d; at.push(perfAt + (t - profile.startTime) / 1000) }
      return long.map((x) => {
        const self = new Map<string, number>()
        const stacks = new Map<string, number>()
        let n = 0
        for (let i = 0; i < profile.samples.length; i++) {
          if (at[i]! < x.from || at[i]! > x.to) continue
          n++
          const id = profile.samples[i]!
          self.set(name(id), (self.get(name(id)) ?? 0) + 1)
          const chain: string[] = []
          for (let p: number | undefined = id; p !== undefined && chain.length < 6; p = parent.get(p)) chain.push(name(p))
          const k = chain.join(' < ')
          stacks.set(k, (stacks.get(k) ?? 0) + 1)
        }
        const top = (m: Map<string, number>, k: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, k).map(([f, c]) => `${c} ${f}`).join('; ')
        return `turn of ${x.cpuMs.toFixed(1)} ms thread CPU, ${(x.to - x.from).toFixed(1)} ms wall; kernel: ${x.runMs.toFixed(1)} ms on a CPU, ${x.waitMs.toFixed(1)} ms waiting to run, ${x.slices} slices; ${x.invCs} involuntary switches (process); collection ${x.collected ? 'ran' : 'none seen'}; heap ${x.heap}; ${n} samples (100 us): self [${top(self, 8)}]; stacks [${top(stacks, 4)}]`
      }).join(' || ')
    },
  }
}
