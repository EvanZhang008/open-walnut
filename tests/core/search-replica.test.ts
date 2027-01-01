/**
 * The companion's copy of the primary's search index: the primary's rounds
 * (core/replication/search-replica.ts) against the REAL companion side
 * (search-replica-store.ts → the hybrid-search copy writer → its own
 * cache/search-replica.sqlite), joined by an in-process transport that carries
 * only what JSON carries. The primary's index is a real index on a temp file
 * with the text fixture embedder, so its docs have real vectors to copy.
 *
 * Pinned: every doc with its vectors arrives (file kinds at the companion's
 * own paths, anything outside the data home left out); once both sides match,
 * a round is one status step and a change is one small delta; memory decides
 * Auto, On is the user's call, Off closes the copy; a restart keeps it; the
 * search path uses it only while it is ready; a manifest that would empty it
 * is refused; an older companion rests the lane.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-search-replica', { CLOUD_MODE: true }))
// The index handles' kept readers, as they are, but for a switch that makes them refuse every read
// as one does in the backoff after a failure (sqlite-read-worker.ts KEPT_READER_COOLDOWN_MS).
const keptReads = vi.hoisted(() => ({ refuse: false }))
vi.mock('../../src/lib/sqlite-read-worker.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/sqlite-read-worker.js')>()
  return {
    ...real,
    keptReader: (...args: Parameters<typeof real.keptReader>) => {
      const reader = real.keptReader(...args)
      return Object.assign(Object.create(reader) as typeof reader, {
        read: (...a: Parameters<typeof reader.read>) => (keptReads.refuse ? Promise.reject(new Error('the database read worker failed a moment ago')) : reader.read(...a)),
      })
    },
  }
})
/** What happens between a clean copy's writing and its use (search-replica-store.ts wipeDroppedText). */
const afterCopy = vi.hoisted(() => ({ run: null as null | (() => Promise<unknown>) }))
vi.mock('../../src/lib/sqlite-clean-copy.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/sqlite-clean-copy.js')>()
  return { ...real, writeCleanCopy: async (...args: Parameters<typeof real.writeCleanCopy>) => { await real.writeCleanCopy(...args); await afterCopy.run?.() } }
})
// The search memo's reset, counted: a put that stored docs must clear it however it ends.
vi.mock('../../src/core/search.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/search.js')>()
  return { ...real, clearSearchResultCache: vi.fn(real.clearSearchResultCache) }
})

import { CONFIG_FILE, WALNUT_HOME, TASKS_DIR } from '../../src/constants.js'
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js'
import * as wiring from '../../src/core/search/wiring.js'
import * as store from '../../src/core/replication/search-replica-store.js'
import {
  syncSearchReplica, noteSearchDocChange, followerSearchStatuses, _resetSearchReplicaForTesting, type SearchReplicaDeps,
  HOST_REST_MS, searchReplicaRestFor,
} from '../../src/core/replication/search-replica.js'
import type { ReplicaTarget } from '../../src/core/replication/replica-targets.js'
import { companionSearchDecision, wireDocOf, AUTO_MIN_TOTAL_MB } from '../../src/core/replication/search-replica-wire.js'
import { DigestMap } from '../../src/core/replication/search-digest.js'
import { searchKeyKept, searchNoteKeyPrefix, type SearchKeep } from '../../src/core/replication/search-replica-keep.js'
import { replicaKey, refOfReplicaKey } from '../../src/core/search/replica-refs.js'
import { companionSearchReady } from '../../src/core/search/companion-ready.js'
import { drainBackfill, paragraphs, vecRows } from '../lib/text-embed-index.js'
import { clearSearchResultCache } from '../../src/core/search.js'
import type { CompanionSearchMode } from '../../src/core/replication/search-replica-wire.js'
import { hostPrivacyOf } from '../../src/core/replication/host-private.js'

const MAC_HOME = '/Users/someone/.open-walnut'
const TEXT_WORKER = new URL('../lib/fixtures/text-embed-worker.cjs', import.meta.url).pathname

let dir = ''
let src: SearchIndex
let mode: CompanionSearchMode = 'auto'
let totalMb = 8_000
let macAway = false
let companionModel: string | null = 'fake/model'
let calls: Array<{ op: string; n: number; partial?: boolean }> = []
let olderCompanion = false

let companionAvailable = true
const companion: ReplicaTarget = {
  id: 'companion',
  kind: 'companion',
  label: 'Cloud companion',
  available: async () => companionAvailable,
  post: async (payload) => {
    // The wire: the companion sees what JSON carries, never the primary's objects.
    const body = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
    const n = Array.isArray(body.docs) ? body.docs.length : Array.isArray(body.entries) ? body.entries.length : 0
    calls.push({ op: String(body.op), n, ...(body.partial ? { partial: true } : {}) })
    if (olderCompanion) return { ok: false, outcome: 'failed', status: 400, error: body.op === 'status' ? 'unknown_op' : 'unknown_kind' }
    const r = body.op === 'status' ? await store.searchReplicaStatus(body)
      : body.op === 'sync' ? await store.searchReplicaSync(body)
        : await store.searchReplicaPut(body)
    return r.ok ? { ok: true, reply: r } : { ok: false, outcome: 'failed', status: r.status, error: r.error }
  },
}
let targets: ReplicaTarget[] = [companion]

const deps: SearchReplicaDeps = {
  index: () => src,
  model: () => 'fake/model',
  home: MAC_HOME,
  mode: async () => mode,
  targets: () => targets,
  pause: async () => {},
}

/** One round; the companion's result (the only follower unless a test adds one). */
const round = async () => {
  const all = await syncSearchReplica(deps)
  const { target: _t, ...r } = all.find((x) => x.target === 'companion')!
  return r
}
const companionStatus = () => followerSearchStatuses().find((s) => s.id === 'companion')

function openSource(): SearchIndex {
  return createSearchIndex({
    dbPath: path.join(dir, 'mac-search.sqlite'),
    kinds: wiring.SEARCH_V2_KIND_WEIGHTS,
    embedder: { modelId: 'fake/text:{}', dims: 4, workerPath: TEXT_WORKER },
    onDocChange: noteSearchDocChange,
  })
}

const LANTERN = paragraphs('lantern', 3)

function seed(): void {
  src.upsert({ kind: 'task', ref: 't-1', title: 'Rotate the cedar gateway certificate', summary: 'Before Friday', updatedAt: 1_000, identifiers: ['t-1', 'CR-AB12'] })
  src.upsert({ kind: 'session', ref: 's-1', title: 'Debug the retry window', note: 'worker budget passage', updatedAt: 2_000 })
  src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/garden/lantern.md`, title: 'Lantern notes', note: LANTERN, updatedAt: 3_000 })
  src.upsert({ kind: 'memory', ref: `${MAC_HOME}/memory/MEMORY.md`, title: 'Memory', note: 'The marina tool renews certificates.', updatedAt: 4_000 })
  // Outside the data home: no place for it on the companion.
  src.upsert({ kind: 'note', ref: '/Volumes/elsewhere/loose.md', title: 'Loose note', note: 'cedar', updatedAt: 5_000 })
}

const copy = () => wiring.getSearchV2Index()
const copyDoc = (kind: string, ref: string) => copy().db.prepare('SELECT id, title, hash FROM doc WHERE kind = ? AND ref = ?').get(kind, ref) as { id: number; title: string; hash: string } | undefined
const srcId = (kind: string, ref: string) => (src.db.prepare('SELECT id FROM doc WHERE kind = ? AND ref = ?').get(kind, ref) as { id: number }).id
const ops = () => calls.map((c) => c.op)

async function resetCompanion(): Promise<void> {
  await wiring.closeSearchV2Index()
  store._resetSearchReplicaStoreForTesting({ totalMb: () => totalMb, macAway: async () => macAway, model: () => companionModel })
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(TASKS_DIR, { recursive: true })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-search-replica-'))
  mode = 'auto'
  totalMb = 8_000
  macAway = false
  companionModel = 'fake/model'
  olderCompanion = false
  companionAvailable = true
  targets = [companion]
  calls = []
  _resetSearchReplicaForTesting()
  await resetCompanion()
  src = openSource()
  seed()
  await drainBackfill(src)
})

afterEach(async () => {
  await src.stopEmbedder().catch(() => {})
  try { src.close() } catch { /* closed */ }
  await wiring.closeSearchV2Index()
  fs.rmSync(dir, { recursive: true, force: true })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the companion copy of the search index', () => {
  it('the first round copies every doc with its vectors, file kinds at the companion\'s paths; the next is one status step', async () => {
    const r = await round()
    expect(r).toMatchObject({ action: 'synced', need: 4, sent: 4, inSync: true })
    expect(ops()).toEqual(['status', 'sync', 'put'])

    const note = copyDoc('note', path.join(WALNUT_HOME, 'notes', 'garden', 'lantern.md'))
    expect(note?.title).toBe('Lantern notes')
    expect(vecRows(copy(), note!.id)).toEqual(vecRows(src, srcId('note', `${MAC_HOME}/notes/garden/lantern.md`)))
    expect(vecRows(copy(), note!.id).length).toBeGreaterThan(1)
    expect(copyDoc('task', 't-1')?.title).toBe('Rotate the cedar gateway certificate')
    expect(copyDoc('memory', path.join(WALNUT_HOME, 'memory', 'MEMORY.md'))).toBeDefined()
    expect(copy().db.prepare(`SELECT COUNT(*) AS n FROM doc WHERE ref LIKE '%loose.md'`).get()).toEqual({ n: 0 })
    expect(companionSearchReady()).toBe(true)
    expect(companionStatus()).toMatchObject({ state: 'ready', mode: 'auto', reason: 'auto', docs: 4 })

    calls = []
    expect(await round()).toEqual({ action: 'in-sync' })
    expect(ops()).toEqual(['status'])
  })

  it('an edit drops seq 0 until the backfill, the backfill writes seq 0 last, so the edited doc is copied again with every vector', async () => {
    // The chain this guards (2026-12-18): a doc's stamp is its hash and whether its seq 0 vector is
    // there (search-replica-wire.ts manifestValue). An edit in a note's middle keeps the vectors of the
    // passages it did not touch but not seq 0 (vector reuse), so the stamp says 'n' and a round before
    // the backfill copies the doc without vectors; the backfill writes seq 0 only after every other seq
    // (writer.ts writeVectorsResumable), so the stamp turns 'v' and the next round copies the doc again.
    // A change to the reuse or to that write order that keeps seq 0 through an edit, or writes it first,
    // leaves the copy without the new passage's vector under a stamp that never changes: this goes red.
    const lantern = `${MAC_HOME}/notes/garden/lantern.md`
    expect(await round()).toMatchObject({ action: 'synced', inSync: true })
    const parts = LANTERN.split('\n\n')
    parts[1] = parts[1]!.replace('lantern part 1:', 'lantern part 1 (edited):')
    src.upsert({ kind: 'note', ref: lantern, title: 'Lantern notes', note: parts.join('\n\n'), updatedAt: 3_500 })
    const id = srcId('note', lantern)
    // The edit kept the untouched passages' vectors, and not seq 0.
    expect(vecRows(src, id).map((r) => r.seq)).toEqual([1, 3])
    // The round before the backfill copies the doc as it is now.
    await round()
    await drainBackfill(src)
    const after = vecRows(src, id)
    expect(after.map((r) => r.seq)).toEqual([0, 1, 2, 3])
    // The rounds after it: the copy holds the leader's vectors.
    for (let i = 0; i < 3; i++) await round()
    const held = copyDoc('note', path.join(WALNUT_HOME, 'notes', 'garden', 'lantern.md'))
    expect(held).toBeDefined()
    expect(vecRows(copy(), held!.id)).toEqual(after)
  })

  it('a session\'s file names reach the copy, and find it there by the whole name only', async () => {
    src.upsert({ kind: 'session', ref: 's-names', title: 'Config work', note: 'edited settings', updatedAt: 6_000, identifiers: ['s-names'], names: ['cedar-golden.local.yaml'] })
    await drainBackfill(src)
    await round()
    const doc = copyDoc('session', 's-names')
    expect(doc).toBeDefined()
    expect(copy().db.prepare(`SELECT token, field FROM ident WHERE doc_id = ? ORDER BY token`).all(doc!.id)).toEqual([
      { token: 'cedar-golden.local.yaml', field: 'name' }, { token: 's-names', field: 'ident' },
    ])
    expect(copy().search('cedar-golden.local.yaml').map((h) => h.ref)).toContain('s-names')
  })

  it('a follower that leaves notes out gets none of their docs, and drops the ones it held (4f)', async () => {
    const notePrefix = 'note:~/notes/'
    let keep: SearchKeep | null = null
    const keeping: SearchReplicaDeps = { ...deps, keep: async () => keep, notePrefix }
    const lantern = path.join(WALNUT_HOME, 'notes', 'garden', 'lantern.md')
    const memoryDoc = path.join(WALNUT_HOME, 'memory', 'MEMORY.md')
    // Keeping everything (the default): the whole index, as before.
    expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ target: 'companion', action: 'synced', need: 4, inSync: true })])
    expect(copyDoc('note', lantern)).toBeDefined()
    // A folder left out: its note leaves the copy, the rest stays, and both sides agree (one digest).
    keep = { notes: true, memory: true, skills: true, notesExclude: ['Garden'] }
    expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ action: 'synced', removed: 1, inSync: true })])
    expect(copyDoc('note', lantern)).toBeUndefined()
    expect(copyDoc('task', 't-1')).toBeDefined()
    calls = []
    expect(await syncSearchReplica(keeping)).toEqual([{ target: 'companion', action: 'in-sync' }])
    expect(ops()).toEqual(['status'])
    // A changed note it leaves out is never sent.
    src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/garden/lantern.md`, title: 'Lantern notes, edited', note: LANTERN, updatedAt: 9_000 })
    await syncSearchReplica(keeping)
    expect(copyDoc('note', lantern)).toBeUndefined()
    // Memory turned off: its doc goes too.
    keep = { notes: true, memory: false, skills: true, notesExclude: ['garden'] }
    await syncSearchReplica(keeping)
    expect(copyDoc('memory', memoryDoc)).toBeUndefined()
    // Back to everything: both come back.
    keep = null
    expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ action: 'synced', inSync: true })])
    expect(copyDoc('note', lantern)?.title).toBe('Lantern notes, edited')
    expect(copyDoc('memory', memoryDoc)).toBeDefined()
  })

  it('what the user turned off leaves the copy\'s file too: no word of it in the database or its log', async () => {
    const notePrefix = 'note:~/notes/'
    let keep: SearchKeep | null = null
    const keeping: SearchReplicaDeps = { ...deps, keep: async () => keep, notePrefix }
    const wipeState = () => (JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'cache', 'search-replica.json'), 'utf8')) as { wipe?: string }).wipe
    const onDisk = (word: string) => fs.readdirSync(path.join(WALNUT_HOME, 'cache')).filter((f) => f.startsWith('search-replica.sqlite') && !f.endsWith('-shm'))
      .some((f) => fs.readFileSync(path.join(WALNUT_HOME, 'cache', f)).includes(word))
    // Enough of it that its pages go to the free list, each with a word nothing else here says.
    for (let i = 0; i < 40; i++) src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/garden/bed-${i}.md`, title: `Bed ${i}`, note: `zanzibarite ${i} ${'moss and gravel '.repeat(200)}`, updatedAt: 3_000 })
    await syncSearchReplica(keeping)
    expect(onDisk('zanzibarite')).toBe(true)
    expect(wipeState()).toBeUndefined()
    keep = { notes: false, memory: true, skills: true, notesExclude: [] }
    expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ action: 'synced', inSync: true })])
    expect(wipeState()).toBe('owed')
    // While it runs, and after one that a stop cut short, the state file still says owed.
    const wipe = store.wipeDroppedText()
    await syncSearchReplica(keeping)
    expect(wipeState()).toBe('owed')
    await wipe
    expect(wipeState()).toBe('done')
    expect(onDisk('zanzibarite')).toBe(false)
    // What it still keeps answers as before.
    expect(copyDoc('task', 't-1')).toBeDefined()
    expect(copy().search('cedar gateway').map((h) => h.ref)).toContain('t-1')
    // The clean file is this copy still: the next round finds both sides alike and sends nothing.
    expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ action: 'in-sync' })])
    expect(fs.readdirSync(path.join(WALNUT_HOME, 'cache')).filter((f) => f.includes('.clean'))).toEqual([])
    // A copy an older build took the notes out of, whose state says nothing of a wipe, is owed one at its next round.
    const file = path.join(WALNUT_HOME, 'cache', 'search-replica.json')
    const { wipe: _wipe, ...older } = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
    fs.writeFileSync(file, JSON.stringify(older))
    await resetCompanion()
    await syncSearchReplica(keeping)
    expect(wipeState()).toBe('owed')
  })

  it('the wipe is owed on disk before the first row leaves, so a stop in between loses nothing', async () => {
    let keep: SearchKeep | null = null
    const keeping: SearchReplicaDeps = { ...deps, keep: async () => keep, notePrefix: 'note:~/notes/' }
    await syncSearchReplica(keeping)
    const file = path.join(WALNUT_HOME, 'cache', 'search-replica.json')
    const said: unknown[] = []
    const remove = vi.spyOn(copy(), 'remove').mockImplementation(() => { said.push((JSON.parse(fs.readFileSync(file, 'utf8')) as { wipe?: string }).wipe); throw new Error('stopped here') })
    keep = { notes: true, memory: true, skills: true, notesExclude: ['garden'] }
    await syncSearchReplica(keeping).catch(() => {})
    remove.mockRestore()
    expect(said).toEqual(['owed'])
  })

  it('writes that reached the copy while it was written anew come again; docs turned off meanwhile keep the old file', async () => {
    let keep: SearchKeep | null = null
    const keeping: SearchReplicaDeps = { ...deps, keep: async () => keep, notePrefix: 'note:~/notes/' }
    const wipeState = () => (JSON.parse(fs.readFileSync(path.join(WALNUT_HOME, 'cache', 'search-replica.json'), 'utf8')) as { wipe?: string }).wipe
    src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/garden/bed.md`, title: 'Bed', note: 'zanzibarite in the garden', updatedAt: 3_000 })
    src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/shed/tools.md`, title: 'Tools', note: 'quartzite in the shed', updatedAt: 3_000 })
    await syncSearchReplica(keeping)
    keep = { notes: true, memory: true, skills: true, notesExclude: ['garden'] }
    await syncSearchReplica(keeping)
    // The copy is written as it stands now; a changed task reaches the open index before the swap.
    afterCopy.run = async () => { src.upsert({ kind: 'task', ref: 't-1', title: 'Cedar gateway, renamed', updatedAt: 9_000 }); return syncSearchReplica(keeping) }
    try {
      await store.wipeDroppedText()
      expect(wipeState()).toBe('done')
      expect(copyDoc('task', 't-1')?.title).not.toBe('Cedar gateway, renamed')
      expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ action: 'synced', inSync: true })])
      expect(copyDoc('task', 't-1')?.title).toBe('Cedar gateway, renamed')
      // More is turned off while the next one runs: the copy just written still holds it, so it is not used.
      keep = { notes: true, memory: false, skills: true, notesExclude: ['garden'] }
      await syncSearchReplica(keeping)
      afterCopy.run = async () => { keep = { notes: false, memory: false, skills: true, notesExclude: [] }; return syncSearchReplica(keeping) }
      await store.wipeDroppedText()
      expect(wipeState()).toBe('owed')
      expect(copyDoc('note', path.join(WALNUT_HOME, 'notes', 'shed', 'tools.md'))).toBeUndefined()
      afterCopy.run = null
      await store.wipeDroppedText()
      expect(wipeState()).toBe('done')
      expect(fs.readFileSync(path.join(WALNUT_HOME, 'cache', 'search-replica.sqlite')).includes('quartzite')).toBe(false)
    } finally { afterCopy.run = null }
  })

  describe('the clean copy', () => {
    const cacheFile = (name: string) => path.join(WALNUT_HOME, 'cache', name)
    const wipeState = () => (JSON.parse(fs.readFileSync(cacheFile('search-replica.json'), 'utf8')) as { wipe?: string }).wipe
    const notesHere = () => (copy().db.prepare(`SELECT count(*) AS n FROM doc WHERE kind = 'note'`).get() as { n: number }).n
    let keep: SearchKeep | null = null
    const keeping: SearchReplicaDeps = { ...deps, keep: async () => keep, notePrefix: 'note:~/notes/' }
    const noNotes: SearchKeep = { notes: false, memory: true, skills: true, notesExclude: [] }
    beforeEach(async () => {
      keep = null
      for (let i = 0; i < 12; i++) src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/garden/bed-${i}.md`, title: `Bed ${i}`, note: `zanzibarite ${i}`, updatedAt: 3_000 })
      await syncSearchReplica(keeping)
      keep = noNotes
    })
    afterEach(() => { afterCopy.run = null })

    it('asked for in the middle of a manifest, it waits for the last removal, so no note comes back with it', async () => {
      const index = copy()
      const real = index.remove
      let wipe: Promise<void> | null = null
      const remove = vi.spyOn(index, 'remove').mockImplementation((...args) => { const did = real(...args); wipe ??= store.wipeDroppedText(); return did })
      await syncSearchReplica(keeping)
      remove.mockRestore()
      expect(wipe).not.toBeNull()
      await wipe
      expect(wipeState()).toBe('done')
      expect(notesHere()).toBe(0)
      expect(fs.readFileSync(cacheFile('search-replica.sqlite')).includes('zanzibarite')).toBe(false)
    })

    it('a task this box wrote meanwhile stays: the copy without it is not used', async () => {
      await syncSearchReplica(keeping)
      const started = store.startSearchReplicaStore({ totalMb: () => totalMb, macAway: async () => macAway, model: () => companionModel })
      try {
        afterCopy.run = async () => {
          macAway = true
          const { addTask } = await import('../../src/core/task-manager.js')
          const { bus, EventNames } = await import('../../src/core/event-bus.js')
          const { task } = await addTask({ title: 'Lighthouse lamp', project: 'Home' })
          await vi.waitFor(() => {
            bus.emit(EventNames.TASK_CREATED, { task }, ['web-ui'], { source: 'api' })
            expect(copyDoc('task', task.id)?.title).toBe('Lighthouse lamp')
          }, { timeout: 15_000, interval: 2_500 })
          macAway = false
        }
        await store.wipeDroppedText()
        expect(wipeState()).toBe('owed')
        expect(copy().search('lighthouse lamp').length).toBeGreaterThan(0)
      } finally { await started.stop() }
    })

    it('a copy something else closed meanwhile stays closed, on its old file, with the wipe still owed', async () => {
      await syncSearchReplica(keeping)
      afterCopy.run = () => wiring.closeSearchV2Index()
      await store.wipeDroppedText()
      expect(wiring.searchV2IndexOpen()).toBe(false)
      expect(wipeState()).toBe('owed')
    })

    it('what a stopped attempt left beside the copy goes at the next start', async () => {
      const left = ['.clean', '.clean.merging', '.clean.merging-journal', '.old'].map((end) => cacheFile(`search-replica.sqlite${end}`))
      for (const f of left) fs.writeFileSync(f, 'zanzibarite')
      const started = store.startSearchReplicaStore({ totalMb: () => totalMb, macAway: async () => macAway, model: () => companionModel })
      try { await vi.waitFor(() => { expect(left.filter((f) => fs.existsSync(f))).toEqual([]) }) } finally { await started.stop() }
    })
  })

  it('a shared host never holds the docs of a task kept local and of its sessions; one it held goes at the next round', async () => {
    let kept: string[] = []
    const host: ReplicaTarget = { ...companion, id: 'host:devbox', kind: 'host', label: 'devbox' }
    targets = [host]
    const hosting: SearchReplicaDeps = { ...deps, privacy: async () => hostPrivacyOf([{ id: 't-1', ...(kept.includes('t-1') ? { sync_hold: { target: 'acme', state: 'chosen', at: 'x' } } : {}) }], [{ claudeSessionId: 's-1', taskId: 't-1' }]) }
    kept = ['t-1']
    expect(await syncSearchReplica(hosting)).toEqual([expect.objectContaining({ target: 'host:devbox', action: 'synced', need: 2, inSync: true })])
    expect(copyDoc('task', 't-1')).toBeUndefined()
    expect(copyDoc('session', 's-1')).toBeUndefined()
    expect(copyDoc('memory', path.join(WALNUT_HOME, 'memory', 'MEMORY.md'))).toBeDefined()
    // Released: both come; kept again: both go, as a choice's docs do.
    kept = []
    await syncSearchReplica(hosting)
    expect(copyDoc('task', 't-1')).toBeDefined()
    kept = ['t-1']
    // Beside docs that only left the primary, those kept off this machine go first: the removals take their time.
    src.remove('memory', `${MAC_HOME}/memory/MEMORY.md`)
    const gone = vi.spyOn(copy(), 'remove')
    expect(await syncSearchReplica(hosting)).toEqual([expect.objectContaining({ action: 'synced', removed: 3, inSync: true })])
    expect(gone.mock.calls.map(([kind]) => kind).slice(0, 2).sort()).toEqual(['session', 'task'])
    gone.mockRestore()
    expect(copyDoc('task', 't-1')).toBeUndefined()
    expect(copyDoc('session', 's-1')).toBeUndefined()
    // The same host once it is one only the user uses (its row says nothing of being shared): both come back, still local.
    fs.writeFileSync(CONFIG_FILE, 'version: 1\nhosts:\n  devbox: { hostname: devbox.example.test }\n')
    try {
      expect(await syncSearchReplica(hosting)).toEqual([expect.objectContaining({ action: 'synced', inSync: true })])
      expect(copyDoc('task', 't-1')).toBeDefined()
      expect(copyDoc('session', 's-1')).toBeDefined()
    } finally { fs.rmSync(CONFIG_FILE, { force: true }) }
  })

  describe('a machine marked as one other people use while the docs go out', () => {
    const BEDS = Array.from({ length: 120 }, (_, i) => `quince-${i}`)
    const config = async (shared: boolean): Promise<void> => {
      fs.writeFileSync(CONFIG_FILE, `version: 1\nhosts:\n  devbox: { hostname: devbox.example.test }\n  newdev: { hostname: newdev.example.test }\n${shared ? 'shared_hosts: { devbox: true }\n' : ''}`)
      ;(await import('../../src/core/config-manager.js')).announceConfigWritten()
    }
    const hosting: SearchReplicaDeps = { ...deps, restMs: () => HOST_REST_MS, privacy: async () => hostPrivacyOf(BEDS.map((id) => ({ id, sync_hold: { target: 'acme', state: 'chosen', at: 'x' } })), []) }
    const held = (): number => BEDS.filter((id) => copyDoc('task', id)).length
    beforeEach(async () => {
      await config(false)
      for (const [i, id] of BEDS.entries()) src.upsert({ kind: 'task', ref: id, title: `Quince ${i}`, note: `quince bed ${i} ${'row of seeds '.repeat(4000)}`, updatedAt: 9_000 + i })
    })

    it('gets no doc of them after the mark, and gives up what it has in the same round; an urgent round runs after it', async () => {
      let puts = 0
      let after = 0
      let urgent: Promise<unknown> | null = null
      targets = [{ ...companion, id: 'host:devbox', kind: 'host', label: 'devbox', post: async (p, o) => {
        const body = p as { op?: string; docs?: Array<{ k: string }> }
        if (body.op === 'put' && urgent) after += (body.docs ?? []).filter((d) => d.k.includes('quince')).length
        const r = await companion.post(p, o)
        if (body.op === 'put' && ++puts === 2) { await config(true); expect(held()).toBeGreaterThan(0); urgent = syncSearchReplica(hosting, { now: true }) }
        return r
      } }]
      const first = await syncSearchReplica(hosting, { now: true })
      expect(first).toEqual([expect.objectContaining({ target: 'host:devbox', action: 'synced', inSync: true })])
      expect({ after, held: held() }).toEqual({ after: 0, held: 0 })
      expect(copyDoc('task', 't-1'), 'the docs it may hold are there').toBeDefined()
      const then = await urgent
      expect(then, 'a round of its own').not.toBe(first)
      expect(then).toEqual([{ target: 'host:devbox', action: 'in-sync' }])
    })

    it('never waits for the long copy of another machine', async () => {
      targets = [{ ...companion, id: 'host:devbox', kind: 'host', label: 'devbox' }]
      await syncSearchReplica(hosting, { now: true })
      expect(held()).toBe(BEDS.length)
      // newdev comes first in the list and has everything still to get; it only says what it was sent.
      const sent: string[] = []
      let urgent: Promise<unknown> | null = null
      const newdev: ReplicaTarget = { ...companion, id: 'host:newdev', kind: 'host', label: 'newdev', post: async (p) => {
        const body = p as { op?: string; docs?: unknown[]; entries?: Array<{ k: string }>; digest?: string }
        if (body.op === 'status') return { ok: true, reply: { ok: true, enabled: true } }
        if (body.op === 'sync') return { ok: true, reply: { ok: true, need: body.entries!.map((e) => e.k) } }
        sent.push(`devbox holds ${held()}`)
        if (sent.length === 2) { await config(true); urgent = syncSearchReplica(hosting, { now: true, hosts: true }) }
        return { ok: true, reply: { ok: true, stored: body.docs!.length, ...(body.digest ? { inSync: true } : {}) } }
      } }
      targets = [newdev, ...targets]
      await syncSearchReplica(hosting, { now: true })
      const round = await urgent
      expect(round).toEqual([expect.objectContaining({ target: 'host:devbox', action: 'synced', inSync: true }), expect.objectContaining({ target: 'host:newdev', action: 'synced', inSync: true })])
      const cleared = sent.indexOf('devbox holds 0')
      expect(cleared, 'within a batch of the mark').toBeGreaterThan(0)
      expect(cleared).toBeLessThan(12)
      expect(new Set(sent.slice(cleared))).toEqual(new Set(['devbox holds 0']))
    })
  })

  it('leaving out most of a large copy is the user\'s choice: applied, never refused as an emptied index (4f)', async () => {
    const notePrefix = 'note:~/notes/'
    let keep: SearchKeep | null = null
    const keeping: SearchReplicaDeps = { ...deps, keep: async () => keep, notePrefix }
    for (let i = 0; i < 210; i++) src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/archive/n${i}.md`, title: `Archive note ${i}`, note: `Old note ${i}`, updatedAt: 20_000 + i })
    await syncSearchReplica(keeping)
    expect(copy().stats().docs).toBe(214)
    keep = { notes: true, memory: true, skills: true, notesExclude: ['archive'] }
    expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ action: 'synced', removed: 210, inSync: true })])
    expect(copy().stats().docs).toBe(4)
    // The guard still holds for what the user did not choose: an emptied Mac index is refused.
    keep = null
    await syncSearchReplica(keeping)
    expect(copy().stats().docs).toBe(214)
    await src.rebuildAll([])
    expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ action: 'failed', error: 'manifest_removes_most_docs' })])
    expect(copy().stats().docs).toBe(214)
  })

  it('after a restart of the leader the docs left out are told by hash, so the copy drops those it held and is named none it never had', async () => {
    const said: Array<Record<string, unknown>> = []
    let old = false
    targets = [{ ...companion, post: async (payload, o) => {
      said.push(payload)
      const r = await companion.post(payload, o)
      if (old && r.ok) delete r.reply.dropByHash
      return r
    } }]
    const notes = (from: number, to: number): void => { for (let i = from; i < to; i++) src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/quince/n${i}.md`, title: `Quince note ${i}`, note: `Bed ${i}`, updatedAt: 20_000 + i }) }
    let keep: SearchKeep | null = null
    const keeping: SearchReplicaDeps = { ...deps, keep: async () => keep, notePrefix: 'note:~/notes/' }
    for (const older of [false, true]) {
      old = older
      keep = null
      notes(0, 210)
      src.remove('note', `${MAC_HOME}/notes/quince/n999.md`)
      await syncSearchReplica(keeping)
      expect(copy().stats().docs).toBe(214)
      _resetSearchReplicaForTesting()
      notes(999, 1000)
      keep = { notes: true, memory: true, skills: true, notesExclude: ['quince'] }
      said.length = 0
      expect(await syncSearchReplica(keeping)).toEqual([expect.objectContaining({ action: 'synced', removed: 210, inSync: true })])
      expect(copy().stats().docs).toBe(4)
      const sync = said.find((p) => p.op === 'sync')!
      // An older copy knows only names, and without them it would leave the text in its file.
      expect([JSON.stringify(said).includes('quince'), (sync.drop as string[] | undefined)?.length, (sync.dropHashes as string[] | undefined)?.length]).toEqual(older ? [true, 211, undefined] : [false, undefined, 211])
    }
  }, 60_000)

  it('a manifest that removes many docs lets the loop go after each, for as long as a slow one held it', async () => {
    for (let i = 0; i < 60; i++) src.upsert({ kind: 'note', ref: `${MAC_HOME}/notes/many/n${i}.md`, title: `One of many ${i}`, note: `Note ${i}`, updatedAt: 20_000 + i })
    await round()
    expect(copy().stats().docs).toBe(64)
    for (let i = 0; i < 40; i++) src.remove('note', `${MAC_HOME}/notes/many/n${i}.md`)
    // Which turn of the loop each write ran in, and how long the loop was free after a slow one.
    let turn = 0
    let running = true
    const count = (): void => { turn++; if (running) setImmediate(count) }
    setImmediate(count)
    const index = copy()
    const real = index.remove.bind(index)
    const turns: number[] = []
    const gaps: number[] = []
    let endedAt = 0
    let slow = false
    const spy = vi.spyOn(index, 'remove').mockImplementation((kind, ref) => {
      if (slow) gaps.push(performance.now() - endedAt)
      turns.push(turn)
      const gone = real(kind, ref)
      slow = turns.length === 7
      // The seventh reads pages the disk must fetch.
      if (slow) for (const until = performance.now() + 60; performance.now() < until;) { /* held */ }
      endedAt = performance.now()
      return gone
    })
    try {
      expect(await round()).toMatchObject({ action: 'synced', removed: 40, inSync: true })
    } finally {
      running = false
      spy.mockRestore()
    }
    expect(turns).toHaveLength(40)
    expect(new Set(turns).size, 'two docs were removed in one turn of the loop').toBe(40)
    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toBeGreaterThanOrEqual(55)
    expect(copy().stats().docs).toBe(24)
  })

  it('a change on the Mac is one small delta: the changed doc goes, a removed doc leaves', async () => {
    await round()
    calls = []
    src.upsert({ kind: 'task', ref: 't-1', title: 'Rotate the cedar certificate, now with a new name', updatedAt: 6_000, identifiers: ['t-1'] })
    src.remove('session', 's-1')
    const r = await round()
    expect(r).toMatchObject({ action: 'synced', need: 1, sent: 1, removed: 1, inSync: true })
    expect(calls).toEqual([
      { op: 'status', n: 0 },
      { op: 'sync', n: 1, partial: true },
      { op: 'put', n: 1 },
    ])
    expect(copyDoc('task', 't-1')?.title).toBe('Rotate the cedar certificate, now with a new name')
    expect(copyDoc('session', 's-1')).toBeUndefined()
    // Vectors the Mac has not computed yet do not arrive as stale ones.
    expect(vecRows(copy(), copyDoc('task', 't-1')!.id)).toEqual([])
    await drainBackfill(src)
    await round()
    expect(vecRows(copy(), copyDoc('task', 't-1')!.id)).toEqual(vecRows(src, srcId('task', 't-1')))
  })

  it('the search path uses the copy only while it is ready: memory lane included, at the companion\'s paths', async () => {
    const { search } = await import('../../src/core/search.js')
    expect(await search('lantern', { types: ['memory'] })).toEqual([]) // no copy: no memory lane on a replica
    await round()
    const hits = await search('lantern', { types: ['memory'] })
    expect(hits[0]).toMatchObject({ type: 'memory', path: path.join(WALNUT_HOME, 'notes', 'garden', 'lantern.md'), matchField: 'note' })
    const tasks = await search('cedar gateway', { types: ['task'] })
    expect(tasks[0]).toMatchObject({ type: 'task', taskId: 't-1', matchField: 'task' })

    mode = 'off'
    expect(await round()).toEqual({ action: 'off' })
    expect(companionSearchReady()).toBe(false)
    expect(await search('lantern', { types: ['memory'] })).toEqual([])
  })

  it('a session hit from the copy names its task through the task copy (this box holds no record of it)', async () => {
    await round()
    const tm = await import('../../src/core/task-manager.js')
    const now = new Date().toISOString()
    await tm.applyTaskReplica({ rows: [{
      id: 'own-1', title: 'Fix the retry window', status: 'todo', phase: 'TODO', priority: 'none', project: 'Acme', source: 'local',
      session_ids: ['s-1'], description: '', summary: '', note: '', created_at: now, updated_at: now,
    } as never] })
    const { search } = await import('../../src/core/search.js')
    const hits = await search('worker budget passage', { types: ['session'] })
    expect(hits[0]).toMatchObject({ type: 'session', sessionId: 's-1', taskId: 'own-1' })
  })

  it('Auto without the memory copies nothing and says why; On copies anyway and says it is forced', async () => {
    totalMb = AUTO_MIN_TOTAL_MB - 1_700
    expect(await round()).toEqual({ action: 'off' })
    expect(ops()).toEqual(['status'])
    expect(wiring.searchV2IndexOpen()).toBe(false)
    expect(companionStatus()).toMatchObject({ state: 'memory', totalMb: AUTO_MIN_TOTAL_MB - 1_700, autoMinMb: AUTO_MIN_TOTAL_MB })

    mode = 'on'
    expect(await round()).toMatchObject({ action: 'synced', inSync: true })
    expect(companionStatus()).toMatchObject({ state: 'ready', reason: 'forced' })
    expect(companionSearchReady()).toBe(true)
  })

  it('Off closes the copy; back on, the copy it kept matches at once (nothing sent again)', async () => {
    await round()
    mode = 'off'
    await round()
    expect(wiring.searchV2IndexOpen()).toBe(false)
    expect(companionStatus()?.state).toBe('off')
    mode = 'auto'
    calls = []
    expect(await round()).toEqual({ action: 'in-sync' })
    expect(ops()).toEqual(['status'])
    expect(companionSearchReady()).toBe(true)
  })

  it('a companion restart opens its copy at boot, before any round, and the first round finds it level', async () => {
    await round()
    await resetCompanion()
    expect(companionSearchReady()).toBe(false)
    const started = store.startSearchReplicaStore({ totalMb: () => totalMb, macAway: async () => true, model: () => companionModel })
    try {
      await vi.waitFor(() => expect(companionSearchReady()).toBe(true), { timeout: 5_000 })
      const { search } = await import('../../src/core/search.js')
      expect((await search('cedar gateway', { types: ['task'] }))[0]?.taskId).toBe('t-1')
      _resetSearchReplicaForTesting() // the Mac restarted too: it knows nothing of the last match
      calls = []
      expect(await round()).toEqual({ action: 'in-sync' })
      expect(ops()).toEqual(['status'])
    } finally {
      await started.stop()
    }
  })

  it('the full pass after open reads the stamps in small slices, so a host server at boot keeps answering', async () => {
    // 2026-12-05: at a clouddev swap the pass read 500 stamps per slice, 150 to 217 ms each on cold
    // pages, and a history read waiting between slices took 4.5 s.
    await round()
    store._resetSearchReplicaStoreForTesting({ totalMb: () => totalMb, macAway: async () => macAway, model: () => companionModel })
    const limits: number[] = []
    const replica = copy().replica
    const tags = replica.tags.bind(replica)
    vi.spyOn(replica, 'tags').mockImplementation((after: number, limit: number) => { limits.push(limit); return tags(after, limit) })
    await round()
    expect(limits.length).toBeGreaterThan(0)
    expect(Math.max(...limits)).toBeLessThanOrEqual(store.FULL_PASS_SLICE)
    expect(store.FULL_PASS_SLICE).toBeLessThanOrEqual(64)
  })

  it('a stamp dropped here while the full pass reads it off the loop: the copy still comes level with the Mac\'s version', async () => {
    await round()
    store._resetSearchReplicaStoreForTesting({ totalMb: () => totalMb, macAway: async () => macAway, model: () => companionModel })
    const replica = copy().replica
    const tags = replica.tags.bind(replica)
    let wrote = false
    vi.spyOn(replica, 'tags').mockImplementation((after: number, limit: number) => tags(after, limit).then((rows) => {
      // A write of this box's after the worker read the slice and before the store takes its rows:
      // the rows still name the stamp the write dropped, so only the dirty set can tell.
      if (!wrote) { wrote = true; copy().upsert({ kind: 'task', ref: 't-1', title: 'Edited here during the pass', updatedAt: 9_000 }) }
      return rows
    }))
    // The map took the stale stamp, so this round finds the copy level and sends nothing.
    expect(await round()).toEqual({ action: 'in-sync' })
    // The next reads the dirty doc again: the Mac's version comes back.
    expect(await round()).toMatchObject({ action: 'synced', need: 1, inSync: true })
    expect(wrote).toBe(true)
    expect(copyDoc('task', 't-1')?.title).toBe('Rotate the cedar gateway certificate')
    calls = []
    expect(await round()).toEqual({ action: 'in-sync' })
  })

  it('a stamp dropped here while the incremental read reads it off the loop: the next round sends the Mac\'s version again', async () => {
    await round()
    const replica = copy().replica
    const tagsOf = replica.tagsOf.bind(replica)
    let wrote = false
    vi.spyOn(replica, 'tagsOf').mockImplementation((ids: number[]) => tagsOf(ids).then((rows) => {
      // The put's own refresh reads the stamp it just wrote; this box edits that doc before the rows are taken.
      if (!wrote) { wrote = true; copy().upsert({ kind: 'session', ref: 's-1', title: 'Edited here during the read', updatedAt: 9_000 }) }
      return rows
    }))
    src.upsert({ kind: 'session', ref: 's-1', title: 'Debug the retry window, again', note: 'worker budget passage', updatedAt: 2_500 })
    // The put's refresh took the stamp the edit dropped: level, by the map.
    expect(await round()).toMatchObject({ action: 'synced', need: 1, inSync: true })
    expect(wrote).toBe(true)
    expect(copyDoc('session', 's-1')?.title).toBe('Edited here during the read')
    // The next round reads the dirty doc again: the Mac's version comes back.
    expect(await round()).toMatchObject({ action: 'synced', need: 1, inSync: true })
    expect(copyDoc('session', 's-1')?.title).toBe('Debug the retry window, again')
    calls = []
    expect(await round()).toEqual({ action: 'in-sync' })
  })

  it('a kept reader that failed: the stamps are read on the loop, and the loop is let go between the reads of the full pass and of the incremental read', async () => {
    for (let i = 0; i < 120; i++) src.upsert({ kind: 'task', ref: `bulk-${i}`, title: `Bulk task ${i}`, updatedAt: 10_000 + i, identifiers: [`bulk-${i}`] })
    await round()
    // A start, with the kept reader in its backoff after a failure: every stamp read is read here.
    await wiring.closeSearchV2Index()
    store._resetSearchReplicaStoreForTesting({ totalMb: () => totalMb, macAway: async () => macAway, model: () => companionModel })
    const index = copy()
    // Each in-place stamp read, with how many loop turns had run when it started.
    let turns = 0
    let ticking = true
    const tick = (): void => { turns++; if (ticking) setImmediate(tick) }
    setImmediate(tick)
    const reads: Array<{ incremental: boolean; turns: number }> = []
    const prepare = index.db.prepare.bind(index.db)
    ;(index.db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      if (sql.includes('FROM replica_tag')) reads.push({ incremental: sql.includes(' IN ('), turns })
      return prepare(sql)
    }
    keptReads.refuse = true
    try {
      const full = await store.searchReplicaStatus({ mode, model: 'fake/model', digest: 'not-yet' })
      expect(full).toMatchObject({ ok: true, docs: 124 })
      const pass = reads.filter((r) => !r.incremental)
      expect(pass.length).toBeGreaterThan(2)
      // This box writes 60 docs: the next step reads their stamps, 25 a call.
      for (let i = 0; i < 60; i++) index.upsert({ kind: 'task', ref: `bulk-${i}`, title: `Bulk task ${i}, edited here`, updatedAt: 20_000 + i })
      await store.searchReplicaStatus({ mode, model: 'fake/model', digest: 'not-yet' })
      const incremental = reads.filter((r) => r.incremental)
      expect(incremental).toHaveLength(3)
      // A loop turn between every two reads.
      for (const [name, list] of [['full pass', pass], ['incremental read', incremental]] as const) {
        for (let i = 1; i < list.length; i++) expect(list[i]!.turns, `${name}: read ${i} of ${list.length}`).toBeGreaterThan(list[i - 1]!.turns)
      }
    } finally {
      ticking = false
      keptReads.refuse = false
    }
  })

  it('the copy closed while its full pass waits on the worker: that round fails, the next reads every stamp again and is level', async () => {
    await round()
    store._resetSearchReplicaStoreForTesting({ totalMb: () => totalMb, macAway: async () => macAway, model: () => companionModel })
    const replica = copy().replica
    const tags = replica.tags.bind(replica)
    let closed = false
    vi.spyOn(replica, 'tags').mockImplementation((after: number, limit: number) => {
      const read = tags(after, limit)
      if (!closed) { closed = true; wiring.resetSearchV2IndexForTests() }
      return read
    })
    const failed = await round()
    expect(failed).toMatchObject({ action: 'failed' })
    expect(String((failed as { error?: unknown }).error)).toMatch(/reader is closed/)
    expect(companionSearchReady()).toBe(false)
    calls = []
    expect(await round()).toEqual({ action: 'in-sync' })
    expect(companionSearchReady()).toBe(true)
  })

  it('a put stops between two docs (the copy closed on shutdown, or a doc that fails): the docs stored stay, the round ends cleanly, the memo is cleared, the next round sends the rest', async () => {
    const forgot = vi.mocked(clearSearchResultCache)
    const docCount = () => (copy().db.prepare('SELECT COUNT(*) AS n FROM doc').get() as { n: number }).n
    // The copy closes right after the put's first doc, as a shutdown between two docs closes it.
    let replica = copy().replica
    let importDocs = replica.importDocs.bind(replica)
    const closing = vi.spyOn(replica, 'importDocs').mockImplementation((docs) => {
      const r = importDocs(docs)
      void wiring.closeSearchV2Index()
      return r
    })
    forgot.mockClear()
    expect(await round()).toEqual({ action: 'failed', error: 'search_copy_off' })
    await vi.waitFor(() => expect(forgot).toHaveBeenCalled())
    expect(docCount()).toBe(1)
    closing.mockRestore()
    // A doc that cannot be stored, the second of the put: the first stays, the memo is cleared.
    replica = copy().replica
    importDocs = replica.importDocs.bind(replica)
    let n = 0
    const failing = vi.spyOn(replica, 'importDocs').mockImplementation((docs) => {
      if (++n === 2) throw new Error('disk I/O error')
      return importDocs(docs)
    })
    forgot.mockClear()
    expect(await round()).toMatchObject({ action: 'failed' })
    await vi.waitFor(() => expect(forgot).toHaveBeenCalled())
    expect(docCount()).toBe(2)
    // The next round asks for the two left and ends level.
    failing.mockRestore()
    expect(await round()).toMatchObject({ action: 'synced', need: 2, sent: 2, inSync: true })
    expect(docCount()).toBe(4)
  })

  it('a task written here while the Mac is away goes into the copy; the Mac\'s own version replaces it later', async () => {
    await round()
    macAway = true
    const started = store.startSearchReplicaStore({ totalMb: () => totalMb, macAway: async () => macAway, model: () => companionModel })
    try {
      const tm = await import('../../src/core/task-manager.js')
      const { bus, EventNames } = await import('../../src/core/event-bus.js')
      const { task } = await tm.addTask({ title: 'Buy lantern oil for the porch', project: 'Home' })
      // As the task route announces it.
      bus.emit(EventNames.TASK_CREATED, { task }, ['web-ui'], { source: 'api' })
      await vi.waitFor(() => expect(copyDoc('task', task.id)?.title).toBe('Buy lantern oil for the porch'), { timeout: 8_000, interval: 250 })
      // Written here, not sent by the Mac: no stamp, so the copy no longer matches the Mac's.
      expect(await copy().replica.tagsOf([copyDoc('task', task.id)!.id])).toEqual([])
      // The Mac is back with the write relayed: its row wins and the copy is level again.
      macAway = false
      src.upsert({ kind: 'task', ref: task.id, title: 'Buy lantern oil for the porch', meta: 'Project: Home\n\nv1', updatedAt: 7_000, identifiers: [task.id] })
      const r = await round()
      expect(r).toMatchObject({ action: 'synced', inSync: true })
      expect(copyDoc('task', task.id)?.hash).toBe((src.db.prepare('SELECT hash FROM doc WHERE ref = ?').get(task.id) as { hash: string }).hash)
    } finally {
      await started.stop()
    }
  })

  it('while the Mac answers, a write here stays out of the copy (the Mac\'s round brings it)', async () => {
    await round()
    const started = store.startSearchReplicaStore({ totalMb: () => totalMb, macAway: async () => false, model: () => companionModel })
    try {
      const tm = await import('../../src/core/task-manager.js')
      const { bus, EventNames } = await import('../../src/core/event-bus.js')
      const { task } = await tm.addTask({ title: 'Call the plumber', project: 'Home' })
      bus.emit(EventNames.TASK_CREATED, { task }, ['web-ui'], { source: 'api' })
      await new Promise((r) => setTimeout(r, 3_000))
      expect(copyDoc('task', task.id)).toBeUndefined()
      calls = []
      expect(await round()).toEqual({ action: 'in-sync' })
    } finally {
      await started.stop()
    }
  })

  it('Settings reads the last round from the index status payload', async () => {
    const { buildSearchIndexStatusPayload } = await import('../../src/web/routes/search-index.js')
    expect((await buildSearchIndexStatusPayload()).followers).toEqual([])
    await round()
    expect((await buildSearchIndexStatusPayload()).followers).toMatchObject([
      { id: 'companion', kind: 'companion', label: 'Cloud companion', state: 'ready', mode: 'auto', docs: 4 },
    ])
  })

  it('a manifest that would remove most of the copy is refused, and the copy keeps answering', async () => {
    for (let i = 0; i < 210; i++) src.upsert({ kind: 'task', ref: `bulk-${i}`, title: `Bulk task ${i}`, updatedAt: 10_000 + i })
    await round()
    expect(copy().stats().docs).toBe(214)
    await src.rebuildAll([]) // a damaged Mac index, emptied at boot
    const r = await round()
    expect(r).toEqual({ action: 'failed', error: 'manifest_removes_most_docs' })
    expect(copy().stats().docs).toBe(214)
    expect(companionSearchReady()).toBe(true)
  })

  it('an older companion rests the lane instead of failing every round', async () => {
    olderCompanion = true
    expect(await round()).toEqual({ action: 'unsupported' })
    expect(companionStatus()?.state).toBe('unsupported')
    calls = []
    expect(await round()).toEqual({ action: 'unsupported' })
    expect(calls).toEqual([])
  })

  it('every follower gets its own round: an older host server rests, the companion still fills, a removed one leaves Settings', async () => {
    const hostCalls: string[] = []
    const host: ReplicaTarget = {
      id: 'host:devbox', kind: 'host', label: 'devbox',
      available: async () => true,
      post: async (payload) => { hostCalls.push(String(payload.op)); return { ok: false, outcome: 'failed', status: 400, error: 'unknown_op' } },
    }
    targets = [host, companion]
    const all = await syncSearchReplica(deps)
    expect(all.map((r) => [r.target, r.action])).toEqual([['host:devbox', 'unsupported'], ['companion', 'synced']])
    expect(followerSearchStatuses().map((s) => [s.id, s.state, s.label])).toEqual([
      ['host:devbox', 'unsupported', 'devbox'], ['companion', 'ready', 'Cloud companion'],
    ])
    // The next round asks the resting host nothing and finds the companion level.
    hostCalls.length = 0
    calls = []
    expect((await syncSearchReplica(deps)).map((r) => r.action)).toEqual(['unsupported', 'in-sync'])
    expect(hostCalls).toEqual([])
    expect(ops()).toEqual(['status'])
    targets = [companion]
    await syncSearchReplica(deps)
    expect(followerSearchStatuses().map((s) => s.id)).toEqual(['companion'])
  })

  it('a follower that fails mid-round does not stop the next one', async () => {
    const broken: ReplicaTarget = {
      id: 'host:flaky', kind: 'host', label: 'flaky',
      available: async () => true,
      post: async () => { throw new Error('socket hang up') },
    }
    targets = [broken, companion]
    const all = await syncSearchReplica(deps)
    expect(all[0]).toMatchObject({ target: 'host:flaky', action: 'failed', error: 'socket hang up' })
    expect(all[1]).toMatchObject({ target: 'companion', action: 'synced', inSync: true })
  })

  it('another model on the companion keeps the copy off; no companion means no step at all', async () => {
    companionModel = 'other/model'
    await resetCompanion()
    expect(await round()).toEqual({ action: 'off' })
    expect(companionStatus()?.state).toBe('model')
    calls = []
    companionAvailable = false
    expect(await round()).toEqual({ action: 'unavailable' })
    expect(calls).toEqual([])
    expect(companionStatus()?.state).toBe('unavailable')
  })
})

describe('the pieces', () => {
  it('replica keys: ids as they are, files by their place under the data home', () => {
    expect(replicaKey('task', 't-1', MAC_HOME)).toBe('task:t-1')
    expect(replicaKey('note', `${MAC_HOME}/notes/a b/c.md`, MAC_HOME)).toBe('note:~/notes/a b/c.md')
    expect(replicaKey('note', '/elsewhere/c.md', MAC_HOME)).toBeNull()
    expect(refOfReplicaKey('note:~/notes/a b/c.md', '/var/home')).toEqual({ kind: 'note', ref: '/var/home/notes/a b/c.md' })
    expect(refOfReplicaKey('session:abc-1', '/var/home')).toEqual({ kind: 'session', ref: 'abc-1' })
    for (const bad of ['note:~/../etc/passwd.md', 'note:/etc/passwd', 'note:~/a//b.md', 'nokind', ':x']) {
      expect(refOfReplicaKey(bad, '/var/home')).toBeNull()
    }
  })

  it('the digest does not depend on order and follows every change', () => {
    const a = new DigestMap()
    const b = new DigestMap()
    a.set(1, 'task:x', 'v1'); a.set(2, 'task:y', 'v2')
    b.set(9, 'task:y', 'v2'); b.set(8, 'task:x', 'v1')
    expect(a.digest).toBe(b.digest)
    a.set(1, 'task:x', 'v3')
    expect(a.digest).not.toBe(b.digest)
    a.set(1, 'task:x', 'v1')
    expect(a.digest).toBe(b.digest)
    a.delete(2)
    expect(a.size).toBe(1)
    expect(a.valueOfKey('task:y')).toBeUndefined()
  })

  it('Auto asks for the headroom, On is the user\'s call, Off is off', () => {
    expect(companionSearchDecision('auto', 8_000)).toEqual({ enabled: true, reason: 'auto' })
    expect(companionSearchDecision('auto', 4_000)).toEqual({ enabled: false, reason: 'memory' })
    expect(companionSearchDecision('on', 4_000)).toEqual({ enabled: true, reason: 'forced' })
    expect(companionSearchDecision('on', 8_000)).toEqual({ enabled: true, reason: 'on' })
    expect(companionSearchDecision('off', 64_000)).toEqual({ enabled: false, reason: 'off' })
  })

  it('a malformed doc on the wire is dropped', () => {
    const good = { k: 'task:t', h: 'a'.repeat(16) + 'v', title: 't', summary: '', note: '', meta: '', updatedAt: 1, hash: 'b'.repeat(40), idents: [], vectors: [{ s: 0, b: 'AAAA' }] }
    expect(wireDocOf(good)).not.toBeNull()
    for (const bad of [{ ...good, h: 'xyz' }, { ...good, hash: 'short' }, { ...good, vectors: [{ s: -1, b: '' }] }, { ...good, idents: [1] }, { ...good, updatedAt: 'now' }]) {
      expect(wireDocOf(bad)).toBeNull()
    }
  })
})

describe('what a follower keeps of the search docs (search-replica-keep.ts)', () => {
  it('note keys by the keep rule, memory and skills by their switches, everything else always', () => {
    const prefix = searchNoteKeyPrefix(MAC_HOME, `${MAC_HOME}/notes`)
    expect(prefix).toBe('note:~/notes/')
    expect(searchNoteKeyPrefix(MAC_HOME, '/Volumes/elsewhere/vault')).toBeNull()
    const keep: SearchKeep = { notes: true, memory: false, skills: true, notesExclude: ['garden', 'work/Plan'] }
    expect(searchKeyKept('note:~/notes/garden/a.md', keep, prefix)).toBe(false)
    expect(searchKeyKept('note:~/notes/Work/plan.md', keep, prefix)).toBe(false)
    expect(searchKeyKept('note:~/notes/work/plan2.md', keep, prefix)).toBe(true)
    expect(searchKeyKept('memory:~/memory/MEMORY.md', keep, prefix)).toBe(false)
    expect(searchKeyKept('skill:~/skills/a/SKILL.md', keep, prefix)).toBe(true)
    expect(searchKeyKept('task:t-1', keep, prefix)).toBe(true)
    expect(searchKeyKept('note:~/notes/a.md', { ...keep, notes: false }, prefix)).toBe(false)
    // Keeping everything (or no settings): every key.
    expect(searchKeyKept('note:~/notes/garden/a.md', null, prefix)).toBe(true)
    expect(searchKeyKept('note:~/notes/garden/a.md', { notes: true, memory: true, skills: true, notesExclude: [] }, prefix)).toBe(true)
  })

  it('a filtered digest is the digest of the kept entries', () => {
    const m = new DigestMap()
    m.set(1, 'task:a', 'v1')
    m.set(2, 'note:~/notes/x.md', 'v2')
    const kept = new DigestMap()
    kept.set(1, 'task:a', 'v1')
    expect(m.digestWhere((k) => k.startsWith('task:'))).toBe(kept.digest)
    expect(m.digestWhere(() => true)).toBe(m.digest)
  })
})

describe('a host follower rests between synced rounds', () => {
  // 2026-11-12: a session's doc goes whole with every vector each time it changes; a
  // round every 2 minutes kept the stream to a host at its paced rate, and the relay
  // on the way ended that connection every couple of MB.
  it('after a synced round it rests HOST_REST_MS; a failed round does not; a keep change goes at once', async () => {
    let t = Date.now()
    const resting: SearchReplicaDeps = { ...deps, restMs: () => HOST_REST_MS, now: () => t }
    const one = async (opts?: { now?: boolean }) => (await syncSearchReplica(resting, opts))[0]
    expect(await one()).toMatchObject({ action: 'synced', inSync: true })
    src.upsert({ kind: 'session', ref: 's-1', title: 'Debug the retry window', note: 'worker budget passage, longer now', updatedAt: 6_000 })
    await drainBackfill(src)
    calls = []
    t += HOST_REST_MS - 1
    expect(await one()).toMatchObject({ action: 'resting' })
    expect(calls).toEqual([])
    // A change of what it keeps (or a new follower) goes through the rest.
    expect(await one({ now: true })).toMatchObject({ action: 'synced', need: 1, inSync: true })
    src.upsert({ kind: 'session', ref: 's-1', title: 'Debug the retry window', note: 'worker budget passage, longer still', updatedAt: 7_000 })
    await drainBackfill(src)
    t += HOST_REST_MS
    // A round that fails is tried again on the next tick, not after a rest.
    const failing: SearchReplicaDeps = { ...resting, targets: () => [{ ...companion, post: async () => ({ ok: false, outcome: 'failed', status: 502, error: 'the stream lane closed' }) }] }
    expect((await syncSearchReplica(failing))[0]).toMatchObject({ action: 'failed' })
    t += 1
    expect(await one()).toMatchObject({ action: 'synced', need: 1, inSync: true })
  })

  it('a host rests, the companion does not', () => {
    expect(searchReplicaRestFor({ ...companion })).toBe(0)
    expect(searchReplicaRestFor({ ...companion, id: 'host:devbox', kind: 'host', label: 'devbox' })).toBe(HOST_REST_MS)
  })
})
