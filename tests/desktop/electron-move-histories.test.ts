/**
 * The move of the old Mac app's drafts under made-up histories: someone types, sends and clears in
 * either app and in another browser, goes back and forth between them, with a server that carries
 * drafts from one to the other or is away, while starts of the new app end anywhere and the power
 * fails. Whatever happened: a text never sent or cleared is in its box or in a file the person was told
 * of, and one that was sent here is not back (electron-move-world.ts; the real app is in
 * tests/e2e/browser/electron-move.spec.ts). MOVE_SEED=<n> runs one history and prints it,
 * MOVE_HISTORIES=<n> runs more of them, from MOVE_FROM on.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BOXES, World, type Fault, type Start, type Who } from './electron-move-world.js'

/** The two parts the histories must be able to miss: a test that finds nothing without them proves nothing. */
const off = vi.hoisted(() => ({ knownFiles: false, askServer: false }))
vi.mock('../../desktop/electron/src/move/entries.js', async (real) => {
  const m = await real<typeof import('../../desktop/electron/src/move/entries.js')>()
  return { ...m, knownFiles: (...a: Parameters<typeof m.knownFiles>) => (off.knownFiles ? { versions: [], asides: [] } : m.knownFiles(...a)) }
})
vi.mock('../../desktop/electron/src/move/server-check.js', async (real) => {
  const m = await real<typeof import('../../desktop/electron/src/move/server-check.js')>()
  return { ...m, askServer: async (...a: Parameters<typeof m.askServer>) => (off.askServer ? a[1] : m.askServer(...a)) }
})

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

async function history(seed: number, only?: string[]): Promise<World> {
  const random = numbers(seed)
  const pick = <T>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!
  const chance = (p: number): boolean => random() < p
  const w = world = new World(path.join(root, String(seed)), pick)
  // A few boxes, used again and again, are where things meet.
  const boxes = [pick(BOXES), pick(BOXES), pick(BOXES)]
  if (chance(0.3)) boxes.splice(0, 2, BOXES[0]!, BOXES.find((b) => b.key === `walnut.attachments:${BOXES[0]!.key}`)!)
  if (only) boxes.splice(0, 3, ...BOXES.filter((b) => only.includes(b.key)))
  let n = 0
  const acts = async (who: Who): Promise<void> => {
    // What the server carries is all that another browser shares with this Mac.
    const mine = who === 'other' ? boxes.filter((b) => b.key.startsWith('draft:') && b.kind === 'text') : boxes
    for (let i = mine.length && Math.floor(random() * 4); i > 0; i--) {
      const box = pick(mine)
      const p = random()
      if (p < 0.3) await w.send(who, box.key)
      else if (p < 0.4 && box.kind === 'list') await w.dropOne(who, box.key)
      else {
        // What has a time can hold the same words twice; without one, they cannot be told apart (README).
        const again = w.typed.filter((t) => t.box === box.key).map((t) => t.text)
        const same = box.kind !== 'list' && box.stamped && again.length > 0 && chance(0.4)
        // Some words never go to the server: they hold a credential.
        await w.type(who, box.key, same ? pick(again) : `<words ${++n}>${chance(0.2) ? ' ?token=made-up-1' : ''}`, who === 'old' && i === 1 && box.kind === 'file' && chance(0.5))
      }
    }
  }
  for (let i = 2 + Math.floor(random() * 7); i > 0; i--) {
    for (const who of ['old', 'other', 'old'] as const) {
      if (!chance(0.33)) continue
      w.online = chance(0.75)
      w.trace.push(`  ${who === 'old' ? 'the old app' : 'another browser'} opens${w.online ? '' : ', the server is away'}`)
      if (who === 'old') await w.openOld()
      else await w.openOther()
      await acts(who)
      if (who === 'old') w.closeOld()
    }
    if (chance(0.05)) w.now += 40 * 86_400_000
    const fault = chance(0.45) ? pick<Fault>(['crash', 'crash', 'page', 'page', 'quit', 'full']) : undefined
    const server = chance(0.25) ? pick<Start['server']>(['away', 'no answer', 'no drafts']) : undefined
    const open = await w.start({ fault, at: fault && 1 + Math.floor(random() * 55), exporter: chance(0.12) ? pick(['old app open', 'old app open', 'failed'] as const) : undefined, unseen: chance(0.1), server })
    if (open) await acts('new')
    if (chance(0.25)) await w.powerCut(Math.floor(random() * 14))
  }
  // All goes well from here on.
  for (let i = 0; i < 4; i++) await w.start()
  await w.nothingIsLost()
  const [store, exports, notices] = [w.everything(), w.exports, w.notices]
  await w.start()
  expect([w.everything(), w.exports, w.notices], 'a start with nothing to do does nothing').toEqual([store, exports, notices])
  return w
}

/** Runs the histories from `from` on; with `enough`, until that many of them failed; with `boxes`, in these alone. */
async function run(from: number, to: number, enough = Infinity, boxes?: string[]): Promise<{ failed: string[]; gaveUp: number; wiped: number }> {
  watchFiles()
  const out = { failed: [] as string[], gaveUp: 0, wiped: 0 }
  for (let seed = from; seed <= to && out.failed.length < enough; seed++) {
    try { await history(seed, boxes) } catch (err) { out.failed.push(`seed ${seed}: ${(err as Error).message}${out.failed.length === 0 ? `\n${world!.trace.join('\n')}` : ''}`) }
    if (process.env.MOVE_SEED) console.log(world!.trace.join('\n'))
    out.gaveUp += Number(world!.gaveUp)
    out.wiped += world!.wiped
    fs.rmSync(path.join(root, String(seed)), { recursive: true, force: true })
  }
  return out
}

describe('made-up histories', () => {
  const only = Number(process.env.MOVE_SEED ?? 0)
  const from = only || Number(process.env.MOVE_FROM ?? 1)
  const many = Number(process.env.MOVE_HISTORIES ?? 400)
  afterEach(() => { off.knownFiles = off.askServer = false })

  it('lose no text, and bring none back', async () => {
    const { failed, gaveUp, wiped } = await run(from, only || from + many - 1)
    if (process.env.MOVE_HISTORIES) console.log(JSON.stringify({ many, failed: failed.length, gaveUp, wiped }))
    expect(failed.length, `${failed.length} of ${many}\n${failed.slice(0, 12).join('\n')}`).toBe(0)
    // Where the move gave up and said so, less is asked: that must stay rare.
    expect(gaveUp).toBeLessThan(many * 0.15 + 1)
    // The server did take the place of words just moved, and each time a file had them.
    if (!only) expect(wiped).toBeGreaterThan(many / 100)
  }, 1_800_000)

  it.each([
    ['askServer', /wiped by the server/], ['knownFiles', /back in walnut\.attachments:/],
  ] as const)('find the fault that is there without %s', async (part, fault) => {
    if (only) return
    off[part] = true
    expect((await run(1, 500, 1, ['draft:a', 'walnut.attachments:draft:a'])).failed[0]).toMatch(fault)
  }, 1_800_000)
})
