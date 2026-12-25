/**
 * The search copy's `embed` step: a follower embeds for the leader (search-embed-follower.ts), and
 * the leader asks it (search-embed-leader.ts). The follower here is a real index on the text
 * fixture's worker; the way to it carries only what JSON carries.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { createSearchIndex, type SearchIndex } from '../../../src/lib/hybrid-search/index.js'
import { embedSpaceOf, type EmbedSpace } from '../../../src/lib/hybrid-search/embed-elsewhere.js'
import { createFollowerEmbed, PASSAGE_MIN_TOTAL_MB, QUERY_QUIET_MS, type FollowerEmbedDeps } from '../../../src/core/replication/search-embed-follower.js'
import { createSearchEmbedLeader, type EmbedFollowerStatus, type SearchEmbedLeaderDeps } from '../../../src/core/replication/search-embed-leader.js'
import { searchCopyFilterFor } from '../../../src/core/replication/search-copy-filter.js'
import { hostPrivacyOf } from '../../../src/core/replication/host-private.js'
import { _resetRoundOutagesForTesting } from '../../../src/core/replication/round-outage.js'
import { SEND_WITHDRAWN } from '../../../src/core/replication/send-withdrawn.js'
import type { ReplicaTarget } from '../../../src/core/replication/replica-targets.js'
import type { CloudReplicaReply } from '../../../src/core/cloud-ingest.js'
import { drainBackfill, makeTempDir } from '../../lib/text-embed-index.js'
import textVecFixture from '../../lib/fixtures/text-vec.cjs'

const { textVec } = textVecFixture as { textVec: (text: string) => Int8Array }
const wire = (v: Int8Array) => Buffer.from(v).toString('base64')
/** What a leader compares a follower with (left out of `sent`), and a follower's right answer. */
const KNOWN = { kind: 'task', ref: '22222222-2222-4222-8222-222222222222', text: 'known here', vec: textVec('known here') }
const right = (body: Record<string, unknown>, more: Record<string, unknown> = {}): CloudReplicaReply => ({ ok: true, reply: { ok: true, vectors: (body.texts as string[]).map((t) => wire(textVec(t))), ...more } })

const TEXT_WORKER = new URL('../../lib/fixtures/text-embed-worker.cjs', import.meta.url).pathname
const HOME = '/Users/someone/.open-walnut'
const MODEL = { modelId: 'fake/text:{}', dims: 4, queryPrefix: 'q: ' }
const SPACE: EmbedSpace = embedSpaceOf(MODEL)

let dir = ''
let copy: SearchIndex
let clock = 0
beforeEach(() => {
  dir = makeTempDir('wn-search-embed-')
  copy = createSearchIndex({ dbPath: path.join(dir, 'copy.sqlite'), embedder: { ...MODEL, workerPath: TEXT_WORKER } })
  clock = 1_000_000_000_000
  _resetRoundOutagesForTesting()
})
afterEach(async () => {
  await copy.stopEmbedder().catch(() => {})
  copy.close()
  rmSync(dir, { recursive: true, force: true })
})

const follower = (over: Partial<FollowerEmbedDeps> = {}) =>
  createFollowerEmbed({ index: async () => copy, totalMb: () => 16_000, cpus: () => 8, shedding: () => false, ...over })
const embedBody = (role: 'query' | 'passage', texts: string[], space: unknown = SPACE) => ({ op: 'embed', kind: 'search', role, texts, space })

describe('the follower', () => {
  it('answers a query and passages with its own embedder\'s vectors', async () => {
    const step = follower()
    const bytes = (v: Int8Array) => Buffer.from(v).toString('base64')
    expect(await step(embedBody('query', ['lantern']))).toMatchObject({ ok: true, cold: true, vectors: [bytes((await copy.embedForOthers.query('lantern', 20_000))!)] })
    const later = follower({ now: () => Date.now() + QUERY_QUIET_MS })
    const r = await later(embedBody('passage', ['one', 'two']))
    expect(r).toMatchObject({ ok: true, vectors: [bytes(await copy.embedForOthers.passage('one')), bytes(await copy.embedForOthers.passage('two'))] })
    expect(r).not.toHaveProperty('restMs')
  })

  it('refuses, each with its own word', async () => {
    const no = async (over: Partial<FollowerEmbedDeps>, body: Record<string, unknown> = embedBody('passage', ['x'])) => (await follower(over)(body) as { error?: string }).error
    expect(await no({ index: async () => null })).toBe('search_copy_off')
    for (const other of [{ ...SPACE, model: 'other/model' }, { ...SPACE, dims: 8 }, { ...SPACE, dtype: 'fp16' }, { ...SPACE, pooling: 'last' }, { ...SPACE, queryPrefix: '' }, null]) {
      expect(await no({}, embedBody('query', ['x'], other)), JSON.stringify(other)).toBe('embed_other_model')
    }
    expect(await no({ shedding: () => true })).toBe('embed_shedding')
    expect(await no({ totalMb: () => PASSAGE_MIN_TOTAL_MB - 1 })).toBe('embed_no_memory')
    for (const bad of [[], [''], ['x'.repeat(2_001)], Array(17).fill('x'), [7]]) expect(await no({}, embedBody('passage', bad as string[]))).toBe('bad_texts')
    expect(copy.embedShortTexts.running()).toEqual({ query: false, passage: false })
    await copy.suspendEmbedder()
    expect(await no({})).toBe('embed_shedding')
  })

  it('lets its own user\'s query go first: no batch near one, and a batch ends for one', async () => {
    await copy.searchSemantic('his own search', { semanticDeadlineMs: 20_000 })
    expect(await follower()(embedBody('passage', ['x']))).toMatchObject({ ok: false, error: 'embed_busy' })
    // Quiet by now; he searches again while the first text of the batch is embedded.
    let quiet = true
    const real = copy.embedForOthers
    const watched = { ...copy, embedForOthers: { ...real, lastQueryAt: () => (quiet ? 0 : Date.now()), passage: async (t: string) => { const v = await real.passage(t); quiet = false; return v } } } as SearchIndex
    const r = await follower({ index: async () => watched })(embedBody('passage', ['a', 'b', 'c'])) as { vectors: string[] }
    expect(r.vectors).toHaveLength(1)
  })

  it('takes one batch at a time and a few queries, and asks a small box\'s leader to rest', async () => {
    const waiting: Array<() => void> = []
    const held = { ...copy, embedForOthers: { ...copy.embedForOthers, lastQueryAt: () => 0,
      query: () => new Promise<Int8Array>((r) => waiting.push(() => r(new Int8Array(4).fill(1)))),
      passage: () => new Promise<Int8Array>((r) => waiting.push(() => { clock += 400; r(new Int8Array(4).fill(1)) })) } } as SearchIndex
    const step = follower({ index: async () => held, cpus: () => 2, now: () => clock })
    const batch = step(embedBody('passage', ['a']))
    await expect.poll(() => waiting.length).toBe(1)
    expect(await step(embedBody('passage', ['b']))).toMatchObject({ error: 'embed_busy' })
    waiting.splice(0).forEach((go) => go())
    expect(await batch).toMatchObject({ ok: true, ms: 400, restMs: 400 })
    const queries = [1, 2, 3, 4].map(() => step(embedBody('query', ['q'])))
    await expect.poll(() => waiting.length).toBe(4)
    expect(await step(embedBody('query', ['q']))).toMatchObject({ error: 'embed_busy' })
    waiting.splice(0).forEach((go) => go())
    for (const q of queries) expect(await q).toMatchObject({ ok: true })
  })

  it('says of a query it could not answer in time whether its model was loaded', async () => {
    const late = (loaded: boolean) => ({ ...copy, embedShortTexts: { ...copy.embedShortTexts, running: () => ({ query: loaded, passage: false }) },
      embedForOthers: { ...copy.embedForOthers, query: async () => null } }) as SearchIndex
    expect(await follower({ index: async () => late(false) })(embedBody('query', ['q']))).toMatchObject({ error: 'embed_busy', cold: true })
    expect(await follower({ index: async () => late(true) })(embedBody('query', ['q']))).not.toHaveProperty('cold')
  })
})

interface Sent { to: string; body: Record<string, unknown>; direct?: boolean }
let sent: Sent[] = []
beforeEach(() => { sent = [] })
const target = (id: string, post?: (body: Record<string, unknown>) => Promise<CloudReplicaReply>): ReplicaTarget => ({
  id, kind: id === 'companion' ? 'companion' : 'host', label: id, available: async () => true,
  post: async (payload, opts) => {
    const body = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
    if ((body.texts as string[])[0] !== KNOWN.text) sent.push({ to: id, body, direct: opts?.direct })
    if (post) return post(body)
    const r = await follower({ now: () => Date.now() + QUERY_QUIET_MS })(body)
    return r.ok ? { ok: true, reply: r } : { ok: false, outcome: 'failed', status: r.status, error: r.error, body: r }
  },
})
/** An older build: its route knows no such step. */
const older = async (): Promise<CloudReplicaReply> => ({ ok: false, outcome: 'failed', status: 400, error: 'unknown_op' })

const PRIVATE = '11111111-1111-4111-8111-111111111111'
const PUBLIC = '22222222-2222-4222-8222-222222222222'
function leader(targets: ReplicaTarget[], over: Partial<SearchEmbedLeaderDeps> & { statusOf?: (t: ReplicaTarget) => Partial<EmbedFollowerStatus> } = {}) {
  const { statusOf, ...rest } = over
  const privacy = hostPrivacyOf([{ id: PRIVATE, sync_hold: 'local' } as never, { id: PUBLIC } as never], [])
  return createSearchEmbedLeader({
    targets: () => targets,
    statuses: () => targets.map((t) => ({ id: t.id, state: 'ready', cpus: 4, totalMb: 16_000, ...statusOf?.(t) })),
    off: async () => false,
    filterFor: (t) => searchCopyFilterFor({ privacy: async () => privacy, notePrefix: 'note:~/notes/', keep: async () => ({ notes: true, memory: true, skills: true, notesExclude: ['diary'] }) }, t),
    storedPassages: async (_limit, allow) => [KNOWN].filter(allow),
    takesBackground: async () => true,
    home: HOME, now: () => clock, sleep: async (ms) => { clock += ms },
    ...rest,
  })
}
const doc = (ref: string, kind = 'task') => ({ kind, ref })

describe('the leader', () => {
  it('sends a query to the companion alone, and a private doc\'s text to no host', async () => {
    const l = leader([target('host:big'), target('companion')], { statusOf: (t) => ({ cpus: t.id === 'companion' ? 2 : 48 }) })
    expect(await l.query('where is the lantern', SPACE)).toMatchObject({ by: 'companion' })
    expect(sent.map((s) => [s.to, s.direct])).toEqual([['companion', true]])
    sent = []
    expect(await l.passages(['open text'], doc(PUBLIC), SPACE)).toMatchObject({ by: 'host:big' })
    // Passages wait behind no upload either.
    expect(sent.at(-1)!.direct).toBe(true)
    expect(await l.passages(['secret text'], doc(PRIVATE), SPACE)).toMatchObject({ by: 'companion' })
    expect(sent.filter((s) => s.to === 'host:big').map((s) => s.body.texts)).toEqual([['open text']])
    // The host alone: the private doc waits, and nothing is sent.
    sent = []
    const alone = leader([target('host:big')])
    expect(alone.queryReady(Infinity)).toBe(false)
    expect(await alone.query('where', SPACE)).toBeNull()
    expect(await alone.passages(['secret text'], doc(PRIVATE), SPACE)).toBe('kept')
    // A note the user's choice leaves out of the copy, and a file outside the data home: neither.
    expect(await alone.passages(['x'], doc(`${HOME}/notes/diary/a.md`, 'note'), SPACE)).toBe('kept')
    expect(await alone.passages(['x'], doc('/elsewhere/a.md', 'note'), SPACE)).toBe('kept')
    expect(sent).toEqual([])
  })

  it('leaves an older follower alone for this step, and asks none whose copy is off', async () => {
    const l = leader([target('companion', older)])
    expect(await l.query('q', SPACE)).toBeNull()
    expect(l.queryReady(Infinity)).toBe(false)
    expect(l.passagesReady()).toBe(false)
    expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toBeNull()
    expect(sent).toHaveLength(1)
    for (const state of ['off', 'memory', 'model', 'unsupported', 'unavailable', 'error']) {
      expect(leader([target('companion')], { statusOf: () => ({ state }) }).queryReady(Infinity), state).toBe(false)
    }
    sent = []
    const off = leader([target('companion')], { off: async () => true })
    expect(await off.query('q', SPACE)).toBeNull()
    expect(await off.passages(['x'], doc(PUBLIC), SPACE)).toBeNull()
    expect(sent).toEqual([])
  })

  it('rests a follower that fails, longer each time, and comes back to it', async () => {
    let up = false
    const c = target('companion')
    const l = leader([{ ...c, post: async (p, o) => (up ? c.post(p, o) : { ok: false, outcome: 'failed', error: 'boom' }) }])
    expect(await l.query('q', SPACE)).toBeNull()
    expect(l.queryReady(Infinity)).toBe(false)
    clock += 30_000
    expect(l.queryReady(Infinity)).toBe(true)
    expect(await l.query('q', SPACE)).toBeNull()
    clock += 30_000
    expect(l.queryReady(Infinity)).toBe(false)
    clock += 30_000
    up = true
    expect(await l.query('q', SPACE)).toMatchObject({ by: 'companion' })
    await expect.poll(() => l.passagesReady()).toBe(true)
  })

  it('takes a follower slower than the caller\'s wait for no answer to that caller only', async () => {
    const l = leader([target('companion', async (body) => { clock += 800; return right(body) })])
    for (let i = 0; i < 3; i++) { expect(l.queryReady(150)).toBe(true); await l.query(`q${i}`, SPACE) }
    expect(l.queryReady(150)).toBe(false)
    expect(l.queryReady(2_500)).toBe(true)
  })

  it('stores nothing from a follower whose vectors differ, and goes on with one whose vectors agree', async () => {
    const src = createSearchIndex({ dbPath: path.join(dir, 'leader.sqlite'), embedder: { ...MODEL, workerPath: TEXT_WORKER } })
    try {
      src.upsert({ kind: 'task', ref: PUBLIC, title: 'Known here already', updatedAt: 1 })
      await drainBackfill(src)
      const wrong = target('host:other', async (body) => ({ ok: true, reply: { ok: true, vectors: (body.texts as string[]).map(() => Buffer.from([127, 0, 0, 0]).toString('base64')) } }))
      const l = leader([wrong, target('companion')], { storedPassages: src.storedPassages, statusOf: (t) => ({ cpus: t.id === 'companion' ? 2 : 48 }) })
      expect(await l.passages(['new text'], doc(PUBLIC), SPACE)).toMatchObject({ by: 'companion' })
      expect(sent.map((s) => [s.to, s.body.texts])).toEqual([
        ['host:other', ['Known here already']], ['companion', ['Known here already']], ['companion', ['new text']],
      ])
      sent = []
      await l.passages(['more'], doc(PUBLIC), SPACE)
      expect(sent.map((s) => s.to)).toEqual(['companion'])
    } finally {
      await src.stopEmbedder(); src.close()
    }
  })

  it('measures each follower once, the biggest first, and then sends to the fastest', async () => {
    const taking = (ms: number) => async (body: Record<string, unknown>) => { clock += ms; return right(body) }
    const l = leader([target('companion', taking(900)), target('host:busy', taking(20_000))], { statusOf: (t) => ({ cpus: t.id === 'companion' ? 2 : 48 }) })
    for (let i = 0; i < 4; i++) await l.passages(['x'], doc(PUBLIC), SPACE)
    expect(sent.map((s) => s.to)).toEqual(['host:busy', 'companion', 'companion', 'companion'])
  })

  it('has one batch in flight, and waits out the rest a small box asked for', async () => {
    const l = leader([target('companion', async (body) => right(body, { restMs: 5_000 }))])
    const first = l.passages(['a'], doc(PUBLIC), SPACE)
    expect(await l.passages(['b'], doc(PUBLIC), SPACE)).toBe('busy')
    expect(await first).toMatchObject({ by: 'companion' })
    const before = clock
    await l.passages(['b'], doc(PUBLIC), SPACE)
    expect(clock - before).toBe(5_000)
  })

  it('sends no text of a doc that was kept local while the follower was compared', async () => {
    let kept = false
    const l = leader([target('host:big', async (body) => { kept = true; return right(body) })], {
      filterFor: async () => ({ mayHold: () => !kept }),
    })
    expect(await l.passages(['secret now'], doc(PUBLIC), SPACE)).toBe('kept')
    expect(sent).toEqual([])
  })

  it('embeds nothing on a follower it can compare with nothing, and looks again', async () => {
    let known: typeof KNOWN[] = []
    const l = leader([target('companion', async (body) => right(body))], { storedPassages: async () => known })
    expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toBeNull()
    expect(sent).toEqual([])
    expect(l.passagesReady()).toBe(false)
    expect(l.queryReady(Infinity)).toBe(true)
    // Nothing again: the next look is later, at most 10 minutes away.
    const waits: number[] = []
    for (let i = 0; i < 6; i++) {
      const since = clock
      while (!l.passagesReady()) clock += 10_000
      waits.push((clock - since) / 60_000)
      await l.passages(['x'], doc(PUBLIC), SPACE)
    }
    expect(waits).toEqual([1, 2, 4, 8, 10, 10])
    known = [KNOWN]
    clock += 10 * 60_000
    expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toMatchObject({ by: 'companion' })
  })

  it('gives passages to no host without the always-on tag, however fast, and asks again before each batch', async () => {
    const tags = new Map<string, boolean | Error>([['host:laptop', false], ['host:kept-on', true], ['host:silent', new Error('its card could not be read')]])
    const l = leader([target('host:laptop'), target('host:silent'), target('host:kept-on')], {
      statusOf: (t) => ({ cpus: t.id === 'host:kept-on' ? 2 : 48 }),
      takesBackground: async (t) => { const v = tags.get(t.id)!; if (v instanceof Error) throw v; return v },
    })
    const all: string[] = []
    const seen = () => { all.push(...sent.map((s) => s.to)); sent = [] }
    // Not read yet is a no; the first look reads it.
    expect(l.passagesReady()).toBe(false)
    await expect.poll(() => l.passagesReady()).toBe(true)
    for (let i = 0; i < 3; i++) { expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toMatchObject({ by: 'host:kept-on' }); seen() }
    tags.set('host:kept-on', false)
    expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toBeNull()
    expect(l.passagesReady()).toBe(false)
    seen()
    expect(new Set(all)).toEqual(new Set(['host:kept-on']))
  })

  it('compares a follower again after a day, and when it is another machine', async () => {
    let compared = 0
    let cpus = 2
    const l = leader([target('companion', async (body) => { if ((body.texts as string[])[0] === KNOWN.text) compared++; return right(body) })], { statusOf: () => ({ cpus }) })
    const embed = () => l.passages(['x'], doc(PUBLIC), SPACE)
    await embed(); await embed()
    expect(compared).toBe(1)
    cpus = 8
    await embed()
    expect(compared).toBe(2)
    clock += 24 * 60 * 60_000
    await embed()
    expect(compared).toBe(3)
  })

  it('keeps over a restart that a follower\'s vectors differ, for a day and for the machine and model it was', async () => {
    let compared = 0
    let cpus = 2
    let kept: string | null = null
    const other = target('companion', async (body) => {
      if ((body.texts as string[])[0] === KNOWN.text) compared++
      return { ok: true, reply: { ok: true, vectors: (body.texts as string[]).map(() => Buffer.from([127, 0, 0, 0]).toString('base64')) } }
    })
    // Each call is a new process: only `kept` is left of the one before.
    const start = (space = SPACE, verdicts: SearchEmbedLeaderDeps['verdicts'] = { read: () => kept, write: (v) => { kept = v } }) =>
      leader([other], { statusOf: () => ({ cpus }), verdicts }).passages(['x'], doc(PUBLIC), space)
    expect(await start()).toBeNull()
    clock += 23 * 60 * 60_000
    expect(await start()).toBeNull()
    expect(compared).toBe(1)
    // The day runs from the comparison, not from the last start.
    clock += 60 * 60_000
    await start()
    expect(compared).toBe(2)
    cpus = 8
    await start()
    expect(compared).toBe(3)
    await start(embedSpaceOf({ ...MODEL, modelId: 'fake/other:{}' }))
    expect(compared).toBe(4)
    // What cannot be read or written costs a comparison, never the batch.
    for (const read of [() => 'not json', () => 'null', () => '{"companion":null}', () => { throw new Error('index closed') }]) {
      const before = compared
      expect(await start(SPACE, { read, write: () => { throw new Error('index closed') } })).toBeNull()
      expect(compared).toBe(before + 1)
    }
  })

  it('keeps each follower\'s own verdict, and rests only for what is left of its day', async () => {
    const compared: string[] = []
    let kept: string | null = null
    const other = (id: string) => target(id, async (body) => {
      if ((body.texts as string[])[0] === KNOWN.text) compared.push(id)
      return { ok: true, reply: { ok: true, vectors: (body.texts as string[]).map(() => Buffer.from([127, 0, 0, 0]).toString('base64')) } }
    })
    const both = [other('companion'), other('host:server')]
    const start = () => leader(both, { verdicts: { read: () => kept, write: (v) => { kept = v } } })
    await start().passages(['x'], doc(PUBLIC), SPACE)
    expect([...compared].sort()).toEqual(['companion', 'host:server'])
    clock += 23 * 60 * 60_000
    const later = start()
    await later.passages(['x'], doc(PUBLIC), SPACE)
    expect(compared).toHaveLength(2)
    // The same process goes past the end of the day: compared again then, not a day after its own start.
    clock += 60 * 60_000
    await later.passages(['x'], doc(PUBLIC), SPACE)
    expect(compared).toHaveLength(4)
  })

  it('goes on to the next follower when the first has no room, and is busy only when all are', async () => {
    const full = async (): Promise<CloudReplicaReply> => ({ ok: false, outcome: 'failed', status: 409, error: 'embed_busy', body: { retryMs: 60_000 } })
    const size = { statusOf: (t: ReplicaTarget) => ({ cpus: t.id === 'companion' ? 2 : 48 }) }
    const l = leader([target('host:big', full), target('companion')], size)
    for (let i = 0; i < 2; i++) expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toMatchObject({ by: 'companion' })
    expect(await leader([target('host:big', full), target('companion', full)], size).passages(['x'], doc(PUBLIC), SPACE)).toBe('busy')
    // A busy one that may not hold the doc has no say in it.
    expect(await leader([target('host:big', full)]).passages(['x'], doc(PRIVATE), SPACE)).toBe('kept')
  })
})

describe('a text that ends the follower\'s passage worker', () => {
  let crashing: SearchIndex
  const crashModel = { modelId: 'fake/text:' + JSON.stringify({ crashOn: 'POISON' }), dims: 4, queryPrefix: 'q: ' }
  const crashSpace = embedSpaceOf(crashModel)
  beforeEach(() => { crashing = createSearchIndex({ dbPath: path.join(dir, 'crashing.sqlite'), embedder: { ...crashModel, workerPath: TEXT_WORKER } }) })
  afterEach(async () => { await crashing.stopEmbedder().catch(() => {}); crashing.close() })
  const box = (): ReplicaTarget => {
    const step = follower({ index: async () => crashing, now: () => Date.now() + QUERY_QUIET_MS })
    return target('companion', async (body) => {
      const r = await step(body)
      return r.ok ? { ok: true, reply: r } : { ok: false, outcome: 'failed', status: r.status, error: r.error, body: r }
    })
  }

  it('rests its passages alone, is left for the pass after two failures, and never closes the worker', async () => {
    const l = leader([box()])
    const pass = async (): Promise<unknown[]> => {
      const got: unknown[] = []
      // The walk holds at a doc nobody took (null) and asks for it again after the rest.
      for (let i = 0; i < 5; i++) {
        const r = await l.passages(['POISON'], doc('poison'), crashSpace)
        got.push(r)
        expect(l.queryReady(Infinity)).toBe(true)
        // Known to be the text's fault, its follower rests no longer.
        expect(l.passagesReady()).toBe(r === 'kept')
        if (r !== null) break
        clock += 30_000
      }
      return got
    }
    expect(await pass()).toEqual([null, 'kept'])
    // Left for the rest of this pass without another try; the docs after it are embedded, with no wait.
    const tries = () => sent.filter((s) => (s.body.texts as string[])[0] === 'POISON').length
    expect(await l.passages(['POISON'], doc('poison'), crashSpace)).toBe('kept')
    expect(tries()).toBe(2)
    expect(await l.passages(['fine'], doc('fine'), crashSpace)).toMatchObject({ by: 'companion' })
    // Each later pass, an hour on, tries it once, with no other doc between: the worker is still there after five.
    for (let i = 0; i < 4; i++) { clock += 60 * 60_000; expect(await pass()).toEqual(['kept']) }
    expect(tries()).toBe(6)
    expect(await l.passages(['fine too'], doc('fine'), crashSpace)).toMatchObject({ by: 'companion' })
  })

  it('gets past a whole screen of docs that each end the worker slowly', async () => {
    const l = leader([target('companion', async (body) => {
      if (!(body.texts as string[])[0]!.startsWith('POISON')) return right(body)
      clock += 60_000
      return { ok: false, outcome: 'failed', status: 409, error: 'embed_failed' }
    })])
    const screen = Array.from({ length: 16 }, (_, i) => `POISON ${i}`)
    // The walk starts the screen from its first doc again after a hold, and after its slice's 15 s are
    // spent; it goes on once a slice reaches the screen's end.
    const pass = async (): Promise<boolean> => {
      const start = clock
      for (const text of screen) {
        if (clock - start >= 15_000 || await l.passages([text], doc(text), SPACE) === null) return false
      }
      return true
    }
    const from = clock
    while (!await pass()) {
      clock += 30_000
      expect(clock - from, 'the screen still holds the walk').toBeLessThan(12 * 3600_000)
    }
    expect(await l.passages(['fine'], doc('fine'), SPACE)).toMatchObject({ by: 'companion' })
    // Never for good: an hour later at most, each is tried again.
    for (let i = 0; i < 6; i++) {
      const tries = sent.length
      clock += 60 * 60_000
      await l.passages([screen[0]!], doc(screen[0]!), SPACE)
      expect(sent.length).toBe(tries + 1)
    }
  })

  it('a worker closed after crashes says it is unavailable, which rests its passages alone', async () => {
    const step = follower({ index: async () => crashing, now: () => Date.now() + QUERY_QUIET_MS })
    for (let i = 0; i < 3; i++) expect(await step(embedBody('passage', ['POISON'], crashSpace))).toMatchObject({ error: 'embed_failed' })
    expect(await step(embedBody('passage', ['fine'], crashSpace))).toMatchObject({ error: 'embed_unavailable' })
    const l = leader([box()])
    expect(await l.passages(['fine'], doc(PUBLIC), crashSpace)).toBeNull()
    expect(l.passagesReady()).toBe(false)
    expect(await l.query('q', crashSpace)).toMatchObject({ by: 'companion' })
  })

  it('a fault of the way there rests both', async () => {
    const l = leader([target('companion', async () => ({ ok: false, outcome: 'failed', error: 'connection reset' }))])
    expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toBeNull()
    expect(l.queryReady(Infinity)).toBe(false)
  })
})

describe('what a wait or a failed read leaves', () => {
  it('sends no text of a doc the user took out while its batch waited, and asks last thing before each send', async () => {
    let kept = false
    const events: string[] = []
    let restMs = 0
    const l = leader([target('companion', async (body) => { events.push('sent'); return right(body, { restMs }) })], {
      filterFor: async () => { events.push('asked'); return { mayHold: () => !kept } },
      sleep: async (ms) => { events.push('waited'); clock += ms; kept = true },
    })
    restMs = 5_000
    kept = false
    // Compared, then paced: he takes the doc out during that wait.
    expect(await l.passages(['now private'], doc(PUBLIC), SPACE)).toMatchObject({ by: 'companion' })
    for (let i = 0; i < events.length; i++) if (events[i] === 'sent') expect(events[i - 1]).toBe('asked')
    sent = []
    expect(await l.passages(['now private'], doc(PUBLIC), SPACE)).toBe('kept')
    expect(events).toContain('waited')
    expect(sent).toEqual([])
  })

  it('sends no text of a doc that was taken out while the way to a host opened, a compared one neither', async () => {
    const written: string[][] = []
    const notHeld = new Set<string>()
    let during: () => void = () => {}
    // As core/host-server/manager.ts posts: the stream opens first, then it asks, then it writes.
    const host: ReplicaTarget = { ...target('host:big'), post: async (payload, opts) => {
      during()
      if (opts?.stillMay && !await opts.stillMay()) return { ok: false, outcome: 'failed', error: SEND_WITHDRAWN }
      written.push(payload.texts as string[])
      return right(payload)
    } }
    const second = { kind: 'task', ref: 'second', text: 'known too', vec: textVec('known too') }
    const l = leader([host], { filterFor: async () => ({ mayHold: (key) => !notHeld.has(key) }), storedPassages: async (_n, allow) => [KNOWN, second].filter(allow) })
    during = () => { notHeld.add('task:second') }
    expect(await l.passages(['open text'], doc('fine'), SPACE)).toMatchObject({ by: 'host:big' })
    expect(written).toEqual([[KNOWN.text], ['open text']])
    during = () => { notHeld.add('task:now-private') }
    expect(await l.passages(['private text'], doc('now-private'), SPACE)).toBe('kept')
    expect(written).toHaveLength(2)
    // No fault of the follower's: it does not rest.
    expect(await l.passages(['more'], doc('fine'), SPACE)).toMatchObject({ by: 'host:big' })
  })

  it('asks nobody for 30 s after the filter could not be read, then again', async () => {
    let locked = true
    let asked = 0
    const l = leader([target('companion', async (body) => right(body))], {
      filterFor: async () => { asked++; if (locked) throw new Error('store locked'); return { mayHold: () => true } },
    })
    for (let i = 0; i < 10; i++) { expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toBeNull(); expect(l.passagesReady()).toBe(false); clock += 250 }
    expect(asked).toBe(1)
    locked = false
    clock += 30_000
    expect(await l.passages(['x'], doc(PUBLIC), SPACE)).toMatchObject({ by: 'companion' })
  })

  it('counts no answer within the whole wait as a slow one, and a refusal at once as nothing', async () => {
    let takes = 0
    let more: Record<string, unknown> = {}
    const l = leader([target('companion', async () => { clock += takes; return { ok: false, outcome: 'failed', status: 409, error: 'embed_busy', body: { retryMs: 1_000, ...more } } })])
    const three = async () => { for (let i = 0; i < 3; i++) await l.query(`q${i}`, SPACE) }
    await three()
    expect(l.queryReady(2_500)).toBe(true)
    takes = 20_000
    more = { cold: true }
    await three()
    expect(l.queryReady(2_500)).toBe(true)
    more = {}
    await three()
    expect(l.queryReady(2_500)).toBe(false)
    // A refusal at once (no room) does not make it fast again.
    takes = 0
    await l.query('q', SPACE)
    expect(l.queryReady(2_500)).toBe(false)
    // With no model here at all it is still asked: its answer serves the next search.
    expect(l.queryReady(Infinity)).toBe(true)
  })
})

describe('no text leaves around the copy rounds\' own rule', () => {
  const ROOT = path.resolve(import.meta.dirname, '../../..')
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : /\.ts$/.test(e.name) ? [path.join(d, e.name)] : []))
  const naming = (re: RegExp) => files(path.join(ROOT, 'src')).filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f)).sort()

  it('one module sends the step, and what decides who may hold a doc is one function', () => {
    expect(naming(/op: 'embed'/)).toEqual(['src/core/replication/search-embed-leader.ts'])
    // A caller hands the doc over, never a verdict: the filter runs inside.
    expect(readFileSync(path.join(ROOT, 'src/core/replication/search-embed-leader.ts'), 'utf8')).toContain('await deps.filterFor(target)')
    expect(naming(/\bcreateSearchEmbedLeader\(/)).toEqual(['src/core/replication/search-embed-leader.ts', 'src/core/replication/search-replica.ts'])
    for (const rule of [/\bsearchKeyKept\(/, /\bsearchKeyKeptFromHosts\(/]) {
      const definedIn = rule.source.includes('FromHosts') ? 'src/core/replication/host-private.ts' : 'src/core/replication/search-replica-keep.ts'
      expect(naming(rule)).toEqual([definedIn, 'src/core/replication/search-copy-filter.ts'].sort())
    }
  })
})
