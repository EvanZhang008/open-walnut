/**
 * A card with threads_reply_is_card on (src/core/org/thread-view.ts cardView, its `reply` option;
 * thread-reply-view.ts): the description is the newer of the stored one and the newest answer under
 * his message, whole, and the answer that is the description is not listed again. A thread whose
 * two cards say one reply joins as one (thread-one-reply.ts). Off: as before. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { cardView, STAND_IN_MAX } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { replyIsCardIn } from '../../../src/core/org/thread-view.js'
import { replyIsCardNow } from '../../../src/core/org/reply-is-card-switch.js'
import { setEachQuestion } from '../../../src/core/org/thread-question.js'
import { mergeOneReply } from '../../../src/core/org/thread-one-reply.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { fullNote } from '../../../src/core/org/card-full.js'
import { THREADS_BY_RUN } from '../../../src/core/experimental.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 9, min)).toISOString()
afterEach(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setEachQuestion(false) })
const replyIsCard = (on = true) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }

const TABLE = '| Case | Height |\n|---|---|\n| Deer | 2 m |\n| Rabbits | 1 m |'
const ANSWER = `The fence height by case:\n\n${TABLE}\n\n${'The posts go in on Monday. '.repeat(20).trim()}`

const thread = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-aaaaaaaaaaaa', title: 'Orchard fence', state: 'answered', createdAt: at(0), updatedAt: at(2), by: 'task:lead-1',
  messages: [{ id: 'tm-aaaaaaaaaaaa', text: 'how tall should the fence be?', via: 'chat', at: at(0), answer: { text: ANSWER, at: at(1) } }],
  ...over,
} as OrgThread)

describe('the card with the switch on', () => {
  it('no line: the newest answer is the description whole, and it is not listed again', () => {
    const v = cardView(thread(), undefined, { reply: true })
    expect(v.summary).toMatchObject({ text: ANSWER, by: 'node', from: 'answer', whole: true, at: at(1) })
    expect(v.unread).toEqual([])
    // Off: Walnut's one-sentence stand-in, the answer listed under it.
    const off = cardView(thread())
    expect(off.summary.by).toBe('walnut')
    expect(Array.from(off.summary.text).length).toBeLessThanOrEqual(STAND_IN_MAX)
    expect(off.unread).toHaveLength(1)
  })

  it('a reply written as the description: shown whole, its answer under his message not shown twice', () => {
    const t = thread({ reply: ANSWER, replyIs: 'reply', replyAt: at(2), reply_by: 'task:lead-1' })
    const v = cardView(t, undefined, { reply: true })
    expect(v.summary).toMatchObject({ text: ANSWER, whole: true, at: at(2) })
    expect(v.unread).toEqual([])
  })

  it('a part of a reply for several threads: the answer that holds it is not listed again either', () => {
    const part = `The fence height by case:\n\n${TABLE}`
    const t = thread({ reply: part, replyIs: 'reply', replyAt: at(2), reply_by: 'task:lead-1' })
    expect(cardView(t, undefined, { reply: true }).unread).toEqual([])
  })

  it('a stored part wins over the newer answer it is a part of: the thread shows its own part, not both', () => {
    const part = `The fence height by case:\n\n${TABLE}`
    const both = `${part}\n\nSeeds: Larch Seeds delivers on Friday.`
    // The answer under his message was kept after the part was written (a later read of the chat).
    const t = thread({ reply: part, replyIs: 'reply', replyAt: at(1), reply_by: 'task:lead-1', messages: [
      { id: 'tm-aaaaaaaaaaaa', text: 'how tall should the fence be?', via: 'chat', at: at(0), answer: { text: both, at: at(3) } },
    ] })
    const v = cardView(t, undefined, { reply: true })
    expect(v.summary).toMatchObject({ text: part, whole: true })
    expect(v.unread).toEqual([])
    // Not marked as a reply's part: the newer answer is the description, as before.
    expect(cardView({ ...t, replyIs: undefined }, undefined, { reply: true }).summary.text).toBe(both)
  })

  it('an answer newer than the stored description is the description', () => {
    const t = thread({ reply: 'Two metres.', replyAt: at(1), reply_by: 'task:lead-1', messages: [
      { id: 'tm-aaaaaaaaaaaa', text: 'how tall?', via: 'chat', at: at(0), answer: { text: 'Two metres.', at: at(1) } },
      { id: 'tm-bbbbbbbbbbbb', text: 'and for rabbits?', via: 'chat', at: at(3), answer: { text: ANSWER, at: at(4) } },
    ] })
    expect(cardView(t, undefined, { reply: true }).summary).toMatchObject({ text: ANSWER, from: 'answer', whole: true })
  })
})

describe('two cards answered by one reply join as on main; a description a line wrote is a summary of its own (review round 1, S5)', () => {
  const file = (reply: ((n: number) => string) | null): ThreadsFile => ({
    version: 1, taskId: 'lead-1',
    threads: [1, 2].map((n) => ({
      id: `th-${String(n).repeat(12)}`, title: n === 1 ? 'Fence height' : 'Gate swing', titled: true, state: 'answered', createdAt: at(n), updatedAt: at(5), by: 'task:lead-1',
      ...(reply ? { reply: reply(n), replyIs: 'reply', replyAt: at(5), reply_by: 'task:lead-1' } : {}),
      messages: [{ id: `tm-${String(n).repeat(12)}`, text: n === 1 ? 'how tall is the fence?' : 'which way does the gate swing?', via: 'chat', at: at(n), answer: { text: ANSWER, at: at(4) } }],
    } as OrgThread)),
  })

  it('one reply with no line answered both: merged into the older question\'s thread, the switch on or off', () => {
    setEachQuestion(true)
    for (const on of [true, false]) {
      replyIsCard(on)
      expect(mergeOneReply(file(null), at(6), { ...file(null), threads: [] }).merged, String(on)).toEqual([{ into: 'th-111111111111', from: ['th-222222222222'] }])
    }
  })

  it('a description its line wrote, even the whole reply on both, or a part each: two cards', () => {
    setEachQuestion(true); replyIsCard()
    expect(mergeOneReply(file(() => ANSWER), at(6), { ...file(() => ANSWER), threads: [] }).merged).toEqual([])
    expect(mergeOneReply(file((n) => `Part ${n} of the reply.`), at(6), { ...file(null), threads: [] }).merged).toEqual([])
  })
})

describe('the checks that read the description read the reply card', () => {
  it('the card-full note asks for the next reply, not a summary apart', () => {
    replyIsCard()
    expect(fullNote('th-aaaaaaaaaaaa', 'which posts', true)).toContain('His card is your reply itself')
    expect(fullNote('th-aaaaaaaaaaaa', 'which posts', true)).not.toContain('thread_update')
    expect(fullNote('th-aaaaaaaaaaaa', 'which posts')).toContain('thread_update')
  })
})

describe('the switch is in force only with card lines and one matter on', () => {
  it('the server\'s switch and the web\'s rule agree on every mix of the three', () => {
    const ids = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter'] as const
    for (let n = 0; n < 8; n++) {
      const [own, tag, one] = [n & 1, n & 2, n & 4].map(Boolean)
      setReplyIsCard(own); setReplyTag(tag); setOneMatter(one)
      const flags = Object.fromEntries(ids.map((id, i) => [id, [own, tag, one][i]]))
      expect(replyIsCardNow(), JSON.stringify(flags)).toBe(own && tag && one)
      expect(replyIsCardIn(flags), JSON.stringify(flags)).toBe(own && tag && one)
    }
    // "Every experiment on" turns Threads on as the one set (inThreadsSet in the registryVALUES), the three of them in it.
    expect(replyIsCardIn({ every_experiment: true })).toBe(true)
    // A test run's own Threads keep the rule from before: each of the three keeps its own switch.
    expect(replyIsCardIn({ every_experiment: true, threads: true, [THREADS_BY_RUN]: true })).toBe(false)
  })
})
