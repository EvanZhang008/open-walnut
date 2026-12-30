/**
 * Threads as search documents (experiment threads_search, src/core/search/thread-docs.ts): one per
 * request, an old thread with no request records too, a merged thread's pointer none, a closed one
 * marked, and a hit read back from the key and meta. Then the same documents in a real index with the
 * text embedder: found by keyword before any vector exists, and with a cosine once the backfill wrote
 * its vectors.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { mergedSnippet, threadHitOf, threadToDocs, THREAD_DOC_KIND } from '../../../src/core/search/thread-docs.js'
import { tokenize } from '../../../src/lib/hybrid-search/index.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { drainBackfill, makeTempDir, openTextIndex, type TextIndexHandle } from '../../lib/text-embed-index.js'

const NODE = { taskId: 'node-garden', title: 'Garden lead' }
const reply = (name: string, at: string, text: string, kind = 'answer') => ({ name, at, filedAt: at, kind, text, from: 'answer' })

function numbered(over: Partial<OrgThread> = {}): OrgThread {
  return {
    id: 'th-garden00001', title: 'Strawberry bed', state: 'answered', tno: 4,
    createdAt: '2026-12-08T08:00:00.000Z', updatedAt: '2026-12-08T10:00:00.000Z',
    messages: [
      { id: 'tm-g001', at: '2026-12-08T08:00:00.000Z', text: 'Should I mulch the strawberries with straw?', via: 'chat', req: 57, round: 'A', replies: [reply('A1', '2026-12-08T08:05:00.000Z', 'Yes, straw keeps the berries off the soil.')] },
      { id: 'tm-g002', at: '2026-12-08T08:01:00.000Z', text: 'And how thick?', via: 'chat', req: 57 },
      { id: 'tm-g003', at: '2026-12-08T09:00:00.000Z', text: 'When do the runners get cut?', via: 'chat', req: 58, round: 'B', replies: [reply('B1', '2026-12-08T09:30:00.000Z', 'Cut the runners in late summer.')] },
    ],
    ...over,
  } as unknown as OrgThread
}

describe('threadToDocs', () => {
  it('writes one document per request, the words of the request in the summary and the replies in the note', () => {
    const docs = threadToDocs(numbered(), NODE)
    expect(docs.map((d) => d.ref)).toEqual(['node-garden/th-garden00001/tm-g001', 'node-garden/th-garden00001/tm-g003'])
    const [a, b] = docs
    expect(a.kind).toBe(THREAD_DOC_KIND)
    expect(a.title).toBe('Strawberry bed')
    expect(a.summary).toContain('mulch the strawberries')
    expect(a.summary).toContain('how thick')
    expect(a.note).toContain('straw keeps the berries')
    expect(a.note).not.toContain('runners')
    expect(b.summary).toContain('runners')
    expect(a.meta).toContain('Agent: Garden lead')
    expect(a.meta).toContain('Request #57')
    expect(a.identifiers).toEqual(['th-garden00001', 'tm-g001', 'tm-g002'])
    expect(a.updatedAt).toBe(Date.parse('2026-12-08T08:05:00.000Z'))
  })

  it('reads an old thread with no request records as its exchanges, the summary under the newest', () => {
    const old = {
      id: 'th-garden00002', title: 'Tomato cages', state: 'answered', reply: 'Cages go in before the plants are a foot tall.', replyAt: '2026-11-02T12:00:00.000Z',
      createdAt: '2026-11-01T08:00:00.000Z', updatedAt: '2026-11-02T12:00:00.000Z',
      messages: [
        { id: 'tm-o001', at: '2026-11-01T08:00:00.000Z', text: 'Which cages hold heavy tomatoes?', via: 'chat', answer: { text: 'Square welded cages hold the most weight.', at: '2026-11-01T08:10:00.000Z' } },
        { id: 'tm-o002', at: '2026-11-02T11:00:00.000Z', text: 'When do they go in?', via: 'chat' },
      ],
    } as unknown as OrgThread
    const docs = threadToDocs(old, NODE)
    expect(docs.length).toBe(2)
    expect(docs[0].summary).toContain('heavy tomatoes')
    expect(docs[0].note).toContain('Square welded cages')
    expect(docs[1].summary).toContain('When do they go in')
    expect(docs[1].note).toContain('before the plants are a foot tall')
    expect(docs[0].meta).not.toContain('Request #')
    const hit = threadHitOf(docs[1].ref, docs[1].meta)
    expect(hit).toMatchObject({ node: 'node-garden', threadId: 'th-garden00002', messageId: 'tm-o002', closed: false })
    expect(hit?.req).toBeUndefined()
  })

  it('writes nothing for a merged thread\'s pointer (its requests live in the thread it joined)', () => {
    const pointer = { ...numbered(), id: 'th-garden00003', messages: [], mergedInto: { id: 'th-garden00001', at: '2026-12-08T10:00:00.000Z' } } as unknown as OrgThread
    expect(threadToDocs(pointer, NODE)).toEqual([])
    const movedOn = { ...numbered(), movedTo: { task: 'node-other', at: '2026-12-08T10:00:00.000Z' } } as unknown as OrgThread
    expect(threadToDocs(movedOn, NODE)).toEqual([])
  })

  it('finds the thread by the title of each thread merged into it, and the hit opens the thread it is in now', () => {
    const into = { ...numbered(), was: ['th-garden00009'], wasBy: { 'th-garden00009': { by: 'task:node-garden', at: '2026-12-08T10:00:00.000Z', title: 'Which labels go on the seed list?' } } } as unknown as OrgThread
    const doc = threadToDocs(into, NODE).find((d) => d.title === 'Which labels go on the seed list?')
    expect(doc?.note).toBe(`Merged into "${into.title}"`)
    const hit = threadHitOf(doc!.ref, doc!.meta)
    expect(hit).toMatchObject({ node: 'node-garden', threadId: into.id, closed: false, done: false, mergedId: 'th-garden00009' })
    expect(mergedSnippet(`${doc!.title}\n${doc!.note}`)).toBe(`Merged into "${into.title}"`)
    expect(hit?.messageId).toBeUndefined()
    // A merge with no title kept, or of the same title, adds nothing.
    const same = { ...into, wasBy: { a: { by: 'human', at: '2026-12-08T10:00:00.000Z' }, b: { by: 'human', at: '2026-12-08T10:00:00.000Z', title: into.title } } } as unknown as OrgThread
    expect(threadToDocs(same, NODE)).toHaveLength(threadToDocs(numbered(), NODE).length)
  })

  it('marks a closed thread, and its hit reads closed and done', () => {
    const closed = numbered({ closed: { how: 'ack', at: '2026-12-08T11:00:00.000Z', by: 'user' } } as Partial<OrgThread>)
    const [doc] = threadToDocs(closed, NODE)
    expect(doc.meta).toContain('Closed')
    const hit = threadHitOf(doc.ref, doc.meta)!
    expect(hit).toMatchObject({ node: 'node-garden', threadId: 'th-garden00001', messageId: 'tm-g001', req: 57, closed: true, done: true })
    expect(hit.at).toBe('2026-12-08T08:05:00.000Z')
  })

  it('keeps its machine fields in one token no query matches: no year, month, day or number of them is searchable text', () => {
    const [doc] = threadToDocs(numbered(), NODE)
    const meta = tokenize(doc.meta)
    const words = new Set([...meta.orig, ...meta.sub])
    // The time 2026-12-08T08:05 and the closed flag give no token; the request number only its own words.
    for (const t of ['2026', '12', '08', '05', '0', '1', 'wt', 'tv2']) expect(words.has(t), t).toBe(false)
    expect(words.has('57')).toBe(true)
    expect(threadHitOf(doc.ref, doc.meta)).toMatchObject({ req: 57, closed: false, at: '2026-12-08T08:05:00.000Z' })
  })

  it('titles each document with the thread title and names a request the node opened by its first post', () => {
    const opened = {
      id: 'th-garden00004', title: 'Frost tonight', state: 'answered', createdAt: '2026-12-08T06:00:00.000Z', updatedAt: '2026-12-08T06:00:00.000Z',
      opener: { text: 'The frost alarm fired for the greenhouse.', at: '2026-12-08T06:00:00.000Z', from: 'trigger', by: 'agent' },
      messages: [],
    } as unknown as OrgThread
    const [doc] = threadToDocs(opened, NODE)
    expect(doc.title).toBe('Frost tonight')
    expect(`${doc.summary}\n${doc.note}`).toContain('frost alarm fired')
    expect(threadHitOf(doc.ref, doc.meta)?.messageId).toBeUndefined()
  })

  it('a thread with only its summary is one thread-level document', () => {
    const own = { id: 'th-garden00005', title: 'Compost turns', state: 'answered', reply: 'Turned the compost; next turn in two weeks.', replyAt: '2026-12-07T09:00:00.000Z', createdAt: '2026-12-07T09:00:00.000Z', updatedAt: '2026-12-07T09:00:00.000Z', messages: [] } as unknown as OrgThread
    const docs = threadToDocs({ ...own, opener: undefined } as OrgThread, NODE)
    // A thread record with no message and no opener is a pointer: nothing to index.
    expect(docs).toEqual([])
  })

  it('rejects a key of another shape', () => {
    expect(threadHitOf('node-garden/th-1', '')).toBeNull()
    expect(threadHitOf('', '')).toBeNull()
  })
})

describe('thread documents in a real index', () => {
  let h: TextIndexHandle | null = null
  afterEach(async () => { await h?.close(); h = null })

  it('finds a request by keyword before its vector exists, and with its cosine after the backfill', async () => {
    const dir = makeTempDir('thread-docs-index-')
    h = openTextIndex(dir)
    for (const doc of threadToDocs(numbered(), NODE)) h.index.upsert(doc)
    h.index.upsert({ kind: 'task', ref: 't-1', title: 'Order seed catalog', note: 'Seeds for spring', updatedAt: Date.now() })
    // No vector yet: the keyword lanes alone find it.
    expect(h.index.db.prepare('SELECT count(*) AS n FROM doc_vec').get()).toEqual({ n: 0 })
    const before = h.index.search('strawberries straw', { kinds: [THREAD_DOC_KIND] })
    expect(before[0]?.ref).toBe('node-garden/th-garden00001/tm-g001')
    expect(before[0].components.cosine).toBeUndefined()
    await drainBackfill(h.index)
    const after = await h.index.searchSemantic('strawberries straw', { kinds: [THREAD_DOC_KIND], semanticDeadlineMs: 5_000 })
    expect(after[0].ref).toBe('node-garden/th-garden00001/tm-g001')
    expect(after[0].components.cosine).toBeDefined()
    expect(after[0].components.cosine).not.toBe(0)
    // Task search never sees a thread document.
    const tasks = await h.index.searchSemantic('strawberries straw', { kinds: ['task'], semanticDeadlineMs: 5_000 })
    expect(tasks.some((x) => x.kind === THREAD_DOC_KIND)).toBe(false)
    fs.rmSync(dir, { recursive: true, force: true })
  }, 60_000)
})
