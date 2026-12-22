/**
 * The reply is the card (experiment threads_reply_is_card; src/core/org/reply-part.ts, reply-card.ts
 * cardLines, sessions/status-thread-line.ts planThreadWrites, threads-model.ts updateThread). A
 * card line's part of the reply is its thread's description, whole; a working line about something
 * else only moves the state and the latest line; the status answer moves the state alone (its words are
 * written nowhere); a session names a thread's subject once. Off: every line is written as before. Invented garden data.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-part'))

import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { cardLines, type ReplySaw } from '../../../src/core/org/reply-card.js'
import { needsPatch } from '../../../src/core/org/reply-card-decision.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { listForQuestion, planThreadWrites, threadQuestionBlock } from '../../../src/core/sessions/status-threads.js'
import { hasUnreadReply, openNotWaiting, shownToHim } from '../../../src/core/org/thread-view.js'
import { bareHold } from '../../../src/core/org/thread-answer-facts.js'
import { descriptionOf } from '../../../src/core/org/thread-reply-view.js'
import { partWords, statusLineWords } from '../../../src/core/org/reply-part.js'
import { emptyThreads, fileMessage, setAnswers, updateThread, ThreadError, THREAD_REPLY_MAX, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { widthUnits, LATEST_MAX } from '../../../src/lib/thread-latest.js'
import { TITLE_KEPT } from '../../../src/core/org/thread-latest-write.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 2, 9, min)).toISOString()
const ALL: ReplySaw = { queued: new Map() }
const BY = 'task:lead-1' as const
afterEach(() => { setThreadsKept(false); setReplyTag(false); setReplyIsCard(false); setOneMatter(false) })
/** The switch in force: it needs card lines and one matter on too (reply-is-card-switch.ts). */
const replyIsCard = (on = true) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }

const TABLE = '| Case | Height |\n|---|---|\n| Deer | 2 m |\n| Rabbits | 1 m |'
const LONG_REPLY = `The fence height depends on what it keeps out:\n\n${TABLE}\n\n${'The posts go in on Monday and the wire on Tuesday. '.repeat(80).trim()}`

function apply(file: ThreadsFile, plan: ReturnType<typeof planThreadWrites>, when: string): ThreadsFile {
  for (const w of plan.writes) {
    for (const p of [w.patch, w.fallback]) {
      if (!p) continue
      try { file = updateThread(file, w.id, p, BY, when, undefined, { line: true }).file; break } catch (err) { if (!(err instanceof ThreadError)) throw err }
    }
  }
  return file
}

/** "fence": answered at 1 with a summary of its own; "seeds": his new message at 5, no answer yet. */
function twoThreads(): ThreadsFile {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the orchard fence be?', via: 'chat', at: at(0) }).file
  const fence = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Two metres keeps the deer out.', at: at(1) }]])).file
  f = updateThread(f, fence, { title: 'Orchard fence', state: 'answered', reply: 'Two metres keeps the deer out.' }, BY, at(1)).file
  f = fileMessage(f, { text: 'ok, now order the seeds for spring', via: 'chat', at: at(5) }).file
  return f
}
/** This turn: after minute 3, up to minute 6 (his seeds message is this turn's, the fence one is not). */
const TURN = { sid: 'lead-session', after: at(3), upTo: at(6) }

function lines(file: ThreadsFile, reply: string, turn = TURN) {
  const read = readCardTags(reply, { reply: true })
  expect(read.errors).toEqual([])
  return cardLines(file, read.cards, ALL, undefined, undefined, turn)
}
const writeLines = (file: ThreadsFile, out: ReturnType<typeof cardLines>) =>
  apply(file, planThreadWrites(file, out.fields.threads ?? [], [], { ...(out.fields.thread_titles ? { titles: out.fields.thread_titles } : {}) }), at(7))

describe('with the switch on, the reply is the card', () => {
  it('a reply to his message with one line: the description is the reply whole, a table and over 2,000 characters included', () => {
    setThreadsKept(true); replyIsCard()
    const f = twoThreads()
    const seeds = f.threads[1].id
    expect(LONG_REPLY.length).toBeGreaterThan(2_000)
    const out = lines(f, `${LONG_REPLY}\n\n<walnut-card thread="${seeds}" state="answered" latest="Result: 2 m for deer"/>`)
    expect(out.refused).toEqual([])
    const t = writeLines(f, out).threads.find((x) => x.id === seeds)!
    expect(t).toMatchObject({ state: 'answered', replyWhole: LONG_REPLY, replyIs: 'reply', latest: 'Result: 2 m for deer', latest_at: at(7) })
    // `reply` keeps what every other reader knows: the reply's head, within today's cap, at a sentence's end.
    expect(t.reply!.length).toBeLessThanOrEqual(THREAD_REPLY_MAX)
    expect(t.reply!.endsWith('.\u2026')).toBe(true)
    expect(LONG_REPLY.startsWith(t.reply!.slice(0, -1))).toBe(true)
    // The same long part again is the same words: nothing is written (the line pipeline compares it whole).
    const again = planThreadWrites(writeLines(f, out), lines(writeLines(f, out), `${LONG_REPLY}\n\n<walnut-card thread="${seeds}" state="answered" latest="Result: 2 m for deer"/>`).fields.threads ?? [], [], {})
    expect(again.writes).toEqual([])
    // Any other write of the summary drops the whole: no whole text beside words it does not belong to.
    const other = updateThread(writeLines(f, out), seeds, { reply: 'Larch Seeds, Friday.' }, BY, at(8)).thread
    expect(other.replyWhole).toBeUndefined()
    expect(other.replyIs).toBeUndefined()
  })

  it('a reply with two parts and a line under each: each thread\'s description is its own part', () => {
    setThreadsKept(true); replyIsCard()
    const f = twoThreads()
    const [fence, seeds] = f.threads.map((t) => t.id)
    const fencePart = `Fence, corrected: two and a half metres.\n\n${TABLE}`
    const seedsPart = 'Seeds: Larch Seeds delivers on Friday.'
    const out = lines(f, `${fencePart}\n<walnut-card thread="${fence}" state="answered"/>\n\n${seedsPart}\n<walnut-card thread="${seeds}" state="answered"/>`)
    const after = writeLines(f, out)
    expect(after.threads.find((x) => x.id === fence)).toMatchObject({ reply: fencePart, replyIs: 'reply' })
    expect(after.threads.find((x) => x.id === seeds)).toMatchObject({ reply: seedsPart, replyIs: 'reply' })
  })

  it('a working line for a thread he did not write in this turn keeps its description; its latest line moves', () => {
    setThreadsKept(true); replyIsCard()
    let f = twoThreads()
    const fence = f.threads[0].id
    f = updateThread(f, fence, { state: 'working' }, BY, at(2)).file
    const out = lines(f, `The seeds are ordered; the fence posts arrive next week.\n<walnut-card thread="${fence}" state="working" latest="Posts arrive next week"/>`)
    expect(out.fields.threads?.[0]).toMatchObject({ id: fence, state: 'working', latest: 'Posts arrive next week' })
    expect(out.fields.threads?.[0].progress).toBeUndefined()
    const t = writeLines(f, out).threads.find((x) => x.id === fence)!
    expect(t).toMatchObject({ reply: 'Two metres keeps the deer out.', latest: 'Posts arrive next week' })
    expect(t.replyIs).toBeUndefined()
  })

  it('a working or waiting line whose words say more than that it is on it: they are the description, the earlier one kept; bare words leave it', () => {
    // 2026-12-03: replies of 321 to 543 characters above working and waiting lines, in turns with no
    // message of his there, went on no card while the card kept an older, shorter text.
    setThreadsKept(true); replyIsCard()
    let f = twoThreads()
    const fence = f.threads[0].id
    f = updateThread(f, fence, { state: 'working', reply: 'Pricing the posts at four shops.' }, BY, at(2)).file
    const SUBSTANCE = `${'The north shop has oak posts at four pounds each and delivers on Thursday; the south shop has larch at three but only next month. '.repeat(3)}I am holding the north order until the wire arrives.`
    expect(SUBSTANCE.length).toBeGreaterThan(380)
    expect(bareHold(SUBSTANCE)).toBe(false)
    const out = lines(f, `${SUBSTANCE}\n<walnut-card thread="${fence}" state="working" latest="Posts: the north shop, Thursday"/>`)
    expect(out.fields.threads?.[0]).toMatchObject({ id: fence, state: 'working', progress: SUBSTANCE, part: true })
    const t = writeLines(f, out).threads.find((x) => x.id === fence)!
    expect(t).toMatchObject({ state: 'working', replyIs: 'reply', latest: 'Posts: the north shop, Thursday', replyEarlier: 'Pricing the posts at four shops.' })
    expect(descriptionOf(t)).toBe(SUBSTANCE)
    // It answers no message of his: the card stays out of his sight, as its state puts it.
    expect(hasUnreadReply(t)).toBe(false)
    expect(shownToHim(t)).toBe(false)
    expect(partWords({ state: 'waiting', part: SUBSTANCE }, false, 240)).toMatchObject({ progress: SUBSTANCE, part: true })
    // Bare holding words: the state and the latest line only, the description as it was.
    const BARE = 'On it, checking the four shops now.'
    expect(bareHold(BARE)).toBe(true)
    // Its latest= is a TL;DR that names the thread: one that only names the step is no TL;DR, written nowhere (thread-tldr-check.ts).
    const bare = lines(f, `${BARE}\n<walnut-card thread="${fence}" state="working" latest="Fence posts: checking four shops"/>`)
    expect(bare.fields.threads?.[0].progress).toBeUndefined()
    const kept = writeLines(f, bare).threads.find((x) => x.id === fence)!
    expect(kept).toMatchObject({ reply: 'Pricing the posts at four shops.', latest: 'Fence posts: checking four shops' })
    expect(kept.replyIs).toBeUndefined()
    expect(partWords({ state: 'waiting', part: BARE }, false, 240)).toEqual({})
  })

  it('a line that said update (threads_reply_said) is news: its part is the description even when short', () => {
    expect(bareHold('Bed 3 planted.')).toBe(true)
    expect(partWords({ state: 'working', part: 'Bed 3 planted.' }, false, 240)).toEqual({})
    expect(partWords({ state: 'working', update: true, part: 'Bed 3 planted.' }, false, 240)).toEqual({ progress: 'Bed 3 planted.', part: true })
  })

  it('a line\'s summary with words above it is the latest line; with none (a lines-only reply) it is the description as before', () => {
    expect(partWords({ state: 'answered', summary: 'Result: two metres', part: 'Two metres keeps the deer out.' }, true, 240)).toEqual({ progress: 'Two metres keeps the deer out.', part: true, latest: 'Result: two metres' })
    expect(partWords({ state: 'answered', summary: 'Two metres keeps the deer out.', part: '' }, true, 240)).toEqual({ progress: 'Two metres keeps the deer out.' })
    // The reply's own internal lines never reach the card.
    expect(partWords({ state: 'answered', part: 'Two metres.\n<walnut-about tasks="t1"/>' }, true, 240).progress).toBe('Two metres.')
  })

  it('a decision line with no summary: the description is its part; ask and options as today', () => {
    replyIsCard()
    const f = twoThreads()
    const t = f.threads[1]
    const part = `Two suppliers carry them:\n\n${TABLE}\n\nI pick Larch Seeds: it delivers in a week.`
    const patch = needsPatch(t, { thread: t.id, state: 'needs', ask: 'Which seed supplier?', options: ['Larch Seeds', 'Oak Seeds'], kind: 'spending', why: 'Oak Seeds costs twice the budget', part })
    expect(patch).toMatchObject({ state: 'needs', ask: 'Which seed supplier?', reply: part, reply_is: 'reply', options: [{ label: 'Larch Seeds', recommended: true }, { label: 'Oak Seeds' }], user_kind: 'spending' })
    // A summary of its own is the description, as before.
    expect(needsPatch(t, { thread: t.id, state: 'needs', ask: 'Which?', summary: 'Larch or Oak.', part })).toMatchObject({ reply: 'Larch or Oak.' })
    expect(needsPatch(t, { thread: t.id, state: 'needs', ask: 'Which?', summary: 'Larch or Oak.', part }).reply_is).toBeUndefined()
  })
})

describe('the session\'s own thread_update in the same turn (review round 2, S5)', () => {
  const OP = 'Larch Seeds delivers in a week within budget; Oak Seeds has more kinds at twice the cost.'
  it('a line with its reply part: the part is the description, the op\'s summary the short line', () => {
    setThreadsKept(true); replyIsCard()
    let f = twoThreads()
    const seeds = f.threads[1].id
    f = updateThread(f, seeds, { state: 'answered', reply: OP }, BY, at(5), { sid: 'lead-session' }).file
    const read = readCardTags(`${LONG_REPLY}\n<walnut-card thread="${seeds}" state="answered"/>`, { reply: true })
    const out = cardLines(f, read.cards, ALL, { sid: 'lead-session', since: at(3) }, undefined, TURN)
    expect(out.refused.filter((r) => r.kind === 'yielded')).toEqual([])
    expect(out.fields.threads?.[0]).toMatchObject({ id: seeds, part: true, latest: expect.any(String) })
    const t = writeLines(f, out).threads.find((x) => x.id === seeds)!
    expect(t.replyIs).toBe('reply')
    expect(t.reply).not.toBe(OP)
    expect(OP.startsWith(t.latest!.replace(/\u2026$/, ''))).toBe(true)
  })

  it('a line with no part (a lines-only reply) yields to the op of its turn, as on main', () => {
    setThreadsKept(true); replyIsCard()
    let f = twoThreads()
    const seeds = f.threads[1].id
    f = updateThread(f, seeds, { state: 'answered', reply: OP }, BY, at(5), { sid: 'lead-session' }).file
    const read = readCardTags(`<walnut-card thread="${seeds}" state="answered" summary="Other words."/>`, { reply: true })
    const out = cardLines(f, read.cards, ALL, { sid: 'lead-session', since: at(3) }, undefined, TURN)
    expect(out.fields.threads).toBeUndefined()
    expect(out.refused).toEqual([expect.objectContaining({ kind: 'yielded', thread: seeds })])
    expect(writeLines(f, out).threads.find((x) => x.id === seeds)!.reply).toBe(OP)
  })

  /** The op wrote `reply` this turn; then the reply's line `line` ended the turn. */
  const opThenLine = (reply: string, line: (id: string) => string) => {
    setThreadsKept(true); replyIsCard()
    let f = twoThreads()
    const seeds = f.threads[1].id
    f = updateThread(f, seeds, { state: 'answered', reply }, BY, at(5), { sid: 'lead-session' }).file
    const out = cardLines(f, readCardTags(line(seeds), { reply: true }).cards, ALL, { sid: 'lead-session', since: at(3) }, undefined, TURN)
    return { seeds, out, t: writeLines(f, out).threads.find((x) => x.id === seeds)! }
  }

  it('the line\'s own latest wins over the op\'s first sentence (review round 3, S5)', () => {
    const { t } = opThenLine(OP, (id) => `Ordered, see above.\n<walnut-card thread="${id}" state="answered" latest="Ordered, ships Friday"/>`)
    expect(t.latest).toBe('Ordered, ships Friday')
  })

  it('the op\'s summary is kept whole under the part, never cut to its head or its first sentence (review round 3, S6)', () => {
    const RES = `Result: Larch Seeds delivers in a week. ${'Details of the order: lot 4471, 12 packs of larch, 3 packs of oak, shipped Friday from the north depot, invoice due in 30 days. '.repeat(6)}FINAL: total 412 EUR.`
    expect(RES.length).toBeGreaterThan(400)
    const { t } = opThenLine(RES, (id) => `Done, ordered.\n<walnut-card thread="${id}" state="answered"/>`)
    // The description stays the part; the op's result is the earlier note the card draws under it, whole.
    expect(t.replyIs).toBe('reply')
    expect(t.replyEarlier?.replace(/\s+/g, ' ')).toBe(RES.replace(/\s+/g, ' '))
    expect(t.replyEarlier).toContain('FINAL: total 412 EUR.')
  })
})

describe('the status answer after the turn (review round 1, S1)', () => {
  // Since 2026-12-19 (threads_explicit_open graduated) a status answer moves a thread's state alone: its
  // words are written nowhere, neither the TL;DR nor the description (status-thread-line.ts stateOnlyLine).
  // Its words off, a working line on an answered card is a bare one: it moves nothing (a bare working line
  // never opens an answered card again), and the description and the TL;DR stay.
  it('a working line on an answered card: its words are written nowhere, and the card stays as it was', () => {
    setThreadsKept(true); replyIsCard()
    const f = twoThreads()
    const fence = f.threads[0].id
    const plan = planThreadWrites(f, [{ id: fence, title: 'Orchard fence', state: 'working', progress: 'Pricing the posts now' }], [], {}, true, { sid: 'lead-session', since: at(3) })
    const t = apply(f, plan, at(7)).threads.find((x) => x.id === fence)!
    expect(t).toMatchObject({ state: 'answered', reply: 'Two metres keeps the deer out.' })
    expect(t.latest).toBeUndefined()
  })

  it('an answered line on a thread no part of this turn wrote: its words are written nowhere, the description stays, the reply-is-card switch on or off', () => {
    setThreadsKept(true); replyIsCard()
    const f = twoThreads()
    const fence = f.threads[0].id
    const words = 'Result: the posts go in on Monday along the north side, the wire on Tuesday, proof in /srv/orchard/fence-plan.md'
    const plan = planThreadWrites(f, [{ id: fence, title: 'Orchard fence', state: 'answered', progress: words }], [], {}, true, { sid: 'lead-session', since: at(3) })
    const t = apply(f, plan, at(7)).threads.find((x) => x.id === fence)!
    expect(t.reply).toBe('Two metres keeps the deer out.')
    expect(t.latest).toBeUndefined()
    replyIsCard(false)
    const off = apply(f, planThreadWrites(f, [{ id: fence, title: 'Orchard fence', state: 'answered', progress: words }], [], {}, true, { sid: 'lead-session', since: at(3) }), at(7)).threads.find((x) => x.id === fence)!
    expect(off.reply).toBe('Two metres keeps the deer out.')
    expect(off.latest).toBeUndefined()
  })

  it('an answered line on a thread whose description this turn\'s part wrote: the part stays, its words are written nowhere', () => {
    setThreadsKept(true); replyIsCard()
    let f = twoThreads()
    const fence = f.threads[0].id
    f = updateThread(f, fence, { state: 'answered', reply: 'The posts are in; the table of heights is above.', reply_is: 'reply' }, BY, at(5), undefined, { line: true }).file
    const plan = planThreadWrites(f, [{ id: fence, title: 'Orchard fence', state: 'answered', progress: 'Result: posts in' }], [], {}, true, { sid: 'lead-session', since: at(3) })
    const t = apply(f, plan, at(7)).threads.find((x) => x.id === fence)!
    expect(t).toMatchObject({ reply: 'The posts are in; the table of heights is above.', replyIs: 'reply' })
    expect(t.latest).toBeUndefined()
    // A part an earlier turn wrote stays too: the answer's words are written nowhere.
    const later = planThreadWrites(f, [{ id: fence, title: 'Orchard fence', state: 'answered', progress: 'Result: the wire is up too' }], [], {}, true, { sid: 'lead-session', since: at(6) })
    const after = apply(f, later, at(9)).threads.find((x) => x.id === fence)!
    expect(after).toMatchObject({ reply: 'The posts are in; the table of heights is above.' })
    expect(after.latest).toBeUndefined()
  })

  it('the question asks for the state alone: the TL;DR and the words are the node\'s own writes', () => {
    setThreadsKept(true); replyIsCard()
    const f = twoThreads()
    const { listed, his } = listForQuestion(f, f.threads.filter(openNotWaiting))
    const { block } = threadQuestionBlock(listed, undefined, { org: true, his })
    expect(block).toContain('of which Walnut writes the state alone (its TL;DR under the subject and its words are yours')
    expect(block).not.toContain('at most 60 width units')
    replyIsCard(false)
    expect(threadQuestionBlock(listed, undefined, { org: true, his }).block).toContain('which Walnut writes as its state and the summary on his card')
  })

  it('statusLineWords: every state gives the latest line only, never the description (2026-12-03)', () => {
    replyIsCard()
    const seeds = twoThreads().threads[1]
    for (const state of ['answered', 'done', 'working', 'waiting'] as const) {
      expect(statusLineWords({ id: seeds.id, title: 'Seeds', state, progress: 'Larch Seeds, Friday.' })).toEqual({ id: seeds.id, title: 'Seeds', state, latest: 'Larch Seeds, Friday.' })
    }
  })
})

describe('the two titles', () => {
  it('a latest line over the cap is written cut with an ellipsis', () => {
    replyIsCard()
    const f = twoThreads()
    const fence = f.threads[0].id
    const long = 'Result: two metres for deer, one for rabbits, posts Monday, wire Tuesday, gate Wednesday'
    const t = updateThread(f, fence, { latest: long }, BY, at(7), undefined, { line: true }).thread
    expect(widthUnits(t.latest!)).toBeLessThanOrEqual(LATEST_MAX)
    expect(t.latest!.endsWith('\u2026')).toBe(true)
  })

  it('a new description with no latest line keeps the TL;DR, its time cleared; a write that gives both keeps both', () => {
    replyIsCard()
    let f = twoThreads()
    const fence = f.threads[0].id
    f = updateThread(f, fence, { latest: 'Result: two metres' }, BY, at(6), undefined, { line: true }).file
    // Only the latest line again, or a write of the same description: it stays, with its time.
    const same = updateThread(f, fence, { reply: 'Two metres keeps the deer out.', latest: 'Result: two metres' }, BY, at(7)).thread
    expect(same).toMatchObject({ latest: 'Result: two metres', latest_at: at(6) })
    // New words with the same latest line: both stay, the line said of the new words, with their time, so
    // the card still shows it (latestLine drops a line older than its description; live slot review, M3b).
    const kept = updateThread(f, fence, { reply: 'Two and a half metres: the deer jump.', latest: 'Result: two metres' }, BY, at(7)).thread
    expect(kept).toMatchObject({ reply: 'Two and a half metres: the deer jump.', latest: 'Result: two metres', latest_at: at(7) })
    expect(kept.latest_at! >= kept.replyAt!).toBe(true)
    const both = updateThread(f, fence, { reply: 'Two and a half metres: the deer jump.', latest: 'Result: 2.5 m' }, BY, at(7)).thread
    expect(both).toMatchObject({ latest: 'Result: 2.5 m', latest_at: at(7) })
    // New words alone (any door: an op's summary here): the TL;DR is the node's own line and stays (QA
    // 2026-12-18: the reply wiped it); its time goes, so it is never older than the new words.
    const cleared = updateThread(f, fence, { reply: 'Two and a half metres: the deer jump.' }, BY, at(7)).thread
    expect(cleared.latest).toBe('Result: two metres')
    expect(cleared.latest_at).toBeUndefined()
  })

  // A move of the state with no latest line clears it at every door: tests/core/org/latest-follows-state.test.ts.
  it('a card line\'s own latest line over the cap is written and told after the turn; a summary standing in for it is never told', () => {
    setThreadsKept(true); replyIsCard()
    const f = twoThreads()
    const seeds = f.threads[1].id
    const long = 'Larch Seeds delivers on Friday, Oak Seeds next month, the north bed waits for both'
    const out = lines(f, `Seeds: Larch Seeds, Friday.\n<walnut-card thread="${seeds}" state="answered" latest="${long}"/>`)
    expect(out.fields.threads?.[0]).toMatchObject({ id: seeds, latest: long })
    expect(out.refused).toEqual([expect.objectContaining({ kind: 'latest', thread: seeds })])
    expect(out.refused[0].reason).toContain(`its latest line is ${widthUnits(long)} width units`)
    expect(widthUnits(writeLines(f, out).threads.find((x) => x.id === seeds)!.latest!)).toBeLessThanOrEqual(LATEST_MAX)
    expect(lines(f, `Seeds: Larch Seeds, Friday.\n<walnut-card thread="${seeds}" state="answered" summary="${long}"/>`).refused).toEqual([])
  })

  it('a session names a thread\'s subject once; a second title is not written and is told; his own rename still is', () => {
    setThreadsKept(true); replyIsCard()
    let f = twoThreads()
    const seeds = f.threads[1].id
    f = writeLines(f, lines(f, `Ordering.\n<walnut-card thread="${seeds}" state="working" title="Spring seed order"/>`))
    const first = f.threads.find((x) => x.id === seeds)!
    expect(first).toMatchObject({ title: 'Spring seed order', titleTaken: at(7) })
    const again = lines(f, `Still ordering.\n<walnut-card thread="${seeds}" state="working" title="Seeds ordered Friday"/>`)
    expect(again.fields.thread_titles).toBeUndefined()
    expect(again.refused).toEqual([expect.objectContaining({ kind: 'titled', thread: seeds, reason: `${seeds}: ${TITLE_KEPT}` })])
    // The store holds it too, whichever door a session's title comes by.
    expect(updateThread(f, seeds, { title: 'Seeds ordered Friday' }, BY, at(8)).thread.title).toBe('Spring seed order')
    expect(updateThread(f, seeds, { title: 'Seeds for the north bed' }, 'human', at(8)).thread.title).toBe('Seeds for the north bed')
  })
})

describe('with the switch off, every line is written as before', () => {
  it('the summary is the description, cut where it always was, and no field of the switch is set', () => {
    setThreadsKept(true)
    const f = twoThreads()
    const seeds = f.threads[1].id
    const read = readCardTags(`${LONG_REPLY}\n\n<walnut-card thread="${seeds}" state="answered" summary="Two metres for deer."/>`)
    const out = cardLines(f, read.cards, ALL, undefined, undefined, TURN)
    expect(out.fields.threads).toEqual([{ id: seeds, upTo: f.threads[1].messages[0].id, hisAt: at(5), title: f.threads[1].title, state: 'answered', progress: 'Two metres for deer.' }])
    const t: OrgThread = writeLines(f, out).threads.find((x) => x.id === seeds)!
    expect(t.reply).toBe('Two metres for deer.')
    expect(t.replyIs).toBeUndefined()
    expect(t.latest).toBeUndefined()
    expect(t.titleTaken).toBeUndefined()
    // The status answer moves the state alone, with this switch off too (2026-12-19): its words are written nowhere.
    const plan = planThreadWrites(f, [{ id: f.threads[0].id, title: 'Orchard fence', state: 'answered', progress: 'Posts go in Monday.' }], [], {}, true)
    expect(apply(f, plan, at(7)).threads[0]).toMatchObject({ reply: 'Two metres keeps the deer out.' })
  })
})
