/**
 * A thread stored with a raw opening tag in the node's words reads back with none (threads_card_stream;
 * src/core/org/thread-open-tags.ts): 2026-12-05 14:37Z, before the readers took an opening written
 * inline, a reply that wrote one went whole on its card and its stored summary began with the tag.
 * The read cleans it, on his card (cardView) and in the op answers (thread_get's and thread_list's
 * shapes), with nothing written back; the whole kept beside the summary stays beside it. Both stores
 * read through it. Invented garden data; the Chinese words are written as escapes.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { cardView } from '../../../src/core/org/thread-view.js'
import { descriptionOf, replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { threadRead, threadRow } from '../../../src/ops/org-answer-shapes.js'
import { cardOpenLine } from '../../../src/lib/card-tag.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 5, 14, min)).toISOString()
const BY = 'task:lead-1' as const
const replyIsCard = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => replyIsCard(false))

/** "OK, the raised bed takes 40 cm of soil." in Chinese. */
const CJK = '\u597d\u7684\uff0c\u82d7\u5e8a\u8981 40 \u5398\u7c73\u7684\u571f\u3002'
const MORE = 'Two parts topsoil, one part compost, over a layer of cardboard.'

/** His question answered by a reply part, then stored as the first real turn stored it: the tag at the head of its words. */
function stored(): { raw: unknown; id: string; tag: string } {
  let f: ThreadsFile = fileMessage(emptyThreads('lead-1'), { text: 'how deep should the raised bed be?', via: 'chat', at: at(30) }).file
  const id = f.threads[0].id
  const tag = cardOpenLine(id)
  const words = `${tag}${CJK}\n\n${MORE}`
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: words, at: at(37) }]])).file
  f = updateThread(f, id, { title: 'Raised bed', state: 'answered', reply: words, reply_is: 'reply' }, BY, at(37), undefined, { line: true }).file
  const raw = JSON.parse(JSON.stringify(f)) as { threads: Array<Record<string, unknown>> }
  // Fields a part longer than the summary keeps, written beside the dirty summary.
  raw.threads[0].replyWhole = `${words}\n\nThe whole part, longer than the summary holds.`
  raw.threads[0].replyKey = replyKeyOf(raw.threads[0].reply as string)
  raw.threads[0].latest = `${tag} ${CJK}`
  return { raw, id, tag }
}

describe('a summary stored with the raw tag at its head', () => {
  it('the store had it so (the shape this test reads back)', () => {
    const { raw, tag } = stored()
    expect(JSON.stringify(raw)).toContain(JSON.stringify(tag).slice(1, -1))
  })

  it('reads back with none: the summary, its whole, the latest line and the answer', () => {
    replyIsCard(true)
    const { raw, id } = stored()
    const t = normalizeThreads(raw, 'lead-1').threads.find((x) => x.id === id)!
    expect(t.reply).toBe(`${CJK}\n\n${MORE}`)
    expect(t.latest).toBe(CJK)
    expect(t.messages[0].answer?.text).toBe(`${CJK}\n\n${MORE}`)
    // The whole stays beside the summary it was written with.
    expect(descriptionOf(t)).toBe(`${CJK}\n\n${MORE}\n\nThe whole part, longer than the summary holds.`)
    expect(JSON.stringify(t)).not.toContain('walnut-card')
  })

  it('his card and the op answers show none', () => {
    replyIsCard(true)
    const { raw, id } = stored()
    const t = normalizeThreads(raw, 'lead-1').threads.find((x) => x.id === id)!
    const card = cardView(t, undefined, { reply: true })
    expect(card.summary.text.startsWith(CJK)).toBe(true)
    expect(JSON.stringify(card)).not.toContain('walnut-card')
    for (const shape of [threadRead(t as never), threadRead(t as never, { message: t.messages[0].id }), threadRow(t as never, { bodies: true })]) {
      const s = JSON.stringify(shape)
      expect(s).not.toContain('walnut-card')
      expect(s).toContain(JSON.stringify(CJK).slice(1, -1))
    }
  })

  it('a thread with no tag reads exactly as stored', () => {
    replyIsCard(true)
    const f = fileMessage(emptyThreads('lead-1'), { text: 'how deep should the raised bed be?', via: 'chat', at: at(30) }).file
    const done = updateThread(f, f.threads[0].id, { title: 'Raised bed', state: 'answered', reply: MORE }, BY, at(31)).file
    const raw = JSON.parse(JSON.stringify(done))
    expect(JSON.parse(JSON.stringify(normalizeThreads(raw, 'lead-1')))).toEqual(JSON.parse(JSON.stringify(normalizeThreads(JSON.parse(JSON.stringify(done)), 'lead-1'))))
    expect(normalizeThreads(raw, 'lead-1').threads[0].reply).toBe(MORE)
  })
})

describe('both stores read through the clean', () => {
  const src = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../../src/core/org', f), 'utf8')
  it('the threads file (normalizeThread) and the Threads database (loadNode)', () => {
    // The clean is the last change but one: withLiveRe then drops a box id (`re`) naming nothing on the thread.
    expect(src('threads-model.ts')).toMatch(/return withLiveRe\(withoutOpeningTagsIn\(next\)\);\n\}/)
    const db = src('threads-db.ts')
    const load = db.slice(db.indexOf('function loadNode'))
    expect(load.indexOf('withoutOpeningTagsIn(thread)')).toBeGreaterThan(load.indexOf('thread.messages = expandAnswerRefs('))
    expect(load.indexOf('withoutOpeningTagsIn(thread)')).toBeLessThan(load.indexOf('threads.push(thread)'))
    // And the box ids (threads_box_input): the database reads them as the file does.
    expect(load.indexOf('withLiveRe(thread)')).toBeGreaterThan(load.indexOf('withoutOpeningTagsIn(thread)'))
    expect(load.indexOf('withLiveRe(thread)')).toBeLessThan(load.indexOf('threads.push(thread)'))
  })
})
