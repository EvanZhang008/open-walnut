/**
 * Two Requests of his that are one question, made one by a named list (src/core/org/thread-one-request.ts, the step `one_request`
 * of thread-one-shape-run.ts): one number and title, every message as it was, counted first and taken back whole, also after he
 * and the node wrote on. On both stores, and as the page and the phone draw it. A temp home; invented garden data.
 */
import { withoutRequests } from '../../helpers/without-requests.js'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-one-request'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { requestGroups } from '../../../src/core/org/request-groups.js'
import { servedRequests } from '../../../src/core/org/requests-served.js'
import { withRequestWords } from '../../../src/core/org/request-words-write.js'
import { NOT_JOINED, type JoinItem } from '../../../src/core/org/thread-one-request.js'
import { BEFORE_DIR, runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { requestHomes } from '../../../src/core/org/thread-requests-said.js'
import { messageStatus, status5Of, statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { requestHeads } from '../../../web/src/components/org/request-runs'
import { boxesIn, itemsOfThread } from '../../../web/src/components/org/thread-time-model'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'
import { requestPageBoxes, requestSwitches } from '../../helpers/request-page'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-r', BY = `task:${N}` as const, T = 'th-0000000000b1'
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const PRESSED = { at: at(500), how: 'ack', by: 'human' }

/** Question `n` of his, asked at minute 10n, called "Part n". */
const his = (n: number, replies: Raw[] = [], more: Raw = {}): Raw => {
  const last = replies.filter((r) => r.kind !== 'ask').at(-1)
  return { id: tm(n), at: at(10 * n), text: `Question ${n}?`, via: 'chat', req: n, round: String.fromCharCode(64 + n), asks: `Part ${n}`, asksAbout: `What part ${n} is for`, n, ownAnswer: true, ...(replies.length ? { replies } : {}), ...(last ? { answer: { text: last.text, at: last.at }, answerFiled: answerMark(last as never) } : {}), ...more }
}
/** The answer to question `n`, five minutes later. */
const said = (n: number, more: Raw = {}): Raw => ({ name: `${String.fromCharCode(64 + n)}1`, id: rp(n), n: n + 50, from: 'answer', at: at(10 * n + 5), filedAt: at(10 * n + 5), text: `Answer ${n} for the garden.`, kind: 'answer', by: BY, placed: true, ...more })
const ASK = { kind: 'ask', from: 'ask', text: 'Which clamp?', ask: 'Which clamp?', options: ['Steel', 'Brass'], askId: 'ask-clamp' }
/** Four questions: 2 and 4 are one matter. The answers to 1 are read, those to 2, 3 and 4 are his to read. */
const FOUR = (): Raw[] => [his(1, [said(1, { acted: PRESSED })]), his(2, [said(2)], { images: ['/api/images/hose.png'] }), his(3, [said(3)]), his(4, [said(4)])]
const beds = (messages: Raw[] = FOUR(), more: Raw = {}): Raw => ({ id: T, title: 'The beds', titled: true, state: 'answered', by: BY, tno: 1, nextN: 90, createdAt: at(0), updatedAt: at(400), messages, ...more })
const ITEM: JoinItem = { thread: T, keep: tm(2), join: tm(4) }

const stored = async (): Promise<Raw> => structuredClone((withoutWhichMessage((await storedThreads(N)).stored) as Raw).threads[0])
const dry = (...xs: Array<Partial<JoinItem>>) => runOneShape({ dryRun: true, step: 'one_request', join: xs.map((x) => ({ ...ITEM, ...x })) })
const step = async (...xs: Array<Partial<JoinItem>>) => { const plan = await dry(...xs); return { plan, wrote: await runOneShape({ dryRunAt: plan.at, step: 'one_request' }) } }
const undo = async (written?: string) => { const o = { step: 'one_request' as const, ...(written ? { written } : {}) }; return takeOneShapeBack('all', { ...o, dryRunAt: (await takeOneShapeBack('all', { ...o, dryRun: true })).at }) }
/** The Requests of a thread, each by the numbers of his messages in it, with its title. */
const requests = (t: Raw): Array<[number[], string | undefined]> => requestGroups(t as never).map((g) => { const ms = g.ids.map((id) => t.messages.find((m: Raw) => m.id === id)); return [ms.map((m) => m.req), servedRequests(t as never).find((r) => r.ids.includes(g.head))?.title] })
/** All of a thread but which of his messages are one Request, and what it is called. */
const words = (t: Raw): Raw => ({ ...t, messages: t.messages.map(({ sameAs: _s, asksAgain: _a, asks: _t, asksAbout: _d, ...m }: Raw) => m) })
/** What he has to read or decide, message by message in order. */
const his2read = (t: Raw, now = Date.now()) => statusItemsOf(t as never).filter((x) => x.item.author === 'node').map((x) => [x.key, messageStatus(x.item, now)])
const read = async (): Promise<Raw> => structuredClone((await readThreads(N)).threads[0]!) as Raw
const waits = (t: Raw) => status5Of(t as never, Date.now()).unanswered ?? []

afterEach(() => requestSwitches(false))
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const fresh = async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs(); requestSwitches(true)
  }
  beforeEach(fresh)
  const putAll = async (threads: Raw[]) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }
  const put = (t: Raw) => putAll([t])

  it('two Requests are one, by the number and title of the one kept; every message, number and mark stays, and it goes back', async () => {
    await put(beds())
    const before = await stored(), { plan, wrote } = await step({})
    expect(plan.not_adding_up.count).toBe(0)
    expect(plan.one_request).toEqual({ joined: [{ node: N, ...ITEM, into: 2, from: 4, messages: 2 }], waits_no_more: [], refused: [] })
    expect([wrote.one_request, wrote.before, wrote.after]).toEqual([plan.one_request, plan.before, plan.before])
    const after = await stored()
    expect(requests(before)).toEqual([[[1], 'Part 1'], [[2], 'Part 2'], [[3], 'Part 3'], [[4], 'Part 4']])
    expect(requests(after)).toEqual([[[1], 'Part 1'], [[2, 4], 'Part 2'], [[3], 'Part 3']])
    expect(words(after)).toEqual(words(before))
    // The mark an agent's same="#2" on its line writes, and no other.
    const line = withRequestWords(before as never, { same: [2] } as never, () => true, () => requestHomes([before as never])).t
    expect(after.messages).toEqual(JSON.parse(JSON.stringify(line.messages)))
    expect(his2read(after)).toEqual(his2read(before))
    await undo(wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('the older of the two may be the one that joins: the title is the kept one\'s all the same', async () => {
    await put(beds())
    const before = await stored(), { plan, wrote } = await step({ keep: tm(4), join: tm(2) })
    expect(plan.one_request!.joined).toEqual([{ node: N, thread: T, keep: tm(4), join: tm(2), into: 4, from: 2, messages: 2 }])
    expect(requests(await stored())).toEqual([[[1], 'Part 1'], [[2, 4], 'Part 4'], [[3], 'Part 3']])
    expect(servedRequests(await read() as never)[1]).toEqual({ ids: [tm(2), tm(4)], title: 'Part 4', about: 'What part 4 is for' })
    await undo(wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('a title the item gives is the one Request\'s; what the two were called is in the run\'s file, never in its answer', async () => {
    await put(beds())
    const before = await stored(), { plan, wrote } = await step({ title: 'The hose  and its clamp' })
    expect(requests(await stored())[1]).toEqual([[2, 4], 'The hose and its clamp'])
    expect(JSON.stringify([plan, wrote])).not.toMatch(/Part \d|clamp/)
    const file = (await fsp.readdir(path.join(WALNUT_HOME, BEFORE_DIR))).find((f) => f.startsWith('one-request.'))!
    expect(JSON.parse(await fsp.readFile(path.join(WALNUT_HOME, BEFORE_DIR, file), 'utf8')).join[N][T]).toEqual([{ ...ITEM, title: 'The hose  and its clamp', titles: { keep: 'Part 2', join: 'Part 4' } }])
    // The title of the one that joined is kept on its message too, unseen.
    expect((await stored()).messages[3].asks).toBe('Part 4')
    await undo(wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('a kept Request titled on a later line of it keeps that title though an older one joins', async () => {
    await put(beds([his(1, [said(1)]), his(2, [said(2)], { asks: undefined }), his(3, [said(3)], { sameAs: tm(2) })]))
    expect(requests(await stored())).toEqual([[[1], 'Part 1'], [[2, 3], 'Part 3']])
    const before = await stored(), { wrote } = await step({ keep: tm(2), join: tm(1) })
    expect(requests(await stored())).toEqual([[[1, 2, 3], 'Part 3']])
    await undo(wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('a Request of several messages joins whole: those an agent joined to it, a line that leans on it, his thanks there', async () => {
    await put(beds([his(1, [said(1)]), his(2, [said(2)]), his(3, [], { asks: undefined, asksAbout: undefined }), his(4, [said(4)]), his(5, [said(5)], { sameAs: tm(4) }), { id: tm(6), at: at(60), text: 'ok, thanks', via: 'chat', reactsTo: { req: 5 }, re: tm(5), n: 6 }]))
    expect(requests(await stored()).map(([ns]) => ns)).toEqual([[1], [2], [3, 4, 5, undefined]])
    const before = await stored(), { plan, wrote } = await step({ keep: tm(1), join: tm(3) })
    expect([plan.not_adding_up.count, plan.one_request!.refused]).toEqual([0, []])
    expect(requests(await stored())).toEqual([[[1, 3, 4, 5, undefined], 'Part 1'], [[2], 'Part 2']])
    await undo(wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('a decision that waits stays whole and waits in the one Request, whichever of the two holds it', async () => {
    for (const on of [2, 4]) {
      await fresh()
      const open = { state: 'needs', ask: ASK.ask, askId: ASK.askId, needsAt: at(48), options: [{ id: 'a', label: 'Steel' }, { id: 'b', label: 'Brass' }] }
      await put(beds(FOUR().map((m) => (m.req === on ? { ...m, replies: [...m.replies, { ...said(on), id: rp(9), name: `${m.round}2`, at: at(48), filedAt: at(48), ...ASK }] } : m)), open))
      const before = await stored(), was = his2read(await read()), { plan, wrote } = await step({})
      expect(was).toContainEqual([rp(9), 'decide'])
      expect([plan.not_adding_up.count, plan.one_request!.refused, plan.before.decisions, plan.after.decisions]).toEqual([0, [], 1, 1])
      expect(his2read(await read())).toEqual(was)
      expect(words(await stored())).toEqual(words(before))
      await undo(wrote.at)
      expect(await stored()).toEqual(before)
    }
  })

  it('a question of the two the other\'s answer stands for waits no more, by id; one of another Request goes on waiting', async () => {
    await put(beds([his(1, [said(1)]), his(2), his(3), his(4, [said(4)])]))
    expect(waits(await read())).toEqual([tm(2), tm(3)])
    const { plan, wrote } = await step({})
    expect(plan.one_request).toMatchObject({ waits_no_more: [{ node: N, thread: T, message: tm(2) }], refused: [] })
    expect([plan.not_adding_up.count, plan.before.unanswered - plan.after.unanswered]).toEqual([0, 1])
    expect(waits(await read())).toEqual([tm(3)])
    await undo(wrote.at)
    expect(waits(await read())).toEqual([tm(2), tm(3)])
  })

  it('numbers two nodes gave are no reason to refuse: the pointer names the message', async () => {
    await put(beds(FOUR().map((m) => (m.req === 4 ? { ...m, req: 2, reqNode: 'bed-q' } : m))))
    const before = await stored(), { plan, wrote } = await step({})
    expect(plan.one_request!.joined).toMatchObject([{ into: 2, from: 2, messages: 2 }])
    expect(requests(await stored())).toEqual([[[1], 'Part 1'], [[2, 2], 'Part 2'], [[3], 'Part 3']])
    await undo(wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('refuses with why, by id, and does the rest', async () => {
    await put(beds([...FOUR(), his(5, [said(5)], { apartFrom: tm(1) }), his(6, [said(6)], { asks: undefined, asksAbout: undefined }), his(8, [said(8)], { at: at(31) }), { ...his(7), req: undefined, round: undefined, asks: undefined }], { opener: { id: 'tm-0000000000aa', at: at(0), from: 'mail', text: 'The beds are wet.', req: 90, round: 'Z' } }))
    const before = await stored()
    const xs: Array<[Partial<JoinItem>, string]> = [[{ thread: 'th-00000000dead' }, 'no_thread'], [{ join: tm(99) }, 'not_found'], [{ keep: rp(1) }, 'not_his'], [{ join: 'tm-0000000000aa' }, 'not_his'], [{ join: tm(7) }, 'no_number'], [{ join: tm(2) }, 'same_request'],
      [{ keep: tm(1), join: tm(5) }, 'apart'], [{ keep: tm(5), join: tm(1) }, 'apart'], [{ keep: tm(6), join: tm(1) }, 'no_title'], [{ keep: tm(4), join: tm(8) }, 'out_of_order']]
    const { plan } = await step(...xs.map(([x]) => x), {}, { keep: tm(6), join: tm(1), title: 'The gate' })
    expect(plan.one_request!.refused.map((x) => x.why)).toEqual(xs.map(([, why]) => why))
    for (const { why } of plan.one_request!.refused) expect([...NOT_JOINED, 'no_thread']).toContain(why)
    expect(plan.one_request!.joined.map((x) => [x.keep, x.join])).toEqual([[tm(2), tm(4)], [tm(6), tm(1)]])
    expect(words(await stored())).toEqual(words(before))
    expect(requests(await stored()).map(([ns, title]) => [ns, title])).toContainEqual([[1, 6], 'The gate'])
    // The same pair again: they are one already.
    expect((await dry({})).one_request!.refused.map((x) => x.why)).toEqual(['same_request'])
  })

  it.each([[[1, 3], [1, 2]], [[1, 2], [1, 3]]])('two he took apart himself never meet through a third, whatever the order of the list (%j, %j)', async (...list) => {
    const { writeWithinThread } = await import('../../../src/core/org/request-apart.js')
    await put(beds([his(1, [said(1)]), his(2, [said(2)]), his(3, [said(3)], { sameAs: tm(2) }), his(4, [said(4)])]))
    await writeWithinThread(N, T, tm(3), 'apart')
    const { plan } = await step(...list.map(([keep, join]) => ({ keep: tm(keep!), join: tm(join!) })))
    expect(plan.one_request!.refused.map((x) => x.why)).toEqual(['apart'])
    expect(requests(await stored()).map(([ns]) => ns).some((ns) => (ns as number[]).includes(2) && (ns as number[]).includes(3))).toBe(false)
  })

  it('what the agent and he write to either old number next is in the one Request', async () => {
    await put(beds())
    await step({})
    await patchThread(N, T, { state: 'answered', reply: 'The clamp of the old line holds.', said: { continues: [4] } } as never, BY)
    const line = await fileThreadMessage(N, { text: 'And the second clamp?', via: 'follow-up', at: at(600), threadId: T, re: tm(4) } as never)
    const other = await fileThreadMessage(N, { text: 'And the first one?', via: 'follow-up', at: at(601), threadId: T, re: tm(2) } as never)
    const t = await read(), one = servedRequests(t as never).find((r) => r.ids.includes(tm(2)))!
    expect(one).toMatchObject({ ids: [tm(2), tm(4), line.message.id, other.message.id], title: 'Part 2' })
    expect(servedRequests(t as never)).toHaveLength(3)
    // A number that was quoted still finds its message: same="#4" by the agent is the one Request too.
    await fileThreadMessage(N, { text: 'What of the bench?', via: 'chat', at: at(602), threadId: T } as never)
    const now = await read(), again = withRequestWords(now as never, { same: [4] } as never, () => true, () => requestHomes([now as never]))
    expect(again.refused).toEqual([])
    expect(servedRequests(again.t as never).find((r) => r.ids.includes(tm(2)))!.ids).toHaveLength(5)
  })

  it('taken back after he and the node wrote on it: the two are as they were, and the new ones stay, in the kept Request', async () => {
    await put(beds())
    const before = await stored(), { wrote } = await step({})
    await patchThread(N, T, { ack_replies: [{ req: 4, name: 'D1' }] } as never, 'human')
    const line = await fileThreadMessage(N, { text: 'And the second clamp?', via: 'follow-up', at: at(600), threadId: T, re: tm(4) } as never)
    await patchThread(N, T, { state: 'answered', reply: 'The second clamp holds too.' } as never, BY)
    const more = await fileThreadMessage(N, { text: 'Is it brass?', via: 'follow-up', at: at(620), threadId: T, re: line.message.id } as never)
    const joined = await stored()
    await undo(wrote.at)
    const t = await stored()
    expect(requestGroups(t as never).map((g) => g.ids)).toEqual([[tm(1)], [tm(2), line.message.id, more.message.id], [tm(3)], [tm(4)]])
    expect(requests(t).map(([, title]) => title)).toEqual(['Part 1', 'Part 2', 'Part 3', 'Part 4'])
    for (const i of [1, 3]) for (const k of ['sameAs', 'asksAgain', 'asks', 'asksAbout']) expect([k, t.messages[i][k]]).toEqual([k, before.messages[i][k]])
    expect(t.messages[3].replies[0].acted, 'what he read meanwhile stays read').toMatchObject({ how: 'ack' })
    // Nothing of what was written since is lost or there twice.
    expect(words(t)).toEqual(words(joined))
  })

  it('of two pairs in a row, a new line stays with the one kept last', async () => {
    await put(beds())
    const before = await stored(), { plan, wrote } = await step({ keep: tm(3), join: tm(4) }, { keep: tm(1), join: tm(3) })
    expect(plan.one_request!.refused).toEqual([])
    const line = await fileThreadMessage(N, { text: 'And the second clamp?', via: 'follow-up', at: at(600), threadId: T, re: tm(4) } as never)
    expect(requestGroups(await stored() as never).map((g) => g.ids)).toEqual([[tm(1), tm(3), tm(4), line.message.id], [tm(2)]])
    await undo(wrote.at)
    const t = await stored()
    expect(requestGroups(t as never).map((g) => g.ids)).toEqual([[tm(1), line.message.id], [tm(2)], [tm(3)], [tm(4)]])
    // As they were, but for his line: it read what was not read of the three that were one Request with it then (request-replied.ts).
    const acts = (m: Raw) => (m.replies ?? []).map((r: Raw) => r.acted?.how), bare = (m: Raw) => withoutRequests({ ...m, readAt: undefined, replies: (m.replies ?? []).map(({ acted: _a, ...r }: Raw) => r) })
    expect(t.messages.slice(0, 4).map(bare)).toEqual(before.messages.map(bare))
    expect(t.messages.slice(0, 4).map(acts)).toEqual([acts(before.messages[0]), acts(before.messages[1]), ['reply'], ['reply']])
  })

  it('a pair the agent took apart since is left as it is by the way back', async () => {
    await put(beds())
    const { wrote } = await step({})
    const line = await fileThreadMessage(N, { text: 'And the fence?', via: 'chat', at: at(600), threadId: T } as never)
    const t = await read(), apart = withRequestWords(t as never, { same: [] } as never, () => true, () => requestHomes([t as never])).t as unknown as Raw
    expect(requests(apart).map(([ns]) => ns).slice(0, 4)).toEqual([[1], [2], [3], [4]])
    await undo(wrote.at)
    expect(requestGroups(await stored() as never).map((g) => g.ids)).toEqual([[tm(1)], [tm(2)], [tm(3)], [tm(4)], [line.message.id]])
  })

  it('two writes of it: the first alone goes back', async () => {
    await put(beds([...FOUR(), his(5, [said(5)])]))
    const first = await step({}), second = await step({ keep: tm(3), join: tm(5) })
    expect(second.plan.one_request!.refused).toEqual([])
    await undo(first.wrote.at)
    expect(requests(await stored()).map(([ns]) => ns)).toEqual([[1], [2], [3, 5], [4]])
  })

  it('the List, By conversation and what the phone is sent draw one Request, each message in it once', async () => {
    await put(beds())
    const drawn = async () => {
      const raw = await read(), { t, boxes } = requestPageBoxes(raw as never), heads = requestHeads(t as never)
      const items = itemsOfThread(t as never, new Set(), Date.now(), { decision: (x: Raw) => ({ stored: x, decides: false }), everyAck: true, once: true, status: true } as never)
      const [open, all] = [[...boxes.open], [...boxes.open, ...boxes.earlier]]
      return {
        list: [...new Set(heads.values())].map((h) => [h.n, h.title, h.times]), boxes: all.flatMap((b) => b.messages.map((m) => m.id)).sort(), says: all.map((b) => b.text).sort(), keys: open.filter((b) => b.ack).length,
        conversation: items.map((c) => boxesIn(c).flatMap((b) => b.messages.map((m) => m.id))).filter((ids) => ids.length).sort(), phone: servedRequests(raw as never).map((r) => [r.ids, r.title]),
      }
    }
    const before = await drawn()
    await step({})
    const after = await drawn()
    expect(before.list).toEqual([[1, 'Part 1', 1], [2, 'Part 2', 1], [3, 'Part 3', 1], [4, 'Part 4', 1]])
    expect(after.list).toEqual([[1, 'Part 1', 1], [2, 'Part 2', 2], [3, 'Part 3', 1]])
    expect(before.conversation).toEqual([[tm(1)], [tm(2)], [tm(3)], [tm(4)]])
    expect(after.conversation).toEqual([[tm(1)], [tm(2), tm(4)], [tm(3)]])
    expect(after.phone).toEqual([[[tm(1)], 'Part 1'], [[tm(2), tm(4)], 'Part 2'], [[tm(3)], 'Part 3']])
    expect([after.boxes, after.says, after.keys]).toEqual([before.boxes, before.says, before.keys])
  })

  it('made-up threads at random: joined, counted, and taken back to the letter', async () => {
    const random = seeded(onDb ? 41 : 23), pick = (n: number) => Math.floor(random() * n)
    let n = 0
    // A long thread out of several made-up ones, some of its questions titled, some joined already, in the order he sent them.
    const long = (i: number): Raw => {
      const parts = Array.from({ length: 6 }, (_, k) => JSON.parse(JSON.stringify(madeUpThread(random, i * 10 + k, k % 2 === 0))) as Raw), messages: Raw[] = []
      for (const m of parts.flatMap((p) => p.messages as Raw[])) {
        n++
        const min = -9000 + n, ids = messages.filter((x) => !x.reactsTo).map((x) => x.id)
        messages.push({ ...m, id: tm(n), at: new Date(MADE_UP_NOW + min * 60_000).toISOString(), ...(m.reactsTo ? {} : { req: n, round: 'A', ...(random() < 0.7 ? { asks: `Part ${n}` } : {}), ...(random() < 0.5 ? { ownAnswer: true } : {}), ...(ids.length && random() < 0.2 ? { sameAs: ids[pick(ids.length)] } : {}) }),
          ...(m.replies ? { replies: m.replies.map((r: Raw, k: number) => ({ ...r, id: rp(n * 10 + k) })) } : {}) })
      }
      return { ...parts[0], id: `th-${String(i).padStart(12, '0')}`, messages }
    }
    const threads = Array.from({ length: 14 }, (_, i) => long(i + 1))
    await putAll(threads)
    const all = async () => structuredClone((withoutWhichMessage((await storedThreads(N)).stored) as Raw).threads) as Raw[], before = await all()
    const items = threads.flatMap((t) => Array.from({ length: 5 }, () => ({ thread: t.id, keep: t.messages[pick(t.messages.length)]?.id ?? tm(1), join: t.messages[pick(t.messages.length)]?.id ?? tm(1) })))
    const { plan, wrote } = await step(...items), after = await all(), r = plan.one_request!
    expect([plan.not_adding_up.count, r.joined.length + r.refused.length]).toEqual([0, items.length])
    expect(r.joined.length).toBeGreaterThan(8)
    expect(wrote.one_request).toEqual(r)
    expect({ ...wrote.after, unanswered: 0, requests_wip: 0 }).toEqual({ ...plan.before, unanswered: 0, requests_wip: 0 })
    after.forEach((t, i) => {
      const was = before[i]!
      expect(words(t)).toEqual(words(was))
      expect(his2read(t, MADE_UP_NOW)).toEqual(his2read(was, MADE_UP_NOW))
      const groups = requestGroups(t as never), ids = groups.flatMap((g) => g.ids)
      expect([new Set(ids).size, ids.length]).toEqual([ids.length, requestGroups(was as never).flatMap((g) => g.ids).length])
      const mine = r.joined.filter((x) => x.thread === t.id)
      for (const x of mine) expect(groups.find((g) => g.ids.includes(x.keep))!.ids).toContain(x.join)
      expect(groups).toHaveLength(requestGroups(was as never).length - mine.length)
    })
    await undo(wrote.at)
    expect(await all()).toEqual(before)
  })

  it('is never made without its name', async () => {
    await put(beds())
    expect((await runOneShape({ dryRun: true })).steps).not.toContain('one_request')
  })
})
