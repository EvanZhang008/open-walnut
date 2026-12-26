/**
 * A card line for a thread another node holds, any node, is written where it lives
 * (src/core/org/card-line-below.ts; 2026-12-18, the user: "anyone can append to task"; 2026-12-19:
 * "every task can change the thread status"): its state, words and TL;DR, a close on his words, a
 * merge into another thread of the same holder. What every writer meets still holds: a closed thread,
 * one waiting on his decision, a TL;DR that is none, and a decision line goes by thread_update. An id
 * no node holds is left for the own-thread write, which refuses it. Made-up garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-card-line-below'))

import { belowPatch, belowRefusal, holderOf, linesForBelow } from '../../../src/core/org/card-line-below.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
import { emptyThreads, fileMessage, updateThread } from '../../../src/core/org/threads-model.js'
import { _forgetThreadHoldersForTesting } from '../../../src/core/org/thread-holder-find.js'
import type { CardTag } from '../../../src/lib/card-tag-types.js'
import { holderToldWords } from '../../../src/core/org/thread-holder-told.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { cardsWithWords, turnLines } from '../../../src/core/org/turn-words.js'
import { closedWhy } from '../../../src/core/org/reply-card-decision.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { lineAnswers, type LineRefusal } from '../../../src/core/org/reply-card-told.js'

const LEAD = 'lead-garden'
const CHILD = 'child-pond'
const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString()

async function threadOn(node: string, more: Record<string, unknown> = {}, text = 'is the pond pump running?'): Promise<string> {
  let id = ''
  await writeThreadsFor(node, (cur) => {
    let f = fileMessage(cur.threads.length ? cur : emptyThreads(node), { text, via: 'chat', at: at(0) }).file
    id = f.threads[f.threads.length - 1]!.id
    f = updateThread(f, id, { title: 'Pond pump check', description: 'Whether the new pond pump runs.', state: 'working', latest: 'Pond pump: filter clogged, cleaning it.', ...more }, `task:${node}`, at(1)).file
    return { file: f, out: undefined }
  })
  return id
}
const childThread = (more: Record<string, unknown> = {}) => threadOn(CHILD, more)
const threadOf = async (node: string, id: string) => (await readThreads(node)).threads.find((x) => x.id === id)!

describe('a line for a thread another node holds', () => {
  afterEach(() => { _forgetThreadHoldersForTesting(); setThreadsRequests(false) })

  it('the patch a state line makes: its state, words and TL;DR; none for a decision, merge or close', () => {
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'answered', summary: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' } as CardTag))
      .toEqual({ state: 'answered', reply: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' })
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'waiting' } as CardTag)).toEqual({ state: 'pending' })
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'needs', ask: 'Which pump?' } as CardTag)).toBeNull()
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'answered', merge: 'th-0a1d00000002' } as CardTag)).toBeNull()
    expect(belowPatch({ thread: 'th-0a1d00000001', state: 'done', words: 'close it' } as CardTag)).toBeNull()
  })

  it('is written on the holder\'s thread, by the writer, and leaves the writer\'s own lines', async () => {
    const id = await childThread()
    const own = { thread: 'th-0a1d0000000a', state: 'working' } as CardTag
    const told: unknown[] = []
    const left = await linesForBelow({ id: LEAD }, 'sid-lead', [own, { thread: id, state: 'answered', summary: 'Pump runs; filter cleaned.', latest: 'Pond pump runs since the filter clean' } as CardTag], (...rs) => told.push(...rs))
    expect(left).toEqual([own])
    expect(told).toEqual([])
    const t = await threadOf(CHILD, id)
    expect(t.state).toBe('answered')
    expect(t.reply).toBe('Pump runs; filter cleaned.')
    expect(t.latest).toBe('Pond pump runs since the filter clean')
    expect((await holderOf(LEAD, id))?.node).toBe(CHILD)
  })

  describe('with the line\'s word on its reply in force', () => {
    const inForce = async (on: boolean) => {
      // Through the config too: a write reads the switches from it.
      await updateConfig({ experimental: { threads_one_matter: on, threads_reply_tag: on, threads_reply_is_card: on } } as never)
      setOneMatter(on); setReplyTag(on); setReplyIsCard(on)
    }
    beforeEach(() => inForce(true))
    afterEach(() => inForce(false))
    const table = 'All four ponds: two run, one is dry, one waits for its pump on Friday.'
    const step = 'Two of the four pumps are checked, the third is open on the bench, and the last one follows after lunch; nothing has gone wrong so far and nothing is needed.'
    const write = (cards: Array<Record<string, unknown>>, told: unknown[] = []) => linesForBelow({ id: LEAD }, 'sid-lead', cards as unknown as CardTag[], (...rs) => told.push(...rs), { at: at(9) })

    // 2026-12-24: a task handed a thread wrote each step above its working line, and each one took the
    // place of the whole table the holder had just written, unread, as one more reply for him to read.
    it('a working or waiting line is no news: the holder\'s words stay, only the TL;DR moves; an update or a result is written', async () => {
      const id = await childThread({ state: 'answered', reply: table })
      for (const state of ['working', 'waiting']) {
        const told: LineRefusal[] = []
        // No reply is written, so no word of its place is judged or told; a wait with no time hears when it is woken.
        await write([{ thread: id, part: step, latest: `Pond pumps: two of four checked (${state})`, state, continues: [57] }], told)
        const t = await threadOf(CHILD, id)
        expect(t.reply, state).toBe(table)
        expect(t.latest).toBe(`Pond pumps: two of four checked (${state})`)
        expect(lineAnswers(told).refused, state).toEqual([])
        expect(told, state).toEqual(state === 'waiting' ? [expect.objectContaining({ kind: 'until', key: 'until:none', thread: id, notice: true })] : [])
      }
      // A progress line with only a summary says it as the TL;DR.
      await write([{ thread: id, state: 'working', summary: 'Pond pumps: three of four checked' }])
      expect(await threadOf(CHILD, id)).toMatchObject({ reply: table, latest: 'Pond pumps: three of four checked' })
      await write([{ thread: id, part: step, state: 'working', update: true }])
      expect((await threadOf(CHILD, id)).reply).toContain(step)
      await write([{ thread: id, part: 'All four pumps run.', state: 'answered' }])
      expect((await threadOf(CHILD, id)).reply).toContain('All four pumps run.')
    })

    it('a result said earlier in the turn is written when the turn ends on a working line', async () => {
      for (const first of [{ state: 'answered' }, { state: 'done' }, { state: 'needs', ask: 'Order a spare seal?' }, { state: 'working', update: true }]) {
        const id = await childThread({ state: 'working' })
        const file = await readThreads(LEAD)
        const result = 'All four pumps run; the third got a new seal.'
        const reads = [{ cards: [{ thread: id, part: result, ...first } as CardTag] }, { cards: [{ thread: id, part: 'Now tidying the bench.', state: 'working' } as CardTag] }]
        const { cards } = cardsWithWords(file, [reads[1]!.cards[0]!], turnLines(file, reads))
        expect(cards[0]).toMatchObject({ state: 'working', update: true })
        await write(cards as unknown as Array<Record<string, unknown>>)
        expect((await threadOf(CHILD, id)).reply).toContain(result)
      }
    })

    it('a done line is a result he has not read: the Done check reads only the writer\'s own threads', async () => {
      const id = await childThread({ state: 'working' })
      await write([{ thread: id, part: 'All four pumps run now. Shall I also order a spare seal for you?', state: 'done' }])
      const t = await threadOf(CHILD, id)
      expect(t.reply).toContain('Shall I also order a spare seal')
      expect(JSON.stringify(t)).not.toContain('"how":"done"')
    })

    it('a progress line on a thread Walnut settled moves its TL;DR alone, however much it says, and the answer he read stays', async () => {
      const settled = { how: 'acked', at: at(2), by: 'agent', settled: 'answered' }
      const close = async (id: string) => writeThreadsFor(CHILD, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, state: 'answered', reply: table, closed: settled } as unknown as OrgThread : t)) }, out: undefined }))
      const bare = await childThread(); await close(bare)
      await write([{ thread: bare, part: 'On it.', latest: 'Pond pump: a second look at the seal', state: 'working' }])
      expect(await threadOf(CHILD, bare)).toMatchObject({ reply: table, latest: 'Pond pump: a second look at the seal', closed: { settled: 'answered' } })
      const more = await childThread(); await close(more)
      await write([{ thread: more, part: step, latest: 'Pond pump: the seal leaks again', state: 'working' }])
      expect(await threadOf(CHILD, more)).toMatchObject({ reply: table, latest: 'Pond pump: the seal leaks again', state: 'answered', closed: { settled: 'answered' } })
      // The result opens it, with the answer he reads next.
      await write([{ thread: more, part: step, state: 'answered' }])
      const t = await threadOf(CHILD, more)
      expect(t).toMatchObject({ state: 'answered' })
      expect(t.closed).toBeUndefined()
    })
  })

  it('a close and a merge on his words, which he wrote in the writer\'s chat, are written on the holder with his words carried there', async () => {
    const shut = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    const from = await threadOn(CHILD, {}, 'and the lily pads?')
    const into = await threadOn(CHILD, {}, 'what about the pond plants?')
    // His words are in the writer's own chat (its Threads), never on the holder's threads.
    await writeThreadsFor(LEAD, (cur) => {
      let f = fileMessage(cur.threads.length ? cur : emptyThreads(LEAD), { text: 'the pond pump works now, close that card', via: 'chat', at: at(5) }).file
      f = fileMessage(f, { text: 'lily pads and pond plants are one subject, combine them', via: 'chat', at: at(6), threadId: f.threads[f.threads.length - 1]!.id }).file
      return { file: f, out: undefined }
    })
    const told: Array<{ kind: string; reason?: string }> = []
    const left = await linesForBelow({ id: LEAD }, 'sid-lead', [
      { thread: shut, state: 'done', words: 'the pond pump works now, close that card' } as CardTag,
      { thread: from, merge: into, words: 'lily pads and pond plants are one subject' } as CardTag,
    ], (...rs) => told.push(...(rs as Array<{ kind: string }>)), { at: at(8) })
    expect(left).toEqual([])
    expect(told.filter((r) => r.kind === 'merge' || r.kind === 'close'), JSON.stringify(told)).toEqual([])
    const closed = await threadOf(CHILD, shut)
    expect(closed.closed).toMatchObject({ how: 'acked', by: `task:${LEAD}` })
    expect(closed.messages.some((m) => m.text === 'the pond pump works now, close that card')).toBe(true)
    expect((await readThreads(CHILD)).threads.find((x) => x.id === from)?.mergedInto?.id).toBe(into)
    // A line naming the merged id writes the thread it went into, as the holder's own line would.
    await linesForBelow({ id: LEAD }, 'sid-lead', [{ thread: from, state: 'working', summary: 'Thinning the pads and the plants together.' } as CardTag], () => {}, { at: at(9) })
    expect((await threadOf(CHILD, into)).reply).toBe('Thinning the pads and the plants together.')
  })

  it('a close the holder\'s store would refuse (no words of his anywhere) is refused, never written', async () => {
    setThreadsRequests(true)
    const id = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    const told: Array<{ kind: string }> = []
    await linesForBelow({ id: LEAD }, 'sid-lead', [{ thread: id, state: 'done', words: 'shut the pump card please' } as CardTag], (...rs) => told.push(...(rs as Array<{ kind: string }>)), { at: at(8) })
    expect(told.map((r) => r.kind)).toEqual(['close'])
    expect((await threadOf(CHILD, id)).closed).toBeUndefined()
  })

  it('a decision line is written there as the holder\'s own (2026-12-21); an id no node holds is left for the own write', async () => {
    const id = await childThread()
    const needs = { thread: id, state: 'needs', ask: 'Which pump should be ordered?', summary: 'Two pumps fit the pond; the quieter one costs more. Once you pick, I order it and fit it.', options: ['Quiet pump', 'Cheap pump'], kind: 'user_own', why: 'He asked to pick the pump himself.' } as CardTag
    const stranger = { thread: 'th-0a1d000000ff', state: 'answered', summary: 'x' } as CardTag
    const told: Array<{ kind: string; reason: string }> = []
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [needs, stranger], (...rs) => told.push(...(rs as Array<{ kind: string; reason: string }>)))).toEqual([stranger])
    expect(told).toEqual([])
    expect((await threadOf(CHILD, id)).state).toBe('needs')
  })

  it('a line moves a card waiting on his decision and an answered card as it says (2026-12-21); a closed card is not written', async () => {
    const asked = await childThread({ state: 'needs', ask: 'Which pump should be ordered?', reply: 'Two pumps fit; pick one.', options: [{ label: 'Order the quiet pump' }, { label: 'Order the cheap pump' }], user_kind: 'user_own', user_kind_why: 'He asked to pick the pump himself.' })
    const done = await childThread({ state: 'answered', reply: 'The pump runs again.' })
    const told: Array<{ key: string }> = []
    await linesForBelow({ id: LEAD }, 'sid-lead', [
      { thread: asked, state: 'answered', summary: 'Both pumps fit; he picked the quiet one.' } as CardTag,
      { thread: done, state: 'working', summary: 'Checking the flow too.', latest: 'Pond pump: checking the flow' } as CardTag,
    ], (...rs) => told.push(...(rs as Array<{ key: string }>)))
    const file = (await readThreads(CHILD)).threads
    expect(file.find((x) => x.id === asked)!.state).toBe('answered')
    const moved = file.find((x) => x.id === done)!
    expect(moved.state).toBe('working')
    expect(moved.latest).toBe('Pond pump: checking the flow')
    expect(told).toEqual([])
    expect(belowRefusal({ ...moved, closed: { how: 'acked', at: at(5), by: 'human' } }, { thread: done, state: 'answered' } as CardTag)).toBeTruthy()
  })

  it('an outrun end writes nothing there and says so; a moved copy in the writer\'s file names the node it moved to', async () => {
    const id = await childThread()
    const line = { thread: id, state: 'answered', summary: 'Pump runs.' } as CardTag
    const told: Array<{ kind: string }> = []
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [line], (...rs) => told.push(...(rs as Array<{ kind: string }>)), { outrun: true })).toEqual([])
    expect(told.map((r) => r.kind)).toEqual(['gone'])
    expect((await threadOf(CHILD, id)).state).toBe('working')
    await writeThreadsFor(LEAD, (cur) => ({ file: { ...(cur.threads.length ? cur : emptyThreads(LEAD)), threads: [{ id, title: 'Pond pump check', state: 'working', messages: [], createdAt: at(0), updatedAt: at(0), movedTo: { task: CHILD, title: 'Pond pump', at: at(1) } } as never] }, out: undefined }))
    expect(await linesForBelow({ id: LEAD }, 'sid-lead', [line], () => {}, { at: at(3) })).toEqual([])
    expect((await threadOf(CHILD, id)).state).toBe('answered')
  })
})

describe('what the holder hears and reads after another task wrote its thread', () => {
  const t = { id: 'th-0a1d00000077', title: 'Pond pump check', state: 'working', reply: 'Cleaning the filter.', closed: undefined } as unknown as OrgThread

  it('one line names the writer, the thread and what changed; nothing changed says nothing', () => {
    const line = holderToldWords({ id: LEAD, title: 'Garden lead' }, t, { ...t, state: 'answered', reply: 'The pump runs again.' } as OrgThread)!
    expect(line).toContain(`Task "Garden lead" (${LEAD}) wrote your thread th-0a1d00000077 "Pond pump check"`)
    expect(line).toContain('set it answered')
    expect(line).toContain('its summary now: "The pump runs again."')
    expect(holderToldWords({ id: LEAD }, t, { ...t, closed: { how: 'acked', at: at(5), by: `task:${LEAD}`, why: 'The pump runs again.' } } as OrgThread)).toContain('closed it: The pump runs again.')
    expect(holderToldWords({ id: LEAD }, t, undefined, 'th-0a1d00000078')).toContain('merged it into th-0a1d00000078')
    expect(holderToldWords({ id: LEAD }, t, t)).toBeNull()
  })

  it('the holder\'s next line on a thread another task closed reads who closed it and why', () => {
    const closed = { ...t, closed: { how: 'acked', at: at(5), by: `task:${LEAD}`, why: 'The pump runs again.' } } as OrgThread
    expect(closedWhy(closed, CHILD)).toBe(`th-0a1d00000077 is closed by task ${LEAD} (The pump runs again): a new ask about it is a new thread, which Walnut files and names to you`)
    // Its own close, or his, reads as before.
    expect(closedWhy(closed, LEAD)).toBe('th-0a1d00000077 is closed: a new ask about it is a new thread, which Walnut files and names to you')
  })

  it('another task\'s words over an answer he has not read: the answer stays on the thread, a reply of its own, unread', () => {
    const f = { version: 1, taskId: CHILD, threads: [{ id: 'th-0a1d00000079', title: 'Pond pump check', titled: true, state: 'answered', reply: 'The pump runs again after the filter clean.', replyAt: at(2), createdAt: at(0), updatedAt: at(2), by: `task:${CHILD}`,
      messages: [{ id: 'tm-0a1d00000079', at: at(0), text: 'is the pond pump running?', via: 'chat', answer: { text: 'On it.', at: at(1), interim: true } }] }] } as never
    const r = updateThread(f, 'th-0a1d00000079', { reply: 'The flow is back to full too.' }, `task:${LEAD}`, at(4))
    expect(r.thread.reply).toBe('The flow is back to full too.')
    const { file } = withRequests(f, r.file, { node: CHILD, at: at(4), marks: { thread: 1, req: 1 }, by: `task:${LEAD}` } as never)
    const replies = (file.threads[0]!.messages as unknown as Array<{ replies?: Array<{ text: string; acted?: unknown }> }>).flatMap((m) => m.replies ?? [])
    expect(replies.filter((x) => !x.acted).map((x) => x.text)).toEqual(expect.arrayContaining(['The pump runs again after the filter clean.', 'The flow is back to full too.']))
  })
})
