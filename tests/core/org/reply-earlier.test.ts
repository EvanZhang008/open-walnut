/**
 * A result he has not seen stays on the card when a new reply part replaces it (threads_reply_is_card,
 * fix pass 2 F9; src/core/org/reply-earlier.ts, threads-model.ts updateThread, thread-view.ts cardView).
 * The description is the part exactly; the earlier result is one bounded note under it while he has
 * not seen it; an answer under his message leaves no note (the card lists it among his unread
 * answers); `reply` keeps today's cap. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, setAnswers, updateThread, THREAD_REPLY_MAX, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { cardView, hasThreadNews } from '../../../src/core/org/thread-view.js'
import { descriptionOf, EARLIER_LABEL } from '../../../src/core/org/thread-reply-view.js'
import { EARLIER_MAX } from '../../../src/core/org/thread-one-matter.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { threadRead, threadRow } from '../../../src/ops/org-answer-shapes.js'
import { planThreadWrites } from '../../../src/core/sessions/status-threads.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const replyIsCard = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => replyIsCard(false))

const FIRST = 'The posts are in along the north side; the wire goes up tomorrow from the yard by the station.'
const SECOND = 'The wire is up on the north side; the gate goes in on Friday.'

/** His question, answered at 1; then the fence results Walnut writes as reply parts in turns he did not start. */
function fence(): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how is the orchard fence going?', via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'The posts arrive on Monday.', at: at(1) }]])).file
  f = updateThread(f, id, { title: 'Orchard fence', state: 'answered', reply: 'The posts arrive on Monday.' }, BY, at(1)).file
  // He read it: his reaction after the answer.
  f = updateThread(f, id, { known: 'all' }, 'human', at(2)).file
  return { f, id }
}
const part = (f: ThreadsFile, id: string, words: string, when: string) => updateThread(f, id, { state: 'answered', reply: words, reply_is: 'reply' }, BY, when, undefined, { line: true })

describe('a result in a turn he did not start, then another for the same thread, both unread', () => {
  it('the card shows the second whole and the first as the earlier note; the description stays the second exactly', () => {
    replyIsCard(true)
    let { f, id } = fence()
    f = part(f, id, FIRST, at(5)).file
    const t = part(f, id, SECOND, at(7)).thread
    expect(descriptionOf(t)).toBe(SECOND)
    expect(t.replyEarlier).toBe(FIRST)
    const card = cardView(t, undefined, { reply: true }).summary
    // The description alone in `text`; the note apart, for the client to draw under the box (review round 1, S2).
    expect(card).toMatchObject({ text: SECOND, earlier: FIRST, whole: true })
    // `reply` carries the note the way a kept result reads today.
    expect(t.reply).toBe(`${SECOND}\n\n${EARLIER_LABEL.en} ${FIRST}`)
    // One level only: a third part keeps the second, never the first under it.
    const third = part({ ...f, threads: f.threads.map((x) => (x.id === id ? t : x)) }, id, 'The gate is in.', at(9)).thread
    expect(third.replyEarlier).toBe(SECOND)
  })

  it('after he reacted, only the second; a part written after that keeps no note', () => {
    replyIsCard(true)
    let { f, id } = fence()
    f = part(f, id, FIRST, at(5)).file
    f = part(f, id, SECOND, at(7)).file
    f = updateThread(f, id, { known: 'all' }, 'human', at(8)).file
    const t = f.threads.find((x) => x.id === id)!
    expect(hasThreadNews(t)).toBe(false)
    expect(cardView(t, undefined, { reply: true }).summary).toMatchObject({ text: SECOND })
    expect(cardView(t, undefined, { reply: true }).summary.earlier).toBeUndefined()
    expect(part(f, id, 'The gate is in.', at(9)).thread.replyEarlier).toBeUndefined()
  })

  it('an earlier result that is an answer under his message leaves no note, and is still listed unread', () => {
    replyIsCard(true)
    let f = fileMessage(emptyThreads('lead-1'), { text: 'how is the orchard fence going?', via: 'chat', at: at(0) }).file
    const id = f.threads[0].id
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: FIRST, at: at(1) }]])).file
    f = part(f, id, FIRST, at(1)).file
    const t = part(f, id, SECOND, at(7)).thread
    expect(t.replyEarlier).toBeUndefined()
    const card = cardView(t, undefined, { reply: true })
    expect(card.summary.text).toBe(SECOND)
    expect(card.unread.map((x) => x.answer?.text)).toEqual([FIRST])
  })

  it('the same words again write nothing', () => {
    replyIsCard(true)
    let { f, id } = fence()
    f = part(f, id, FIRST, at(5)).file
    f = part(f, id, SECOND, at(7)).file
    const before = f.threads.find((x) => x.id === id)!
    // The line pipeline reads the same part as the same words: no write is planned (its compares read descriptionOf).
    expect(planThreadWrites(f, [{ id, title: 'Orchard fence', state: 'answered', progress: SECOND, part: true }], [], {}).writes).toEqual([])
    // And the store keeps the description, its whole and its note as they were.
    const again = part(f, id, SECOND, at(9)).thread
    expect({ reply: again.reply, replyWhole: again.replyWhole, replyEarlier: again.replyEarlier, replyAt: again.replyAt }).toEqual({ reply: before.reply, replyWhole: before.replyWhole, replyEarlier: before.replyEarlier, replyAt: before.replyAt })
  })

  it('a 5,000 character part with a note keeps reply within today\'s cap and the agent\'s reads within their sizes', () => {
    replyIsCard(true)
    let { f, id } = fence()
    const long = `${'The wire is up along the whole north side and the posts hold. '.repeat(84).trim()} The gate swings east.`
    expect(long.length).toBeGreaterThan(5_000)
    f = part(f, id, FIRST.repeat(6), at(5)).file
    const t = part(f, id, long, at(7)).thread
    expect(descriptionOf(t)).toBe(long)
    expect(Array.from(t.replyEarlier!).length).toBeLessThanOrEqual(EARLIER_MAX)
    expect(t.reply!.length).toBeLessThanOrEqual(THREAD_REPLY_MAX)
    expect(t.reply).toContain(EARLIER_LABEL.en)
    expect(cardView(t, undefined, { reply: true }).summary.text.startsWith(long)).toBe(true)
    // thread_get's and thread_list's shapes read the bounded reply, never the whole part.
    for (const read of [JSON.stringify(threadRead(t as never)), JSON.stringify(threadRow(t as never, { bodies: true }))]) {
      expect(read).not.toContain('The gate swings east.')
      expect(read.length).toBeLessThan(THREAD_REPLY_MAX + 2_000)
    }
  })

  it('any write of the description that is not a part drops the note with the whole', () => {
    replyIsCard(true)
    let { f, id } = fence()
    f = part(f, id, FIRST, at(5)).file
    f = part(f, id, SECOND, at(7)).file
    const t = updateThread(f, id, { reply: 'Fence done.' }, BY, at(9)).thread
    expect(t.replyEarlier).toBeUndefined()
    expect(t.replyWhole).toBeUndefined()
    expect(t.reply).toBe('Fence done.')
  })
})
