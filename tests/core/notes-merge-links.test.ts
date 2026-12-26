/**
 * A changed note file is taken by the index before the pass over every link or after it, never in the
 * middle (notes-indexer.ts withIndexQueueHeld).
 *
 * Two files that carry one id share one row of the index, which goes to the path taken last: the id
 * merge leaves such pairs, for it writes the winner's id into the other file, and a git pull can too.
 * The pass resolves path links by the rows' paths, in steps. A file of a pair taken between two steps
 * moved the row, and the links to the other path that were still to come found no note (2026-12-26, a
 * walk of the real page: a merge left links to the notes it kept unresolved). A save is written at
 * once all the same: only its way into the index waits.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import fs from 'node:fs/promises'
import path from 'node:path'
import request from 'supertest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-notes-merge-links'))
/** `run`: once, before the index's lock is taken for the first time that `when` holds. */
const atLock = vi.hoisted(() => ({ when: () => true, run: null as (() => Promise<void>) | null }))
vi.mock('../../src/utils/file-lock.js', async (orig) => {
  const real = await orig<typeof import('../../src/utils/file-lock.js')>()
  return {
    ...real,
    withFileLock: (async (...args: Parameters<typeof real.withFileLock>) => {
      const run = path.basename(String(args[0])) === 'notes-index.sqlite' && atLock.run && atLock.when() ? atLock.run : null
      if (run) { atLock.run = null; await run() }
      return real.withFileLock(...args)
    }) as typeof real.withFileLock,
  }
})

import { NOTES_DIR, WALNUT_HOME } from '../../src/constants.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import * as ni from '../../src/core/notes-index.js'
import { mergeDivergentIds } from '../../src/core/notes-identity.js'
import { rebuildIndex, resetNotesIndexer, scanForDrift, scheduleNotesIndexUpdate, settleAllLinks } from '../../src/core/notes-indexer.js'
import { notesV2Router, settleIndexBootstrap } from '../../src/web/routes/notes-v2.js'

const app = express().use(express.json()).use('/api/notes-v2', notesV2Router)
const put = async (rel: string, text: string) => {
  await fs.mkdir(path.dirname(path.join(NOTES_DIR, rel)), { recursive: true })
  await fs.writeFile(path.join(NOTES_DIR, rel), text)
}
const DIARY = '---\nid: n_diary\n---\n# Diary\n'
/** The page's own save of a note, which has to be answered and on disk while the queue is held. */
async function saveDiary(word: string): Promise<void> {
  const saved = await request(app).put('/api/notes-v2/content/diary.md').send({ content: `${DIARY}${word}.\n` })
  expect(saved.status).toBe(200)
  expect(await fs.readFile(path.join(NOTES_DIR, 'diary.md'), 'utf-8')).toContain(word)
}
const diaryRow = () => (ni.getNotesIndexDb()!.prepare("SELECT body FROM notes WHERE id='n_diary'").get() as { body: string }).body
const rowsUnder = (dir: string) => ni.getNotesIndexDb()!.prepare('SELECT path FROM notes WHERE path LIKE ?').all(`${dir}/%`).length
const links = () => ni.getNotesIndexDb()!.prepare('SELECT dst_name, status, dst_id FROM links ORDER BY dst_name').all()
/** Until the index took what was queued, or its debounce has passed several times over. */
async function untilTaken(taken: () => boolean): Promise<void> {
  const until = Date.now() + 1_500
  while (Date.now() < until && !taken()) await new Promise((resolve) => setTimeout(resolve, 20))
}

async function empty(): Promise<void> {
  await settleIndexBootstrap()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(NOTES_DIR, { recursive: true })
  resetNotesIndexer()
  Object.assign(atLock, { when: () => true, run: null })
}
beforeEach(async () => {
  vi.stubEnv('WALNUT_DISABLE_SEARCH', '1') // the search index is not under test
  await empty()
})
afterEach(async () => {
  await settleIndexBootstrap()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.unstubAllEnvs()
})

describe('a file that changes while every link is resolved', () => {
  it('does not cost a merge the links to the notes it kept; a save meanwhile is on disk at once', async () => {
    const PAIRS = 3
    for (let i = 0; i < PAIRS; i++) {
      for (const [dir, created] of [['first', '2026-01-01'], ['second', '2026-02-01']]) {
        await put(`${dir}/bed-${i}.md`, `---\nid: n_${dir}${i}\ncreated: ${created}\n---\n# Bed ${i}\nBed number ${i}.\n`)
      }
    }
    await put('map.md', `---\nid: n_map\n---\n# Map\n${Array.from({ length: PAIRS }, (_, i) => `[[first/bed-${i}]]`).join(' ')}\n`)
    await put('diary.md', `${DIARY}Monday.\n`)
    await rebuildIndex()
    const whole = Array.from({ length: PAIRS }, (_, i) => ({ dst_name: `first/bed-${i}`, status: 'resolved', dst_id: `n_first${i}` }))
    expect(links()).toEqual(whole)

    // What an open page is told once the merge is done: the links it read meanwhile are of its middle.
    const told: unknown[] = []
    bus.subscribe('web-ui', (event) => { if (event.name === EventNames.NOTES_INDEX_READY) told.push(links()) })
    let ran = false
    atLock.run = async () => { // the merge asks for the index's lock first for its pass over the links
      ran = true
      // What the watcher says of the files the merge wrote; the first of them only a drift scan finds.
      for (let i = 1; i < PAIRS; i++) scheduleNotesIndexUpdate(`second/bed-${i}.md`)
      await scanForDrift()
      await saveDiary('Tuesday')
      await untilTaken(() => rowsUnder('second') === PAIRS)
    }
    try {
      expect(await mergeDivergentIds()).toMatchObject({ groups: PAIRS })
    } finally { bus.unsubscribe('web-ui') }
    expect(ran).toBe(true)
    expect(told, 'told once, with every link').toEqual([whole])
    expect(links()).toEqual(whole)
    expect(diaryRow(), 'the save is found once the merge is done').toContain('Monday')

    // All of them are taken after the merge, and the links stay.
    await vi.waitFor(() => { expect(diaryRow()).toContain('Tuesday'); expect(rowsUnder('second')).toBe(PAIRS) }, { timeout: 10_000 })
    expect(links()).toEqual(whole)
  })

  it('leaves a rebuild the links it has when the file changes after it', async () => {
    const vault = async () => {
      await empty()
      for (const dir of ['first', 'second']) await put(`${dir}/plan.md`, '---\nid: n_plan\n---\n# Plan\nRoses.\n')
      await put('map.md', '---\nid: n_map\n---\n# Map\n[[first/plan]] [[second/plan]]\n')
      await put('diary.md', `${DIARY}Monday.\n`)
    }
    const change = async () => {
      await fs.appendFile(path.join(NOTES_DIR, 'first/plan.md'), 'And thyme.\n')
      scheduleNotesIndexUpdate('first/plan.md')
    }
    const taken = () => rowsUnder('first') === 1

    await vault()
    await rebuildIndex()
    const afterBuild = links()
    await change()
    await vi.waitFor(() => { expect(taken()).toBe(true) }, { timeout: 10_000 })
    const afterChange = links()
    expect(afterBuild).toContainEqual({ dst_name: 'second/plan', status: 'resolved', dst_id: 'n_plan' })

    await vault()
    let ran = false
    atLock.when = () => ni.hasNotes() // every note is written: what asks next is the pass over the links
    atLock.run = async () => {
      ran = true
      await change()
      await untilTaken(taken)
    }
    await rebuildIndex()
    expect(ran).toBe(true)
    expect(links()).toEqual(afterBuild)
    await vi.waitFor(() => { expect(taken()).toBe(true) }, { timeout: 10_000 })
    expect(links()).toEqual(afterChange)
  })

  it('and is being taken as the pass begins is let through first', async () => {
    await put('diary.md', `${DIARY}Monday. [[Nowhere]]\n`)
    await rebuildIndex()
    let passed: Promise<void> | undefined
    let done = false
    let ranInside: boolean | undefined
    atLock.run = async () => { // the changed file is read, and asks for the lock to be written
      passed = settleAllLinks().then(() => { done = true })
      await untilTaken(() => done)
      ranInside = done
    }
    await put('diary.md', `${DIARY}Tuesday. [[Nowhere]]\n`)
    scheduleNotesIndexUpdate('diary.md')
    await vi.waitFor(() => { expect(diaryRow()).toContain('Tuesday') }, { timeout: 10_000 })
    await passed
    expect(ranInside, 'the pass ran while the file was being taken').toBe(false)
    expect(done).toBe(true)
  })
})
