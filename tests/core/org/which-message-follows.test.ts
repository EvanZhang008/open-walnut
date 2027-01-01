/**
 * The record of which message a card's words are (src/core/org/which-message.ts) follows those words wherever they go: cut for a card that holds its
 * task's question, kept on two messages he sent in a row, said under another Request, filed as a message by an older version. Where it lags behind, a
 * message he handled is news a second time. And a card of thousands of messages is named in work that grows with its length. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-which-message-follows'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { decisionPick } from '../../../src/core/org/choice-reads.js'
import { heldOn } from '../../../src/core/org/held-ask-view.js'
import { setThreadsOn } from '../../../src/core/org/keeps-threads.js'
import { setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads } from '../../../src/core/org/reads-nothing.js'
import { setAnswers } from '../../../src/core/org/thread-answer-write.js'
import { clipTo } from '../../../src/core/org/thread-answer-max.js'
import { replyKeyOf } from '../../../src/core/org/thread-said.js'
import { messageStatus, status5Of, statusItemsOf, summaryUnsaid } from '../../../src/core/org/thread-status5.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { undoThreadChange } from '../../../src/core/org/thread-change-undo.js'
import { armOldReads, disarmOldReads } from '../../../src/core/org/threads-boot-arm.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { normalizeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { giveOldReadsEverywhere, mergeThread, patchThread, readThreads, storedThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { CHOICE_FIELDS, inPlace } from '../../../web/src/components/org/ack-stay-draw.js'
import { heldDecisionOf } from '../../../web/src/components/org/thread-decision-words.js'
import { heardOn } from '../../../web/src/components/org/thread-drawn-now.js'
import { whichMessageOf, SUMMARY_PLACE } from '../../../src/core/org/which-message.js'
import { isNamed, named, naming, oldRulesAsked } from '../../../src/core/org/which-message-name.js'
import { at, card, his, readOne, reply, said, th, tm, type Raw } from '../../helpers/marked-cards.js'
import { ACK, FENCE, GATE, LONG, summary } from '../../helpers/which-message-cards.js'

const N = 'bed-a', ME = `task:${N}`, BEDS = 'Both beds are dug over and raked flat.'
const WOOD = { kind: 'ask', from: 'ask', ask: 'Larch or oak?', askId: 'wood', options: ['Larch', 'Oak'] }, PICKS = [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }]
const switches = (on: boolean) => { for (const set of [setChoiceReadsRead, setEachMessageRead, setReadsNothingRead, setStatusReads]) set(() => on) }
/** What waits for him: the words of each message he has not read or decided, and where words kept with no message are. */
const waits = (t: OrgThread): string[] => statusItemsOf(t as never).flatMap((i) => {
  const s = messageStatus(i.item, Date.now())
  return i.item.author === 'node' && (s === 'read' || s === 'decide') ? [`${s}: ${i.reply ? i.reply.r.text : `words of ${i.boxes?.[0]}`}`] : []
}).sort()
const textsOn = (t: OrgThread): string[] => [t.opener, ...t.messages].flatMap((h) => ((h as Raw | undefined)?.replies ?? []).map((r: Raw) => r.text))
/** `start`: a server's start is under way, which gives older cards their ids and read marks before anyone reads them. */
const store = async (threads: Raw[], start = true) => {
  disarmOldReads(); await flushThreadsExports(); closeThreadsDb(); setThreadsOn(true)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
  _resetThreadsBackendForTesting(false)
  if (start) armOldReads()
}
const one = async (n = 1) => (await readThreads(N)).threads.find((t) => t.id === th(n))!
const slotIs = (t: OrgThread, n: number) => whichMessageOf(t as never, tm(n))?.ids

afterAll(async () => { disarmOldReads(); switches(false); await flushThreadsExports(); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['by his acts on each message', true], ['by the older marks', false]] as const)('the record follows the words, %s', (_mode, on) => {
  beforeEach(() => switches(on))

  it('of a long answer, cut where the card holds its task\'s question', () => {
    const long = Array.from({ length: 70 }, (_, i) => `Bed ${i} by the south wall is dug over and raked flat.`).join(' '), cut = `${long.slice(0, 1999).trimEnd()}\u2026`
    const kept = { reply: cut, replyWhole: long, replyKey: replyKeyOf(cut), replyAt: at(2), reply_by: 'agent' }, ask = { id: 'paint', ask: 'Green or white?', options: PICKS }
    for (const last of [{}, { last: 'rp-000000000001' }]) for (const asked of [1, 30]) {
      const held = (more: Raw) => heldOn(readOne(card(1, [his(1, 1, said(1, 2, long, more))], { ...kept, ...last })), ask, at(asked))
      expect(waits(held(ACK)), `handled, asked at ${asked}`).toEqual(['decide: words of decision'])
      expect(waits(held({})), `not read, asked at ${asked}`).toEqual(['decide: words of decision', `read: ${long}`])
      const onHis = heldOn(readOne(card(1, [{ ...his(1, 1, said(1, 2, long, ACK)), answer: { text: long, at: at(2) } }], { ...kept, ...last })), { ...ask, more: 'Green hides the moss.' }, at(asked))
      expect(heldDecisionOf(JSON.parse(JSON.stringify(onHis)), 'Green or white?'), `an answer on his message never stands for the question's own words, asked at ${asked}`).toMatchObject({ detail: 'Green hides the moss.', summaryHere: false })
      // His pick is stored: the row since holds no question, and the greyed card takes it from the row at his press.
      const now = readOne(card(1, [{ ...his(1, 1, said(1, 2, long, ACK)), answer: { text: long, at: at(2) } }, his(2, 50)], { ...kept, ...last }))
      expect(heldDecisionOf(inPlace(now as never, JSON.parse(JSON.stringify(onHis)), CHOICE_FIELDS), 'Green or white?'), 'so it stands greyed after his pick').toMatchObject({ detail: 'Green hides the moss.', summaryHere: false })
      const picked = (more: Raw) => heardOn(held(more) as never, undefined, 'Green', at(50)) as unknown as OrgThread
      expect(waits(picked(ACK)), `handled, and the page draws his pick before the server has it, asked at ${asked}`).toEqual([])
      expect(waits(picked({})), `not read, his pick drawn, asked at ${asked}`).toEqual([`read: ${long}`])
    }
  })

  it('of a long first post whose cut the card keeps as its summary: one message, not two', () => {
    const long = Array.from({ length: 30 }, (_, i) => `Bed ${i} by the south wall is dug over, raked flat and covered for the winter.`).join('\n\n')
    const t = readOne(card(1, [], { opener: { id: 'rp-0000000000f1', text: long, at: at(1), from: 'node', req: 5, round: 'A', replies: [said(1, 9, BEDS, ACK)] }, reply: clipTo(long, 2000), replyAt: at(1), reply_by: 'agent' }))
    expect(waits(t)).toHaveLength(1)
  })

  it('of one answer kept on two messages he sent in a row, as the card gets its numbers', async () => {
    const plain = (n: number, min: number, text: string, when: number): Raw => ({ id: tm(n), at: at(min), text: `Dig bed ${n}, please.`, via: 'chat', answer: { text, at: at(when) } })
    await store([{ ...card(1, [plain(1, 1, BEDS, 5), plain(2, 2, BEDS, 5), plain(3, 10, GATE, 12)]), tno: undefined, nextN: undefined }], false)
    expect(waits(await one())).toEqual([`read: ${BEDS}`, `read: ${GATE}`])
    await patchThread(N, th(1), { ack_answers: [{ id: tm(3), at: at(12) }] } as never, 'human')
    const t = await one()
    expect(waits(t)).toEqual([`read: ${BEDS}`])
    expect(textsOn(t).filter((x) => x === BEDS)).toHaveLength(1)
    expect(slotIs(t, 2)).toEqual(slotIs(t, 1))
  })

  it.each([['a decision', true], ['another answer', false]])('of an answer that stands under another Request, beside %s with its name here', async (_what, asks) => {
    const first = asks ? reply(1, 2, 'Larch or oak?', WOOD) : reply(1, 2, GATE)
    await store([card(1, [his(1, 1, { replies: [first] }), his(2, 5, { replies: [reply(2, 6, BEDS, { for: [1], ...ACK })] })], asks ? { state: 'needs', needsAt: at(2), ask: 'Larch or oak?', askId: 'wood', options: PICKS } : {})])
    await writeThreadsFor(N, (cur) => ({ file: setAnswers(cur, new Map([[tm(1), { text: BEDS, at: at(6) }]])).file ?? cur, out: null }))
    const t = await one()
    expect(slotIs(t, 1)).toEqual(['rp-000000000002'])
    expect(waits(t)).toEqual([asks ? 'decide: Larch or oak?' : `read: ${GATE}`])
    // By his acts, the box of the decision does not take the other answer for its own words.
    if (asks && on) expect(decisionPick(t as never, cardView(t as never, new Set(), { reply: true }) as never)?.entry ?? null).toBeNull()
  })

  it('of an answer stored before messages had ids: it is filed once', async () => {
    const { id: _id, n: _n, ...older } = reply(1, 9, LONG, ACK)
    await store([card(1, [his(1, 1, { answer: { text: FENCE, at: at(2) }, replies: [older] })])])
    expect(waits(await one())).toEqual([])
    await patchThread(N, th(1), { state: 'answered', reply: GATE }, ME)
    expect(waits(await one())).toEqual([`read: ${GATE}`])
    expect(textsOn(await one())).toEqual([LONG, GATE])
  })

  it('that were no message, once an older version has filed them or brought that message back', async () => {
    const cards = [card(1, [his(1, 1, said(1, 2, GATE, ACK)), his(2, 3, said(2, 4, BEDS, ACK))], summary(FENCE))], start = async () => { await readThreads(N); await giveOldReadsEverywhere(); await flushThreadsExports() }
    const stored = async () => (JSON.parse(JSON.stringify((await storedThreads(N)).stored)) as ThreadsFile).threads as unknown as Raw[]
    await store(cards); await start()
    const kept = await stored(), mark = kept[0]!.nextN
    expect([kept[0]!.whichMessage.ids, isNamed(kept[0]!)]).toEqual([[], true])
    expect(waits(await one())).toEqual(['read: words of description'])
    // It keeps the record it does not know. Filed new, the message takes the next number; one a split had taken away comes back with the number it had.
    for (const [n, next] of [[mark, mark + 1], [50, mark]]) {
      const back = structuredClone(kept)
      back[0]!.messages[1].replies.push(reply(9, 30, FENCE, { name: 'A2', n })); back[0]!.nextN = next
      expect(isNamed(back[0]!)).toBe(false)
      await store(back)
      expect(waits(await one())).toEqual([`read: ${FENCE}`])
      await start()
      const again = await stored()
      expect([again[0]!.whichMessage.ids, isNamed(again[0]!)]).toEqual([['rp-000000000009'], true])
    }
    // Nothing came: nothing to look at again.
    const was = oldRulesAsked()
    await store(kept); await start()
    expect(oldRulesAsked()).toBe(was)
  })
})

describe('an Undo leaves his unread answers unread', () => {
  it('a merge is not taken back where an answer he has not seen would be seen: the check reads the cards as they will be stored', async () => {
    switches(true)
    const words = 'Larch lasts longer by the wall. Larch or oak?', own = `${GATE}\n\nLarch or oak?`, needs = { state: 'needs', ask: 'Larch or oak?', askId: 'wood', options: PICKS }
    const asked = (n: number, min: number, text: string): Raw => his(n, min, { answer: { text, at: at(min + 2) }, replies: [reply(n, min + 2, text, { ...WOOD })] })
    await store([card(1, [his(1, 1, said(1, 2, FENCE, ACK)), asked(3, 11, own)], { ...summary(own, 13), ...needs, needsAt: at(13) }), card(2, [his(4, 1), asked(6, 11, words)], { ...summary(words, 13), ...needs, needsAt: at(13) })], false)
    await mergeThread(N, th(2), th(1), 'human')
    const unseen = async () => (await readThreads(N)).threads.filter((t) => !t.mergedInto).flatMap((t) => sweepUnseen(t, Date.now()).map((u) => u.id)), before = await unseen()
    expect(before).toEqual([tm(6)])
    const merged = (await one(2)).mergedInto!
    await expect(undoThreadChange(N, th(1), { kind: 'merge', at: merged.at, thread: th(2) }, 'human')).rejects.toMatchObject({ code: 'undo_gone' })
    expect(await unseen()).toEqual(before)
  })

  it('a message of his is not told handled by a summary that an answer to another one says too', () => {
    switches(true)
    const t = readOne(card(1, [his(1, 1, { answer: { text: LONG, at: at(2) }, replies: [reply(1, 2, LONG)] }), his(2, 5, { replies: [reply(2, 2, LONG, { from: 'summary', kind: 'update', noAnswer: true })] })], summary(LONG, 2)))
    // The summary was filed as the update, beside the answer in the same words.
    const filed = { ...t, whichMessage: { ...t.whichMessage!, ids: ['rp-000000000002'] } } as OrgThread
    expect([summaryUnsaid(filed as never, undefined, true), status5Of(filed as never, Date.now()).messages[tm(2)]]).toEqual([false, undefined])
  })
})

describe('a card of many messages', () => {
  const words = (i: number) => `Bed ${i} by the south wall is dug over, raked flat and covered. The soil there is dark and a little wet after the rain.`
  /** Each answer kept on his message too, the newest as the summary; `numbered`: with the replies they are. */
  const many = (n: number, numbered: boolean): OrgThread => normalizeThreads({ version: 1, taskId: N, threads: [{
    ...card(1, Array.from({ length: n }, (_, j) => { const i = j + 1, a = { text: words(i), at: at(i * 0.2 + 0.1) }; return numbered ? his(i, i * 0.2, { answer: a, replies: [reply(i, 0, words(i), { at: a.at, filedAt: a.at, ...ACK })] }) : { id: tm(i), at: at(i * 0.2), text: `How is bed ${i}?`, via: 'chat', answer: a } }), summary(words(n), n * 0.2 + 0.1)),
    ...(numbered ? {} : { tno: undefined, nextN: undefined }),
  }] } as never, N).threads[0]!
  /** How often one text is looked for in another while `act` runs. */
  const looks = (act: () => unknown): number => { const spy = vi.spyOn(String.prototype, 'includes'); try { act(); return spy.mock.calls.length } finally { spy.mockRestore() } }

  it.each([['with numbers', true], ['from before them', false]])('is named in work that grows with its length, %s', (_what, numbered) => {
    switches(true)
    const [few, lots] = [many(400, numbered), many(4000, numbered)].map((t) => looks(() => named(t))) as [number, number]
    expect(lots).toBeLessThan(few * 11 + 1000)
    expect(lots).toBeLessThan(4000 * 20)
  }, 60_000)

  it('the step that names it looks at it once: its write puts what was found', () => {
    const t = many(400, true), put = naming(t)!, was = oldRulesAsked()
    const made = put(structuredClone(t))
    expect([oldRulesAsked(), isNamed(made), naming(made)]).toEqual([was, true, null])
    expect(made).toEqual(named(t))
    // Written on since it was looked at: looked at once more.
    const since = structuredClone(t) as Raw
    since.reply = 'The hedge is cut.'
    expect(whichMessageOf(put(since as OrgThread) as never, SUMMARY_PLACE)?.ids).toEqual([])
  })
})
