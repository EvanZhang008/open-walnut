/**
 * Stand-ins for the tests of the stall recorder's short holds (stall-recorder-short-hold-guard.test.ts,
 * stall-recorder-slices.test.ts): a profiler that samples on the real clock only where the test
 * says the thread was in code, and the two ways a test holds the loop.
 *
 * Nothing here imports the recorder's slice modules, so the guard file loads on a recorder that
 * has none (and fails there for what it checks, not for a missing module).
 */
import type { ProfilerDriver } from '../../src/core/stall-recorder.js'

export const mono = (): number => Number(process.hrtime.bigint()) / 1e6

const frame = (functionName: string, url: string, lineNumber: number) => ({ functionName, scriptId: '7', url, lineNumber, columnNumber: 2 })
/** root > serve > busyWork, and a function no sample is in. A real node carries more than a slice keeps. */
export const NODES = [
  { id: 1, callFrame: { functionName: '(root)', scriptId: '0', url: '', lineNumber: -1, columnNumber: -1 }, children: [2, 4] },
  { id: 2, callFrame: frame('serve', 'file:///srv/app/server.ts?build=41#top', 9), children: [3], positionTicks: [{ line: 10, ticks: 3 }] },
  { id: 3, callFrame: { ...frame('busyWork', 'file:///srv/app/work.ts', 41), text: 'not a frame field' }, children: [], deoptReason: 'not kept' },
  { id: 4, callFrame: frame('elsewhere', 'file:///srv/app/other.ts', 0), children: [] },
]

/**
 * A profiler that samples every 20 ms of the real monotonic clock, only inside the spans the
 * test names as code (`code`), each sample root > serve > busyWork (JavaScriptCore's sampler
 * records only a thread that is in the VM). `fillerNodes`: that many more nodes no sample is in.
 */
export function samplerOnTheRealClock(fillerNodes = 0): { driver: ProfilerDriver; code(from: number, to: number): void } {
  const begunUs = new Map<string, number>()
  const spans: Array<[number, number]> = []
  const nodes = fillerNodes > 0
    ? [{ ...NODES[0]!, children: [2, 4, ...Array.from({ length: fillerNodes }, (_, i) => 100 + i)] }, ...NODES.slice(1),
      ...Array.from({ length: fillerNodes }, (_, i) => ({ id: 100 + i, callFrame: frame(`filler${i}`, 'file:///srv/app/filler.ts', i), children: [] as number[] }))]
    : NODES
  const driver: ProfilerDriver = {
    begin: async (title) => { begunUs.set(title, mono() * 1000) },
    end: async (title) => {
      const t0 = begunUs.get(title)!
      const times: number[] = []
      for (const [from, to] of spans) {
        for (let t = Math.max(from * 1000, t0) + 10_000; t < to * 1000; t += 20_000) times.push(t)
      }
      times.sort((a, b) => a - b)
      let prev = t0
      const timeDeltas = times.map((t) => { const d = t - prev; prev = t; return d })
      return { nodes, startTime: t0, endTime: Math.max(prev, mono() * 1000), samples: times.map(() => 3), timeDeltas }
    },
    close: async () => {},
  }
  return { driver, code: (from, to) => { spans.push([from, to]) } }
}

/** This thread's own code for `ms` of the monotonic clock: nothing else on the loop runs meanwhile. */
export function busyFor(ms: number): [number, number] {
  const from = mono()
  let h = 0
  while (mono() - from < ms) for (let i = 0; i < 2_000; i++) h = (h * 33 + i) | 0
  return [from, mono()]
}

/** `ms` inside one synchronous call: the thread is held and burns no CPU. */
export function waitInACall(ms: number): [number, number] {
  const from = mono()
  while (mono() - from < ms) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.ceil(ms - (mono() - from)))
  return [from, mono()]
}

/** The loop turns: timers that came due inside a hold run. */
export async function turns(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => { setImmediate(resolve) })
}

/** A slice file as it is on disk, with its name. */
export interface SliceFile {
  name: string
  walnutSlice: { holdId: string; gapMs: number; holdFromUs: number; holdToUs: number; stacks: Array<{ share: number; frames: string[] }> }
  nodes: Array<Record<string, unknown> & { id: number; callFrame: Record<string, unknown>; hitCount: number; children: number[] }>
  startTime: number
  endTime: number
  samples: number[]
  timeDeltas: number[]
}
