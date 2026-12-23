/**
 * The move of the old Mac app's drafts under made-up histories: someone types, sends and clears in
 * either app and goes back and forth between them, while starts of the new one end anywhere and the
 * power fails. Whatever happened: a text never sent or cleared is in its box or in a file the person
 * was told of, and one that was is not back (electron-move-world.ts; the real app is in
 * tests/e2e/browser/electron-move.spec.ts). MOVE_SEED=<n> runs one history and prints it,
 * MOVE_HISTORIES=<n> runs more of them.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BOXES, World, type Fault } from './electron-move-world.js'

let root = ''
let world: World | null = null
beforeAll(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-histories-')) })
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })
afterEach(() => { vi.restoreAllMocks(); world = null })

/** The files of the move are written through these: a crash can come before, after, or in the middle of one. */
function watchFiles(): void {
  const { writeFileSync, renameSync } = fs
  vi.spyOn(Date, 'now').mockImplementation(() => world?.now ?? 0)
  vi.spyOn(fs, 'fsyncSync').mockImplementation(() => {})
  vi.spyOn(fs, 'writeFileSync').mockImplementation(((file: fs.PathOrFileDescriptor, data: string, o?: fs.WriteFileOptions) => {
    if (!world?.fileStep()) return writeFileSync(file, data, o)
    writeFileSync(file, data.slice(0, Math.floor(data.length * 0.6)), o)
    throw new Error('no process')
  }) as typeof fs.writeFileSync)
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => { if (world?.fileStep()) throw new Error('no process'); renameSync(from, to) })
}

/** The same numbers for the same seed. */
function numbers(seed: number): () => number {
  let a = seed * 0x9e3779b1 >>> 0
  return () => {
    a = a + 0x6d2b79f5 >>> 0
    let t = Math.imul(a ^ a >>> 15, 1 | a)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

async function history(seed: number): Promise<World> {
  const random = numbers(seed)
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!
  const chance = (p: number): boolean => random() < p
  const w = world = new World(path.join(root, String(seed)), pick)
  // A few boxes, used again and again, are where things meet.
  const boxes = [pick(BOXES), pick(BOXES), pick(BOXES)]
  let n = 0
  const acts = async (isNew: boolean): Promise<void> => {
    for (let i = Math.floor(random() * 4); i > 0; i--) {
      const box = pick(boxes)
      const p = random()
      if (p < 0.3) await w.send(isNew, box.key)
      else if (p < 0.4 && box.kind === 'list') w.dropOne(isNew, box.key)
      else {
        // What has a time can hold the same words twice; without one, they cannot be told apart (README).
        const again = w.typed.filter((t) => t.box === box.key).map((t) => t.text)
        const same = box.kind !== 'list' && box.stamped && again.length > 0 && chance(0.4)
        await w.type(isNew, box.key, same ? pick(again) : `<words ${++n}>`, !isNew && i === 1 && box.kind === 'file' && chance(0.5))
      }
    }
  }
  for (let i = 2 + Math.floor(random() * 7); i > 0; i--) {
    if (chance(0.5)) {
      w.trace.push('  the old app opens')
      await w.openOld()
      await acts(false)
      w.closeOld()
    }
    if (chance(0.05)) w.now += 40 * 86_400_000
    const fault = chance(0.45) ? pick<Fault>(['crash', 'crash', 'page', 'page', 'quit', 'full']) : undefined
    const open = await w.start({ fault, at: fault && 1 + Math.floor(random() * 45), exporter: chance(0.12) ? pick(['old app open', 'old app open', 'failed'] as const) : undefined, unseen: chance(0.1) })
    if (open) await acts(true)
    if (chance(0.25)) w.powerCut(Math.floor(random() * 14))
  }
  // All goes well from here on.
  for (let i = 0; i < 4; i++) await w.start()
  if (!w.gaveUp) await w.nothingIsLost()
  const [store, exports, notices] = [w.everything(), w.exports, w.notices]
  await w.start()
  expect([w.everything(), w.exports, w.notices], 'a start with nothing to do does nothing').toEqual([store, exports, notices])
  return w
}

describe('made-up histories', () => {
  const only = Number(process.env.MOVE_SEED ?? 0)
  const many = Number(process.env.MOVE_HISTORIES ?? 600)
  it('lose no text, and bring none back', async () => {
    watchFiles()
    const failed: string[] = []
    let gaveUp = 0
    for (let seed = only || 1; seed <= (only || many); seed++) {
      try { gaveUp += Number((await history(seed)).gaveUp) } catch (err) { failed.push(`seed ${seed}: ${(err as Error).message}${failed.length === 0 ? `\n${world!.trace.join('\n')}` : ''}`) }
      if (only) console.log(world!.trace.join('\n'))
      fs.rmSync(path.join(root, String(seed)), { recursive: true, force: true })
    }
    expect(failed.length, `${failed.length} of ${many}\n${failed.slice(0, 12).join('\n')}`).toBe(0)
    // Where the move gave up and said so, nothing is asserted: that must stay rare.
    expect(gaveUp).toBeLessThan(many * 0.15 + 1)
  }, 120_000)
})
