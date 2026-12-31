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
import { DECISION_ACK_TEXT } from '../../../src/core/org/decision-ack.js'
import { recordsPut, withoutRecords } from '../../../src/core/org/request-records-step.js'
import { recordsNow } from '../../../src/core/org/request-records.js'
import { drawnRequests } from '../../../src/core/org/request-groups.js'
import { setStatusReads } from '../../../src/core/org/thread-groups.js'
import { setEachMessageRead, setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { noteHandedOn } from '../../../src/core/org/thread-handed-on.js'
import * as store from '../../../src/core/org/threads-store.js'
import { writtenByTurn } from '../../../src/core/org/turn-wrote.js'
import { applyReplyCards } from '../../../src/core/org/reply-card.js'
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

  it('what he wrote after the agent said its words is not had by it, though the words are filed later', async () => {
    const node = `garden-req-${++n}`, f = await his(node, 'Is the pond frozen?'), id = f.thread.id, said = now()
    later()
    const after = (await his(node, 'Can the fish stay in?', id)).message.id
    await store.setThreadAnswers(node, new Map([[f.message.id, { text: 'Only at the edge.', at: said }]])); later()
    const t = await read(node, id); holds(t)
    expect(t.reqs.map((r: Any) => r.sawTo)).not.toContain(after)
    expect(t.reqs[0].sawTo).toBe(f.message.id)
  })

  it('one reply on two Requests: each stands as its own words say, and one it says nothing of was not had', async () => {
    const line = (id: string, words: string, attrs: string) => `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs}/>`
    const pump = (id: string, state: string) => line(id, 'It runs since noon.', `state="${state}" continues="#1"`), seal = (id: string) => line(id, 'The wide one.', 'state="done" continues="#2"')
    for (const [name, of, stand, waits] of [
      ['both done', (id: string) => `${pump(id, 'done')}\n\n${seal(id)}`, ['done', 'done'], 0],
      ['one at work, one done', (id: string) => `${pump(id, 'wip')}\n\n${seal(id)}`, ['wip', 'done'], 0],
      ['one done, the other left', (id: string) => pump(id, 'done'), ['done', 'done'], 1],
      ['one at work, the other left', (id: string) => pump(id, 'wip'), ['wip', 'done'], 1],
    ] as const) {
      const node = `garden-req-${++n}`, id = (await his(node, 'Is the pump running?')).thread.id, two = (await his(node, 'Which seal does it take?')).thread.id
      await store.mergeThread(node, two, id, 'human'); later()
      const reply = of(id), after = new Date(Date.now() - 600_000).toISOString(), endedAt = now()
      await applyReplyCards({ task: { id: node, title: 'Pond', threads_on: true } as Any, sessionId: `sid-${node}`, reply, replies: [reply], endedAt, turn: { after, upTo: endedAt } as Any }); later()
      const t = await read(node, id); holds(t)
      expect(t.reqs.map((r: Any) => r.said), name).toEqual(stand)
      expect(t.reqs.filter((r: Any) => !r.sawTo).length, name).toBe(waits)
    }
  })

  it('a line that only says done, written after he wrote again, has what stood there when its turn ended', async () => {
    const node = `garden-req-${++n}`, f = await his(node, 'Is the shed locked?'), id = f.thread.id, ended = now()
    later()
    const after = (await his(node, 'Who has the key?', id)).message.id
    await writtenByTurn({ sid: `sid-${node}`, at: ended }, () => agent(node, id, { state: 'answered', latest: 'Locked last night.' }))
    const t = await read(node, id); holds(t)
    expect(t.reqs.map((r: Any) => r.sawTo)).toEqual([f.message.id])
    expect(t.messages.at(-1).id).toBe(after)
  })

  it('his first words on a card stored before there were records are not had, also where the older reading takes them for answered', async () => {
    const node = `garden-req-${++n}`, reply = { id: 'rp-0000000b0101', name: 'A1', kind: 'answer', at: now(), filedAt: now(), text: 'The one by the wall.', from: 'answer', for: [2] }
    await fsp.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
    await fsp.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [{ id: 'th-0000000b0101', title: 'Beds', state: 'answered', tno: 1, createdAt: now(), updatedAt: now(), messages: [
      { id: 'tm-0000000b0101', at: now(), text: 'Which bed?', via: 'chat', req: 1, round: 'A', replies: [reply] }, { id: 'tm-0000000b0102', at: now(), text: 'What about the net?', via: 'chat', req: 2, round: 'B' }] }] }))
    later()
    expect((await read(node, 'th-0000000b0101')).reqs).toBeUndefined()
    for (const text of ['And the hose?', 'ok, thanks']) {
      const mine = (await his(node, text, 'th-0000000b0101')).message.id, t = await read(node, 'th-0000000b0101'); holds(t)
      expect(t.reqs.map((r: Any) => r.sawTo), text).not.toContain(mine)
    }
  })

  it('one answer to two messages of his, the second named in a later write: both were had', async () => {
    const node = `garden-req-${++n}`, one = await his(node, 'Is the north bed watered?'), id = one.thread.id, two = (await his(node, 'And the south bed?', id)).message.id
    const answer = { text: 'Both beds were watered this morning.', at: now() }
    for (const m of [one.message.id, two]) { await store.setThreadAnswers(node, new Map([[m, answer]])); later() }
    const t = await read(node, id); holds(t)
    expect(t.reqs.find((r: Any) => r.id === t.messages.find((m: Any) => m.id === two).in).sawTo).toBe(two)
  })

  it('words that name none of two questions that wait answer none: neither is had', async () => {
    const node = `garden-req-${++n}`, id = (await his(node, 'Where is the ladder?')).thread.id, other = (await his(node, 'Which roses did you plant?')).thread.id
    await store.mergeThread(node, other, id, 'human')
    await agent(node, id, { state: 'answered', reply: 'I looked at it this morning.' })
    const t = await read(node, id); holds(t)
    expect(t.messages.at(-1).replies.at(-1)).toMatchObject({ text: 'I looked at it this morning.', noAnswer: true })
    expect(t.reqs.map((r: Any) => r.sawTo)).toEqual([undefined, undefined])
  })

  it('an agent that closes the card is done with every Request on it', async () => {
    const node = `garden-req-${++n}`, id = (await his(node, 'Where is the ladder?')).thread.id
    await agent(node, id, { state: 'answered', reply: 'In the shed.' })
    await his(node, 'And is the fence painted?', id)
    await agent(node, id, { state: 'answered', reply: 'One side is painted, the other dries.' })
    await agent(node, id, { state: 'working' })
    expect((await read(node, id)).reqs.map((r: Any) => r.said)).toContain('wip')
    const t = await read(node, id), ack_replies = t.messages.flatMap((m: Any) => (m.replies ?? []).filter((r: Any) => !r.acted).map((r: Any) => ({ req: m.req, name: r.name })))
    await store.patchThread(node, id, { ack_replies } as never, 'human'); later()
    await agent(node, id, { close: 'acked', close_why: 'The fence is painted on both sides.' })
    const over = await read(node, id); holds(over)
    expect([over.closed?.by, over.reqs.map((r: Any) => r.said)]).toEqual([`task:${node}`, over.reqs.map(() => 'done')])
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

  // 2026-12-31, the lead: two merged cards the card draws as one Request are one matter, one record; written after its question, they are drawn apart.
  it.each(['before', 'after'])('words of his nobody answered, merged into a card that asks, written %s its question: one record where drawn as one', async (when) => {
    const node = `garden-req-${++n}`, asks = async () => { const id = (await his(node, 'Is the hedge cut?')).thread.id; await agent(node, id, { state: 'needs', ask: 'Cut it low?', reply: 'It is two metres high.', options: [{ label: 'Low' }, { label: 'High' }], user_kind: 'user_own', user_kind_why: 'It is his garden.' }); return id }
    let mine: Any, a = ''
    if (when === 'before') { mine = await his(node, 'The gate squeaks'); a = await asks() } else { a = await asks(); mine = await his(node, 'The gate squeaks') }
    const b = mine.thread.id, had = [...(await read(node, a)).reqs, ...(await read(node, b)).reqs]
    expect(had.length).toBe(2)
    await store.mergeThread(node, b, a, `task:${node}`, { sameDecision: true } as Any); later()
    const t = await read(node, a), place = (id: string) => t.messages.find((m: Any) => m.id === id).in
    const asking = had.find((r) => r.id !== mine.message.id)!.id
    expect(new Set(t.reqs.map((r: Any) => r.id))).toEqual(new Set(when === 'before' ? [asking] : had.map((r) => r.id)))
    expect(place(mine.message.id)).toBe(when === 'before' ? asking : mine.message.id)
    expect(new Set([t.opener, ...t.messages].flatMap((h: Any) => h?.replies ?? []).filter((r: Any) => r.kind === 'ask').map((r: Any) => r.in))).toEqual(new Set([had.find((r) => r.id !== mine.message.id)!.id]))
  })

  it('a card the write gave its records is as the step alone would make it, and the step has nothing to do on it', async () => {
    const node = `garden-req-${++n}`, id = (await his(node, 'Is the shed roof sound?')).thread.id
    await agent(node, id, { state: 'answered', reply: 'Two tiles are loose.' })
    await his(node, 'Fix them this week.', id)
    await agent(node, id, { state: 'working', reply: 'Ladder is out.' })
    const t = JSON.parse(JSON.stringify(await read(node, id))); holds(t)
    expect(recordsPut(t, (x) => x as Any, Date.now()).made).toBe(t)
    const alone = recordsPut(withoutRecords(t), (x) => x as Any, Date.now()).made as Any
    const placed = (x: Any) => [x.messages.map((m: Any) => m.in), x.reqs.map((r: Any) => r.id)]
    expect(placed(alone)).toEqual(placed(t))
  })

  it('a merged card a write split by the older rule is one Request again after the step', async () => {
    const node = `garden-req-${++n}`, mine = await his(node, 'The gate squeaks'), b = mine.thread.id
    const a = (await his(node, 'Is the hedge cut?')).thread.id
    await agent(node, a, { state: 'needs', ask: 'Cut it low?', reply: 'It is two metres high.', options: [{ label: 'Low' }, { label: 'As it is' }], user_kind: 'user_own', user_kind_why: 'His hedge, his height.' })
    await store.mergeThread(node, b, a, `task:${node}`, { sameDecision: true } as Any); later()
    const t = JSON.parse(JSON.stringify(await read(node, a))), asking = t.reqs.map((r: Any) => r.id)
    if (asking.length !== 1) return expect(asking).toHaveLength(1)
    // As the older rule left it: his words a record of their own beside the one they are drawn in.
    const split = { ...t, reqs: [...t.reqs, { id: mine.message.id, n: 0, said: 'wip' }], messages: t.messages.map((m: Any) => (m.id === mine.message.id ? { ...m, in: mine.message.id } : m)) }
    const made = recordsPut(split, (x) => x as Any, Date.now()).made as Any
    // One record again, which keeps one of the two ids it had, and every message of his in it.
    expect(made.reqs).toHaveLength(1)
    expect([...asking, mine.message.id]).toContain(made.reqs[0].id)
    expect(new Set(made.messages.map((m: Any) => m.in))).toEqual(new Set([made.reqs[0].id]))
  })

  it('a card its agent put aside says so of its Request, with a time and without, also where nothing of his waits', async () => {
    const node = `garden-req-${++n}`, id = (await his(node, 'Is the frost over?')).thread.id
    await agent(node, id, { state: 'pending', reply: 'The forecast comes on Friday.' })
    let t = await read(node, id); holds(t)
    expect([t.state, t.reqs.map((r: Any) => r.said)]).toEqual(['pending', ['snoozed']])
    await agent(node, id, { state: 'working' })
    expect((await read(node, id)).reqs.map((r: Any) => r.said)).toEqual(['wip'])
    const own = (await store.openNodeThread(node, { from: 'node', title: 'Tulips', text: 'They flower in April.', state: 'pending' } as Any, `task:${node}`) as Any).id
    t = await read(node, own); holds(t)
    expect(t.reqs.map((r: Any) => r.said)).toEqual(['snoozed'])
    const { reqs: _r, ...older } = t
    expect(recordsNow(older, Date.now()).requests.map((q) => q.said)).toEqual(['snoozed'])
  })

  it('his Acknowledge of a decision ends it: its Request is done, his press is in it, and it is at work again once the agent says so', async () => {
    const node = `garden-acked-${++n}`, id = (await his(node, 'Is the hedge cut?')).thread.id
    await agent(node, id, { state: 'needs', ask: 'Cut it low?', reply: 'It is two metres high.', options: [{ label: 'Low' }, { label: 'High' }], user_kind: 'user_own', user_kind_why: 'It is his garden.' })
    const askId = (await read(node, id)).askId
    await store.fileThreadMessage(node, { text: DECISION_ACK_TEXT, via: 'follow-up', at: now(), threadId: id, answers: { ask_id: askId } } as Any); later()
    const t = await read(node, id), press = t.messages.at(-1), said = t.messages[0].replies.find((r: Any) => r.askId === askId)
    expect([said.acted.how, said.acted.ended, press.act]).toEqual(['close', true, true])
    expect(t.reqs.map((r: Any) => [r.said, r.id])).toEqual([['done', press.in]])
    holds(t)
    await agent(node, id, { state: 'working', reply: 'The far side is cut meanwhile.' })
    expect((await read(node, id)).reqs.map((r: Any) => r.said)).toEqual(['wip'])
  })

  it('what an older release answered counts, on the next write and on the step alike', async () => {
    const node = `garden-req-${++n}`, id = (await his(node, 'Is the pump on?')).thread.id
    await agent(node, id, { state: 'answered', reply: 'It is on.' })
    const more = (await his(node, 'And the hose?', id)).message.id, was = await read(node, id)
    await agent(node, id, { state: 'answered', reply: 'The hose is coiled.' })
    const said = (await read(node, id)).reqs, its = new Set(was.messages.flatMap((m: Any) => [m.in, ...(m.replies ?? []).map((r: Any) => r.id)]))
    // As that release leaves it: its reply names no Request, and the records are those of before.
    const old = (t: Any): Any => ({ ...t, reqs: was.reqs, messages: t.messages.map((m: Any) => ({ ...m, ...(m.replies ? { replies: m.replies.map((r: Any) => { if (its.has(r.id)) return r; const { in: _in, ...x } = r; return x }) } : {}) })) })
    const step = recordsPut(old(JSON.parse(JSON.stringify(await read(node, id)))), (x) => x as Any, Date.now()).made as Any
    expect(step.reqs).toEqual(said)
    await store.writeThreadsFor(node, (cur: Any) => ({ file: { ...cur, threads: cur.threads.map((t: Any) => (t.id === id ? old(t) : t)) } }) as Any)
    const next = (await his(node, 'Good, and the tap?', id)).message.id, t = await read(node, id); holds(t)
    const rec = (m: string) => t.reqs.find((r: Any) => r.id === t.messages.find((x: Any) => x.id === m).in)
    const seen = t.messages.findIndex((m: Any) => m.id === rec(more).sawTo)
    expect(seen).toBeGreaterThanOrEqual(t.messages.findIndex((m: Any) => m.id === more))
    expect(rec(next).sawTo).not.toBe(next)
  })

  it('the step after a way back: what the agent had before it is had still, though the way back took the Request off his message', async () => {
    const node = `garden-req-${++n}`, id = (await his(node, 'Is the pump on?')).thread.id
    await agent(node, id, { state: 'answered', reply: 'It is on.' })
    await his(node, 'And the hose?', id); await agent(node, id, { state: 'answered', reply: 'The hose is coiled.' })
    const t = JSON.parse(JSON.stringify(await read(node, id))) as Any, bare = ({ in: _in, ...m }: Any): Any => m
    expect(t.reqs.at(-1)).toMatchObject({ said: 'done', sawTo: t.messages.at(-1).id })
    // What was written since the step keeps its Request, here the last answer; all before it lost it.
    const half = { ...t, messages: t.messages.map((m: Any, i: number) => ({ ...bare(m), ...(m.replies ? { replies: i === t.messages.length - 1 ? m.replies : m.replies.map(bare) } : {}) })) }
    expect((recordsPut(half, (x) => x as Any, Date.now()).made as Any).reqs).toEqual(t.reqs)
  })

  it.each(['the later message', 'the first message'])('a split inside one Request leaves two, and what is said of one is not said of the other: %s leaves', async (which) => {
    const node = `garden-req-${++n}`, f = await his(node, 'Dig the beds.'), id = f.thread.id, m1 = f.message.id, m2 = (await his(node, 'And how deep?', id)).message.id
    await agent(node, id, { state: 'working', reply: 'I dig them.' })
    const one = (await read(node, id)).reqs
    expect(one).toMatchObject([{ id: m1, said: 'wip' }])
    await store.splitThread(node, id, which.startsWith('the first') ? m1 : m2, `task:${node}`); later()
    const other = (await store.readThreads(node)).threads.find((t) => t.id !== id)!.id, recs = async (): Promise<Any[]> => [...(await read(node, id)).reqs, ...(await read(node, other)).reqs]
    for (const x of [id, other]) holds(await read(node, x))
    let all = await recs()
    expect(new Set(all.map((r) => r.id)).size).toBe(2)
    expect(all.map((r) => r.said)).toEqual(['wip', 'wip'])
    // The id stays with the message it is named after.
    for (const x of [id, other]) for (const m of (await read(node, x)).messages) if (m.id === m1) expect(m.in).toBe(m1)
    await agent(node, other, { state: 'answered', reply: 'A spade deep.' }); await his(node, 'Good.', id)
    all = await recs()
    // His "Good." after an answer is a request of its own, as any words there: what they say is not read.
    expect(all.map((r) => r.said)).toEqual(['wip', 'done', 'done'])
    for (const x of [id, other]) holds(await read(node, x))
    // What he wrote before the split was seen on both cards, and only his newest is not.
    for (const x of [id, other]) { const t = await read(node, x); expect(t.reqs[0].sawTo).toBe(t.messages.find((m: Any) => [m1, m2].includes(m.id)).id) }
    await store.mergeThread(node, other, id, `task:${node}`)
    const t = await read(node, id); holds(t)
    expect(new Set(t.reqs.map((r: Any) => r.id)).size).toBe(t.reqs.length)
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

  it('what a merge wrote on the card answers nothing: a question before it still is not had', () => {
    const t = card([his(1, 1), his(2, 3, [said('update', 9, { from: 'summary', noAnswer: true, mergeOf: 'th-pears', acted: { how: 'done', at: at(9) } })])], { state: 'new' })
    expect(of(t).requests.map((q) => [q.his, q.said, q.sawTo])).toEqual([[['tm-1'], 'wip', undefined], [['tm-2'], 'wip', undefined]])
  })

  it('one that went to a task is at work until the result came, whatever was said there since', () => {
    const since = [his(2, 20, [said('answer', 60, read(70))], { sameAs: 'tm-1' })]
    for (const t of [handed(), handed({}, since)]) expect(of(t).requests).toMatchObject([{ said: 'wip', with: ['task-seeds'], held: ['tm-1'] }])
    const over = of(handed({ handedAsks: ['rq-0c0c0c000001'], handedSettledAt: at(50) }, since)).requests
    expect([over.length, over[0]!.said, over[0]!.held, over[0]!.with]).toEqual([1, 'done', undefined, undefined])
  })

  const asked = (more: Any[], acted: Any, state = 'answered'): Any => card([his(1, 1, [said('ask', 5, { ask: 'Which bed first?', askId: 'ak-1', options: ['North', 'South'], ...acted })]), his(2, 10, [said('answer', 12, read(13))]), ...more], { state })
  it('his pick is in the Request of the decision it answered, and what he typed in the one that went on then', () => {
    const pick = { id: 'tm-pick', via: 'follow-up', act: true, picked: true, reactsTo: { req: 9 }, by: 'human', at: at(20), text: 'North', onQuestion: { at: at(5), askId: 'ak-1' }, replies: [] }
    const typed = { id: 'tm-typed', via: 'follow-up', reactsTo: { req: 9 }, by: 'human', at: at(15), text: 'Thanks.', replies: [] }
    const r = of(asked([typed, pick], read(20, 'choice')))
    expect([r.in.get('tm-pick'), r.in.get('tm-typed'), r.none, r.requests.map((q) => q.said)]).toEqual(['tm-1', 'tm-2', [], ['done', 'done']])
  })

  it('a decision he acknowledged with no choice owes nothing', () => {
    expect(of(asked([], read(20))).requests.map((q) => [q.said, q.held])).toEqual([['done', undefined], ['done', undefined]])
  })
})
