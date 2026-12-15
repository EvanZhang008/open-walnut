/**
 * The notes tree's build (core/notes-tree.ts) on a vault of a real size never takes a whole turn of
 * the event loop. Every directory's listing is sorted and turned into nodes on the loop, and the
 * listings of many directories arrive in one turn: a build of a 9,500-note vault held the loop 217
 * to 290 ms in one turn (2026-12-15: the re-warm after a folder delete, nearly all of it
 * String.localeCompare), and every click and key press waited behind it.
 *
 * Measured on the loop thread's CPU between two of its turns, which load elsewhere on the machine
 * does not move. Fake data only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('notes-tree-loop-hold'))

import { NOTES_DIR, WALNUT_HOME } from '../../src/constants.js'
import { getNotesTree, resetNotesTreeCache, TREE_TURN_MS, type TreeNode } from '../../src/core/notes-tree.js'
import { longestLoopHold } from '../helpers/loop-sqlite-verdict.js'
import { rng } from '../helpers/real-size-home.js'
import { DIR_ORDER, type DirOrderKit } from '../setup/dir-order-mock.js'

/** One folder a person never tidied, and the many small ones around it. */
const BIG_FOLDER_NOTES = 2_000
const FOLDERS = 100
const NOTES_A_FOLDER = 80
/** The most loop CPU one turn of a build may take: its share of a turn, and the piece that ran over it. */
const TREE_HOLD_MS = 25

const count = (nodes: TreeNode[]): number => nodes.reduce((n, node) => n + (node.type === 'folder' ? count(node.children ?? []) : 1), 0)

beforeAll(() => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  const r = rng(7)
  const word = () => Math.floor(r() * 1e9).toString(36)
  fs.mkdirSync(path.join(NOTES_DIR, 'Inbox'), { recursive: true })
  for (let i = 0; i < BIG_FOLDER_NOTES; i++) fs.writeFileSync(path.join(NOTES_DIR, 'Inbox', `Note ${Math.floor(r() * 100_000)} ${word()} ${i}.md`), '# x')
  for (let f = 0; f < FOLDERS; f++) {
    const dir = path.join(NOTES_DIR, 'Areas', `${word()} ${f}`)
    fs.mkdirSync(dir, { recursive: true })
    for (let i = 0; i < NOTES_A_FOLDER; i++) fs.writeFileSync(path.join(dir, `Day ${Math.floor(r() * 400)} ${word()} ${i}.md`), '# x')
  }
}, 120_000)

/**
 * Listings as the app gets them, in the host's own order: a test run sorts every listing it reads
 * (tests/setup/dir-order.ts), 10 to 20 ms of this vault's build in the turn a long one arrives,
 * and none of it the app's. Nothing here depends on a listing's order: the test counts notes.
 */
const fixedOrderReaddir = fsp.readdir
beforeAll(() => {
  const kit = (globalThis as Record<symbol, DirOrderKit | undefined>)[DIR_ORDER]
  if (kit) fsp.readdir = kit.native.promisesReaddir as typeof fsp.readdir
})

afterAll(() => {
  fsp.readdir = fixedOrderReaddir
  resetNotesTreeCache()
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('the notes tree on the loop, on a vault of a real size', () => {
  it('a build takes no turn of the loop longer than its share', async () => {
    expect(TREE_TURN_MS).toBeLessThan(TREE_HOLD_MS)
    for (const round of ['the first build', 'a rebuild']) {
      resetNotesTreeCache()
      const built = await longestLoopHold(() => getNotesTree())
      expect(count(built.result.tree)).toBe(BIG_FOLDER_NOTES + FOLDERS * NOTES_A_FOLDER)
      console.log(`[notes tree] ${round}: ${built.result.buildMs} ms, longest loop hold ${built.holdMs} ms wall, ${built.cpuHoldMs} ms of loop CPU (${JSON.stringify(built.longest)})`)
      expect(built.cpuHoldMs, `the loop thread's CPU between two of its turns during ${round}`).toBeLessThan(TREE_HOLD_MS)
    }
  }, 120_000)
})
