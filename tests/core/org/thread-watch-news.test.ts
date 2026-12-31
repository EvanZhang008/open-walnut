/**
 * The red dot of a watched thread in the bar over the list (src/core/org/thread-watch-news.ts): lit by what is written on the
 * thread for him, put out when he opens it from the bar (`watch_seen`), and never by what he does himself.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, updateThread, type ThreadPatch, type ThreadsFile, type ThreadWriter } from '../../../src/core/org/threads-model.js'
import { hasWatchNews, newsHasWords, newsSince } from '../../../src/core/org/thread-watch-news.js'
import { stampWatchNews } from '../../../src/core/org/thread-watch-stamp.js'
import { watchKeysThatFit } from '../../../web/src/components/org/thread-watch-fit'

const at = (min: number) => new Date(Date.UTC(2026, 11, 28, 18) + min * 60_000).toISOString()
const NODE: ThreadWriter = 'task:lead-1'

function one(): { f: ThreadsFile; id: string; msg: string } {
  const r = fileMessage(emptyThreads('lead-1'), { text: 'pick a routing design', via: 'chat', at: at(0) })
  return { f: r.file, id: r.thread.id, msg: r.thread.messages[0].id }
}
const thread = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!
/** One write as the store makes it: the change, then the mark. */
const write = (f: ThreadsFile, id: string, patch: ThreadPatch, by: ThreadWriter, min: number) => stampWatchNews(f, updateThread(f, id, patch, by, at(min)).file, at(min), by === 'human')

describe('the red dot of a watched thread', () => {
  it('is out when he starts to watch, whatever is on it', () => {
    const { f, id } = one()
    const g = write(write(f, id, { state: 'answered', reply: 'Option 2.' }, NODE, 1), id, { watch: true }, 'human', 2)
    expect(hasWatchNews(thread(g, id))).toBe(false)
  })

  it.each<[string, (f: ThreadsFile, id: string, msg: string) => ThreadsFile]>([
    ['a reply', (f, id) => updateThread(f, id, { reply: 'Option 3.' }, NODE, at(5)).file],
    ['its latest line', (f, id) => updateThread(f, id, { latest: 'Trying option 3' }, NODE, at(5)).file],
    ['an answer to his message', (f, _id, msg) => setAnswers(f, new Map([[msg, { text: 'Option 2.', at: at(5) }]])).file],
  ])('is lit by %s, and goes as he opens it', (_what, news) => {
    const { f, id, msg } = one()
    const g = write(f, id, { watch: true }, 'human', 2)
    const lit = stampWatchNews(g, news(g, id, msg), at(5))
    expect(hasWatchNews(thread(lit, id))).toBe(true)
    const seen = write(lit, id, { watch_seen: true }, 'human', 6)
    expect(hasWatchNews(thread(seen, id))).toBe(false)
    expect(thread(seen, id).updatedAt, 'opening it moves no clock').toBe(thread(lit, id).updatedAt)
    // The next words light it again.
    expect(hasWatchNews(thread(write(seen, id, { latest: 'Option 4 works' }, NODE, 7), id))).toBe(true)
  })

  it('stays out for what he does himself, and for a thread he does not watch', () => {
    const { f, id } = one()
    expect(hasWatchNews(thread(write(f, id, { reply: 'Option 3.' }, NODE, 1), id))).toBe(false)
    const g = write(f, id, { watch: true }, 'human', 2)
    const more = fileMessage(g, { text: 'and the docs?', via: 'thread', threadId: id, at: at(3) } as never).file
    expect(hasWatchNews(thread(stampWatchNews(g, more, at(3)), id))).toBe(false)
    expect(hasWatchNews(thread(write(g, id, { title: 'Routing' }, 'human', 4), id))).toBe(false)
  })

  it.each<[string, (f: ThreadsFile, id: string) => ThreadsFile]>([
    ['his Acknowledge', (f, id) => updateThread(f, id, { known: 'all' }, 'human', at(6)).file],
    ['his close', (f, id) => updateThread(f, id, { close: 'acked' }, 'human', at(6)).file],
  ])('goes with %s, wherever he does it', (_what, act) => {
    const { f, id } = one()
    const lit = write(write(f, id, { watch: true }, 'human', 2), id, { reply: 'Option 3.' }, NODE, 5)
    expect(hasWatchNews(thread(lit, id))).toBe(true)
    const done = stampWatchNews(lit, act(lit, id), at(6), true)
    expect(hasWatchNews(thread(done, id))).toBe(false)
  })

  it('stays while something else on it still waits for him', () => {
    const { f, id, msg } = one()
    const two = fileMessage(write(f, id, { watch: true }, 'human', 1), { text: 'and the docs?', via: 'thread', threadId: id, at: at(2) } as never)
    const next = thread(two.file, id).messages.find((m) => m.id !== msg)!.id
    const lit = stampWatchNews(two.file, setAnswers(two.file, new Map([[msg, { text: 'Option 2.', at: at(5) }], [next, { text: 'They are in the guide.', at: at(5) }]])).file, at(5))
    expect(hasWatchNews(thread(lit, id))).toBe(true)
    const first = write(lit, id, { ack_answer: msg }, 'human', 6)
    expect(hasWatchNews(thread(first, id)), 'one of two read').toBe(true)
    expect(hasWatchNews(thread(write(first, id, { snooze: '4h' }, 'human', 7), id)), 'put aside').toBe(true)
    expect(hasWatchNews(thread(write(first, id, { ack_answer: next }, 'human', 8), id))).toBe(false)
  })

  it('goes with the last new thing he dealt with, whatever older one stands unread beside it', () => {
    const { f, id, msg } = one()
    const two = fileMessage(write(f, id, { watch: true }, 'human', 1), { text: 'and the docs?', via: 'thread', threadId: id, at: at(2) } as never)
    const next = thread(two.file, id).messages.find((m) => m.id !== msg)!.id
    const old = write(stampWatchNews(two.file, setAnswers(two.file, new Map([[msg, { text: 'Option 2.', at: at(5) }]])).file, at(5)), id, { watch_seen: true }, 'human', 6)
    const lit = stampWatchNews(old, setAnswers(old, new Map([[next, { text: 'They are in the guide.', at: at(9) }]])).file, at(9))
    expect(hasWatchNews(thread(lit, id))).toBe(true)
    expect(hasWatchNews(thread(write(lit, id, { ack_answer: msg }, 'human', 10), id)), 'the older one read, the new one not').toBe(true)
    expect(hasWatchNews(thread(write(lit, id, { ack_answer: next }, 'human', 10), id)), 'the new one read, the older one not').toBe(false)
  })

  it('is lit by an agent\'s words on a card he wrote last', () => {
    const { f, id } = one()
    const his = write(write(f, id, { watch: true }, 'human', 1), id, { title: 'Routing' }, 'human', 2)
    // As a summary that covers earlier replies is stored: the time moves, the last writer does not.
    const t = thread(his, id), said = { ...his, threads: [{ ...t, latest: 'Two of three done', updatedAt: at(3) }] }
    expect(t.by).toBe('human')
    expect(hasWatchNews(thread(stampWatchNews(his, said, at(3)), id))).toBe(true)
  })

  it('says from when what is on it is new to him, a write\'s words a little before it too', () => {
    const { f, id } = one()
    const g = write(f, id, { watch: true }, 'human', 2)
    expect(newsSince(thread(g, id))).toBeNull()
    // From its first news on, not from when he took it to watch, and a second word moves nothing.
    const first = write(g, id, { reply: 'Option 3.' }, NODE, 9)
    expect(newsSince(thread(first, id))).toBe(at(9))
    expect(newsSince(thread(write(first, id, { reply: 'Option 4.' }, NODE, 30), id))).toBe(at(9))
    const seen = write(write(g, id, { reply: 'Option 3.' }, NODE, 5), id, { watch_seen: true }, 'human', 6)
    expect(newsSince(thread(seen, id))).toBeNull()
    // Half a minute after he saw it, only the new words are: not the ones he read (2026-12-29: anything of the last minute was).
    expect(newsSince(thread(write(seen, id, { reply: 'Option 4.' }, NODE, 6.5), id))).toBe(at(6.5))
  })

  it('takes the time its new words say on the card, however long after that they were filed; a record from before says it by its marks', () => {
    const { f, id, msg } = one()
    const g = write(f, id, { watch: true }, 'human', 2)
    const answered = (said: number, filed?: number) => thread(stampWatchNews(g, setAnswers(g, new Map([[msg, { text: 'Option 2.', at: at(said), ...(filed ? { filedAt: at(filed) } : {}) }]])).file, at(9)), id)
    expect(newsSince(answered(8.5))).toBe(at(8.5))
    // As a turn's end files them: a mark by the later time found none of them on the card (2026-12-29 review).
    expect(newsSince(answered(8.8, 9))).toBe(at(8.8))
    expect(newsSince(answered(3, 9))).toBe(at(3))
    expect(newsHasWords(answered(3, 9))).toBe(true)
    // Said before the words that lit it, filed after them (2026-12-29 review).
    const first = write(g, id, { reply: 'Option 3.' }, NODE, 8.85)
    expect(newsSince(thread(stampWatchNews(first, setAnswers(first, new Map([[msg, { text: 'Option 2.', at: at(8.8), filedAt: at(9) }]])).file, at(9)), id))).toBe(at(8.8))
    const line = write(g, id, { latest: 'Trying option 3' }, NODE, 9)
    expect(newsHasWords(thread(line, id)), 'its latest line alone').toBe(false)
    expect(newsSince(thread(write(line, id, { reply: 'Option 3.' }, NODE, 9.5), id)), 'then a message').toBe(at(9.5))
    expect(newsSince({ watched: { newsAt: at(9), seenAt: at(2) } })).toBe(at(2))
    expect(newsSince({ watched: { newsAt: at(9), seenAt: at(8.5) } })).toBe(at(8))
  })

  it('is lit by a question its task\'s report placed on it, once', () => {
    const { f, id } = one()
    const g = write(f, id, { watch: true }, 'human', 2)
    const asks = (h: ThreadsFile, askId: string, min: number) => ({ ...h, threads: h.threads.map((t) => (t.id === id ? { ...t, reportAsk: { id: askId, at: at(min) } } : t)) })
    const lit = stampWatchNews(g, asks(g, 'ask-1', 3), at(3))
    expect(hasWatchNews(thread(lit, id))).toBe(true)
    const seen = write(lit, id, { watch_seen: true }, 'human', 4)
    expect(stampWatchNews(seen, { ...seen, threads: seen.threads.map(({ reportAsk: _r, ...t }) => t) }, at(5)), 'a question that went is no news').not.toHaveProperty('threads.0.watched.newsAt', at(5))
    expect(hasWatchNews(thread(stampWatchNews(seen, asks(seen, 'ask-2', 6), at(6)), id))).toBe(true)
  })

  it('stays out for words taken off it', () => {
    const { f, id } = one()
    const g = write(write(f, id, { reply: 'Option 3.', latest: 'Trying' }, NODE, 1), id, { watch: true }, 'human', 2)
    expect(hasWatchNews(thread(stampWatchNews(g, { ...g, threads: g.threads.map(({ latest: _l, reply: _r, ...t }) => t) }, at(3)), id))).toBe(false)
  })

  it('is out when he takes over a watch of the task\'s own, whatever was written meanwhile', () => {
    const { f, id } = one()
    const own = write(write(f, id, { watch: true }, NODE, 1), id, { reply: 'Option 3.' }, NODE, 2)
    const his = write(own, id, { watch: true }, 'human', 3)
    expect(thread(his, id).watched?.by).toBe('human')
    expect(hasWatchNews(thread(his, id))).toBe(false)
    expect(hasWatchNews(thread(write(his, id, { latest: 'Option 4 works' }, NODE, 4), id))).toBe(true)
  })

  it('is kept through a drag and a reload', () => {
    const { f, id } = one()
    const lit = write(write(f, id, { watch: true }, 'human', 2), id, { reply: 'Option 3.' }, NODE, 3)
    const moved = write(lit, id, { watch_at: at(0) }, 'human', 4)
    expect(hasWatchNews(thread(normalizeThreads(JSON.parse(JSON.stringify(moved)), 'lead-1'), id))).toBe(true)
  })
})

describe('how many keys the bar has room for', () => {
  it('all, some with room for "+N", or none', () => {
    expect(watchKeysThatFit(400, 18, 50, [100, 100, 100])).toBe(3)
    expect(watchKeysThatFit(300, 18, 50, [100, 100, 100])).toBe(2)
    expect(watchKeysThatFit(120, 18, 50, [100, 100, 100])).toBe(0)
    expect(watchKeysThatFit(0, 18, 50, [])).toBe(0)
  })
})
