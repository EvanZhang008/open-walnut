/**
 * A read of the notes index never gives "nothing" as its answer while the index is being built.
 *
 * The index is built on its first use after a start that found it empty, and again when someone
 * asks for a rebuild (both clear it first). A read that came meanwhile answered from the empty
 * tables: 200 with no rows, and the "@" picker kept that answer for a minute. The build here is
 * held by the index's own file lock, so every read below arrives while the index holds nothing:
 *  - a page's read is told at once that the notes are being indexed (503 `notes_index_building`, the
 *    "@" source's `indexing`), and holds no request open; the next one after the build has every note;
 *  - an op's read, which says how long it waits (x-walnut-answer-by), is held for the build almost that
 *    long, then told the same; a write over every note waits for its end;
 *  - the flat list gives every note from the vault's files; the status route says it is rebuilding,
 *    whatever else the start does meanwhile;
 *  - a build that failed is said as that, and a read some seconds later builds again;
 *  - a build the stop cuts short is an error to whoever waits, never the notes written so far, and runs
 *    again at the next start;
 *  - an index that cannot be opened (a folder, a damaged file, no right to it) is a failure too, and
 *    is built again once the bad file is gone;
 *  - a semantic search, which has an index of its own, is held up by none of it.
 * The last tests read the source: a module that uses the index has to be named here, and in the
 * notes routes and the "@" source each function that reads it has to ask first (notesIndexReady), or
 * be named here with why it need not.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import path from 'node:path'
import express from 'express'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { exportedFunctions, readsWithoutAsking } from '../../helpers/index-read-scan.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-notes-index-not-ready'))
/** What the semantic leg finds; its index and its model are not under test. */
const lane = vi.hoisted(() => ({ hits: [] as unknown[], asked: 0 }))
vi.mock('../../../src/core/search/wiring.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/search/wiring.js')>()),
  isSearchV2Enabled: () => false,
  searchV2Lane: async () => { lane.asked += 1; return lane.hits },
}))

import { NOTES_DIR, WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { __resetMentionSourceCaches, resolveSourceRefs } from '../../../src/core/mention-sources/run.js'
import * as ni from '../../../src/core/notes-index.js'
import { rebuildIndex, resetNotesIndexer, stopNotesIndexer } from '../../../src/core/notes-indexer.js'
import { startNotesWatcher } from '../../../src/core/notes-watcher.js'
import { ANSWER_BY_HEADER } from '../../../src/lib/answer-by.js'
import { withFileLock } from '../../../src/utils/file-lock.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { mentionSourcesRouter } from '../../../src/web/routes/mention-sources.js'
import { notesExtrasV1Router } from '../../../src/web/routes/notes-extras-v1.js'
import { notesV2Router, settleIndexBootstrap } from '../../../src/web/routes/notes-v2.js'
import { searchMemoryV1Router } from '../../../src/web/routes/search-memory-v1.js'

let server: Server
let base: string

const getJson = async (url: string, headers: Record<string, string> = {}): Promise<any> => {
  const res = await fetch(base + url, { headers })
  return { status: res.status, body: await res.json() }
}
/** The header of an op's call: when it stops waiting for its answer. */
const answerIn = (ms: number) => ({ [ANSWER_BY_HEADER]: String(Date.now() + ms) })
/** The error code of an answer, in the shape of either API. */
const codeOf = (answer: any): string | undefined => answer.body.code ?? answer.body.error?.code

/**
 * Every reader of the index: what a page gets while a build runs, what it answers once the index holds
 * the vault below, and whether an op may call it (and is then held for the build).
 */
interface Reader { read: (headers?: Record<string, string>) => Promise<any>; building: (answer: any) => void; whole: (answer: any) => void; ops: boolean }
const READERS: Record<string, Reader> = {}
const route = (url: string, whole: (body: any) => void) => {
  READERS[`GET ${url}`] = {
    read: (headers) => getJson(url, headers),
    building: (answer) => { expect([answer.status, codeOf(answer)]).toEqual([503, 'notes_index_building']) },
    whole: (answer) => { expect(answer.status).toBe(200); whole(answer.body) },
    ops: true,
  }
}
/** The "@" picker's search: always a 200, with why it has no rows. */
const picker = (url: string, whole: (body: any) => void) => {
  route(url, whole)
  Object.assign(READERS[`GET ${url}`]!, { ops: false, building: (answer: any) => expect(answer.body).toMatchObject({ items: [], error: 'indexing' }) })
}
const paths = (rows: Array<{ path: string }>) => rows.map((r) => r.path).sort()

for (const search of ['/api/notes-v2/search', '/api/v1/notes/search']) {
  route(`${search}?q=garden&mode=string`, (b) => expect(paths(b.results)).toContain('garden.md'))
}
picker('/api/mention-sources/notes/search?q=garden&limit=6', (b) => expect(b.items.map((i: { ref: string }) => i.ref)).toContain('garden.md'))
picker('/api/mention-sources/notes/search?q=&limit=6', (b) => expect(b.items.map((i: { ref: string }) => i.ref).sort()).toEqual(['garden.md', 'shed.md']))
for (const api of ['/api/notes-v2', '/api/v1/notes']) {
  route(`${api}/backlinks/garden.md`, (b) => expect(paths(b.backlinks)).toEqual(['shed.md']))
  route(`${api}/links/shed.md`, (b) => expect(b.links).toMatchObject([{ dstId: 'n_garden', status: 'resolved' }]))
  route(`${api}/tags`, (b) => expect(b.tags).toEqual([{ tag: 'plants', count: 1 }]))
  route(`${api}/tags/plants/notes`, (b) => expect(paths(b.notes)).toEqual(['garden.md']))
  route(`${api}/list`, (b) => expect(paths(b.notes)).toEqual(['garden.md', 'shed.md']))
}
route('/api/v1/notes/resolve?ref=n_garden', (b) => expect(b).toMatchObject({ path: 'garden.md', matchedBy: 'id' }))
route('/api/v1/notes/resolve?ref=Garden%20plan', (b) => expect(b).toMatchObject({ path: 'garden.md', matchedBy: 'name' }))
READERS['the card of a picked note'] = {
  read: () => resolveSourceRefs(['notes:garden.md'], 30_000),
  building: (cards) => expect(cards.size).toBe(0), // the message then names the note by its label and path
  whole: (cards) => expect(cards.get('notes:garden.md')).toContain('Garden plan'),
  ops: false,
}

/** Answers that come while a build runs: the list names every note from the vault's files. */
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

function check(name: string, form: 'building' | 'whole', got: any): void {
  try { READERS[name]![form](got) } catch (err) {
    throw new Error(`${name} did not answer as ${form === 'whole' ? 'the whole vault' : 'a build that runs'}: ${JSON.stringify(got instanceof Map ? [...got] : got)}`, { cause: err })
  }
}

/** What open pages are told of the index from now on (until the bus loses its 'web-ui' reader). */
function tellings(): string[] {
  const told: string[] = []
  bus.subscribe('web-ui', (event) => { if (event.name === EventNames.NOTES_INDEX_READY) told.push(event.name) })
  return told
}

/** Asks with every reader while a build is held, as a page and as an op, then again once it has ended. */
async function readAllDuringBuild(start: () => void): Promise<void> {
  const answered: string[] = []
  const held = new Map<string, Promise<any>>()
  await whileBuildIsHeld(async () => {
    start()
    for (const [name, r] of Object.entries(READERS)) check(name, FROM_FILES.has(name) ? 'whole' : 'building', await r.read())
    for (const [name, r] of Object.entries(READERS)) {
      if (!r.ops || FROM_FILES.has(name)) continue
      const answer = r.read(answerIn(60_000))
      held.set(name, answer)
      void answer.then(() => answered.push(name), () => answered.push(name))
    }
    // The status route's count is read by the same worker, in order: once it has answered this many
    // times, an op's read that was not held has answered too.
    expect((await statusRounds(10)).body).toMatchObject({ rebuilding: true, docCount: 0 })
    expect(answered, 'op reads that were not held for the build').toEqual([])
    const short = await getJson('/api/v1/notes/search?q=garden&mode=string', answerIn(2_300))
    expect([short.status, codeOf(short)], 'an op read whose time is up').toEqual([503, 'notes_index_building'])
  }).catch(async (err) => {
    // A read left running would start the next test's index.
    await Promise.allSettled(held.values())
    throw err
  })
  for (const [name, answer] of held) check(name, 'whole', await answer)
  // The page asks again, and no answer it had meanwhile was kept.
  for (const [name, r] of Object.entries(READERS)) check(name, 'whole', await r.read())
}

/** The first answer once the build that runs has ended, asked as the page asks: again while it is told of one. */
async function askUntilBuilt(url: string): Promise<any> {
  return vi.waitFor(async () => {
    const answer = await getJson(url)
    if (codeOf(answer) === 'notes_index_building' || answer.body.error === 'indexing') throw new Error('still building')
    return answer
  }, { timeout: 20_000, interval: 20 })
}

/** The clock past the wait between two tries of a failed open or build. */
function laterThanTheRetryPause(): void {
  const now = Date.now.bind(Date)
  vi.spyOn(Date, 'now').mockImplementation(() => now() + 60_000)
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
  it('the first reads after a start with an empty index are told of the build, then give every note', async () => {
    await readAllDuringBuild(() => {})
  })

  it('reads during a rebuild of a full index are told of it, then give every note', async () => {
    await askUntilBuilt('/api/notes-v2/tags')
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

  it('the status says that a build runs, and that one failed, whatever the notes watcher does at its start', async () => {
    let watcher: { stop: () => void } | undefined
    await whileBuildIsHeld(async () => {
      await getJson('/api/notes-v2/tags')
      watcher = startNotesWatcher({ semantic: false }) // the start runs it some time after the first notes request
      expect((await getJson('/api/notes-v2/index/status')).body).toMatchObject({ rebuilding: true })
    })
    await askUntilBuilt('/api/notes-v2/tags')
    watcher!.stop()
    resetNotesIndexer() // the stop of the watcher stopped the indexer with it
    expect((await getJson('/api/notes-v2/index/status')).body).toMatchObject({ rebuilding: false, docCount: 2 })

    const broken = vi.spyOn(ni.getNotesIndexDb()!, 'transaction').mockImplementation(() => { throw new Error('the disk is full (test)') })
    await expect(rebuildIndex()).rejects.toThrow('the disk is full')
    broken.mockRestore()
    watcher = startNotesWatcher({ semantic: false })
    expect((await getJson('/api/notes-v2/index/status')).body).toMatchObject({ rebuilding: false, error: 'the disk is full (test)' })
    watcher.stop()
  })

  it('a build that failed is said as a failure, and a read some seconds later builds again', async () => {
    const broken = vi.spyOn(ni.getNotesIndexDb()!, 'transaction').mockImplementation(() => { throw new Error('the disk is full (test)') })
    const failed = await askUntilBuilt('/api/notes-v2/tags')
    expect([failed.status, codeOf(failed)]).toEqual([503, 'notes_index_failed'])
    expect((await getJson('/api/mention-sources/notes/search?q=garden&limit=6')).body).toMatchObject({ items: [], error: 'failed' })
    expect((await getJson('/api/notes-v2/index/status')).body).toMatchObject({ rebuilding: false, error: 'the disk is full (test)' })
    broken.mockRestore()
    // Not at once: each try clears the index and reads the whole vault.
    expect(codeOf(await getJson('/api/notes-v2/tags'))).toBe('notes_index_failed')
    laterThanTheRetryPause()
    expect(codeOf(await getJson('/api/notes-v2/tags'))).toBe('notes_index_building')
    const again = await askUntilBuilt('/api/mention-sources/notes/search?q=garden&limit=6')
    expect(again.body.error).toBeUndefined()
    expect(again.body.items.map((i: { ref: string }) => i.ref)).toContain('garden.md')
  })

  it('a build the stop cuts short is an error to whoever waits for it, never the notes written so far', async () => {
    for (let i = 0; i < 40; i++) await fs.writeFile(path.join(NOTES_DIR, `bed-${i}.md`), `---\nid: n_bed${i}\ntags: [plants]\n---\n# Bed ${i}\nA garden bed.\n`)
    const db = ni.getNotesIndexDb()!
    const transaction = db.transaction.bind(db)
    let n = 0
    vi.spyOn(db, 'transaction').mockImplementation(((fn: () => void) => {
      const run = transaction(fn)
      n += 1
      return n === 2 ? () => { run(); stopNotesIndexer() } : run // the server stops after the first batch of notes
    }) as never)
    const url = '/api/v1/notes/search?q=garden&mode=string'
    const [op, rename, merge] = await Promise.all([
      getJson(url, answerIn(60_000)),
      ...['tags/rename', 'index/merge-ids'].map(async (write) => {
        const res = await fetch(`${base}/api/notes-v2/${write}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from: 'plants', to: 'flowers' }) })
        return { status: res.status, body: await res.json() }
      }),
    ])
    expect(ni.hasNotes(), 'the build wrote some of the notes').toBe(true)
    for (const answer of [op, rename, merge, await getJson(url)]) expect([answer.status, codeOf(answer)]).toEqual([503, 'server_restarting'])
    expect(await fs.readFile(path.join(NOTES_DIR, 'garden.md'), 'utf-8')).toContain('plants')
    // Armed again with no new start (the notes watcher's own restart): built again, never read as it is.
    vi.restoreAllMocks()
    resetNotesIndexer()
    expect((await askUntilBuilt(url)).body.results.length).toBeGreaterThan(0)
    expect(ni.getIndexMeta(ni.REBUILD_UNFINISHED_META)).toBe('0')
  })

  it('the list says that it has no titles while a build runs, and open pages are told when the index is whole', async () => {
    const told = tellings()
    try {
      await askUntilBuilt('/api/notes-v2/tags')
      told.length = 0
      let build!: Promise<void>
      await whileBuildIsHeld(async () => {
        build = rebuildIndex()
        const during = (await getJson('/api/notes-v2/list')).body
        expect(during).toMatchObject({ unfinished: 'indexing', notes: [{ title: 'garden', path: 'garden.md' }, { title: 'shed', path: 'shed.md' }] })
        expect(told).toEqual([])
      })
      await build
      expect(told).toHaveLength(1)
      const after = (await getJson('/api/notes-v2/list')).body
      expect(after).not.toHaveProperty('unfinished')
      expect(after.notes.map((n: { title: string }) => n.title).sort()).toEqual(['Garden plan', 'Shed'])
    } finally { bus.unsubscribe('web-ui') }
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
    expect(codeOf(await askUntilBuilt('/api/notes-v2/search?q=garden&mode=string'))).toBe('notes_index_failed')
    expect(ni.getNoteIdByPath('shed.md')).toBe('n_shed')
    expect(ni.getNoteIdByPath('garden.md')).toBeUndefined()
    expect(ni.getIndexMeta(ni.REBUILD_UNFINISHED_META)).toBe('1')
    const list = (await getJson('/api/notes-v2/list')).body
    expect(paths(list.notes), 'the list after a build that failed').toEqual(['garden.md', 'shed.md'])
    expect(list.unfinished).toBe('index_failed')
    broken.mockRestore()

    await settleIndexBootstrap() // the server stops; the next request is the next start's first
    const found = await askUntilBuilt('/api/notes-v2/search?q=garden&mode=string')
    expect(paths(found.body.results)).toContain('garden.md')
    expect(ni.getIndexMeta(ni.REBUILD_UNFINISHED_META)).toBe('0')
  })

  /** What stands where the index was: each cannot be used, and `gone` takes it away. */
  const BAD_INDEX: Record<string, () => Promise<unknown>> = {
    'a folder in its place': () => fs.mkdir(ni.NOTES_INDEX_PATH),
    'a damaged file': () => fs.writeFile(ni.NOTES_INDEX_PATH, 'this is no database '.repeat(500)),
    'a file it may not write': async () => { await fs.writeFile(ni.NOTES_INDEX_PATH, ''); await fs.chmod(ni.NOTES_INDEX_PATH, 0o444) },
  }
  for (const [what, put] of Object.entries(BAD_INDEX)) {
    it.skipIf(process.getuid?.() === 0 && what.includes('may not'))(`an index that cannot be used (${what}) is said as a failure, and is built once that is gone`, async () => {
      await askUntilBuilt('/api/notes-v2/tags')
      await settleIndexBootstrap()
      __resetMentionSourceCaches()
      for (const suffix of ['', '-wal', '-shm']) await fs.rm(ni.NOTES_INDEX_PATH + suffix, { force: true })
      await put()

      for (const [name, r] of Object.entries(READERS)) {
        if (!r.ops) continue
        if (FROM_FILES.has(name)) { check(name, 'whole', await r.read()); continue }
        const answer = await askUntilBuilt(name.slice('GET '.length))
        expect([answer.status, codeOf(answer)], name).toEqual([503, 'notes_index_failed'])
      }
      expect((await getJson('/api/mention-sources/notes/search?q=garden&limit=6')).body).toMatchObject({ items: [], error: 'failed' })
      expect((await getJson('/api/notes-v2/index/status')).body).toMatchObject({ rebuilding: false, docCount: 0, error: expect.any(String) })

      await fs.rm(ni.NOTES_INDEX_PATH, { recursive: true })
      laterThanTheRetryPause()
      expect((await askUntilBuilt('/api/notes-v2/tags')).body.tags).toEqual([{ tag: 'plants', count: 1 }])
      expect((await getJson('/api/notes-v2/index/status')).body.error).toBeUndefined()
    })
  }

  it('a whole index that could not be opened for a time is used as it is, not built again', async () => {
    await askUntilBuilt('/api/notes-v2/tags')
    const built = ni.getIndexMeta('last_full_rebuild')
    expect(built).toBeTruthy()
    await settleIndexBootstrap()
    await fs.rename(ni.NOTES_INDEX_PATH, `${ni.NOTES_INDEX_PATH}.aside`)
    await fs.mkdir(ni.NOTES_INDEX_PATH)
    expect(codeOf(await getJson('/api/notes-v2/tags'))).toBe('notes_index_failed')
    await expect(rebuildIndex(), 'a rebuild with no index to write').rejects.toThrow('could not be opened')
    await fs.rmdir(ni.NOTES_INDEX_PATH)
    await fs.rename(`${ni.NOTES_INDEX_PATH}.aside`, ni.NOTES_INDEX_PATH)
    expect((await getJson('/api/notes-v2/list')).body.unfinished).toBe('index_failed')
    laterThanTheRetryPause()
    const told = tellings()
    // The page's own list is enough to try it again, and the pages are told that it opened.
    expect((await getJson('/api/notes-v2/list')).body.unfinished, 'as after every start').toBe('scanning')
    bus.unsubscribe('web-ui')
    expect(told).toHaveLength(1)
    expect((await getJson('/api/notes-v2/tags')).body.tags).toEqual([{ tag: 'plants', count: 1 }])
    expect(ni.getIndexMeta('last_full_rebuild')).toBe(built)
  })

  it('a semantic search is not held up by a build; a hybrid one says that it runs, and after a failed one gives what it has', async () => {
    vi.stubEnv('WALNUT_DISABLE_SEARCH', '0')
    const hit = { kind: 'note', ref: path.join(NOTES_DIR, 'shed.md'), title: 'Shed', text: 'Tools', score: 0.9, components: { coverage: 0, cosine: 0.9 }, semantic: 'ok' }
    lane.hits = [hit]
    await whileBuildIsHeld(async () => {
      const during = await getJson('/api/notes-v2/search?q=spade&mode=semantic')
      expect(paths(during.body.results)).toEqual(['shed.md'])
      // Part of the answer now would hide that the rest is coming.
      const asked = lane.asked
      expect(codeOf(await getJson('/api/notes-v2/search?q=spade&mode=hybrid'))).toBe('notes_index_building')
      expect(lane.asked, 'the slow semantic leg was run for an answer that is only "building"').toBe(asked)
      expect((await statusRounds(1)).body).toMatchObject({ rebuilding: true, docCount: 0 })
    })
    await askUntilBuilt('/api/notes-v2/tags')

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
    expect(codeOf(await getJson('/api/notes-v2/search?q=spade&mode=hybrid'))).toBe('notes_index_failed')
    broken.mockRestore()
    laterThanTheRetryPause()
    lane.hits = [hit]
    const whole = await askUntilBuilt('/api/notes-v2/search?q=garden&mode=hybrid')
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
    'core/notes-identity.ts': 'its merge is called by a route that waits for the build (index/merge-ids)',
    'core/attachment-text.ts': 'the attachment rows only, which a build of the notes leaves alone',
    'core/note-moves.ts': 'writes a moved row',
    'core/artifacts/unify/refs.ts': 'writes moved rows',
    'core/notes/locked-note-residue.ts': 'writes the file anew after a lock; its one read is a look for a locked note, asked again at the next start',
    'core/offline-merge/apply-note-move.ts': 'KNOWN GAP: looks a note up by its id without asking. During a build a note moved on the leader reads as gone, and its move is dropped with no letter',
    'core/offline-merge/notes.ts': 'KNOWN GAP: looks a note up by its id without asking, and writes note files. During a build an edit of a note moved on the leader goes to its old path',
    'core/mention-sources/notes-source.ts': 'every read asks first, checked below',
    'web/routes/notes-v2.ts': 'every read asks first, checked below',
    'web/routes/notes-extras-v1.ts': 'every read asks first, checked below',
  }
  /** What the checked modules take from notes-index.ts that answers with no note, link or tag. Any other function of it is a read. */
  const NOT_READS = new Set([
    'notesIndexWritable', 'withNotesIndexWrite', 'rewriteNotesIndex', 'normalizeExcludeFolders', 'isPathExcluded', 'contentTokens', 'closeNotesIndexDb', 'dbSizeBytes', 'deleteAttachmentText'])
  /**
   * Functions of the checked modules that read the index for their caller without asking: a call of
   * one is a read of the caller's. A helper named in NO_WAIT below belongs here too.
   */
  const HELPERS = new Set(['findNoteIdByRelPath', 'idFromAbsPath'])
  /** The reads that do not ask (`module function: read`), and why each may. */
  const NO_WAIT: Record<string, string> = {
    'web/routes/notes-v2.ts get /content/*path: getNoteIdByPath': 'the note is its file; its id is in the file first',
    'web/routes/notes-v2.ts deleteNotesFolder: attachmentPathsUnder': 'the attachment rows, which a build leaves alone',
    'web/routes/notes-v2.ts findNoteIdByRelPath: getNoteIdByPath': 'the id of a semantic hit, its path while the index does not know it',
    'web/routes/notes-v2.ts idFromAbsPath: findNoteIdByRelPath': 'the same',
    'web/routes/notes-v2.ts performNotesSearchInner: idFromAbsPath': 'the same: the semantic leg, which does not ask',
    'web/routes/notes-v2.ts performNotesSearchInner: getNotePathById': 'the path of a semantic hit whose id the index just gave',
    'web/routes/notes-v2.ts performNotesSearchInner: attachmentSearch': 'the attachment rows, which a build leaves alone',
    'web/routes/notes-v2.ts performNotesSearchInner: searchFolders': 'only after the word search, which asked',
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

  it('every function of the checked modules that reads the index asks first whether it is whole, or is named above', async () => {
    const reads = await readsOfIndex()
    const found: string[] = []
    for (const [f, why] of Object.entries(KNOWN)) {
      if (why === 'every read asks first, checked below') for (const r of readsWithoutAsking(await read(f), reads, HELPERS)) found.push(`${f} ${r}`)
    }
    expect([...new Set(found)].sort()).toEqual(Object.keys(NO_WAIT).sort())
  })

  it('the check finds a new route that reads the index and does not ask', async () => {
    const reads = await readsOfIndex()
    const scan = (body: string) => readsWithoutAsking(`import { tagCounts } from '../../core/notes-index.js'\nrouter.get('/new', async (req, res) => { ${body} })`, reads)
    expect(scan('res.json(tagCounts())')).toEqual(['get /new: tagCounts'])
    expect(scan('ensureIndexBootstrap(); res.json(tagCounts())')).toEqual(['get /new: tagCounts'])
    expect(scan('res.json(tagCounts()); await notesIndexReady()')).toEqual(['get /new: tagCounts'])
    expect(scan('if (req.query.wait) await notesIndexReady(); res.json(tagCounts())')).toEqual(['get /new: tagCounts'])
    expect(scan('const { notesForTag: t } = await import("../../core/notes-index.js"); res.json(t("a"))')).toEqual(['get /new: notesForTag'])
    expect(scan('const ni = await import("../../core/notes-index.js"); res.json(["a"].map(ni.notesForTag))')).toEqual(['get /new: notesForTag'])
    const viaHelper = `function idFromAbsPath(p: string) { return p }\nrouter.get('/new', async (req, res) => { res.json(idFromAbsPath('/a.md')) })`
    expect(readsWithoutAsking(viaHelper, reads, HELPERS)).toEqual(['get /new: idFromAbsPath'])
    expect(scan('try { await notesIndexReady() } catch { /* gone on */ } res.json(tagCounts())')).toEqual(['get /new: tagCounts'])
    expect(scan('try { await notesIndexReady(); res.json(tagCounts()) } catch { /* said */ }')).toEqual([])
  })
})
