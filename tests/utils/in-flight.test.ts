/**
 * Work nobody awaits is kept in a set through one helper (src/utils/in-flight.ts).
 *
 * The hand-written copies it replaced had two faults: `void p.finally(() => set.delete(p))` makes
 * a promise that rejects when `p` does, and nobody handles it (an unhandled rejection for every
 * failure); `void p.then(() => set.delete(p))` never removes a failed `p`, so a wait on the set
 * never ends. The ratchet below keeps a new copy of either shape out of src/.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { inFlightSettled, trackInFlight } from '../../src/utils/in-flight.js'

const repoRoot = path.resolve(__dirname, '../..')

const unhandled: unknown[] = []
const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
afterEach(() => {
  process.off('unhandledRejection', onUnhandled)
  unhandled.length = 0
})

/** One trip through the macrotask queue: an unhandled rejection is reported by then. */
const nextTask = () => new Promise<void>((r) => setImmediate(r))

describe('trackInFlight', () => {
  it('keeps the work until it ends, and gives the same promise back', async () => {
    const set = new Set<Promise<number>>()
    let finish!: (n: number) => void
    const work = new Promise<number>((r) => { finish = r })
    expect(trackInFlight(set, work)).toBe(work)
    expect(set.has(work)).toBe(true)
    finish(7)
    await inFlightSettled(set)
    expect(set.size).toBe(0)
  })

  it('lets go of failed work too, and its cleanup raises no unhandled rejection', async () => {
    process.on('unhandledRejection', onUnhandled)
    const set = new Set<Promise<void>>()
    const work = trackInFlight(set, Promise.reject(new Error('the work failed')))
    await inFlightSettled(set)
    await nextTask()
    expect(set.size).toBe(0)
    expect(unhandled).toEqual([])
    // The caller still sees the work's own outcome.
    await expect(work).rejects.toThrow('the work failed')
  })

  it('a wait also covers work added while it waited', async () => {
    const set = new Set<Promise<void>>()
    const order: string[] = []
    let finishFirst!: () => void
    trackInFlight(set, new Promise<void>((r) => { finishFirst = r }).then(() => {
      order.push('first')
      trackInFlight(set, Promise.resolve().then(() => { order.push('second') }))
    }))
    const waited = inFlightSettled(set).then(() => { order.push('settled') })
    finishFirst()
    await waited
    expect(order).toEqual(['first', 'second', 'settled'])
  })
})

/** `void p.finally(() => s.delete(p))` or `void p.then(() => s.delete(p))`, with no rejection path after it. */
const HAND_WRITTEN = /void\s+((?:this\.)?\w+)\.(?:finally|then)\(\s*\(\)\s*=>\s*\{?\s*(?:this\.)?\w+\.delete\(\1\)\s*;?\s*\}?\s*\)(?!\s*\.catch)/

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.generated.ts')) out.push(p)
  }
  return out
}

describe('in-flight ratchet', () => {
  it('reads both hand-written shapes, and not the helper or a handled cleanup', () => {
    expect(HAND_WRITTEN.test('void run.finally(() => running.delete(run))')).toBe(true)
    expect(HAND_WRITTEN.test('void kept.then(() => keeping.delete(kept))')).toBe(true)
    expect(HAND_WRITTEN.test('void settled.then(() => { this.sending.delete(settled) })')).toBe(true)
    expect(HAND_WRITTEN.test('void run.finally(() => this.work.delete(run));')).toBe(true)
    expect(HAND_WRITTEN.test('trackInFlight(running, run)')).toBe(false)
    expect(HAND_WRITTEN.test('void work.finally(() => saving.delete(work)).catch(() => {})')).toBe(false)
  })

  it('no file of src/ keeps work in a set by hand', () => {
    const hits: string[] = []
    for (const file of sourceFiles(path.join(repoRoot, 'src'))) {
      const rel = path.relative(repoRoot, file)
      if (rel === path.join('src', 'utils', 'in-flight.ts')) continue
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (HAND_WRITTEN.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`)
      })
    }
    expect(hits, 'keep work in a set with trackInFlight (src/utils/in-flight.ts)').toEqual([])
  })
})
