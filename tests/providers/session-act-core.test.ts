/**
 * What a person does to a session on a host through the companion that leads it
 * (src/providers/session-act-core.ts): an interrupt, once per press and never after its turn; a queued
 * message removed or reworded, never one already in the CLI; and nothing of the primary's goes into the
 * session until it has taken the act.
 */
import { describe, expect, it } from 'vitest'
import { createSessionActs, type SessionActRecord, type TurnNow } from '../../src/providers/session-act-core.js'

const HOME = '/fixture/home'
const S = 'aaaaaaaa-1111-4111-8111-111111111111'
const T = 'bbbbbbbb-2222-4222-8222-222222222222'
const id = (n: number) => `cccccccc-3333-4333-8333-${String(n).padStart(12, '0')}`
const AT = '2026-10-10T10:00:00.000Z'

function world(over: { drains?: boolean; answers?: boolean; settles?: boolean; cancelled?: string[] } = {}) {
  let clock = 1_000
  const turns = new Map<string, TurnNow | null>([[S, { active: true, lineWaits: false, leftRunning: false, lastResultAt: 10 }], [T, { active: true, lineWaits: false, leftRunning: false, lastResultAt: 5 }]])
  const asked: Array<{ sid: string; request: Record<string, unknown> }> = []
  const journal: SessionActRecord[] = []
  const markers = new Set<string>()
  let onRead: (() => Promise<void>) | null = null
  let lost: { errorKind: string; error: string } | null = null
  const acts = createSessionActs({
    now: () => clock,
    sleep: async (ms) => { clock += ms },
    ask: async (sid, _prefix, request) => {
      asked.push({ sid, request })
      if (over.answers === false) return { wrote: 'ok', response: null }
      if (over.settles !== false) turns.set(sid, { active: false, lineWaits: false, leftRunning: false, lastResultAt: 99 })
      return { wrote: 'ok', response: { subtype: 'success', response: { still_queued: [], cancelled: over.cancelled ?? [] } } }
    },
    turnOf: (sid) => turns.get(sid) ?? null,
    markersOf: async (_sid, ids) => { await onRead?.(); return { found: ids.filter((m) => markers.has(m)), complete: true } },
    idsOfLines: async (_sid, uuids) => uuids.map((u) => `qm-of-${u}`),
    taken: () => over.drains !== false,
    journal: (_home, record) => { journal.push(record); return true },
    pending: () => journal,
    lost: () => lost,
    log: () => {},
  })
  return { acts, turns, asked, journal, markers, pass: (ms: number) => { clock += ms }, whileRead: (f: () => Promise<void>) => { onRead = f }, primaryLeads: () => { lost = { errorKind: 'not_leader', error: 'the primary leads this Walnut' } } }
}

describe('an interrupt', () => {
  it('ends the named session\'s turn with the CLI\'s own line, and is noted for the primary first', async () => {
    const w = world({ cancelled: ['u1'] })
    expect(await w.acts.interrupt(HOME, S, { actId: id(1), requestedAt: AT, person: true })).toEqual({ ok: true, fields: { interrupted: true, wasRunning: true, cancelled: ['qm-of-u1'] } })
    expect(w.asked).toEqual([{ sid: S, request: { subtype: 'interrupt', cancel_queued: true } }])
    expect(w.turns.get(T)?.active).toBe(true)
    expect(w.journal).toEqual([{ act: 'interrupt', sid: S, actId: id(1), requestedAt: AT }])
  })

  it('one that makes room for a message cancels nothing that waits, and leaves no word for the primary', async () => {
    const w = world()
    expect(await w.acts.interrupt(HOME, S, { actId: id(1), requestedAt: AT })).toMatchObject({ ok: true })
    expect(w.asked[0].request).toEqual({ subtype: 'interrupt', cancel_queued: false })
    expect(w.journal).toEqual([])
  })

  it('the same press asked again is answered and not made again, though another turn runs by now', async () => {
    const w = world()
    const press = { actId: id(1), requestedAt: AT, person: true }
    const [a, b] = await Promise.all([w.acts.interrupt(HOME, S, press), w.acts.interrupt(HOME, S, press)])
    expect(b).toEqual(a)
    w.turns.set(S, { active: true, lineWaits: false, leftRunning: false, lastResultAt: 99 })
    expect(await w.acts.interrupt(HOME, S, press)).toEqual(a)
    expect(w.asked).toHaveLength(1)
    expect(w.journal).toHaveLength(1)
  })

  it('with no turn running nothing is sent, and what the turn left running is said', async () => {
    const w = world()
    w.turns.set(S, { active: false, lineWaits: false, leftRunning: true, lastResultAt: 10 })
    expect(await w.acts.interrupt(HOME, S, { actId: id(1), requestedAt: AT, person: true })).toEqual({ ok: true, fields: { interrupted: true, wasRunning: false, leftRunning: true } })
    w.turns.set(S, null)
    expect(await w.acts.interrupt(HOME, S, { actId: id(2), requestedAt: AT, person: true })).toEqual({ ok: true, fields: { interrupted: true, wasRunning: false } })
    expect(w.asked).toEqual([])
  })

  it('a message just written, whose turn shows nothing yet, is ended too, and so is one that starts the CLI', async () => {
    const w = world()
    w.turns.set(S, { active: false, lineWaits: true, leftRunning: false, lastResultAt: 10 })
    expect(await w.acts.interrupt(HOME, S, { actId: id(1), requestedAt: AT, person: true })).toMatchObject({ ok: true, fields: { wasRunning: true } })
    w.turns.set(S, { active: false, lineWaits: false, leftRunning: false, lastResultAt: 20 })
    await w.acts.around(S, [], async () => {}, true)
    expect(await w.acts.interrupt(HOME, S, { actId: id(2), requestedAt: AT, person: true })).toMatchObject({ ok: true, fields: { wasRunning: true } })
    expect(w.asked).toHaveLength(2)
    // That turn has its result: nothing is on its way any more.
    expect(await w.acts.interrupt(HOME, S, { actId: id(3), requestedAt: AT, person: true })).toMatchObject({ ok: true, fields: { wasRunning: false } })
    expect(w.asked).toHaveLength(2)
  })

  it.each([['no answer', { answers: false }], ['a turn that goes on', { settles: false }]] as const)('%s is never said as done', async (_what, over) => {
    const w = world(over)
    expect(await w.acts.interrupt(HOME, S, { actId: id(1), requestedAt: AT })).toMatchObject({ ok: false, errorKind: 'not_confirmed' })
  })

  it('that waited behind another act is not made once the primary leads again', async () => {
    const w = world({ settles: false })
    const first = w.acts.interrupt(HOME, S, { actId: id(1), requestedAt: AT })
    const second = w.acts.interrupt(HOME, S, { actId: id(2), requestedAt: AT, person: true })
    while (w.asked.length === 0) await Promise.resolve()
    w.primaryLeads()
    expect(await first).toMatchObject({ ok: false, errorKind: 'not_confirmed' })
    expect(await second).toMatchObject({ ok: false, errorKind: 'not_leader' })
    expect(w.asked).toHaveLength(1)
    expect(w.journal).toEqual([])
  })

  it('needs its press named', async () => {
    const w = world()
    expect(await w.acts.interrupt(HOME, S, { requestedAt: AT })).toMatchObject({ ok: false, errorKind: 'bad_request' })
    expect(w.asked).toEqual([])
  })
})

describe('a queued message', () => {
  const change = (n: number, more: Record<string, unknown> = {}) => ({ actId: id(n), requestedAt: AT, messageId: 'qm-1', change: 'remove', ...more })

  it('is removed, or reworded, by a record for the primary', async () => {
    const w = world()
    expect(await w.acts.queue(HOME, S, change(1))).toMatchObject({ ok: true })
    expect(await w.acts.queue(HOME, S, change(2, { messageId: 'qm-2', change: 'edit', text: 'New words', by: 'task:mk1' }))).toMatchObject({ ok: true })
    // One he removed takes no edit after it: nothing would go out in those words.
    expect(await w.acts.queue(HOME, S, change(3, { change: 'edit', text: 'New words' }))).toMatchObject({ ok: false, errorKind: 'not_found' })
    expect(w.journal).toEqual([
      { act: 'queue-remove', sid: S, actId: id(1), requestedAt: AT, rowId: 'qm-1' },
      { act: 'queue-edit', sid: S, actId: id(2), requestedAt: AT, rowId: 'qm-2', text: 'New words', by: 'task:mk1' },
    ])
  })

  it('in the CLI already is refused, and so is one written while the stream is read', async () => {
    const w = world()
    w.markers.add('qm-1')
    expect(await w.acts.queue(HOME, S, change(1))).toMatchObject({ ok: false, errorKind: 'refused' })
    w.markers.clear()
    let end = () => {}
    const write = w.acts.around(S, ['qm-1'], () => new Promise<void>((r) => { end = r }))
    expect(await w.acts.queue(HOME, S, change(2))).toMatchObject({ ok: false, errorKind: 'refused' })
    end()
    await write
    let reads = 0
    w.whileRead(async () => { if (++reads === 1) await w.acts.around(S, ['qm-1'], async () => { setTimeout(() => w.markers.add('qm-1'), 0) }) ; else await new Promise((r) => setTimeout(r, 5)) })
    expect(await w.acts.queue(HOME, S, change(3))).toMatchObject({ ok: false, errorKind: 'refused' })
    expect(reads).toBe(2)
    expect(w.journal).toEqual([])
  })

  it('is not changed once the primary leads again, also when that came while the stream was read', async () => {
    const w = world()
    w.whileRead(async () => { w.primaryLeads() })
    expect(await w.acts.queue(HOME, S, change(1))).toMatchObject({ ok: false, errorKind: 'not_leader' })
    expect(w.journal).toEqual([])
  })

  it('is left to a primary that would not take the change: it would send the old words', async () => {
    const w = world({ drains: false })
    expect(await w.acts.queue(HOME, S, change(1))).toMatchObject({ ok: false, errorKind: 'primary_too_old' })
    expect(w.journal).toEqual([])
  })
})

describe('the primary back before it has taken the act', () => {
  it.each([['removed', { change: 'remove' }], ['reworded', { change: 'edit', text: 'New words' }]])('a message that was %s waits as long as its record does; any other of the session a minute at most', async (_what, change) => {
    const w = world()
    expect(w.acts.holds(HOME, S, ['qm-1'])).toBe(false)
    await w.acts.queue(HOME, S, { actId: id(1), requestedAt: AT, messageId: 'qm-1', ...change })
    for (const ids of [['qm-1'], ['qm-2'], []]) expect(w.acts.holds(HOME, S, ids)).toBe(true)
    expect(w.acts.holds(HOME, T, ['qm-9'])).toBe(false)
    w.pass(61_000)
    expect(w.acts.holds(HOME, S, ['qm-2'])).toBe(false)
    expect(w.acts.holds(HOME, S, [])).toBe(false)
    expect(w.acts.holds(HOME, S, ['qm-1'])).toBe(true)
    // Also in a line with others, hours later, and behind a newer act of the session.
    w.pass(6 * 3_600_000)
    await w.acts.interrupt(HOME, S, { actId: id(2), requestedAt: AT, person: true })
    expect(w.acts.holds(HOME, S, ['qm-2'])).toBe(true)
    w.pass(61_000)
    expect(w.acts.holds(HOME, S, ['qm-2'])).toBe(false)
    expect(w.acts.holds(HOME, S, ['qm-2', 'qm-1'])).toBe(true)
    w.journal.length = 0
    expect(w.acts.holds(HOME, S, ['qm-1'])).toBe(false)
  })

  it('his next words after an interrupt say the wait is over, once', async () => {
    const w = world()
    w.acts.spoke(HOME, S)
    expect(w.journal).toEqual([])
    await w.acts.interrupt(HOME, S, { actId: id(1), requestedAt: AT, person: true })
    w.acts.spoke(HOME, S)
    w.acts.spoke(HOME, S)
    expect(w.journal.map((r) => [r.act, r.actId])).toEqual([['interrupt', id(1)], ['spoke', id(1)]])
  })
})
