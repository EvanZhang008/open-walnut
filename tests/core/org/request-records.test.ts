/**
 * The Requests of a card as records on it, and `in` on each message (src/core/org/request-records.ts), through the store on both backends.
 * Fails when a message is in no Request or in another than the card draws it in, when what the agent said of a Request is moved by what he
 * writes, when a message it has not had counts as seen, when a record is lost where the card is merged, or when the step for older cards
 * changes anything else. Invented garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-request-records'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { recordsPut, withoutRecords } from '../../../src/core/org/request-records-step.js'
import { recordsNow } from '../../../src/core/org/request-records.js'
import { drawnRequests } from '../../../src/core/org/request-groups.js'
import { setStatusReads } from '../../../src/core/org/thread-groups.js'
import { setEachMessageRead, setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { noteHandedOn } from '../../../src/core/org/thread-handed-on.js'
import * as store from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'

type Any = any
let n = 0
describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  beforeAll(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, threads_db: onDb } } as Any); await refreshPromptInputs()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-30T08:00:00.000Z') })
  })
  afterAll(async () => { vi.useRealTimers(); closeThreadsDb(); _resetThreadsBackendForTesting(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })
  const later = (s = 60) => vi.setSystemTime(Date.now() + s * 1000), now = () => new Date().toISOString()
  const read = async (node: string, id: string): Promise<Any> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
  const his = async (node: string, text: string, threadId?: string): Promise<Any> => { const r = await store.fileThreadMessage(node, { text, via: threadId ? 'follow-up' : 'chat', at: now(), ...(threadId ? { threadId } : {}) } as Any); later(); return r }
  const agent = async (node: string, id: string, patch: Any): Promise<void> => { await store.patchThread(node, id, patch, `task:${node}`); later() }
  /** Each message is in the one Request the card draws it in. */
  const holds = (t: Any): void => {
    const all = [...t.messages, ...[t.opener, ...t.messages].flatMap((h: Any) => h?.replies ?? [])], ids = new Set(t.reqs.map((r: Any) => r.id))
    expect(all.filter((x: Any) => !ids.has(x.in)).map((x: Any) => x.id)).toEqual([])
    for (const q of drawnRequests(t)) expect(new Set(q.ids.flatMap((id) => t.messages.find((m: Any) => m.id === id)?.in ?? [])).size).toBeLessThanOrEqual(1)
  }

  it('what he asks is newer than what the agent has seen, its answer settles it, his ok opens it again, and a line with no words closes it', async () => {
    const node = `garden-req-${++n}`, first = await his(node, 'Is the pear tree pruned?'), id = first.thread.id, m1 = first.message.id
    let t = await read(node, id)
    holds(t); expect(t.reqs).toMatchObject([{ id: m1, said: 'done' }]); expect(t.reqs[0].sawTo).toBeUndefined()
    await agent(node, id, { state: 'answered', reply: 'It is pruned to the third bud.' })
    t = await read(node, id); holds(t); expect(t.reqs).toMatchObject([{ id: m1, said: 'done', sawTo: m1 }])
    const ok = (await his(node, 'ok', id)).message.id
    t = await read(node, id); holds(t)
    const mine = t.reqs.find((r: Any) => r.id === t.messages.find((m: Any) => m.id === ok).in)
    expect([mine.said, mine.sawTo === ok]).toEqual(['done', false])
    await agent(node, id, { state: 'answered' })
    t = await read(node, id); holds(t)
    expect(t.reqs.find((r: Any) => r.id === mine.id).sawTo).toBe(ok)
  })

  it('work that goes on is said of the Request the words went into, and of no other', async () => {
    const node = `garden-req-${++n}`, id = (await his(node, 'Where is the ladder?')).thread.id
    await agent(node, id, { state: 'answered', reply: 'In the shed.' })
    const second = (await his(node, 'And is the fence painted?', id)).message
    await agent(node, id, { state: 'working', reply: 'One side is painted, the other dries.', news: true })
    const t = await read(node, id); holds(t)
    expect(t.reqs.filter((r: Any) => r.said === 'wip').map((r: Any) => r.sawTo)).toEqual([second.id])
  })

  it('a reply that hands his request on leaves it at work, with the task, until the agent says done', async () => {
    const node = `garden-req-${++n}`, f = await his(node, 'How many seeds are left?'), id = f.thread.id, m = f.message.id
    noteHandedOn(f.thread, ['task-seeds'], now())
    later()
    await store.setThreadAnswers(node, new Map([[m, { text: 'The seed task counts them.', at: now() }]]), { upTo: now() }); later()
    let t = await read(node, id); holds(t)
    expect(t.messages[0].answer).toMatchObject({ interim: true, handedTo: ['task-seeds'] })
    expect(t.reqs).toMatchObject([{ said: 'wip', with: ['task-seeds'], sawTo: m }])
    await agent(node, id, { state: 'answered', reply: 'There are forty packets left.' })
    t = await read(node, id); holds(t)
    expect(t.reqs).toMatchObject([{ said: 'done', sawTo: m }])
    expect(t.reqs[0].with).toBeUndefined()
  })

  it('a card merged into another brings its Requests, each as the agent left it', async () => {
    const node = `garden-req-${++n}`, a = (await his(node, 'Is the well deep?')).thread.id
    await agent(node, a, { state: 'answered', reply: 'Nine metres.' })
    const b = (await his(node, 'Which roses did you plant?')).thread.id
    expect(b).not.toBe(a)
    const had = [...(await read(node, a)).reqs, ...(await read(node, b)).reqs]
    await store.mergeThread(node, b, a, `task:${node}`)
    const t = await read(node, a); holds(t)
    for (const r of had) expect(t.reqs).toContainEqual(expect.objectContaining({ id: r.id, said: r.said, ...(r.sawTo ? { sawTo: r.sawTo } : {}) }))
  })
})

describe('the step for older cards', () => {
  const as = (x: unknown): Any => JSON.parse(JSON.stringify(x))
  it('gives each message the Request it is drawn in, changes nothing else, and has nothing to do again', () => {
    let put = 0
    for (let i = 0; i < 800; i++) {
      const kept = as(madeUpThread(seeded(i), i)), p = recordsPut(kept, (x) => as(x), MADE_UP_NOW)
      expect(p.apart, String(i)).toBeUndefined()
      if (p.made === kept) continue
      put++
      expect(withoutRecords(p.made), String(i)).toEqual(withoutRecords(kept))
      expect(recordsPut(p.made, (x) => as(x), MADE_UP_NOW).made, String(i)).toBe(p.made)
    }
    expect(put).toBeGreaterThan(300)
  })
})

describe('the Requests of an older card', () => {
  const NOW = Date.parse('2026-01-05T18:00:00.000Z'), at = (min: number) => new Date(NOW - 600 * 60_000 + min * 60_000).toISOString()
  let made = 0
  const said = (kind: string, min: number, more: Any = {}): Any => { made += 1; return { id: `rp-${String(made).padStart(12, '0')}`, name: `A${made}`, at: at(min), filedAt: at(min), kind, text: `Bed ${made} is dug.`, from: kind === 'ask' ? 'ask' : 'answer', placed: true, ...more } }
  const his = (k: number, min: number, replies: Any[] = [], more: Any = {}): Any => ({ id: `tm-${k}`, req: k, round: 'A', via: 'chat', by: 'human', at: at(min), text: `What about bed ${k}?`, asks: `Bed ${k}`, replies, ...more })
  const card = (messages: Any[], more: Any = {}): Any => ({ id: 'th-beds', title: 'Beds', state: 'answered', tno: 1, createdAt: at(0), updatedAt: at(500), messages, ...more })
  const read = (min: number, how = 'ack', more: Any = {}): Any => ({ acted: { how, at: at(min), by: 'human', ...more } }), of = (t: Any) => recordsNow(t, NOW)
  beforeAll(() => { setReadsNothingRead(() => true); setEachMessageRead(() => true); setStatusReads(() => true) })
  afterAll(() => { setReadsNothingRead(() => false); setEachMessageRead(() => false); setStatusReads(() => false) })
  const handed = (hold: Any = {}, later: Any[] = []): Any => card([his(1, 1, [said('update', 5, { told: true, acted: { how: 'told', at: at(5) }, text: 'The seed task counts them.' })], { answer: { text: 'The seed task counts them.', interim: true, part: true, handedTo: ['task-seeds'], at: at(5), ...hold } }), ...later], { state: 'working' })

  it('one that went to a task is at work until the result came, whatever was said there since', () => {
    const since = [his(2, 20, [said('answer', 60, read(70))], { sameAs: 'tm-1' })]
    for (const t of [handed(), handed({}, since)]) expect(of(t).requests).toMatchObject([{ said: 'wip', with: ['task-seeds'], held: ['tm-1'] }])
    const over = of(handed({ handedAsks: ['rq-0c0c0c000001'], handedSettledAt: at(50) }, since)).requests
    expect([over.length, over[0]!.said, over[0]!.held, over[0]!.with]).toEqual([1, 'done', undefined, undefined])
  })

  const asked = (more: Any[], acted: Any, state = 'answered'): Any => card([his(1, 1, [said('ask', 5, { ask: 'Which bed first?', askId: 'ak-1', options: ['North', 'South'], ...acted })]), his(2, 10, [said('answer', 12, read(13))]), ...more], { state })
  it('his pick is in the Request of the decision it answered, and what he typed in the one that went on then', () => {
    const pick = { id: 'tm-pick', via: 'follow-up', act: true, picked: true, reactsTo: { req: 9 }, by: 'human', at: at(20), text: 'North', onQuestion: { at: at(5), askId: 'ak-1' }, replies: [] }
    const typed = { id: 'tm-typed', via: 'follow-up', reactsTo: { req: 9 }, by: 'human', at: at(30), text: 'Thanks.', replies: [] }
    const r = of(asked([pick, typed], read(20, 'choice')))
    expect([r.in.get('tm-pick'), r.in.get('tm-typed'), r.none, r.requests.map((q) => q.said)]).toEqual(['tm-1', 'tm-2', [], ['done', 'done']])
  })

  it('a decision he acknowledged with no choice owes nothing', () => {
    expect(of(asked([], read(20))).requests.map((q) => [q.said, q.held])).toEqual([['done', undefined], ['done', undefined]])
  })
})
