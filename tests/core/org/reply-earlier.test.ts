/**
 * A result he has not seen is never copied under the reply part that takes its place in the card's
 * description (threads_reply_is_card; src/core/org/threads-model.ts updateThread): it stands on the
 * thread as a reply of its own, unread (thread-reply-note-store.test.ts, through the store). A note an
 * older build kept beside a part is still read. Invented garden data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { emptyThreads, fileMessage, setAnswers, updateThread, THREAD_REPLY_MAX, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { cardView, hasThreadNews } from '../../../src/core/org/thread-view.js'
import { descriptionOf, EARLIER_LABEL, replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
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
  it('the description is the second exactly, whatever its length, with no copy of the first', () => {
    replyIsCard(true)
    const long = `${'The wire is up along the whole north side and the posts hold. '.repeat(84).trim()} The gate swings east.`
    expect(long.length).toBeGreaterThan(5_000)
    for (const second of [SECOND, long]) {
      let { f, id } = fence()
      f = part(f, id, FIRST, at(5)).file
      const t = part(f, id, second, at(7)).thread
      expect(descriptionOf(t)).toBe(second)
      expect(t.replyEarlier).toBeUndefined()
      expect(t.reply).not.toContain(FIRST)
      expect(t.reply!.length).toBeLessThanOrEqual(THREAD_REPLY_MAX)
      expect(cardView(t, undefined, { reply: true }).summary).not.toHaveProperty('earlier')
      expect(hasThreadNews(t)).toBe(true)
      if (second !== long) continue
      // thread_get's and thread_list's shapes read the bounded reply, never the whole part.
      for (const read of [JSON.stringify(threadRead(t as never)), JSON.stringify(threadRow(t as never, { bodies: true }))]) {
        expect(read).not.toContain('The gate swings east.')
        expect(read.length).toBeLessThan(THREAD_REPLY_MAX + 2_000)
      }
    }
  })

  it('the same words again write nothing', () => {
    replyIsCard(true)
    let { f, id } = fence()
    f = part(f, id, FIRST, at(5)).file
    f = part(f, id, SECOND, at(7)).file
    const before = f.threads.find((x) => x.id === id)!
    // The line pipeline reads the same part as the same words: no write is planned (its compares read descriptionOf).
    expect(planThreadWrites(f, [{ id, title: 'Orchard fence', state: 'answered', progress: SECOND, part: true }], [], {}).writes).toEqual([])
    const again = part(f, id, SECOND, at(9)).thread
    expect({ reply: again.reply, replyWhole: again.replyWhole, replyAt: again.replyAt }).toEqual({ reply: before.reply, replyWhole: before.replyWhole, replyAt: before.replyAt })
  })

  it('a note an older build kept beside a part is still drawn while unread, and the next write drops it', () => {
    replyIsCard(true)
    let { f, id } = fence()
    f = part(f, id, SECOND, at(7)).file
    const reply = `${SECOND}\n\n${EARLIER_LABEL.en} ${FIRST}`
    f = { ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, reply, replyWhole: SECOND, replyEarlier: FIRST, replyKey: replyKeyOf(reply) } : t)) }
    expect(cardView(f.threads.find((x) => x.id === id)!, undefined, { reply: true }).summary).toMatchObject({ text: SECOND, earlier: FIRST, whole: true })
    for (const t of [updateThread(f, id, { reply: 'Fence done.' }, BY, at(9)).thread, part(f, id, 'The gate is in.', at(9)).thread]) {
      expect(t.replyEarlier).toBeUndefined()
      expect(t.reply).not.toContain(EARLIER_LABEL.en)
    }
  })
})
