/**
 * A read of the notes index never gives "nothing" as its answer while the index is being built.
 *
 * The index is built on its first use after a start that found it empty, and again when someone
 * asks for a rebuild (both clear it first). A read that came meanwhile answered from the empty
 * tables: 200 with no rows, and the "@" picker kept that answer for a minute. The build here is
 * held by the index's own file lock, so every read below arrives while the index holds nothing:
 *  - each reader waits for the build and gives the rows of the whole vault, or (the flat list) gives
 *    every note from the vault's files; the status route says it is rebuilding;
 *  - a read after a build that failed builds again, and fails when it cannot, never "nothing";
 *  - a build cut short runs again at the next start;
 *  - an index that cannot be opened is a failure too;
 *  - a semantic search, which has an index of its own, is held up by none of it.
 * The last tests read the source: a module that uses the index has to be named here, and in the
 * notes routes and the "@" source each function that reads it has to wait (notesIndexReady) before
 * it does, or be named here with why it need not.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import path from 'node:path'
import express from 'express'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { exportedFunctions, readsWithoutWait } from '../../helpers/index-read-scan.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-notes-index-not-ready'))
/** What the semantic leg finds; its index and its model are not under test. */
const lane = vi.hoisted(() => ({ hits: [] as unknown[] }))
vi.mock('../../../src/core/search/wiring.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/search/wiring.js')>()),
  isSearchV2Enabled: () => false,
  searchV2Lane: async () => lane.hits,
}))

import { NOTES_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { __resetMentionSourceCaches, resolveSourceRefs } from '../../../src/core/mention-sources/run.js'
import * as ni from '../../../src/core/notes-index.js'
import { rebuildIndex, resetNotesIndexer } from '../../../src/core/notes-indexer.js'
import { withFileLock } from '../../../src/utils/file-lock.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { mentionSourcesRouter } from '../../../src/web/routes/mention-sources.js'
import { notesExtrasV1Router } from '../../../src/web/routes/notes-extras-v1.js'
import { notesV2Router, settleIndexBootstrap } from '../../../src/web/routes/notes-v2.js'
import { searchMemoryV1Router } from '../../../src/web/routes/search-memory-v1.js'

let server: Server
let base: string

const getJson = async (url: string): Promise<any> => {
  const res = await fetch(base + url)
  return { status: res.status, body: await res.json() }
}

/** Every reader of the index: what it answers once the index holds the vault below. */
const READERS: Record<string, { read: () => Promise<any>; whole: (answer: any) => void }> = {}
const reader = (name: string, read: () => Promise<any>, whole: (answer: any) => void) => { READERS[name] = { read, whole } }
const route = (url: string, whole: (body: any) => void) => reader(`GET ${url}`, () => getJson(url), (answer) => {
  expect(answer.status).toBe(200)
  whole(answer.body)
})
const paths = (rows: Array<{ path: string }>) => rows.map((r) => r.path).sort()

for (const search of ['/api/notes-v2/search', '/api/v1/notes/search']) {
  route(`${search}?q=garden&mode=string`, (b) => expect(paths(b.results)).toContain('garden.md'))
}
route('/api/mention-sources/notes/search?q=garden&limit=6', (b) => expect(b.items.map((i: { ref: string }) => i.ref)).toContain('garden.md'))
route('/api/mention-sources/notes/search?q=&limit=6', (b) => expect(b.items.map((i: { ref: string }) => i.ref).sort()).toEqual(['garden.md', 'shed.md']))
for (const api of ['/api/notes-v2', '/api/v1/notes']) {
  route(`${api}/backlinks/garden.md`, (b) => expect(paths(b.backlinks)).toEqual(['shed.md']))
  route(`${api}/links/shed.md`, (b) => expect(b.links).toMatchObject([{ dstId: 'n_garden', status: 'resolved' }]))
  route(`${api}/tags`, (b) => expect(b.tags).toEqual([{ tag: 'plants', count: 1 }]))
  route(`${api}/tags/plants/notes`, (b) => expect(paths(b.notes)).toEqual(['garden.md']))
  route(`${api}/list`, (b) => expect(paths(b.notes)).toEqual(['garden.md', 'shed.md']))
}
route('/api/v1/notes/resolve?ref=n_garden', (b) => expect(b).toMatchObject({ path: 'garden.md', matchedBy: 'id' }))
route('/api/v1/notes/resolve?ref=Garden%20plan', (b) => expect(b).toMatchObject({ path: 'garden.md', matchedBy: 'name' }))
reader('the card of a picked note', () => resolveSourceRefs(['notes:garden.md'], 30_000), (cards) => expect(cards.get('notes:garden.md')).toContain('Garden plan'))

/** Answers that may come before the build ends: the list names every note from the vault's files. */
const FROM_FILES = new Set(['GET /api/notes-v2/list', 'GET /api/v1/notes/list'])

/** Runs `during` while the index's file lock is held, so a build that started has written nothing. */
async function whileBuildIsHeld(during: () => Promise<void>): Promise<void> {
  await withFileLock(ni.NOTES_INDEX_PATH, during)
}

/** The status route's answer after the index's queued reads: `rounds` of them, one after the other. */
async function statusRounds(rounds: number): Promise<any> {
  let last: any
  for (let i = 0; i < rounds; i++) last = await getJson('/api/notes-v2/index/status')
  return last
}

/** Starts every reader, and checks none answers before the build ends, then that each gave the whole vault. */
async function readAllDuringBuild(start: () => void): Promise<void> {
  const answered: string[] = []
  const reads = new Map<string, Promise<any>>()
  await whileBuildIsHeld(async () => {
    start()
    for (const [name, r] of Object.entries(READERS)) {
      const answer = r.read()
      reads.set(name, answer)
      void answer.then(() => answered.push(name), () => answered.push(name))
    }
    // The status route's count is read by the same worker, in order: once it has answered this many
    // times, a reader that does not wait has read the empty tables and answered too.
    const status = await statusRounds(10)
    expect(status.body).toMatchObject({ rebuilding: true, docCount: 0 })
    expect(answered.filter((name) => !FROM_FILES.has(name)), 'readers that answered from an index still being built').toEqual([])
  }).catch(async (err) => {
    // A read left running would start the next test's index.
    await Promise.allSettled(reads.values())
    throw err
  })
  for (const [name, answer] of reads) {
    const got = await answer
    try { READERS[name]!.whole(got) } catch (err) {
      throw new Error(`${name} did not give the whole vault: ${JSON.stringify(got)}`, { cause: err })
    }
  }
}

// The routes load these on their first use; loaded before a build is held, so that a slow load is
// not time the build waits for its lock (it gives up after 10 s).
beforeAll(async () => {
  await Promise.all([
    import('../../../src/core/companion-notes.js'), import('../../../src/core/search/wiring.js'),
    import('../../../src/core/search.js'), import('../../../src/core/attachment-text.js'),
  ])
})

beforeEach(async () => {
  await settleIndexBootstrap()
  resetNotesIndexer()
  __resetMentionSourceCaches()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(NOTES_DIR, { recursive: true })
  await fs.writeFile(path.join(NOTES_DIR, 'garden.md'), '---\nid: n_garden\ntitle: Garden plan\ntags: [plants]\n---\n# Garden plan\nRoses by the wall.\n')
  await fs.writeFile(path.join(NOTES_DIR, 'shed.md'), '---\nid: n_shed\ntitle: Shed\n---\n# Shed\nTools for the [[Garden plan]].\n')
  const app = express()
  app.use(express.json())
  app.use('/api/notes-v2', notesV2Router)
  app.use('/api/mention-sources', mentionSourcesRouter)
  app.use('/api/v1', notesExtrasV1Router)
  app.use('/api/v1', searchMemoryV1Router)
  app.use(errorHandler)
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  lane.hits = []
  await new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
  await settleIndexBootstrap()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('reads while the notes index is being built', () => {
  it('the first reads after a start with an empty index give every note', async () => {
    await readAllDuringBuild(() => {})
  })

  it('reads during a rebuild of a full index give every note', async () => {
    await getJson('/api/notes-v2/tags')
    await rebuildIndex()
    __resetMentionSourceCaches()
    ni.clearAll() // as the rebuild leaves it once it has started
    await readAllDuringBuild(() => { void rebuildIndex() })
  })

  it('a tag rename that arrives during the build rewrites the notes that carry the tag', async () => {
    let renamed: Promise<Response> | undefined
    await whileBuildIsHeld(async () => {
      renamed = fetch(`${base}/api/notes-v2/tags/rename`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: 'plants', to: 'flowers' }),
      })
      void renamed.catch(() => {})
      expect((await statusRounds(10)).body).toMatchObject({ rebuilding: true, docCount: 0 })
    })
    expect(await (await renamed!).json()).toEqual({ ok: true, updated: 1 })
    expect(await fs.readFile(path.join(NOTES_DIR, 'garden.md'), 'utf-8')).toContain('flowers')
  })

  it('a build that failed is said as a failure, and the next read builds again', async () => {
    const broken = vi.spyOn(ni.getNotesIndexDb()!, 'transaction').mockImplementation(() => { throw new Error('the disk is full (test)') })
    const failed = await getJson('/api/mention-sources/notes/search?q=garden&limit=6')
    expect(failed.body).toMatchObject({ items: [], error: 'failed' })
    expect((await getJson('/api/notes-v2/index/status')).body).toMatchObject({ rebuilding: false, error: 'the disk is full (test)' })
    broken.mockRestore()
    const again = await getJson('/api/mention-sources/notes/search?q=garden&limit=6')
    expect(again.body.error).toBeUndefined()
    expect(again.body.items.map((i: { ref: string }) => i.ref)).toContain('garden.md')
  })

  it('a build cut short leaves its mark, and runs again at the next start', async () => {
    // A real build that ends half way: it clears the index, writes the second note, and then no write
    // goes through (its transactions: the clear, both notes together, each note on its own, the links).
    const db = ni.getNotesIndexDb()!
    const transaction = db.transaction.bind(db)
    let n = 0
    const broken = vi.spyOn(db, 'transaction').mockImplementation(((fn: () => void) => {
      n += 1
      if (n === 1 || n === 4) return transaction(fn)
      throw new Error('the disk is full (test)')
    }) as never)
    expect((await getJson('/api/notes-v2/search?q=garden&mode=string')).status).toBe(500)
    expect(ni.getNoteIdByPath('shed.md')).toBe('n_shed')
    expect(ni.getNoteIdByPath('garden.md')).toBeUndefined()
    expect(ni.getIndexMeta(ni.REBUILD_UNFINISHED_META)).toBe('1')
    expect(paths((await getJson('/api/notes-v2/list')).body.notes), 'the list after a build that failed').toEqual(['garden.md', 'shed.md'])
    broken.mockRestore()

    await settleIndexBootstrap() // the server stops; the next request is the next start's first
    const found = await getJson('/api/notes-v2/search?q=garden&mode=string')
    expect(paths(found.body.results)).toContain('garden.md')
    expect(ni.getIndexMeta(ni.REBUILD_UNFINISHED_META)).toBe('0')
  })

  it('an index that cannot be opened is said as a failure, and is opened again later, not built again', async () => {
    await getJson('/api/notes-v2/tags')
    const built = ni.getIndexMeta('last_full_rebuild')
    expect(built).toBeTruthy()
    await settleIndexBootstrap()
    __resetMentionSourceCaches()
    await fs.rename(ni.NOTES_INDEX_PATH, `${ni.NOTES_INDEX_PATH}.aside`)
    await fs.mkdir(ni.NOTES_INDEX_PATH) // a folder in its place: SQLite cannot open it

    for (const url of ['/api/notes-v2/search?q=garden&mode=string', '/api/notes-v2/tags', '/api/v1/notes/tags/plants/notes', '/api/notes-v2/backlinks/garden.md']) {
      expect((await getJson(url)).status, url).toBe(500)
    }
    expect((await getJson('/api/mention-sources/notes/search?q=garden&limit=6')).body).toMatchObject({ items: [], error: 'failed' })
    expect(paths((await getJson('/api/notes-v2/list')).body.notes)).toEqual(['garden.md', 'shed.md'])
    await expect(rebuildIndex(), 'a rebuild with no index to write').rejects.toThrow('could not be opened')
    expect((await getJson('/api/notes-v2/index/status')).body).toMatchObject({ rebuilding: false, docCount: 0, error: 'The notes index could not be opened' })

    await fs.rmdir(ni.NOTES_INDEX_PATH)
    await fs.rename(`${ni.NOTES_INDEX_PATH}.aside`, ni.NOTES_INDEX_PATH)
    const now = Date.now.bind(Date)
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 60_000) // past the wait between two tries
    expect((await getJson('/api/notes-v2/tags')).body.tags).toEqual([{ tag: 'plants', count: 1 }])
    expect(ni.getIndexMeta('last_full_rebuild')).toBe(built)
    expect((await getJson('/api/notes-v2/index/status')).body.error).toBeUndefined()
  })

  it('a semantic search neither waits for the build nor fails with it; a hybrid one fails only with nothing to give', async () => {
    vi.stubEnv('WALNUT_DISABLE_SEARCH', '0')
    const hit = { kind: 'note', ref: path.join(NOTES_DIR, 'shed.md'), title: 'Shed', text: 'Tools', score: 0.9, components: { coverage: 0, cosine: 0.9 }, semantic: 'ok' }
    lane.hits = [hit]
    await whileBuildIsHeld(async () => {
      const during = await getJson('/api/notes-v2/search?q=spade&mode=semantic')
      expect(paths(during.body.results)).toEqual(['shed.md'])
      expect((await statusRounds(1)).body).toMatchObject({ rebuilding: true, docCount: 0 })
    })
    await getJson('/api/notes-v2/tags') // the build has ended

    const broken = vi.spyOn(ni.getNotesIndexDb()!, 'transaction').mockImplementation(() => { throw new Error('the disk is full (test)') })
    await expect(rebuildIndex()).rejects.toThrow('the disk is full')
    for (const mode of ['semantic', 'hybrid']) {
      const after = await getJson(`/api/notes-v2/search?q=spade&mode=${mode}`)
      expect(after.status, mode).toBe(200)
      expect(paths(after.body.results), mode).toEqual(['shed.md'])
      // The page shows this sentence over the results; a semantic search leaves nothing out.
      if (mode === 'hybrid') expect(after.body.partial).toEqual({ why: 'word_search_failed', message: expect.stringContaining('Word search is not available') })
      else expect(after.body.partial).toBeUndefined()
    }
    lane.hits = []
    expect((await getJson('/api/notes-v2/search?q=spade&mode=hybrid')).status).toBe(500)
    broken.mockRestore()
    lane.hits = [hit]
    const whole = await getJson('/api/notes-v2/search?q=garden&mode=hybrid')
    expect(paths(whole.body.results)).toEqual(['garden.md', 'shed.md'])
    expect(whole.body.partial, 'a hybrid search whose word search worked').toBeUndefined()
  })
})

describe('the readers of the index, in the source', () => {
  const SRC = path.resolve(import.meta.dirname, '../../../src')
  /**
   * Every module outside the index itself that takes something from notes-index.ts, and why it may.
   * Only the modules that say so are checked read by read: a new read in one of the others (the
   * offline merge, the id merge) passes these tests, so look at its reason again when you add one.
   */
  const KNOWN: Record<string, string> = {
    'core/notes-indexer.ts': 'builds the index',
    'core/notes-identity.ts': 'its merge is called by a route that waits (index/merge-ids)',
    'core/attachment-text.ts': 'the attachment rows only, which a build of the notes leaves alone',
    'core/note-moves.ts': 'writes a moved row',
    'core/artifacts/unify/refs.ts': 'writes moved rows',
    'core/notes/locked-note-residue.ts': 'wipes freed pages, reads no row',
    'core/offline-merge/apply-note-move.ts': 'KNOWN GAP: looks a note up by its id without waiting. During a build a note moved on the leader reads as gone, and its move is dropped with no letter',
    'core/offline-merge/notes.ts': 'KNOWN GAP: looks a note up by its id without waiting, and writes note files. During a build an edit of a note moved on the leader goes to its old path',
    'core/mention-sources/notes-source.ts': 'every read waits, checked below',
    'web/routes/notes-v2.ts': 'every read waits, checked below',
    'web/routes/notes-extras-v1.ts': 'every read waits, checked below',
  }
  /** What the checked modules take from notes-index.ts that answers with no note, link or tag. Any other function of it is a read. */
  const NOT_READS = new Set(['normalizeExcludeFolders', 'isPathExcluded', 'contentTokens', 'closeNotesIndexDb', 'dbSizeBytes', 'deleteAttachmentText'])
  /**
   * Functions of the checked modules that read the index for their caller without waiting: a call of
   * one is a read of the caller's. A helper named in NO_WAIT below belongs here too.
   */
  const HELPERS = new Set(['findNoteIdByRelPath', 'idFromAbsPath'])
  /** The reads that do not wait (`module function: read`), and why each may. */
  const NO_WAIT: Record<string, string> = {
    'web/routes/notes-v2.ts get /content/*path: getNoteIdByPath': 'the note is its file; its id is in the file first',
    'web/routes/notes-v2.ts deleteNotesFolder: attachmentPathsUnder': 'the attachment rows, which a build leaves alone',
    'web/routes/notes-v2.ts findNoteIdByRelPath: getNoteIdByPath': 'the id of a semantic hit, its path while the index does not know it',
    'web/routes/notes-v2.ts idFromAbsPath: findNoteIdByRelPath': 'the same',
    'web/routes/notes-v2.ts performNotesSearchInner: idFromAbsPath': 'the same: the semantic leg, which does not wait',
    'web/routes/notes-v2.ts performNotesSearchInner: getNotePathById': 'the path of a semantic hit whose id the index just gave',
    'web/routes/notes-v2.ts performNotesSearchInner: attachmentSearch': 'the attachment rows, which a build leaves alone',
    'web/routes/notes-v2.ts performNotesSearchInner: searchFolders': 'only after the word search, which waited',
    'web/routes/notes-v2.ts performNotesSearchInner: countNotesUnderFolders': 'the folders the word search or searchFolders found',
    'web/routes/notes-v2.ts listNotesFlat: listNotes': 'every note comes from the files while the index is unfinished',
    'web/routes/notes-v2.ts get /index/status: getIndexMeta': 'says that a build runs, or why the index failed',
    'web/routes/notes-v2.ts get /index/status: docCount': 'says that a build runs, or why the index failed',
  }
  const read = (file: string) => fs.readFile(path.join(SRC, file), 'utf-8')
  const readsOfIndex = async () => new Set(exportedFunctions(await read('core/notes-index.ts')).filter((name) => !NOT_READS.has(name)))

  it('no module reads the index without a place in the list above', async () => {
    const files = (await fs.readdir(SRC, { recursive: true })).map((f) => f.replace(/\\/g, '/')).filter((f) => /\.ts$/.test(f) && f !== 'core/notes-index.ts')
    const users: string[] = []
    for (const f of files) if (/(?:from|import\()\s*'[^']*\/notes-index\.js'/.test(await read(f))) users.push(f)
    expect(users.sort()).toEqual(Object.keys(KNOWN).sort())
  })

  it('every function of the checked modules that reads the index waits first, or is named above', async () => {
    const reads = await readsOfIndex()
    const found: string[] = []
    for (const [f, why] of Object.entries(KNOWN)) {
      if (why === 'every read waits, checked below') for (const r of readsWithoutWait(await read(f), reads, HELPERS)) found.push(`${f} ${r}`)
    }
    expect([...new Set(found)].sort()).toEqual(Object.keys(NO_WAIT).sort())
  })

  it('the check finds a new route that reads the index and does not wait', async () => {
    const reads = await readsOfIndex()
    const scan = (body: string) => readsWithoutWait(`import { tagCounts } from '../../core/notes-index.js'\nrouter.get('/new', async (req, res) => { ${body} })`, reads)
    expect(scan('res.json(tagCounts())')).toEqual(['get /new: tagCounts'])
    expect(scan('ensureIndexBootstrap(); res.json(tagCounts())')).toEqual(['get /new: tagCounts'])
    expect(scan('res.json(tagCounts()); await notesIndexReady()')).toEqual(['get /new: tagCounts'])
    expect(scan('if (req.query.wait) await notesIndexReady(); res.json(tagCounts())')).toEqual(['get /new: tagCounts'])
    expect(scan('const { notesForTag: t } = await import("../../core/notes-index.js"); res.json(t("a"))')).toEqual(['get /new: notesForTag'])
    expect(scan('const ni = await import("../../core/notes-index.js"); res.json(["a"].map(ni.notesForTag))')).toEqual(['get /new: notesForTag'])
    const viaHelper = `function idFromAbsPath(p: string) { return p }\nrouter.get('/new', async (req, res) => { res.json(idFromAbsPath('/a.md')) })`
    expect(readsWithoutWait(viaHelper, reads, HELPERS)).toEqual(['get /new: idFromAbsPath'])
    expect(scan('try { await notesIndexReady() } catch { /* gone on */ } res.json(tagCounts())')).toEqual(['get /new: tagCounts'])
    expect(scan('try { await notesIndexReady(); res.json(tagCounts()) } catch { /* said */ }')).toEqual([])
  })
})
