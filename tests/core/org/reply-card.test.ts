/**
 * A reply's card lines land on their threads exactly as the status question's lines do (experiment
 * threads_reply_tag, src/core/org/reply-card.ts; 2026-11-25, the user, translated: "in what it
 * returns, it adds this tag. Then it is both its reply to me and its reply to the thread").
 *
 * The card line and the status line are two ways to say the same thing, so each state here is
 * written both ways and must come out as the same report fields (status-threads.ts readThreadLines)
 * and, through the one planner both use (planThreadWrites), as the same threads file. A decision
 * line becomes the thread_update it stands for; a line is fenced by what the reply saw.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card'))

import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { cardLines, opWroteThisTurn, seenUpTo, tagsReplies, type ReplySaw } from '../../../src/core/org/reply-card.js'
import { askedAlready, CardLineLacks, cardsNow, cardsNowRead, closeKey, closesNow, needsKey, needsPatch, notOpenReason, summaryIsTheDecisions, upAlready } from '../../../src/core/org/reply-card-decision.js'
import { CARD_STOP_LINES, cardStopReason, owedMessage } from '../../../src/core/org/reply-card-stop.js'
import { readCardTags, type CardTag } from '../../../src/lib/card-tag.js'
import { listForQuestion, planThreadWrites, PROGRESS_MAX, readThreadLines, threadQuestionBlock } from '../../../src/core/sessions/status-threads.js'
import { emptyThreads, fileMessage, mergeThreads, setAnswers, updateThread, ThreadError, THREAD_TITLE_MAX, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { openNotWaiting } from '../../../src/core/org/thread-view.js'

const at = (min: number) => new Date(Date.UTC(2026, 10, 25, 20, min)).toISOString()
const ALL: ReplySaw = { queued: new Map() }
afterEach(() => { setThreadsKept(false); setReplyTag(false) })

/** Run the planned writes the way threads-store.ts writeOwnThreads does: each in turn, a refused one left out. */
function apply(file: ThreadsFile, plan: ReturnType<typeof planThreadWrites>, when: string): ThreadsFile {
  for (const w of plan.writes) {
    for (const p of [w.patch, w.fallback]) {
      if (!p) continue
      try { file = updateThread(file, w.id, p, 'task:lead-1', when, undefined, { line: true }).file; break } catch (err) { if (!(err instanceof ThreadError)) throw err }
    }
  }
  return file
}

/** Two of his threads: "fence" answered at 1 and he wrote again at 5 (in another thread), "seeds" new and untitled. */
function twoThreads(): ThreadsFile {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'how tall should the orchard fence be?', via: 'chat', at: at(0) }).file
  const fence = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Two metres keeps the deer out.', at: at(1) }]])).file
  f = updateThread(f, fence, { title: 'Orchard fence', state: 'answered', reply: 'Two metres keeps the deer out.' }, 'task:lead-1', at(1)).file
  f = fileMessage(f, { text: 'ok, now order the seeds for spring', via: 'chat', at: at(5) }).file
  return f
}

/** The same lines as the status question reads them: the question lists the open threads, the answer names them by ref. */
function viaStatusQuestion(file: ThreadsFile, answer: (ref: (id: string) => string) => string[]) {
  const { listed, his } = listForQuestion(file, file.threads.filter(openNotWaiting))
  const { refs } = threadQuestionBlock(listed, undefined, { org: true, his })
  const ref = (id: string) => [...refs.entries()].find(([, r]) => r.id === id)![0]
  return readThreadLines(answer(ref).join('\n'), refs)
}

const viaReply = (file: ThreadsFile, lines: string[], saw = ALL) => {
  const read = readCardTags(['The fence is up and the seeds are picked.', '', ...lines].join('\n'))
  expect(read.errors).toEqual([])
  return cardLines(file, read.cards, saw)
}

const written = (file: ThreadsFile, f: { threads?: unknown; thread_titles?: unknown; threads_seen?: unknown }) => apply(
  file,
  planThreadWrites(file, (f.threads ?? []) as never, [], { ...(f.thread_titles ? { titles: f.thread_titles as never } : {}), ...(f.threads_seen ? { seen: f.threads_seen as never } : {}) }),
  at(6),
)

describe('a card line is the status question\'s line, written in the reply', () => {
  it.each(['working', 'waiting', 'answered', 'done'] as const)('%s: the same fields, and the same thread after the write', (state) => {
    setThreadsKept(true)
    const f = twoThreads()
    const seeds = f.threads[1].id
    const asked = viaStatusQuestion(f, (ref) => [`FOR_USER_THREAD: ${ref(seeds)} | ${state} | Two suppliers compared; the order goes out Friday.`])
    const tagged = viaReply(f, [`<walnut-card thread="${seeds}" state="${state}" summary="Two suppliers compared; the order goes out Friday."/>`])
    expect(tagged.fields).toEqual(asked)
    expect(tagged.refused).toEqual([])
    expect(tagged.spoke).toEqual([{ id: seeds, upTo: f.threads[1].messages[0].id }])
    const after = written(f, tagged.fields)
    expect(after).toEqual(written(f, asked))
    // And it did write: the thread is no longer as it was.
    expect(after.threads[1]).not.toEqual(f.threads[1])
  })

  it('a state with no summary is the line with no words', () => {
    setThreadsKept(true)
    const f = twoThreads()
    const seeds = f.threads[1].id
    const asked = viaStatusQuestion(f, (ref) => [`FOR_USER_THREAD: ${ref(seeds)} | working`])
    const tagged = viaReply(f, [`<walnut-card thread="${seeds}" state="working"/>`])
    expect(tagged.fields).toEqual(asked)
    expect(written(f, tagged.fields)).toEqual(written(f, asked))
  })

  it('a title and a reaction ride it as the question\'s title and seen lines: named, known, closed', () => {
    setThreadsKept(true)
    const f = twoThreads()
    const [fence, seeds] = f.threads
    const asked = viaStatusQuestion(f, (ref) => [
      `FOR_USER_THREAD: ${ref(fence.id)} | done | Two metres, posts are set.`,
      `FOR_USER_THREAD: ${ref(seeds.id)} | working | Comparing two suppliers.`,
      `FOR_USER_THREAD_TITLE: ${ref(seeds.id)} | Spring seed order`,
      `FOR_USER_THREAD_SEEN: ${ref(fence.id)}`,
    ])
    const tagged = viaReply(f, [
      `<walnut-card thread="${fence.id}" state="done" summary="Two metres, posts are set." seen="yes"/>`,
      `<walnut-card thread="${seeds.id}" state="working" summary="Comparing two suppliers." title="Spring seed order"/>`,
    ])
    expect(tagged.fields).toEqual(asked)
    const after = new Map(written(f, tagged.fields).threads.map((t) => [t.id, t]))
    expect(written(f, tagged.fields)).toEqual(written(f, asked))
    expect(after.get(fence.id)?.closed?.how).toBe('acked')
    expect(after.get(fence.id)?.known).toBeTruthy()
    expect(after.get(seeds.id)).toMatchObject({ title: 'Spring seed order', titled: true, state: 'working', reply: 'Comparing two suppliers.' })
  })

  it('a title for a thread that has one and a reaction he never wrote are left out, as the question never asks them', () => {
    setThreadsKept(true)
    const f = twoThreads()
    const [fence, seeds] = f.threads
    const tagged = viaReply(f, [
      `<walnut-card thread="${fence.id}" state="answered" title="Another name"/>`,
      `<walnut-card thread="${seeds.id}" state="working" seen="yes"/>`,
    ])
    expect(tagged.fields.thread_titles).toBeUndefined()
    expect(tagged.fields.threads_seen).toBeUndefined()
    expect(tagged.fields.threads?.map((l) => l.id)).toEqual([fence.id, seeds.id])
  })

  it('a summary and a title are cut where the status line\'s are', () => {
    const f = twoThreads()
    const seeds = f.threads[1].id
    const tagged = viaReply(f, [`<walnut-card thread="${seeds}" state="working" summary="${'seed '.repeat(80)}" title="${'Spring '.repeat(40)}"/>`])
    expect(tagged.fields.threads?.[0].progress?.length).toBeLessThanOrEqual(PROGRESS_MAX)
    expect(tagged.fields.thread_titles?.[0].title?.length).toBeLessThanOrEqual(THREAD_TITLE_MAX)
  })
})

describe('what a line may not write', () => {
  it('a thread that waits on him gets no line, as the question asks none for it', () => {
    let f = twoThreads()
    const seeds = f.threads[1].id
    f = updateThread(f, seeds, { state: 'needs', ask: 'Which supplier?', reply: 'Two suppliers, one decision. Once you pick, I order the seeds today.', options: [{ label: 'Larch Seeds', recommended: true }, { label: 'Oak Seeds' }], user_kind: 'spending', user_kind_why: 'the dearer one is twice the budget' }, 'task:lead-1', at(6)).file
    const tagged = viaReply(f, [`<walnut-card thread="${seeds}" state="working" summary="Still comparing."/>`])
    expect(tagged.fields).toEqual({})
    expect(tagged.spoke).toEqual([])
    expect(tagged.refused).toEqual([])
  })

  it('a line that says a waiting decision is over is never written, and never dropped unsaid', () => {
    let f = twoThreads()
    const seeds = f.threads[1].id
    f = updateThread(f, seeds, { state: 'needs', ask: 'Which supplier?', reply: 'Two suppliers, one decision. Once you pick, I order the seeds today.', options: [{ label: 'Larch Seeds', recommended: true }, { label: 'Oak Seeds' }], user_kind: 'spending', user_kind_why: 'the dearer one is twice the budget' }, 'task:lead-1', at(6)).file
    for (const state of ['answered', 'done']) {
      const tagged = viaReply(f, [`<walnut-card thread="${seeds}" state="${state}" summary="Ordered from Larch Seeds."/>`])
      expect(tagged.fields, state).toEqual({})
      expect(tagged.spoke, state).toEqual([])
      expect(tagged.refused, state).toEqual([{ kind: 'waits', key: `waits:${seeds}`, thread: seeds, reason: `${seeds} waits on his decision: a state line does not end it` }])
    }
    // What the Stop check sends back for it names the one call that settles it, and asks for no line.
    expect(cardStopReason([CARD_STOP_LINES.waits(seeds)], 1)).toBe(
      `Walnut: ${seeds} waits on his decision, and a state line does not end that: it was not written. If he has decided it or it needs him no more, settle it with thread_update {"id":"${seeds}","state":"answered","reply":"<what he decided, or why it needs him no more, and what came of it>"}; if it still waits on him, give it no line. Do that now and write no words about it: anything you add is shown to him as chat.`)
  })

  it('a thread that is closed, moved or not the task\'s is refused with one reason', () => {
    let f = twoThreads()
    const [fence, seeds] = f.threads
    f = updateThread(f, fence.id, { close: 'acked', latest: 'Orchard fence: two metres, done.' }, 'user', at(6)).file
    f = { ...f, threads: f.threads.map((t) => (t.id === seeds.id ? { ...t, movedTo: { task: 't-9', title: 'Seed team' } } as OrgThread : t)) }
    expect(notOpenReason(f, fence.id)).toMatch(/is closed: a new ask about it is a new thread/)
    expect(notOpenReason(f, seeds.id)).toMatch(/moved to Seed team \(t-9\) with its work/)
    expect(notOpenReason(f, 'th-0000000000ff')).toMatch(/is no thread Walnut holds/)
    const tagged = viaReply(f, [`<walnut-card thread="${fence.id}" state="done"/>`, `<walnut-card thread="${seeds.id}" state="working"/>`, '<walnut-card thread="th-0000000000ff" state="working"/>'])
    expect(tagged.fields).toEqual({})
    expect(tagged.refused.map((r) => r.thread)).toEqual([fence.id, seeds.id, 'th-0000000000ff'])
    // A line for the closed thread carried a result (done): that result is on no card, and the refusal says so.
    expect(tagged.refused.map((r) => !!r.lostResult)).toEqual([true, false, false])
  })

  it('a message of his the reply never saw fences the line out of its thread', () => {
    setThreadsKept(true)
    // He wrote in the seeds thread again, and that message has no answer yet.
    let f = twoThreads()
    const seeds = f.threads[1].id
    f = setAnswers(f, new Map([[f.threads[1].messages[0].id, { text: 'On it: I compare two suppliers.', at: at(6) }]])).file
    f = fileMessage(f, { text: 'make it the early variety', via: 'chat', at: at(7), threadId: seeds }).file
    const thread = f.threads.find((t) => t.id === seeds)!
    expect(thread.messages).toHaveLength(2)
    const line = [`<walnut-card thread="${seeds}" state="answered" summary="Ordered from the first supplier."/>`]
    // Nothing of it waits, and both were filed before the turn ended: the reply read both, and the line is written.
    expect(seenUpTo(thread, ALL)).toBe(thread.messages[1].id)
    expect(seenUpTo(thread, { queued: new Map(), endedAt: at(8) })).toBe(thread.messages[1].id)
    expect(written(f, viaReply(f, line).fields).threads.find((t) => t.id === seeds)?.reply).toBe('Ordered from the first supplier.')
    // It is still in the session's queue, or it was filed after the turn ended: the line saw only the first.
    for (const saw of [{ queued: new Map([[seeds, [{ id: 'qm-early', sid: 'orchard-lead-session', text: 'make it the early variety', at: at(7) }]]]) }, { queued: new Map(), endedAt: at(6) }] as ReplySaw[]) {
      expect(seenUpTo(thread, saw)).toBe(thread.messages[0].id)
      const tagged = viaReply(f, line, saw)
      expect(tagged.spoke).toEqual([{ id: seeds, upTo: thread.messages[0].id }])
      expect(written(f, tagged.fields)).toEqual(f)
    }
  })
})

// 2026-11-30, his standing ask: one turn writes a thread through one path; a card line beside a
// thread_update of the same turn must not change the thread twice.
describe('the op wins inside one turn', () => {
  const SID = 'orchard-lead-session'
  const LONG = 'Two metres keeps the deer out; the posts go in on Monday and the wire on Tuesday, both from the yard by the station.'
  /** The fence thread, its summary written by the session's own thread_update at minute `m`. */
  const byOp = (m: number, sid = SID) => {
    const f = twoThreads()
    return updateThread(f, f.threads[0].id, { state: 'answered', reply: LONG }, 'task:lead-1', at(m), { sid }).file
  }
  const line = (id: string) => [`<walnut-card thread="${id}" state="working" title="Fence height" summary="Posts on Monday."/>`]
  const fenceOf = (f: ThreadsFile) => f.threads[0]

  it('the op wrote it this turn: the line writes no state and no summary, and still speaks for it', () => {
    setThreadsKept(true)
    const f = byOp(10)
    const t = fenceOf(f)
    expect(t).toMatchObject({ reply: LONG, reply_sid: SID, lineReplyAt: '1970-01-01T00:00:00.000Z' })
    const read = readCardTags(['Done.', '', ...line(t.id)].join('\n'))
    // The turn before ended at minute 8: the op at 10 was this turn's.
    const out = cardLines(f, read.cards, ALL, { sid: SID, since: at(8) })
    expect(out.fields.threads).toBeUndefined()
    expect(out.spoke.map((s) => s.id)).toEqual([t.id])
    expect(fenceOf(written(f, out.fields))).toMatchObject({ state: 'answered', reply: LONG })
    // It said another state and summary than what stands: refused, so the session hears the op stands (review 2026-11-30).
    expect(out.opWon).toEqual([])
    expect(out.refused).toEqual([expect.objectContaining({ kind: 'yielded', thread: t.id })])
  })

  it('a line that says what the op left standing is no refusal', () => {
    setThreadsKept(true)
    const f = byOp(10)
    const t = fenceOf(f)
    for (const words of [`<walnut-card thread="${t.id}" state="answered"/>`, `<walnut-card thread="${t.id}" state="answered" summary="${LONG}"/>`]) {
      const out = cardLines(f, readCardTags(`Done.\n\n${words}`).cards, ALL, { sid: SID, since: at(8) })
      expect(out.opWon, words).toEqual([t.id])
      expect(out.refused, words).toEqual([])
    }
    // The same state with other words, or other state alone: refused.
    for (const words of [`<walnut-card thread="${t.id}" state="answered" summary="Done, proof attached."/>`, `<walnut-card thread="${t.id}" state="working"/>`]) {
      expect(cardLines(f, readCardTags(`Done.\n\n${words}`).cards, ALL, { sid: SID, since: at(8) }).refused.map((r) => r.kind), words).toEqual(['yielded'])
    }
  })

  // No turn end known ({ sid } alone) is the op's now: tests/core/org/reply-card-op.test.ts (2026-12-02).
  it('the line writes as today: an op of an earlier turn, another session\'s op, or no turn read at all', () => {
    setThreadsKept(true)
    for (const [f, op] of [
      [byOp(5), { sid: SID, since: at(8) }],
      [byOp(10, 'another-session'), { sid: SID, since: at(8) }],
      [byOp(10), undefined],
    ] as Array<[ThreadsFile, { sid: string; since?: string } | undefined]>) {
      const t = fenceOf(f)
      const cards = readCardTags(['Done.', '', ...line(t.id)].join('\n')).cards
      const out = cardLines(f, cards, ALL, op)
      expect(out.opWon, JSON.stringify(op)).toEqual([])
      // Exactly the line of today, with no op known.
      expect(out.fields.threads?.map((l) => l.id), JSON.stringify(op)).toEqual([t.id])
      expect(out.fields, JSON.stringify(op)).toEqual(cardLines(f, cards, ALL).fields)
    }
  })

  it('a summary a line wrote is no op\'s, whoever wrote it this turn', () => {
    setThreadsKept(true)
    const base = twoThreads()
    const f = updateThread(base, base.threads[0].id, { state: 'answered', reply: LONG }, 'task:lead-1', at(10), { sid: SID }, { line: true }).file
    expect(opWroteThisTurn(fenceOf(f), { sid: SID, since: at(8) })).toBe(false)
  })
})

describe('a decision line is the thread_update it stands for', () => {
  const card: CardTag = { thread: 'th-aaaaaa02', state: 'needs', ask: 'Which wood for the fence?', options: ['Larch', 'Oak'], kind: 'spending', why: 'oak is twice the budget' }

  it('the ask, the choices with the first recommended, his kind and why; the summary only when the line gives one', () => {
    // No summary on a thread that does not wait on him: none is carried (reply ''), so its earlier result never stands under the question.
    expect(needsPatch({ title: 'Orchard fence', titled: true, state: 'working' }, card)).toEqual({
      state: 'needs', ask: 'Which wood for the fence?', reply: '',
      options: [{ label: 'Larch', recommended: true }, { label: 'Oak' }], user_kind: 'spending', user_kind_why: 'oak is twice the budget',
    })
    expect(needsPatch({ title: 'Orchard fence', titled: true, state: 'working' }, { ...card, summary: 'Larch lasts 15 years, oak 30.' }).reply).toBe('Larch lasts 15 years, oak 30.')
  })

  // 2026-11-29: two cards showed their question twice and nothing else. A line with no summary had
  // written its question as the summary, over the full one a thread_update of the same turn gave.
  it('a line with no summary never writes its question as the summary: a thread that already waits keeps the one it has', () => {
    const f = twoThreads()
    const fence = f.threads[0]
    const full = 'Larch lasts 15 years and fits the budget; oak lasts 30 and costs twice as much. I recommend larch. Once you pick, I order the wood.'
    // The thread_update of the same turn put it to him with the full summary; the line then says the decision again, reworded.
    const withSummary = updateThread(f, fence.id, { state: 'needs', ask: 'Which wood for the fence?', reply: full, options: [{ label: 'Larch', recommended: true }, { label: 'Oak' }], user_kind: 'spending', user_kind_why: 'oak is twice the budget' }, 'task:lead-1', at(6)).file
    const patch = needsPatch(withSummary.threads[0], { ...card, thread: fence.id, ask: 'Larch or oak for the fence?', decision: 'same' })
    expect(patch).not.toHaveProperty('reply')
    const asked = updateThread(withSummary, fence.id, patch, 'task:lead-1', at(7)).thread
    expect(asked).toMatchObject({ state: 'needs', ask: 'Larch or oak for the fence?', reply: full })
    // The same choices named again while it waits keep the line each has under it.
    const detailed = updateThread(withSummary, fence.id, { state: 'needs', ask: 'Which wood for the fence?', options: [{ label: 'Larch', detail: 'Lasts 15 years, within budget', recommended: true }, { label: 'Oak', detail: 'Lasts 30 years, twice the budget' }], user_kind: 'spending', user_kind_why: 'oak is twice the budget' }, 'task:lead-1', at(7)).file
    expect(needsPatch(detailed.threads[0], { ...card, thread: fence.id, ask: 'Larch or oak for the fence?' })).not.toHaveProperty('options')
    expect(needsPatch(detailed.threads[0], { ...card, thread: fence.id, options: ['Larch', 'Oak', 'Pine'] }).options).toHaveLength(3)
  })

  // Review 2026-11-29: a decision read with the thread's last result under it. A summary written
  // before the thread waited on him is an earlier result's, never the new question's background.
  it('a line with no summary on a thread that does not wait on him never keeps its earlier result under the question', () => {
    const f = twoThreads()
    const fence = f.threads[0]
    const result = 'Moved the deploy queue to the build host; lands now take 8 minutes.'
    const answered = updateThread(f, fence.id, { state: 'answered', reply: result }, 'task:lead-1', at(6)).file
    const patch = needsPatch(answered.threads[0], { ...card, thread: fence.id })
    expect(patch.reply).toBe('')
    let why = ''
    try { updateThread(answered, fence.id, patch, 'task:lead-1', at(7)) } catch (err) { why = (err as Error).message }
    expect(why).toMatch(/says too little to decide on/)
    // Nothing was written: the thread still reads its result.
    expect(answered.threads[0]).toMatchObject({ state: 'answered', reply: result })
    // Choices named again keep their stored lines only while the pick is still first.
    const second = updateThread(f, fence.id, { state: 'needs', ask: 'Which wood for the fence?', reply: result, options: [{ label: 'Larch' }, { label: 'Oak', recommended: true }], user_kind: 'spending', user_kind_why: 'oak is twice the budget' }, 'human', at(6)).file
    expect(needsPatch(second.threads[0], { ...card, thread: fence.id }).options).toEqual([{ label: 'Larch', recommended: true }, { label: 'Oak' }])
  })

  // Review 2026-11-29 (round 2): his words on a decision card move it out of needs, and the node
  // asks again with what it did since. The summary there is still that decision's, not a result.
  it('a decision he wrote on, asked again with no summary, keeps its own summary and says what was done since under it', () => {
    const f = twoThreads()
    const fence = f.threads[0]
    const full = 'Larch lasts 15 years and fits the budget; oak lasts 30 and costs twice as much. I recommend larch. Once you pick, I order the wood.'
    const options = [{ label: 'Larch', recommended: true }, { label: 'Oak' }]
    const asked = updateThread(f, fence.id, { state: 'needs', ask: 'Which wood for the fence?', reply: full, options, user_kind: 'spending', user_kind_why: 'oak is twice the budget' }, 'task:lead-1', at(6)).file
    const wrote = fileMessage(asked, { text: 'what about cedar, did you price it?', via: 'chat', at: at(8), threadId: fence.id }).file
    const cur = wrote.threads.find((t) => t.id === fence.id)!
    expect(cur.state).not.toBe('needs')
    expect(summaryIsTheDecisions(cur)).toBe(true)
    const again = { ...card, thread: fence.id, since: 'Priced cedar too: it costs the same as oak.', decision: 'same' as const }
    const patch = needsPatch(cur, again)
    expect(patch).not.toHaveProperty('reply')
    const back = updateThread(wrote, fence.id, patch, 'task:lead-1', at(9))
    expect(back.thread).toMatchObject({ state: 'needs', reply: `${full}\n\n**Since your message at 20:08 UTC:** Priced cedar too: it costs the same as oak.` })
    // He writes once more: the next return replaces the note of the one before, never stacks it.
    const wrote2 = fileMessage(back.file, { text: 'and how long does cedar last?', via: 'chat', at: at(11), threadId: fence.id }).file
    const cur2 = wrote2.threads.find((t) => t.id === fence.id)!
    expect(summaryIsTheDecisions(cur2)).toBe(true)
    const back2 = updateThread(wrote2, fence.id, needsPatch(cur2, { ...again, since: 'Cedar lasts about 20 years.' }), 'task:lead-1', at(12)).thread
    expect(back2.reply).toBe(`${full}\n\n**Since your message at 20:11 UTC:** Cedar lasts about 20 years.`)
  })

  it('a summary written after his words is not the decision\'s: what was done since is no background for the next question', () => {
    const f = twoThreads()
    const fence = f.threads[0]
    const full = 'Larch lasts 15 years and fits the budget; oak lasts 30 and costs twice as much. I recommend larch. Once you pick, I order the wood.'
    const options = [{ label: 'Larch', recommended: true }, { label: 'Oak' }]
    const asked = updateThread(f, fence.id, { state: 'needs', ask: 'Which wood for the fence?', reply: full, options, user_kind: 'spending', user_kind_why: 'oak is twice the budget' }, 'task:lead-1', at(6)).file
    // He wrote, and the node answered with a result: the summary is that result now.
    const wrote = fileMessage(asked, { text: 'just build it in larch then', via: 'chat', at: at(8), threadId: fence.id }).file
    const built = updateThread(wrote, fence.id, { state: 'answered', reply: 'The larch fence is up along the north side.' }, 'task:lead-1', at(9)).file
    const cur = built.threads.find((t) => t.id === fence.id)!
    expect(summaryIsTheDecisions(cur)).toBe(false)
    const next = { thread: fence.id, state: 'needs' as const, ask: 'Stain it now?', options: ['Stain it', 'Leave it bare'], kind: 'spending', why: 'the stain costs extra', since: 'Built it in larch, as he said, along the north side of the plot.', decision: 'same' as const }
    const patch = needsPatch(cur, next)
    expect(patch.reply).toBe('')
    let why = ''
    try { updateThread(built, fence.id, patch, 'task:lead-1', at(10)) } catch (err) { why = (err as Error).message }
    expect(why).toMatch(/says too little to decide on/)
    // A thread that never waited on him, and a closed one.
    expect(summaryIsTheDecisions({ title: 'Orchard fence', state: 'answered', replyAt: at(1) })).toBe(false)
    expect(summaryIsTheDecisions({ title: 'Orchard fence', state: 'needs', closed: { how: 'acked', at: at(7), by: 'user' } })).toBe(false)
  })

  it('a line with no summary on a thread that has none is refused: the card would show its question and nothing more', () => {
    const f = twoThreads()
    const seeds = f.threads[1]
    let why = ''
    try { updateThread(f, seeds.id, needsPatch(seeds, { ...card, thread: seeds.id }), 'task:lead-1', at(6)) } catch (err) { why = (err as Error).message }
    expect(why).toMatch(/says too little to decide on: under its question it only says the question again/)
    expect(why).toMatch(/summary="\.\.\." in its card line/)
    // The send-back carries that reason to the session.
    expect(CARD_STOP_LINES.needs(seeds.id, why)).toMatch(/was not put to him\. Not handed to the user: the card says too little/)
  })

  it('a title goes on only an untitled thread', () => {
    expect(needsPatch({ title: 'how tall should', state: 'new' }, { ...card, title: 'Fence wood' }).title).toBe('Fence wood')
    expect(needsPatch({ title: 'Orchard fence', titled: true, state: 'working' }, { ...card, title: 'Fence wood' }).title).toBeUndefined()
  })

  it('the model\'s own checks hold: a decision with no choices is refused by name', () => {
    const f = twoThreads()
    const seeds = f.threads[1]
    expect(() => updateThread(f, seeds.id, needsPatch(seeds, { thread: seeds.id, state: 'needs', ask: 'Which supplier?' }), 'task:lead-1', at(6))).toThrow(ThreadError)
    const summary = 'Larch lasts 15 years and fits the budget; oak lasts 30 and costs twice as much. Once you pick, I order the wood.'
    const ok = updateThread(f, seeds.id, needsPatch(seeds, { ...card, thread: seeds.id, summary }), 'task:lead-1', at(6)).thread
    expect(ok).toMatchObject({ state: 'needs', ask: 'Which wood for the fence?', reply: summary })
    expect(ok.options?.map((o) => o.label)).toEqual(['Larch', 'Oak'])
  })

  it('the same line again is the same write; any other word is another', () => {
    expect(needsKey(card)).toBe(needsKey({ ...card }))
    expect(needsKey(card)).not.toBe(needsKey({ ...card, ask: 'Which wood?' }))
    expect(needsKey(card)).not.toBe(needsKey({ ...card, options: ['Oak', 'Larch'] }))
  })

  it('a decision already up on its thread with these words and choices is not written again', () => {
    const up = { state: 'needs' as const, ask: 'Which wood for the fence?', options: [{ label: 'Larch', recommended: true }, { label: 'Oak' }] }
    expect(askedAlready(up, card)).toBe(true)
    // Another question, other choices, a thread that waits on him no more, or a closed one: another write.
    expect(askedAlready(up, { ...card, ask: 'Which wood?' })).toBe(false)
    expect(askedAlready(up, { ...card, options: ['Larch', 'Oak', 'Pine'] })).toBe(false)
    expect(askedAlready({ ...up, state: 'working' }, card)).toBe(false)
    expect(askedAlready({ ...up, closed: { how: 'acked', at: at(7), by: 'user' } }, card)).toBe(false)
    // A decision with no choices, asked the same way.
    expect(askedAlready({ state: 'needs', ask: 'Which supplier?' }, { thread: 'th-aaaaaa02', state: 'needs', ask: 'Which supplier?' })).toBe(true)
  })

  it('what a write after his words needs is passed on: since as since_you_wrote, decision as decision', () => {
    const p = needsPatch({ title: 'Orchard fence', titled: true, state: 'working' }, { ...card, since: 'Measured the gap again.', decision: 'same' })
    expect(p).toMatchObject({ since_you_wrote: 'Measured the gap again.', decision: 'same' })
    expect(needsPatch({ title: 'Orchard fence', titled: true, state: 'working' }, card)).not.toHaveProperty('since_you_wrote')
    expect(needsKey({ ...card, decision: 'same' })).not.toBe(needsKey({ ...card, decision: 'new' }))
    expect(needsKey({ ...card, since: 'Measured.' })).not.toBe(needsKey(card))
  })

  it('a new decision already up on the thread Walnut opened for it is not opened again; another line is judged on its own thread only', () => {
    const opened = { id: 'th-aaaaaa09', title: 'Fence wood', state: 'needs' as const, ask: 'Which wood for the fence?', options: [{ label: 'Larch', recommended: true }, { label: 'Oak' }] } as OrgThread
    const old = { id: 'th-aaaaaa02', title: 'Orchard fence', state: 'answered' as const } as OrgThread
    expect(upAlready([old, opened], { ...card, decision: 'new' })).toBe(true)
    expect(upAlready([old, opened], card)).toBe(false)
    expect(upAlready([old, opened], { ...card, decision: 'same' })).toBe(false)
  })

  // 2026-11-25, a live walk (turn d): the store's refusal named since_you_wrote and the op, the
  // session wrote that into its line, and the line was dropped. The send-back names the line's own
  // attributes, all it lacks at once: there is no second send-back.
  it('a decision refused as a return is sent back in the line\'s own attributes, all at once', () => {
    const both = cardStopReason([CARD_STOP_LINES.returned('th-aaaaaa02', ['since', 'decision'])])
    expect(both).toBe('Walnut: the decision on th-aaaaaa02 was not put to him: he wrote on it since it last waited on him. '
      + 'Its line again with since="what you did about his message" and decision="same" (this decision again) or "new" (another: Walnut answers this thread and opens it as its own card). '
      + 'Write only this line now, and no other words about it: anything else you add is shown to him as chat.')
    expect(CARD_STOP_LINES.returned('th-aaaaaa02', ['decision'])).toBe('the decision on th-aaaaaa02 was not put to him: it asked him a decision before. '
      + 'Its line again with decision="same" (this decision again) or "new" (another: Walnut answers this thread and opens it as its own card).')
    expect(CARD_STOP_LINES.returned('th-aaaaaa02', ['since'])).toMatch(/he wrote on it .* with since="what you did about his message"\.$/)
    // Every attribute it names is one a card line reads.
    for (const attr of [...both.matchAll(/\b([a-z_]+)="/g)].map((m) => m[1])) expect(readCardTags(`<walnut-card thread="th-aaaaaa02" state="needs" ask="Which wood?" ${attr}="same"/>`).errors, attr).toEqual([])
    expect(both).not.toMatch(/thread_update|thread_create|since_you_wrote|walnut tools/)
    expect(new CardLineLacks('th-aaaaaa02', ['since', 'decision']).lacks).toEqual(['since', 'decision'])
  })
})

// 2026-11-29, real use: one turn closed a thread with a thread_update call and wrote a card line for
// another. A done line that quotes him is that close, written by the store's own rule for user_words.
describe('a close he asked for is a line too', () => {
  it('a done line with his words is a close, never a state line; the same line again is the same write', () => {
    const file = twoThreads()
    const fence = file.threads[0].id
    const read = readCardTags(`Closed.\n\n<walnut-card thread="${fence}" state="done" words="the fence is done, close it" summary="Two metres; posts are in."/>`)
    expect(read.errors).toEqual([])
    const [c] = read.cards
    expect(closesNow(c)).toBe(true)
    // The status line's write (answered, or a close only once he reacted) is not made for it.
    const lines = cardLines(file, read.cards, ALL)
    expect(lines.fields).toEqual({})
    expect(lines.spoke).toEqual([])
    expect(lines.refused).toEqual([])
    expect(closeKey(c)).toBe(closeKey({ ...c }))
    expect(closeKey(c)).not.toBe(closeKey({ ...c, words: 'close it' }))
    // The store closes it on those words as thread_update does: they are in a message of his written after all said.
    let f = fileMessage(file, { text: 'the fence is done, close it', via: 'chat', at: at(9), threadId: fence }).file
    f = updateThread(f, fence, { close: 'acked', user_words: c.words, reply: c.summary, latest: 'Orchard fence: two metres, posts in.' }, 'task:lead-1', at(10)).file
    expect(f.threads.find((t) => t.id === fence)).toMatchObject({ closed: { how: 'acked' }, reply: 'Two metres; posts are in.' })
    // Words he never wrote close nothing (a thread he has not reacted on): the store's refusal is what goes back.
    let g = fileMessage(emptyThreads('lead-1'), { text: 'which hinge for the latch?', via: 'chat', at: at(0) }).file
    const hinge = g.threads[0].id
    g = setAnswers(g, new Map([[g.threads[0].messages[0].id, { text: 'A T-hinge.', at: at(1) }]])).file
    g = updateThread(g, hinge, { title: 'Latch hinge', state: 'answered', reply: 'A T-hinge.' }, 'task:lead-1', at(1)).file
    expect(() => updateThread(g, hinge, { close: 'acked', user_words: 'please close the hinge thread' }, 'task:lead-1', at(10))).toThrow(ThreadError)
  })

  it('a done line with no words, or words on a merge, is no close', () => {
    expect(closesNow({ state: 'done' })).toBe(false)
    expect(closesNow({ state: 'done', words: 'close it', merge: 'th-0000000000b2' })).toBe(false)
    expect(closesNow({ state: 'answered', words: 'close it' })).toBe(false)
  })
})

describe('who writes card lines', () => {
  const task = { id: 't-1', threads_on: true }
  const lead = { id: 'lead-1', org_role: 'lead' as const }

  it('off: nobody', () => {
    setThreadsKept(true)
    expect(tagsReplies(task)).toBe(false)
    expect(tagsReplies(lead)).toBe(false)
  })

  it('on: a task with Threads on, and Main and a lead where Walnut keeps their threads; never a task without Threads', () => {
    setReplyTag(true)
    expect(tagsReplies(task)).toBe(true)
    expect(tagsReplies({ id: 't-2' })).toBe(false)
    expect(tagsReplies(lead)).toBe(false)
    setThreadsKept(true)
    expect(tagsReplies(lead)).toBe(true)
    expect(tagsReplies(null)).toBe(false)
  })
})

// 2026-11-25: on a server that kept no answers, the check before a turn's end took every older
// message as this turn's and sent a session back for a thread its turn never touched.
describe('the message a turn owes a line for', () => {
  const SID = 'sess-1'
  const now = Date.parse(at(10))
  const thread = (messages: Array<{ id: string; min: number; answered?: boolean; sid?: string }>): OrgThread => ({
    id: 'th-0wed0001', title: 'Orchard fence', state: 'working', createdAt: at(0), updatedAt: at(0),
    messages: messages.map((m) => ({ id: m.id, at: at(m.min), text: 'how tall?', via: 'chat' as const, sid: m.sid ?? SID, ...(m.answered ? { answer: { text: 'Two metres.', at: at(m.min + 1) } } : {}) })),
  } as OrgThread)

  it('his newest message this session read and has not answered', () => {
    expect(owedMessage(thread([{ id: 'tm-1', min: 1, answered: true }, { id: 'tm-2', min: 5 }]), SID, now)?.id).toBe('tm-2')
    expect(owedMessage(thread([{ id: 'tm-1', min: 1, answered: true }]), SID, now)).toBeNull()
    expect(owedMessage(thread([{ id: 'tm-1', min: 1, sid: 'sess-other' }]), SID, now)).toBeNull()
  })

  it('one filed before a turn that has ended is not this turn\'s, with no answer kept under it', () => {
    const t = thread([{ id: 'tm-1', min: 1 }, { id: 'tm-2', min: 5 }])
    // The last turn's end saw his messages up to minute 5: neither is owed.
    expect(owedMessage(t, SID, now, at(5))).toBeNull()
    // It saw them up to minute 1: the one of minute 5 is this turn's.
    expect(owedMessage(t, SID, now, at(1))?.id).toBe('tm-2')
    // Nothing known (a restart): as before, the newest with no answer.
    expect(owedMessage(t, SID, now, undefined)?.id).toBe('tm-2')
  })
})

// 2026-11-27, real use: a thread handed to a task was merged into the task's own thread there; the
// task kept the id it had been given and five of its lines in a day were refused.
describe('a line that names a thread a merge put under another', () => {
  function merged(): { file: ThreadsFile; fence: string; seeds: string } {
    const f = twoThreads()
    const [fence, seeds] = f.threads
    return { file: mergeThreads(f, seeds.id, fence.id, 'task:lead-1', at(6)).file, fence: fence.id, seeds: seeds.id }
  }

  it('is the line of the thread it is under now, and writes it', () => {
    setThreadsKept(true)
    const { file, fence, seeds } = merged()
    const read = readCardTags(`Ordered.\n\n<walnut-card thread="${seeds}" state="answered" summary="Ordered from the first supplier."/>`)
    // As written, the line names no thread of this node.
    expect(cardLines(file, read.cards, ALL).refused.map((r) => r.thread)).toEqual([seeds])
    const now = cardsNow(file, read.cards)
    expect(now.map((c) => [c.thread, c.named])).toEqual([[fence, seeds]])
    const lines = cardLines(file, now, ALL)
    expect(lines.refused).toEqual([])
    expect(written(file, lines.fields).threads.find((t) => t.id === fence)).toMatchObject({ state: 'answered', reply: 'Ordered from the first supplier.' })
  })

  it('a merge line whose two ends are one thread now is done, and one aimed at the old id reaches the thread', () => {
    const { file: f0, fence, seeds } = merged()
    const file = fileMessage(f0, { text: 'and the gate, which way should it open?', via: 'chat', at: at(8) }).file
    const gate = file.threads.find((t) => t.id !== fence && !t.mergedInto)!.id
    const tag = (thread: string, merge: string): CardTag => ({ thread, merge } as CardTag)
    expect(cardsNow(file, [tag(seeds, fence), tag(fence, seeds)])).toEqual([])
    expect(cardsNow(file, [tag(gate, seeds)])).toEqual([{ thread: gate, merge: fence }])
  })

  it('two lines that name one thread now are one line: the one that wrote its own id, else the last', () => {
    const { file, fence, seeds } = merged()
    const tag = (thread: string, summary: string): CardTag => ({ thread, state: 'working', summary } as CardTag)
    expect(cardsNow(file, [tag(fence, 'own'), tag(seeds, 'old id')]).map((c) => c.summary)).toEqual(['own'])
    expect(cardsNow(file, [tag(seeds, 'old id'), tag(fence, 'own')]).map((c) => c.summary)).toEqual(['own'])
    // Both through ids merged away (a second merge): the last written stays.
    const more = fileMessage(file, { text: 'and the gate, which way should it open?', via: 'chat', at: at(8) }).file
    const gate = more.threads.find((t) => t.id !== fence && !t.mergedInto)!.id
    const both = mergeThreads(more, fence, gate, 'task:lead-1', at(9)).file
    expect(cardsNow(both, [tag(seeds, 'first'), tag(fence, 'second')])).toEqual([{ thread: gate, state: 'working', summary: 'second', named: fence }])
  })

  it('a decision written under the old id stays before a state line for the thread, and the line left out is named', () => {
    const { file, fence, seeds } = merged()
    const needs = { thread: seeds, state: 'needs', ask: 'Which supplier?', options: ['Larch', 'Oak'] } as CardTag
    const state = { thread: fence, state: 'working', summary: 'Comparing.' } as CardTag
    for (const cards of [[needs, state], [state, needs]]) {
      const now = cardsNowRead(file, cards)
      expect(now.cards).toEqual([{ ...needs, thread: fence, named: seeds }])
      expect(now.dropped).toEqual([{ thread: fence, under: fence }])
    }
    // Two state lines: the one left out is the one that wrote the old id.
    expect(cardsNowRead(file, [{ thread: seeds, state: 'working' } as CardTag, state]).dropped).toEqual([{ thread: seeds, under: fence }])
  })

  it('a merge of a thread into itself with no merged id in it keeps its own refusal', () => {
    const { file, fence } = merged()
    const self = { thread: fence, merge: fence } as CardTag
    expect(cardsNow(file, [self])).toEqual([self])
  })

  it('a line that names a thread of this node, or an id nobody held, is left exactly as written', () => {
    const { file, fence } = merged()
    const cards = readCardTags(`Done.\n\n<walnut-card thread="${fence}" state="working"/>\n<walnut-card thread="th-000000000000" state="working"/>`).cards
    const now = cardsNow(file, cards)
    expect(now).toHaveLength(2)
    now.forEach((c, i) => expect(c).toBe(cards[i]))
  })
})
