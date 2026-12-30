/**
 * One person who changes between the two Mac apps any number of times, under made-up histories: they type, send and
 * clear in either, and in another browser; starts of both apps end anywhere, pages die, disks are full, the power
 * fails. Whatever happened: no text is lost, in either app, and none that was sent is back
 * (electron-both-ways-world.ts). BOTH_SEED=<n>[,<n>] runs those histories and prints them, BOTH_HISTORIES=<n> runs more, from BOTH_FROM on.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BothWays, bothWaysHistory, off } from './electron-both-ways-world.js'
import { numbers, watchFiles } from './electron-move-faults.js'

let root = ''
let world: BothWays | null = null
beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-both-ways-')) })
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })
afterEach(() => { vi.restoreAllMocks(); world = null; off.records = false; off.longerRecord = false })

async function run(seeds: number[], enough = Infinity): Promise<{ failed: string[]; gaveUp: number }> {
  watchFiles(() => world)
  const out = { failed: [] as string[], gaveUp: 0 }
  for (const seed of seeds) {
    if (out.failed.length >= enough) break
    const random = numbers(seed)
    const w = world = new BothWays(path.join(root, String(seed)), (list) => list[Math.floor(random() * list.length)]!)
    try { await bothWaysHistory(w, random) } catch (err) { out.failed.push(`seed ${seed}: ${(err as Error).message}${out.failed.length === 0 ? `\n${w.trace.join('\n')}` : ''}`) }
    if (process.env.BOTH_SEED) console.log(w.trace.join('\n'))
    out.gaveUp += Number(w.gaveUp)
    fs.rmSync(path.join(root, String(seed)), { recursive: true, force: true })
  }
  return out
}

const upTo = (n: number, from = 1): number[] => Array.from({ length: n }, (_v, i) => from + i)

describe('back and forth between the two apps', () => {
  const only = (process.env.BOTH_SEED ?? '').split(',').filter(Boolean).map(Number)
  const many = Number(process.env.BOTH_HISTORIES ?? 150)

  it('no text is lost, and none that was sent is back', async () => {
    const { failed, gaveUp } = await run(only.length > 0 ? only : upTo(many, Number(process.env.BOTH_FROM ?? 1)))
    if (process.env.BOTH_HISTORIES) console.log(JSON.stringify({ many, failed: failed.length, gaveUp }))
    expect(failed.length, `${failed.length} of ${many}\n${failed.slice(0, 12).join('\n')}`).toBe(0)
    // Where a move gave up and said so, less is asked: that must stay rare.
    expect(gaveUp).toBeLessThan(many * 0.05 + 1)
  }, 1_800_000)

  it('without the record of the other app they find words that come back', async () => {
    if (only.length > 0) return
    off.records = true
    expect((await run(upTo(200), 1)).failed[0]).toMatch(/back in|still in/)
  }, 1_800_000)

  it('they also find what comes back when a store that looks as before is left out, though more was taken in since', async () => {
    if (only.length > 0) return
    off.longerRecord = true
    expect((await run(upTo(400), 1)).failed[0]).toMatch(/back in|still in/)
  }, 1_800_000)
})
