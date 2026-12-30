/**
 * What a lock leaves of a note's old text in the search databases
 * (src/core/notes/locked-note-residue.ts): no byte of it, in the notes index, the search index or their
 * write-ahead logs, as an agent reading the files would find it.
 *
 * Real: both indexes, the lock's own path (wipeLockedNoteResidue) and the files. Made-up text only.
 * Many notes hold the word and are saved again and again, so page splits leave old text in pages
 * still in use: zeroing the free pages in place (the way before 2026-12-30) fails here on every seed of SEEDS.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { numbers } from '../../helpers/churned-db.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-locked-residue'))
vi.mock('../../../src/core/server-role.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/server-role.js')>()),
  isFollower: () => false,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { LOCKED_NOTE_STUB } from '../../../src/core/notes/locked-note.js'
import { resumePendingWipe, settleLockedNoteResidue, wipeLockedNoteResidue, wipePendingPath } from '../../../src/core/notes/locked-note-residue.js'
import { closeNotesIndexDb, getIndexMeta, getNotesIndexDb, NOTES_INDEX_PATH, upsertNote } from '../../../src/core/notes-index.js'
import { reconcileNoteNow } from '../../../src/core/notes-indexer.js'
import { getSearchV2Index, resetSearchV2IndexForTests, searchV2IndexPath, upsertSearchV2File } from '../../../src/core/search/wiring.js'
import Database from '../../../src/lib/sqlite.js'
import { keyBackupPath } from '../../../src/core/vault/locked-notes-key-backup.js'
import { vacuumRunning } from '../../../src/lib/sqlite-vacuum.js'
import { eventually } from '../../helpers/wall-clock-cures.js'

const SECRET = 'wombatlighthousesecret'
// On each of these the way before 2026-12-30 left the word in both files.
const SEEDS = [1, 11, 12]
const NOTES = 60
const ROWS = 400

const files = () => [NOTES_INDEX_PATH, searchV2IndexPath()].flatMap((f) => [f, `${f}-wal`])
const holding = () => files().filter((f) => fs.existsSync(f) && fs.readFileSync(f).includes(SECRET)).map((f) => path.basename(f))
const abs = (rel: string) => path.join(WALNUT_HOME, 'notes', rel)

async function write(rel: string, text: string): Promise<void> {
  await fsp.writeFile(abs(rel), text)
  await reconcileNoteNow(rel)
  await upsertSearchV2File('note', abs(rel))
}

/** Half the notes private, every note written several times at another size. */
async function vault(seed: number): Promise<{ secret: string[]; plain: string[] }> {
  const rnd = numbers(seed)
  const secret: string[] = []
  const plain: string[] = []
  for (let i = 0; i < NOTES; i++) (i % 2 ? secret : plain).push(`n${i}.md`)
  const text = (word: string, i: number) => {
    let body = `# ${word} ${i}\n`
    const size = [80, 400, 1200, 5000][rnd(4)]!
    while (body.length < size) body += ` ${word} w${rnd(30_000).toString(36)}`
    return body
  }
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < NOTES; i++) if (round === 0 || rnd(2)) await write(`n${i}.md`, text(i % 2 ? SECRET : 'harmless', i))
  }
  return { secret, plain }
}

/** The rows of a vault worked in for a long time, written straight into both indexes: notes of every size, saved again and again. */
function churnedIndexes(seed: number): { secret: string[]; plain: string[] } {
  const rnd = numbers(seed)
  const search = getSearchV2Index()
  const out = { secret: [] as string[], plain: [] as string[] }
  const save = (i: number) => {
    const word = i % 3 === 0 ? SECRET : 'harmless'
    const rel = `n${i}.md`
    let body = ''
    const size = [60, 300, 900, 3000, 9000][rnd(5)]!
    while (body.length < size) body += ` ${word} w${rnd(30_000).toString(36)}`
    const title = `${word} ${rnd(1e9)}`
    upsertNote({ id: `id${i}`, path: rel, title, content_hash: `h${rnd(1e9)}`, body, frontmatter: null, created: null, modified: new Date(1e12 + rnd(1e9)).toISOString(), size: body.length, headings: '' }, [], [])
    search.upsert({ kind: 'note', ref: abs(rel), title, summary: '', note: body, meta: '', updatedAt: 1e12 + rnd(1e9) })
  }
  for (let i = 0; i < ROWS; i++) {
    (i % 3 === 0 ? out.secret : out.plain).push(`n${i}.md`)
    save(i)
    if (rnd(2)) save(rnd(i + 1))
  }
  return out
}

async function reset(): Promise<void> {
  await settleLockedNoteResidue()
  closeNotesIndexDb()
  resetSearchV2IndexForTests()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(path.join(WALNUT_HOME, 'notes'), { recursive: true })
}
beforeEach(reset)
afterEach(async () => { await reset(); vi.restoreAllMocks() })

describe('a lock', () => {
  it('leaves no byte of the old text in either index or its log, and every other note found', async () => {
    for (const seed of SEEDS) {
      await reset()
      const { secret, plain } = churnedIndexes(seed)
      expect(holding().length, `seed ${seed}: the files hold the word before`).toBeGreaterThan(0)
      for (const rel of secret) {
        await fsp.writeFile(abs(rel), LOCKED_NOTE_STUB)
        void wipeLockedNoteResidue(rel, abs(rel))
      }
      await settleLockedNoteResidue()
      expect(holding(), `seed ${seed}`).toEqual([])
      expect(fs.existsSync(wipePendingPath())).toBe(false)
      const notes = getNotesIndexDb()!
      expect(notes.prepare(`SELECT path FROM notes WHERE rowid IN (SELECT rowid FROM notes_fts WHERE notes_fts MATCH 'harmless') ORDER BY path`).all().map((r) => (r as { path: string }).path)).toEqual([...plain].sort())
      notes.exec(`INSERT INTO notes_fts(notes_fts) VALUES('integrity-check')`)
      expect((getSearchV2Index().db.prepare(`SELECT count(*) AS n FROM doc_fts WHERE doc_fts MATCH 'harmless'`).get() as { n: number }).n).toBe(plain.length)
    }
  }, 120_000)

  it('a note saved while the files are written anew is in both indexes afterwards', async () => {
    await vault(4)
    await fsp.writeFile(abs('n1.md'), LOCKED_NOTE_STUB)
    const wiped = wipeLockedNoteResidue('n1.md', abs('n1.md'))
    for (const file of [NOTES_INDEX_PATH, searchV2IndexPath()]) {
      await eventually(`the rewrite of ${path.basename(file)}`, () => vacuumRunning(file) !== null, undefined, 1)
      const word = `meanwhile${file === NOTES_INDEX_PATH ? 'one' : 'two'}`
      await write(`${word}.md`, `# Saved\n${word}`)
      expect(getNotesIndexDb()!.prepare('SELECT count(*) AS n FROM notes_fts WHERE notes_fts MATCH ?').get(word)).toEqual({ n: 1 })
      expect(getSearchV2Index().db.prepare('SELECT count(*) AS n FROM doc_fts WHERE doc_fts MATCH ?').get(word)).toEqual({ n: 1 })
    }
    await wiped
    expect(Number(getNotesIndexDb()!.pragma('busy_timeout', { simple: true }))).toBe(5000)
  }, 60_000)
})

describe('a second lock', () => {
  for (const file of [NOTES_INDEX_PATH, searchV2IndexPath()]) {
    it(`while the first one's ${path.basename(file)} is written anew gets a rewrite of its own`, async () => {
      const { secret } = await vault(9)
      const last = secret.pop()!
      for (const rel of secret) {
        await fsp.writeFile(abs(rel), LOCKED_NOTE_STUB)
        void wipeLockedNoteResidue(rel, abs(rel))
      }
      await eventually('the rewrite', () => vacuumRunning(file) !== null, undefined, 1)
      await fsp.writeFile(abs(last), LOCKED_NOTE_STUB)
      void wipeLockedNoteResidue(last, abs(last))
      await settleLockedNoteResidue()
      expect(holding()).toEqual([])
      expect(fs.existsSync(wipePendingPath())).toBe(false)
    }, 60_000)
  }

  it('at any moment of the first one\'s last steps is wiped too', async () => {
    for (let gap = 0; gap < 12; gap++) {
      await write('first.md', `# ${SECRET}\n${SECRET} one`)
      await write('second.md', `# ${SECRET}\n${SECRET} two`)
      await fsp.writeFile(abs('second.md'), LOCKED_NOTE_STUB)
      await fsp.writeFile(abs('first.md'), LOCKED_NOTE_STUB)
      const removed = fs.rmSync
      const end = vi.spyOn(fs, 'rmSync').mockImplementation((...args) => {
        removed(...args)
        if (args[0] !== wipePendingPath()) return
        end.mockRestore()
        // The first round has just removed its mark: a few microtasks later it ends.
        let wait = Promise.resolve()
        for (let i = 0; i < gap; i++) wait = wait.then(() => {})
        void wait.then(() => wipeLockedNoteResidue('second.md', abs('second.md')))
      })
      await wipeLockedNoteResidue('first.md', abs('first.md'))
      await eventually(`the second wipe, ${gap} microtasks on`, () => end.mock.calls.length > 0 || !vi.isMockFunction(fs.rmSync))
      await settleLockedNoteResidue()
      expect(holding(), `${gap} microtasks`).toEqual([])
      expect(fs.existsSync(wipePendingPath()), `${gap} microtasks`).toBe(false)
    }
  }, 60_000)
})

describe('a wipe that could not finish', () => {
  it('keeps the note whose row could not take the stub, writes nothing anew before it does, and ends at the next try', async () => {
    const { secret } = await vault(7)
    getSearchV2Index()
    const other = new Database(searchV2IndexPath())
    other.exec('BEGIN IMMEDIATE')
    for (const rel of secret) {
      await fsp.writeFile(abs(rel), LOCKED_NOTE_STUB)
      void wipeLockedNoteResidue(rel, abs(rel))
    }
    await settleLockedNoteResidue()
    other.exec('ROLLBACK')
    other.close()
    // The mark names them, for a process that starts after this one stopped.
    for (const rel of secret) expect(fs.readFileSync(wipePendingPath(), 'utf8')).toContain(rel)
    expect(getIndexMeta('locked_note_wipe')).toBeNull()
    resumePendingWipe(0)
    await eventually('the wipe to end', () => !fs.existsSync(wipePendingPath()))
    expect(holding()).toEqual([])
  }, 60_000)

  it('waits for a server that uses the search index, when this one does not', async () => {
    const { secret } = await vault(8)
    resetSearchV2IndexForTests()
    vi.stubEnv('WALNUT_DISABLE_SEARCH', '1')
    for (const rel of secret) {
      await fsp.writeFile(abs(rel), LOCKED_NOTE_STUB)
      void wipeLockedNoteResidue(rel, abs(rel))
    }
    await settleLockedNoteResidue()
    expect(holding().filter((f) => f.startsWith('notes-index'))).toEqual([])
    expect(fs.existsSync(wipePendingPath())).toBe(true)
    vi.unstubAllEnvs()
    for (const rel of secret) await upsertSearchV2File('note', abs(rel))
    resumePendingWipe(0)
    await eventually('the wipe to end', () => !fs.existsSync(wipePendingPath()))
    expect(holding()).toEqual([])
  }, 60_000)
})

describe('the first start after an update', () => {
  it('writes anew once what an older build wiped in place, where a note was ever locked', async () => {
    const { secret } = await vault(5)
    // As an older build left it: the stubs in both indexes, the old text still in the files, no mark.
    for (const rel of secret) await write(rel, LOCKED_NOTE_STUB)
    expect(holding().length).toBeGreaterThan(0)
    await fsp.writeFile(keyBackupPath(), '{}')
    resumePendingWipe(0)
    await eventually('the record of the wipe', () => getSearchV2Index().readHostMeta('locked_note_wipe') === 'vacuum')
    await settleLockedNoteResidue()
    expect(getIndexMeta('locked_note_wipe')).toBe('vacuum')
    expect(holding()).toEqual([])
    expect(fs.existsSync(wipePendingPath())).toBe(false)
  }, 60_000)

  it('writes nothing anew where no note was ever locked', async () => {
    await vault(6)
    const before = holding()
    expect(before.length).toBeGreaterThan(0)
    const look = vi.spyOn(fs, 'existsSync')
    resumePendingWipe(0)
    await eventually('the look for the key backup', () => look.mock.calls.some(([f]) => f === keyBackupPath()))
    await settleLockedNoteResidue()
    expect(getIndexMeta('locked_note_wipe')).toBeNull()
    expect(holding()).toEqual(before)
  }, 60_000)
})
