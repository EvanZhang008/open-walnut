/**
 * One message can say several things on one card, in any order: answers to two of his Requests, a decision for him, the
 * card's close, a line with no opening of its own. Each is read as when it is a message of its own: its words are stored
 * once, where its line puts them, or the agent is told. 2026-12-26: two answers and then a decision left the second answer
 * on no Request; an answer and then a line that only closes the card kept neither. What the chat draws and what the card
 * keeps say the same. Made-up garden data.
 */
import fsp from 'node:fs/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-block-orders'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { applyReplyCards, resetHeldCards } from '../../../src/core/org/reply-card.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { chatCards } from '../../../src/lib/card-chat-pieces.js'

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let n = 0

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

type Kept = OrgThread & { messages: Array<{ req?: number; replies?: Array<{ text: string; kind: string }> }> }
/** What one block says: its words, whether it opens the card, and its line. */
interface Block { words?: string; open?: false; attrs: string; /** The Request its words are for: none, his newest one. */ to?: number; decides?: true }
const LATEST = 'latest="Pond pump: looked at"'
const BLOCKS: Record<string, Block> = {
  'answer #3': { words: 'It takes the 40 mm seal.', attrs: `state="done" continues="#3" ${LATEST}`, to: 3 },
  'answer #2': { words: 'The filter was cleaned this morning.', attrs: `state="done" continues="#2" ${LATEST}`, to: 2 },
  decision: { words: 'One seal is left in the shed. Shall I order a spare?', attrs: `state="needs" ask="Order a spare seal?" options="Order it; Wait" kind="user_own" why="He asked to choose the seal himself" ${LATEST}`, decides: true },
  close: { words: 'All three are settled now.', attrs: 'state="done" words="close it please"', decides: true },
  'close with no words': { open: false, attrs: 'state="done" words="close it please"', decides: true },
  'line with no opening': { open: false, words: 'The seal lies in the shed.', attrs: `state="done" ${LATEST}` },
  'line with no words': { open: false, attrs: `state="wip" ${LATEST}` },
}
const textOf = (id: string, b: Block) => [...(b.open === false ? [] : [`<walnut-card open="${id}"/>`]), ...(b.words ? [b.words] : []), `<walnut-card thread="${id}" ${b.attrs}/>`].join('\n')

/** His card: #1, answered before, #2 and #3, and where he asked to close it, those words last (#4). */
async function card(holder: string, writer: string, asksClose: boolean): Promise<string> {
  let id = ''
  for (const [i, text] of ['Is the pond pump running?', 'And is the filter clean?', 'Which seal does it take?', ...(asksClose ? ['Thanks, close it please'] : [])].entries()) {
    const m = await store.fileThreadMessage(holder, { text, via: 'chat', at: ago([60, 32, 31, 30][i]!) })
    if (id) await store.mergeThread(holder, m.thread.id, id, `task:${holder}`, { record: false })
    else id = m.thread.id
  }
  await turn(writer, textOf(id, { words: 'The pump runs since noon.', attrs: `state="done" continues="#1" ${LATEST}` }), 39, 35)
  return id
}
async function turn(writer: string, reply: string, after: number, end: number): Promise<string> {
  const endedAt = ago(end)
  const res = await applyReplyCards({ task: { id: writer, title: 'Pond', threads_on: true } as never, sessionId: `sid-${writer}`, reply, replies: [reply], endedAt, turn: { after: ago(after), upTo: endedAt } as never })
  return JSON.stringify([...res.refused, ...res.notes])
}
beforeAll(async () => {
  _resetThreadsBackendForTesting(false)
  _forgetNumberMarks(); _forgetThreadHoldersForTesting(); resetHeldCards()
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
  await refreshPromptInputs()
})

const names = Object.keys(BLOCKS), apart = (o: string[]) => new Set(o).size === o.length
const TWO = [...names.map((a) => [a]), ...names.flatMap((a) => names.map((b) => [a, b])).filter(apart)]
const THREE = TWO.filter((o) => o.length === 2).flatMap((o) => names.map((c) => [...o, c])).filter(apart)
/** A kept reply says a card's words: all it says, or whole paragraphs of it. */
const says = (reply: string, words: string) => `\n\n${reply}\n\n`.includes(`\n\n${words}\n\n`)

describe.each([['the writer\'s own card', true, [...TWO, ...THREE]], ['a card another task holds', false, TWO]] as const)('the blocks of one message, in every order: %s', (_whose, own, orders) => {
  it.each(orders.map((o) => [o.join(', then '), o] as const))('%s', async (_name, order) => {
    const writer = `writer-${++n}`, holder = own ? writer : `holder-${n}`, blocks = order.map((x) => BLOCKS[x]!), closes = order.some((x) => x.startsWith('close'))
    // Two lines that each say how the card ends: one of them at most is taken, and the agent is told of the other.
    const clash = blocks.filter((b) => b.decides).length > 1
    const id = await card(holder, writer, closes), message = blocks.map((b) => textOf(id, b)).join('\n\n'), told = await turn(writer, message, 34, 1)
    const t = (await store.readThreads(holder)).threads.find((x) => x.id === id)! as Kept, newest = closes ? 4 : 3
    // A decision that names none is in the Request going on, his newest question's, whatever another line names, with the words before it
    // that name none either: one message that says it all and asks. An answer that names his newest question takes those words instead.
    const to = blocks.flatMap((b) => b.to ?? [])
    const plain = to.includes(newest) ? '' : blocks.includes(BLOCKS['line with no opening']!) ? BLOCKS['line with no opening']!.words! : ''
    const ask = [...(plain ? [plain] : []), BLOCKS.decision!.words!].join('\n\n'), decided = blocks.find((b) => b.decides) === BLOCKS.decision
    const kept = t.messages.flatMap((m) => (m.replies ?? []).map((r) => ({ req: m.req!, kind: r.kind, text: r.text })))
    const drawn = (chatCards(message)?.pieces ?? []).flatMap((p) => (p.kind === 'card' ? [p.text] : []))
    for (const b of blocks) {
      if (!b.words) continue
      const its = kept.filter((r) => says(r.text, b.words!))
      if (clash && b.decides && !its.length) { expect(told).toMatch(/went on no card/); continue }
      const inAsk = b === BLOCKS.decision || (decided && b.words === plain)
      expect(its.map((r) => [r.req, r.kind === 'ask']), `${b.words} ${told}`).toEqual([[b.to ?? newest, inAsk]])
      // The question he reads is the decision's own words, no answer to a Request that another line names.
      if (b === BLOCKS.decision) expect([its[0]!.text, t.reply, t.state]).toEqual([ask, ask, 'needs'])
      expect(drawn.filter((d) => says(d, b.words!)), 'the chat draws it once').toHaveLength(1)
    }
    if (clash) return
    expect(told).not.toMatch(/card lines name|opened twice|not applied|went on no card/)
    expect(!!t.closed, told).toBe(closes)
    for (const d of drawn) expect(kept.filter((r) => says(r.text, d)), 'a card of the chat is one kept reply, or a part of it').toHaveLength(1)
  })
})

describe.each([['the writer\'s own card', true], ['a card another task holds', false]] as const)('a line that names one of several that wait: %s', (_whose, own) => {
  const waits = (t: Kept): number[] => { const open = status5Of(t as never, Date.now()).unanswered ?? []; return t.messages.flatMap((m) => (open.includes(m.id) ? [m.req!] : [])) }
  const under = (t: Kept, words: string) => t.messages.flatMap((m) => (m.replies ?? []).filter((r) => r.text.includes(words)).map(() => m.req))
  const plain = { words: 'The shed is tidy again.', attrs: `state="done" ${LATEST}` }
  describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, db) => {
    beforeEach(() => { closeThreadsDb(); _resetThreadsBackendForTesting(db) })
    afterAll(() => { closeThreadsDb(); _resetThreadsBackendForTesting(false) })
    const asksMore = (c: { holder: string; id: string }) => async (text: string, min: number) => {
      const m = await store.fileThreadMessage(c.holder, { text, via: 'chat', at: ago(min) } as never)
      await store.mergeThread(c.holder, m.thread.id, c.id, `task:${c.holder}`, { record: false })
    }
    const start = async (newer: boolean) => { const writer = `writer-${++n}`, holder = own ? writer : `holder-${n}`, id = await card(holder, writer, newer); return { writer, holder, id, now: async () => (await store.readThreads(holder)).threads.find((x) => x.id === id)! as Kept } }

    it.each([['answer #3', 'decision'], ['decision', 'answer #3']])('%s, then %s: the decision is with his newest, not with the one named, and the third waits and is told of', async (...order) => {
      const c = await start(true), told = await turn(c.writer, order.map((x) => textOf(c.id, BLOCKS[x]!)).join('\n\n'), 34, 1), t = await c.now()
      expect([under(t, BLOCKS['answer #3']!.words!), under(t, BLOCKS.decision!.words!), waits(t)]).toEqual([[3], [4], [2]])
      expect(told).toMatch(/#2 \(tm-\S+\) waits for an answer/)
    })

    it('those it leaves are a question each: words of a later turn that name none answer neither', async () => {
      const c = await start(true)
      await turn(c.writer, textOf(c.id, { words: 'It is closed.', attrs: `state="done" continues="#4" ${LATEST}` }), 34, 20)
      expect(waits(await c.now())).toEqual([2, 3])
      const told = await turn(c.writer, textOf(c.id, plain), 19, 1), t = await c.now()
      expect([under(t, plain.words), waits(t)]).toEqual([[4], [2, 3]])
      expect(told).toMatch(/#2 \(tm-\S+\), #3 \(tm-\S+\) wait for an answer; these words name none/)
    })

    /** He asks one more, a question of its own number. */
    const asks = async (c: Awaited<ReturnType<typeof start>>, req: number, at: number) => { await store.writeThreadsFor(c.holder, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => (t.id !== c.id ? t : { ...t, messages: [...t.messages, { id: `tm-more-${req}`, text: `Question ${req}?`, at: ago(at), via: 'chat', req, round: 'ABCDEFG'[req - 1], ownAnswer: true } as never] })) } })) }
    const names = (req: number, words: string) => ({ words, attrs: `state="done" continues="#${req}" ${LATEST}` })

    it('so are those the named answer never touched, and each is told of', async () => {
      const c = await start(false)
      await asks(c, 4, 28)
      const told = await turn(c.writer, textOf(c.id, names(2, 'It is clean.')), 34, 20)
      expect(waits(await c.now())).toEqual([3, 4])
      expect(told).toMatch(/#3 \(tm-\S+\), #4 \(tm-\S+\) wait for an answer/)
      const later = await turn(c.writer, textOf(c.id, plain), 19, 10)
      expect([waits(await c.now()), later]).toEqual([[3, 4], expect.stringMatching(/these words name none/)])
      await turn(c.writer, textOf(c.id, names(3, 'It takes the round one.')), 9, 5)
      expect(waits(await c.now())).toEqual([4])
      // One alone is what words with no name are for.
      await turn(c.writer, textOf(c.id, { ...plain, words: 'All of it is done.' }), 4, 1)
      expect(waits(await c.now())).toEqual([])
    })

    it('one it left waiting is not answered by words with no name for what he asked next', async () => {
      const c = await start(false)
      await turn(c.writer, textOf(c.id, names(2, 'It is clean.')), 34, 20)
      await asks(c, 4, 15)
      await turn(c.writer, textOf(c.id, plain), 19, 1)
      const t = await c.now()
      expect([under(t, plain.words), waits(t)]).toEqual([[4], [3]])
    })

    it.each([['the named one first', false], ['the named one last', true]] as const)('words that name none, beside a line that names one, in a turn he asked nothing in: %s', async (_order, last) => {
      const both = (id: string, req: number) => { const its = [textOf(id, names(req, 'It is clean.')), textOf(id, plain)]; return (last ? its.reverse() : its).join('\n\n') }
      // #4 and #5 wait on, a question each: the words answer neither, and the agent is told of each.
      const c = await start(false)
      await asks(c, 4, 28); await asks(c, 5, 27)
      await turn(c.writer, textOf(c.id, names(2, 'It is new.')), 34, 20)
      const told = await turn(c.writer, both(c.id, 3), 19, 1), t = await c.now()
      expect([under(t, 'It is clean.'), waits(t)]).toEqual([[3], [4, 5]])
      expect(t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.text === plain.words).map((r) => !!(r as { noAnswer?: true }).noAnswer), told).toEqual([true])
      expect(told).toMatch(/#4 \(tm-\S+\), #5 \(tm-\S+\) wait for an answer; these words name none/)
      // #3 alone waits on: they answer it.
      const one = await start(false)
      await turn(one.writer, both(one.id, 2), 34, 1)
      expect([under(await one.now(), plain.words), waits(await one.now())]).toEqual([[3], []])
    })

    it('where the turn began is known from the card alone: what the session read there is noted', async () => {
      const c = await start(false), sid = `sid-${c.writer}`
      await store.writeThreadsFor(c.holder, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => (t.id !== c.id ? t : { ...t, messages: t.messages.map((m) => ({ ...m, sid })) })) } }))
      const ends = async (b: Block, end: number) => { const reply = textOf(c.id, b); await applyReplyCards({ task: { id: c.writer, title: 'Pond', threads_on: true } as never, sessionId: sid, reply, replies: [reply], endedAt: ago(end) }) }
      await ends(names(2, 'It is clean.'), 20)
      await asks(c, 4, 15)
      await ends(plain, 1)
      expect(waits(await c.now())).toEqual([3])
    })

    it.each([['his next question puts the card at work', false], ['and a line names that one', true]] as const)('two that waited together, answered by words with no name, stay answered when %s', async (_when, named) => {
      const c = await start(false)
      await turn(c.writer, textOf(c.id, plain), 34, 20)
      expect(waits(await c.now())).toEqual([])
      const m = await store.fileThreadMessage(c.holder, { text: 'How high is the wall?', via: 'chat', at: ago(15) } as never)
      await store.mergeThread(c.holder, m.thread.id, c.id, `task:${c.holder}`, { record: false })
      expect([(await c.now()).state, waits(await c.now())]).toEqual(['working', [4]])
      if (named) { await turn(c.writer, textOf(c.id, names(4, 'It is waist high.')), 19, 1); expect(waits(await c.now())).toEqual([]) }
      expect((await c.now()).messages.flatMap((x) => (x.replies ?? []).filter((r) => r.text === plain.words).map((r) => [x.req, (r as { for?: number[] }).for]))).toEqual([[3, [2]]])
    })

    it.each([['before', false], ['after', true]] as const)('so do two answered by words with no name %s a line that names another', async (_when, last) => {
      const c = await start(false), its = [textOf(c.id, plain), textOf(c.id, names(1, 'It hums a little.'))]
      await turn(c.writer, (last ? its.reverse() : its).join('\n\n'), 34, 20)
      expect(waits(await c.now())).toEqual([])
      const m = await store.fileThreadMessage(c.holder, { text: 'How high is the wall?', via: 'chat', at: ago(15) } as never)
      await store.mergeThread(c.holder, m.thread.id, c.id, `task:${c.holder}`, { record: false })
      expect(waits(await c.now())).toEqual([4])
      expect((await c.now()).messages.flatMap((x) => (x.replies ?? []).filter((r) => r.text === plain.words).map((r) => [x.req, (r as { for?: number[] }).for]))).toEqual([[3, [2]]])
    })

    it('what a turn with no word on the card read goes on waiting past a plain line for what he asked next, until it is answered', async () => {
      const c = await start(false)
      const more = asksMore(c)
      await turn(c.writer, 'The path is swept.', 34, 28)
      await more('How high is the wall?', 27)
      expect(await turn(c.writer, textOf(c.id, plain), 28, 20)).toMatch(/#2 \(tm-\S+\)|#3 \(tm-\S+\)/)
      expect([under(await c.now(), plain.words), waits(await c.now())]).toEqual([[4], [2, 3]])
      await more('Which hose fits the pump?', 19)
      expect(waits(await c.now())).toEqual([2, 3, 5])
      await turn(c.writer, textOf(c.id, names(5, 'The wide one.')), 20, 10)
      expect(waits(await c.now())).toEqual([2, 3])
      await turn(c.writer, textOf(c.id, names(2, 'It is clean.')), 10, 5)
      expect(waits(await c.now())).toEqual([3])
      await turn(c.writer, textOf(c.id, { ...plain, words: 'All of it is done.' }), 5, 1)
      expect(waits(await c.now())).toEqual([])
    })

    it('the same where he asks once more while the turn writes: its plain line answers the one it read, and the rest wait', async () => {
      const c = await start(false), more = asksMore(c)
      await turn(c.writer, 'The path is swept.', 34, 28)
      await more('How high is the wall?', 27)
      await more('Which hose fits the pump?', 19)
      const told = await turn(c.writer, textOf(c.id, plain), 28, 20)
      expect([under(await c.now(), plain.words), waits(await c.now())]).toEqual([[4], [2, 3, 5]])
      expect(told).toMatch(/#2 \(tm-\S+\)|#3 \(tm-\S+\)/)
    })

    it.each([['names another', 'It is still clean.'], ['says nothing', '']])('what a turn read and left goes on waiting past words with no name, also where it was put on the card after that turn ended: the turn %s', async (_what, words) => {
      const c = await start(false)
      await turn(c.writer, textOf(c.id, names(2, 'It is clean.')), 34, 32)
      await turn(c.writer, textOf(c.id, names(3, 'It takes a new one.')), 32, 29)
      const more = asksMore(c)
      await more('How high is the wall?', 28)
      if (words) await more('Which hose fits the pump?', 27)
      await turn(c.writer, words ? textOf(c.id, names(2, words)) : textOf(c.id, { open: false, attrs: `state="wip" ${LATEST}` }), 29, 20)
      expect(waits(await c.now())).toEqual(words ? [4, 5] : [4])
      if (!words) await more('Which hose fits the pump?', 19)
      const told = await turn(c.writer, textOf(c.id, plain), words ? 19 : 20, 10)
      expect([waits(await c.now()), told]).toEqual([words ? [4, 5] : [4], expect.stringMatching(/#4 \(tm-\S+\)/)])
    })

    it.each([['before', false], ['after', true]] as const)('words that answer none, %s a line that names one, in a turn he wrote on during, end no question and each is told of', async (_when, last) => {
      const c = await start(false), its = [textOf(c.id, names(5, 'The pump timer is set to noon.')), textOf(c.id, plain)]
      await turn(c.writer, textOf(c.id, names(2, 'It is clean.')), 34, 30)
      await turn(c.writer, textOf(c.id, names(3, 'It takes a new one.')), 30, 29)
      // Three more, a merge put on the card later than the turn that passed them over ended.
      for (const [i, text] of ['How high is the wall?', 'When does the pump timer start?', 'Which hose fits the pump?'].entries()) {
        const m = await store.fileThreadMessage(c.holder, { text, via: 'chat', at: ago(28 - i) } as never)
        await store.mergeThread(c.holder, m.thread.id, c.id, `task:${c.holder}`, { record: false })
      }
      await turn(c.writer, textOf(c.id, names(2, 'It is still clean.')), 29, 20)
      expect(waits(await c.now())).toEqual([4, 5, 6])
      await asks(c, 7, 15)
      expect(await turn(c.writer, (last ? its.reverse() : its).join('\n\n'), 19, 16)).toMatch(/#4 \(tm-\S+\), #6 \(tm-\S+\)/)
      const t = await c.now(), stored = t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.text === plain.words) as Array<{ noAnswer?: true; for?: number[] }>
      expect([waits(t), stored.map((r) => [!!r.noAnswer, r.for])]).toEqual([[4, 6, 7], [[true, undefined]]])
    })

    it('two that waited together are both answered by words with no name, and stay so when he asks again', async () => {
      const c = await start(false)
      await turn(c.writer, textOf(c.id, plain), 34, 20)
      expect(waits(await c.now())).toEqual([])
      await asks(c, 4, 15)
      expect(waits(await c.now())).toEqual([4])
      await turn(c.writer, textOf(c.id, names(4, 'It is the fourth.')), 19, 1)
      expect(waits(await c.now())).toEqual([])
    })
  })
})

describe.each([['the writer\'s own card', true], ['a card another task holds', false]] as const)('a close on his words, when he has not read all of it: %s', (_whose, own) => {
  const start = async (closes: boolean) => { const writer = `writer-${++n}`, holder = own ? writer : `holder-${n}`; return { writer, holder, id: await card(holder, writer, closes) } }
  const read = async (c: { holder: string; id: string }) => {
    const t = (await store.readThreads(c.holder)).threads.find((x) => x.id === c.id)! as Kept & { messages: Array<{ replies?: Array<{ text: string; acted?: unknown }> }> }
    return { closed: !!t.closed, state: t.state, of: (words: string) => t.messages.flatMap((m) => m.replies ?? []).filter((r) => r.text.includes(words)).map((r) => !!r.acted) }
  }
  const SETTLED = 'All of it is settled now.', close = (quote: string, words?: string) => ({ ...(words ? { words } : { open: false as const }), attrs: `state="done" words="${quote}"` })

  it('a close on words he never wrote is refused, and the words above it wait for him unread', async () => {
    const c = await start(true)
    expect(await turn(c.writer, textOf(c.id, close('you may shut this card', SETTLED)), 34, 1)).toMatch(/Not closed/)
    const t = await read(c)
    expect([t.closed, t.of(SETTLED)]).toEqual([false, [false]])
  })

  it.each([
    ['a decision', BLOCKS.decision!],
    ['an answer to another message of his', BLOCKS['answer #3']!],
  ])('%s of an earlier turn, said after he asked to close: the card stays open', async (_what, before) => {
    const c = await start(true)
    await turn(c.writer, textOf(c.id, before), 34, 20)
    await turn(c.writer, [textOf(c.id, BLOCKS['answer #2']!), textOf(c.id, close('close it please'))].join('\n\n'), 19, 1)
    const t = await read(c)
    expect([t.closed, t.of(before.words!), t.of(BLOCKS['answer #2']!.words!)]).toEqual([false, [false], [false]])
  })
})
