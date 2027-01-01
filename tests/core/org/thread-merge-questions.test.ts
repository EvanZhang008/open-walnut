/**
 * The count of the questions that merges ended with no act of the user (thread-merge-questions.ts), on cards written by the code of that time:
 * tests/fixtures/merged-questions/cards.json is what its own doors stored (the base is commit d97139f332f, before a merge kept every open question).
 * Each loss is counted, what is no loss never is, an old one with no record left is unclear, and nothing is written. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merge-questions'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { countClosedUnread } from '../../../src/core/org/thread-closed-unread.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'

type Any = any
const CASES = JSON.parse(await fsp.readFile(new URL('../../fixtures/merged-questions/cards.json', import.meta.url), 'utf-8')) as Array<{ name: string; nodes: Record<string, { threads: Any[] }> }>
const named = (name: string) => structuredClone(CASES.find((c) => c.name === name)!.nodes)
const DAY = 86_400_000, NOW = Math.max(...CASES.flatMap((c) => Object.values(c.nodes)).flatMap((f) => f.threads.map((t) => Date.parse(t.updatedAt)))) + 60_000
const only = (x: Record<string, unknown>) => Object.fromEntries(Object.entries(x).filter(([, v]) => v))

/** Each case as the old code left it: how many cards went away, the questions they brought by how each stands, and of the lost ones where and when. */
const WANT: Record<string, { merges: number; ends: object; lost: object }> = {
  'lost': { merges: 1, ends: { waiting: 1, lost: 1 }, lost: { open_cards: 1, last_7_days: 1 } },
  'two lost': { merges: 1, ends: { waiting: 1, lost: 2 }, lost: { open_cards: 2, last_7_days: 2 } },
  'lost, his words on the card that stays': { merges: 1, ends: { waiting: 2 }, lost: {} },
  'lost, then the card is closed': { merges: 1, ends: { ended_otherwise: 1, lost: 1 }, lost: { closed_cards: 1, last_7_days: 1 } },
  // The same words asked later under a new id: no record says it took the place of the lost one.
  'lost, then asked again in the same words': { merges: 1, ends: { waiting: 1, lost: 1 }, lost: { open_cards: 1, last_7_days: 1 } },
  'lost onto a card of the task above': { merges: 1, ends: { waiting: 1, lost: 1 }, lost: { open_cards: 1, last_7_days: 1 } },
  'answered before': { merges: 1, ends: { answered: 1, waiting: 1 }, lost: {} },
  'replaced before, by its id': { merges: 1, ends: { waiting: 1, ended_otherwise: 1 }, lost: {} },
  'one question each': { merges: 1, ends: { waiting: 1 }, lost: {} },
}

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(onDb)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  const put = async (nodes: Record<string, { threads: Any[] }>) => {
    for (const [id, file] of Object.entries(nodes)) {
      if (onDb) await writeThreadsFor(id, () => ({ file: file as Any, out: null }))
      else await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${id}.json`), JSON.stringify(file))
    }
  }
  const held = async (nodes: object) => JSON.stringify(await Promise.all(Object.keys(nodes).map(async (id) => (await readThreads(id)).threads)))
  const count = async (nodes: Record<string, { threads: Any[] }>, now = NOW) => {
    await put(nodes); const was = await held(nodes), { merge_questions: m } = await countClosedUnread(now)
    expect(await held(nodes), 'nothing is written').toBe(was)
    return m
  }

  it('the cases are those of the file', () => { expect(CASES.map((c) => c.name).sort()).toEqual(Object.keys(WANT).sort()) })

  it.each(Object.keys(WANT))('%s', async (name) => {
    const nodes = named(name), m = await count(nodes), { merges, ends, lost } = WANT[name]!
    expect({ merges: m.merges, records: m.records, ends: only(m.ends), lost: only(m.lost as Any) }).toEqual({ merges, records: merges, ends, lost })
    expect(m.questions).toBe(Object.values(m.ends).reduce((a, b) => a + b, 0))
    const ids = Object.values(nodes).flatMap((f) => f.threads).flatMap((t) => t.opener?.replies ?? []).filter((r: Any) => r.acted?.how === 'legacy' && !r.voidWhy).map((r: Any) => r.askId)
    expect(m.list.map((x) => x.question).sort()).toEqual([...new Set(ids)].sort())
    // Ids, times and numbers only: no word of a card.
    expect(JSON.stringify(m.list)).not.toMatch(/carrots|barn|path|March|Gravel/i)
  })

  it('ten days later it is an older loss while the record of the card that went is there, and unclear once it is gone', async () => {
    const nodes = named('lost'), later = await count(nodes, NOW + 10 * DAY)
    expect([only(later.ends), only(later.lost as Any)]).toEqual([{ waiting: 1, lost: 1 }, { open_cards: 1, older: 1 }])
    for (const f of Object.values(nodes)) f.threads = f.threads.filter((t) => !t.mergedInto)
    const gone = await count(nodes, NOW + 10 * DAY)
    expect([gone.merges, gone.records, only(gone.ends)]).toEqual([1, 0, { waiting: 1, unclear: 1 }])
  })

  /** The questions of the case `name`, each as its card keeps it and as the record of the card that went does. */
  const twice = (nodes: Record<string, { threads: Any[] }>, edit: (r: Any) => void) => { for (const t of Object.values(nodes).flatMap((f) => f.threads)) for (const r of [...(t.opener?.replies ?? []), ...(t.mergeKept?.from?.opener?.replies ?? [])]) if (r.askId) edit(r) }

  it('two lost questions under one id are two losses: neither takes the other for the question it was joined with', async () => {
    const nodes = named('two lost'), ids = Object.values(nodes)[0]!.threads.flatMap((t) => t.opener?.replies ?? []).filter((r: Any) => r.acted?.how === 'legacy').map((r: Any) => r.askId)
    twice(nodes, (r) => { if (ids.includes(r.askId)) r.askId = ids[0] })
    expect(only((await count(nodes)).ends)).toEqual({ waiting: 1, lost: 2 })
  })

  it('an end a while after the merge is unclear while the record shows the question waited, and another\'s end an hour later', async () => {
    const late = async (ms: number) => { const nodes = named('lost'); for (const t of Object.values(nodes)[0]!.threads) for (const r of t.opener?.replies ?? []) if (r.acted?.how === 'legacy') r.acted.at = new Date(Date.parse(r.acted.at) + ms).toISOString(); return only((await count(nodes, NOW + DAY)).ends) }
    expect([await late(8_000), await late(3_600_000)]).toEqual([{ waiting: 1, unclear: 1 }, { waiting: 1, ended_otherwise: 1 }])
  })

  it('two merges within a moment: the loss is the first one\'s, whose record shows the question waiting', async () => {
    const nodes = named('lost'), threads = Object.values(nodes)[0]!.threads, stays = threads.find((t) => !t.mergedInto), went = threads.find((t) => t.mergedInto)
    // The card that stayed goes into a third one a moment later, with everything it holds.
    const third = structuredClone(stays), at = new Date(Date.parse(went.mergedInto.at) + 1_000).toISOString()
    const on = (r: Any): Any => ({ ...r, was: { ...(r.was ? { was: r.was } : {}), thread: stays.id, n: r.n } })
    Object.assign(third, { id: 'th-000000000001', was: [stays.id, ...(stays.was ?? [])], wasBy: { ...stays.wasBy, [stays.id]: { ...stays.wasBy[went.id], at } }, opener: { ...third.opener, replies: third.opener.replies.map((r: Any) => (r.was ? on(r) : r)) } })
    const moved = { ...structuredClone(went), id: stays.id, was: stays.was, wasBy: stays.wasBy, closed: { ...went.closed, at }, updatedAt: at, mergedInto: { ...went.mergedInto, id: third.id, at }, mergeKept: { ...went.mergeKept, from: structuredClone(stays) } }
    Object.values(nodes)[0]!.threads = [third, moved, went]
    const m = await count(nodes)
    expect([only(m.ends), m.list.map((x) => x.from)]).toEqual([{ waiting: 1, lost: 1 }, [went.id]])
  })

  it('a loss whose very id another card of the task asks since is said to be replaced', async () => {
    const nodes = named('lost, then asked again in the same words'), threads = Object.values(nodes)[0]!.threads
    const lost = threads.flatMap((t) => t.opener?.replies ?? []).find((r: Any) => r.acted?.how === 'legacy')!, barn = threads.find((t) => t.title === 'The barn')
    barn.askId = lost.askId; for (const r of barn.opener.replies) if (r.askId) r.askId = lost.askId
    expect(only((await count(nodes)).lost as Any)).toEqual({ open_cards: 1, last_7_days: 1, replaced_by_id: 1 })
  })
})
