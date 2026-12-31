/**
 * Guard: the rule every Org node follows to keep its Threads clean stays a Walnut feature, said
 * in every place a node reads it and enforced where it writes, so it does not depend on one agent's
 * memory. An answer with no reply is not acknowledged, so the node may not close its thread right
 * after answering. A node may also open a thread that did not start from a user message.
 *
 * Fails when a node that keeps Threads does not read the paragraph its thread ops point to, when the
 * hint again tells the node it may close on its own say, when Walnut lets a node close or fold an
 * answer the user has not reacted to, or when a thread the node opened stops taking his reply. What the
 * paragraph itself must keep saying: thread-one-tag-size.test.ts.
 */
import { hasThreadNews } from '../../../src/core/org/thread-view.js'
import { describe, it, expect } from 'vitest'
import { THREADS_MOVE_RULE } from '../../../src/core/org/thread-rules.js'
import { threadHintText, threadsTidyOf, threadsTidyText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { promises as fs } from 'node:fs'
import { closeAskOf, emptyThreads, fileMessage, mergeThreads, openThread, setAnswers, ThreadError, updateThread } from '../../../src/core/org/threads-model.js'
import { findHint } from '../../../src/core/hints/hint-registry.js'
import { getOp } from '../../../src/ops/index.js'
import { keeperPrompts, opsWhereRuleIsUnread } from './thread-rule-places.js'

const at = (min: number) => new Date(Date.UTC(2026, 10, 1, 4, min)).toISOString()
const hint: ThreadHintState = {
  threadId: 'th-aaaaaaaaaaaa', title: 'Small model', created: true, followUp: false, duplicate: false,
  open: [{ id: 'th-bbbbbbbbbbbb', title: 'Other', state: 'answered' }], closed: [],
}

/**
 * His ok in the chat at `min`, filed on another card as an older release stored it, with no mark that it reads nothing:
 * it shows he read what was said before it. A chat message filed now reads nothing before it, whatever its words.
 */
const okElsewhere = (f: ThreadsFile, min: number): ThreadsFile => {
  const other = fileMessage(f, { text: 'which gate is it?', via: 'chat', at: at(min - 0.5) })
  const ok = fileMessage(other.file, { text: 'ok, got it', via: 'chat', threadId: other.thread.id, at: at(min) })
  return { ...ok.file, threads: ok.file.threads.map((t) => ({ ...t, messages: t.messages.map((m) => (m.id === ok.message.id ? { ...m, readsNothing: undefined } : m)) })) }
}

describe('every place a node reads it carries it', () => {
  // The hint's one more sentence gives the card line for that thread and no rule of its own.
  it('the threads hint gives where his message went, then the card line, and says nothing else', async () => {
    const { cardTagLine } = await import('../../../src/lib/card-tag.js')
    // A thread that has its title.
    const follow = { ...hint, created: false, followUp: true }
    expect(threadHintText(follow)).toBe(`a follow-up in thread ${follow.threadId} "Small model", filed there. End your reply with: ${cardTagLine(follow.threadId)} (reply state: wip, snoozed, done).`)
    // A new thread: its title is the line's, so the title is never asked by thread_update beside it
    // (one hint must not ask for the same title in two ways).
    // A merge into an open one is the one thread_update call (thread-agent-files-switch.ts joinWords), never a merge line.
    for (const s of [hint, { ...hint, open: [] }]) {
      const asked = threadHintText({ ...s, card: true })
      expect(asked).toContain(`End your reply with: ${cardTagLine(s.threadId).replace('/>', ' title="..."/>')} (reply state: wip, snoozed, done; title: a short one of your own).`)
      expect(asked).not.toMatch(/give it a short title/i)
      expect(asked).not.toContain('merge="th-...')
      const mergeOffer = ` Same subject as an open one: thread_update {"id":"${s.threadId}","merge_into":"th-..."} instead.`
      expect(asked.includes(mergeOffer)).toBe(s.open.length > 0)
      expect(asked.replace(mergeOffer, '')).not.toContain('thread_update')
    }
  })

  it('the threads hint on each of his messages never says the old "close it yourself when he says so"', () => {
    for (const s of [hint, { ...hint, created: false, followUp: true }, { ...hint, open: [] }]) {
      expect(threadHintText(s)).not.toMatch(/close it yourself only when he says/i)
    }
  })

  it('the cleanup reminder, a built-in hint on a schedule, names each thread and why in one line', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'what is the small model?', via: 'chat', at: at(0) }).file
    f = updateThread(f, f.threads[0].id, { reply: 'The fast one, in the local config.' }, 'task:lead-1', at(1)).file
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'The fast one.', at: at(1) }]])).file
    f = okElsewhere(f, 2)
    const tidy = threadsTidyOf(f, Date.parse(at(3)))
    expect(tidy?.items.map((i) => i.why)).toContain('reacted')
    // The other thread he wrote on has no summary yet: named first.
    const fresh = f.threads.find((t) => t.messages[0]?.text === 'which gate is it?')!
    expect(threadsTidyText(tidy!)).toBe(`threads to tidy: ${fresh.id} (summary missing or older than his message or your answer: rewrite it); ${f.threads[0].id} (did he react to your answer?).`)
    const spec = findHint(null, 'threads-tidy')
    expect(spec?.enabled).toBe(true)
    expect(spec?.triggers).toContain('every_n_turns')
  })

  it('every role that keeps Threads reads the paragraph the write ops point to, and the op says what no prompt does', () => {
    // The roles are real: each fixture keeps Threads, and its prompt has the paragraph the write
    // ops point a writer to by its opening words.
    const OPENING = 'Your Threads ('
    for (const p of keeperPrompts()) {
      expect(p.keeps, p.name).toBe(true)
      expect(p.text, p.name).toContain(OPENING)
    }
    for (const name of ['thread_update', 'thread_create']) expect(getOp(name)?.description, name).toContain(`"${OPENING}...)"`)
    // How a thread is handed on: a task with Threads on gets another last line, so thread_move carries it.
    expect(opsWhereRuleIsUnread(THREADS_MOVE_RULE, ['thread_move'])).toEqual([])
    // The op still names the mark it sets.
    expect(getOp('thread_update')?.description).toMatch(/known/)
  })
})

describe('his view shows only what has something for him', () => {
  it('the cleanup reminder leaves pending hidden and never treats a known answer prefix as a summary rewrite', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'build the Threads view', via: 'chat', at: at(0) }).file
    const id = f.threads[0].id
    f = updateThread(f, id, { title: 'Threads view', state: 'pending', reply: 'Handed to the Threads task' }, 'task:lead-1', at(1)).file
    f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Handed it to the Threads task.', at: at(2) }]])).file
    f = okElsewhere(f, 3)
    expect(threadsTidyOf(f, Date.parse(at(4)))?.items.find((i) => i.id === id)).toBeUndefined()
    const working = updateThread(f, id, { state: 'working', known: 'all', user_words: 'ok, got it' }, 'task:lead-1', at(5)).file
    // known marks the answer prefix, not a newer answer as covered by an older summary.
    expect(threadsTidyOf(working, Date.parse(at(6)))?.items.find((i) => i.id === id)?.why).toBe('summary')
  })

  it('Reopen puts it back in his sight; a thread the node opens starts in the state it gives', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'build it', via: 'chat', at: at(0) }).file
    const id = f.threads[0].id
    f = updateThread(f, id, { state: 'pending' }, 'task:lead-1', at(1)).file
    f = updateThread(f, id, { close: 'acked' }, 'human', at(2)).file
    expect(updateThread(f, id, { reopen: true }, 'human', at(3)).thread.state).toBe('answered')
    for (const state of ['pending', 'working', 'new'] as const) {
      expect(openThread(f, { title: 'Mail', text: 'answer the bakery', from: 'mail', state }, 'task:lead-1', at(4)).thread.state, state).toBe(state)
    }
  })
})

describe('Walnut enforces it', () => {
  // Each close below names a TL;DR, so only the rule it is about refuses it.
  const TLDR = 'Answered; nothing left to do.'
  it('the node answers, he says nothing, the node tries to fold it: refused', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'what is the small model?', via: 'chat', at: at(0) }).file
    const t = f.threads[0]
    f = setAnswers(f, new Map([[t.messages[0].id, { text: 'The fast one.', at: at(1) }]])).file
    for (const patch of [{ known: 'all' }, { known: t.messages[0].id }]) {
      expect(() => updateThread(f, t.id, patch, 'task:lead-1', at(2)), JSON.stringify(patch)).toThrow(/has not replied on its card since/)
    }
    // Closed in the same turn as the answer, before Walnut read it: his question has no answer.
    const unread = fileMessage(emptyThreads('lead-1'), { text: 'and the big model?', via: 'chat', at: at(0) }).file
    expect(() => updateThread(unread, unread.threads[0].id, { close: 'acked', latest: TLDR }, 'task:lead-1', at(1))).toThrow(/no answer yet/)
    // After he thanks and the agent marks it as asking nothing (a react), the same close goes through, the node's reply to his thanks included.
    const got = fileMessage(f, { text: 'got it, thanks', via: 'follow-up', threadId: t.id, at: at(3) })
    f = { ...got.file, threads: got.file.threads.map((x) => ({ ...x, messages: x.messages.map((m) => (m.id === got.message.id ? { ...m, asksNothing: { by: 'task:lead-1', at: at(3) } } : m)) })) }
    expect(updateThread(f, t.id, { close: 'acked', latest: TLDR }, 'task:lead-1', at(4)).thread.closed?.how).toBe('acked')
    const thanks = f.threads[0].messages[1]
    const replied = setAnswers(f, new Map([[thanks.id, { text: 'Glad it helped.', at: at(4) }]])).file
    expect(updateThread(replied, t.id, { close: 'acked', latest: TLDR }, 'task:lead-1', at(5)).thread.closed?.how).toBe('acked')
    // But the reply to his thanks is not known until he writes again: the mark stops before it.
    expect(updateThread(replied, t.id, { known: 'all' }, 'task:lead-1', at(5)).thread.known?.through).toBe(t.messages[0].id)
  })

  it('his follow-up question reads only the answer his card had drawn: closing over it is refused, and its own answer stays his', () => {
    let f = fileMessage(emptyThreads('lead-1'), { text: 'what is the small model?', via: 'chat', at: at(0) }).file
    const t = f.threads[0]
    f = setAnswers(f, new Map([[t.messages[0].id, { text: 'The fast one.', at: at(1) }]])).file
    f = fileMessage(f, { text: 'why that one and not the big model?', via: 'follow-up', threadId: t.id, at: at(2) }).file
    expect(() => updateThread(f, t.id, { close: 'acked', latest: TLDR }, 'task:lead-1', at(3))).toThrow(ThreadError)
    const q = f.threads[0].messages[1]
    f = setAnswers(f, new Map([[q.id, { text: 'It is faster for titles.', at: at(3) }]])).file
    // Folding: the answer he asked under may fold, the one that came after his question may not.
    expect(updateThread(f, t.id, { known: 'all' }, 'task:lead-1', at(4)).thread.known?.through).toBe(t.messages[0].id)
    expect(hasThreadNews(f.threads[0])).toBe(true)
  })

  // A reply that asks to close a thread the node opened for a decision must allow the close, even when
  // it is too long to count as a short acknowledgement.
  const CLOSE_ASK = 'the lighthouse model looks good in plain white with no stripes on it, close this thread'
  const opened = () => openThread(emptyThreads('lead-1'), { title: 'Lighthouse model', text: 'Add stripes to the lighthouse model or leave it plain?', options: [{ label: 'Add stripes' }, { label: 'Leave it plain' }], from: 'node', user_kind: 'user_own', user_kind_why: 'His own model and his own call' }, 'task:lead-1', at(0))

  it('he asks in the chat to close it: the node closes it quoting him, before and after its reply is read', () => {
    const o = opened()
    const f = fileMessage(o.file, { text: CLOSE_ASK, via: 'chat', threadId: o.thread.id, at: at(10) }).file
    expect(() => updateThread(f, o.thread.id, { close: 'dropped', latest: TLDR }, 'task:lead-1', at(11))).toThrow(/close on his words \(user_words\)/)
    expect(updateThread(f, o.thread.id, { close: 'dropped', user_words: 'close this thread', latest: TLDR }, 'task:lead-1', at(11)).thread.closed)
      .toMatchObject({ how: 'dropped', by: 'task:lead-1' })
    // The node's reply to it ("ok, closing it") was read before the close: still his ask, still closes.
    const msg = f.threads[0].messages[0]
    const replied = setAnswers(f, new Map([[msg.id, { text: 'Ok, I will not ask again.', at: at(12) }]])).file
    expect(updateThread(replied, o.thread.id, { close: 'acked', user_words: 'Close  This Thread', latest: TLDR }, 'task:lead-1', at(13)).thread.closed?.how).toBe('acked')
    // His words close it; they never mark the node's reply to them known.
    expect(() => updateThread(replied, o.thread.id, { known: 'all', user_words: 'close this thread' }, 'task:lead-1', at(13))).toThrow(ThreadError)
  })

  it('his close filed in another thread counts once merged in; words he never wrote, a word or two, or an answer after them do not', () => {
    // His question waits on its answer; then he writes about it in a message filed as a thread of its own.
    let q = fileMessage(emptyThreads('lead-1'), { text: 'how many stripes does the lighthouse model have?', via: 'chat', at: at(0) }).file
    const asked = q.threads[0]
    q = fileMessage(q, { text: 'stop the quiz about the lighthouse model, drop it', via: 'chat', at: at(10) }).file
    const words = 'stop the quiz about the lighthouse model'
    // His words about one subject never close another thread...
    expect(() => updateThread(q, asked.id, { close: 'dropped', user_words: words, latest: TLDR }, 'task:lead-1', at(11))).toThrow(/no answer yet/)
    // ...until the node puts them under the thread they are about.
    const other = q.threads.find((x) => x.id !== asked.id)!
    const merged = mergeThreads(q, other.id, asked.id, 'task:lead-1', at(11)).file
    expect(updateThread(merged, asked.id, { close: 'dropped', user_words: words, latest: TLDR }, 'task:lead-1', at(12)).thread.closed?.how).toBe('dropped')
    expect(() => updateThread(merged, asked.id, { close: 'dropped', user_words: 'please close it', latest: TLDR }, 'task:lead-1', at(12))).toThrow(/no answer yet/)
    expect(() => updateThread(merged, asked.id, { close: 'dropped', user_words: 'drop', latest: TLDR }, 'task:lead-1', at(12))).toThrow(ThreadError)
    // Words from before the node's post are no answer to it.
    const early = fileMessage(emptyThreads('lead-1'), { text: 'stop the quiz about the lighthouse model', via: 'chat', at: at(0) }).file
    const late = openThread(early, { title: 'Lighthouse model', text: 'The lighthouse model has four red stripes on its tower. Keep them?', options: [{ label: 'Keep the stripes' }, { label: 'Leave it plain' }], from: 'node', user_kind: 'user_own', user_kind_why: 'His own model and his own call' }, 'task:lead-1', at(5))
    // He put them there himself: a node never joins his words to a card that waits on his decision.
    const lateMerged = mergeThreads(late.file, early.threads[0].id, late.thread.id, 'human', at(6)).file
    expect(() => updateThread(lateMerged, late.thread.id, { close: 'acked', user_words: 'stop the quiz about the lighthouse model', latest: TLDR }, 'task:lead-1', at(6))).toThrow(ThreadError)
    // A close request written before the node's answer does not cover that answer, so it cannot justify the close.
    let f = fileMessage(emptyThreads('lead-1'), { text: 'what does the lamp light up?', via: 'chat', at: at(0) }).file
    const t = f.threads[0]
    f = fileMessage(f, { text: CLOSE_ASK, via: 'follow-up', threadId: t.id, at: at(2) }).file
    f = setAnswers(f, new Map([[t.messages[0].id, { text: 'The top window only.', at: at(3) }]])).file
    expect(closeAskOf(f.threads[0], 'close this thread')).toBeNull()
    // A whole short message is a quote: "close it" as he wrote it.
    const asks = opened()
    const short = fileMessage(asks.file, { text: 'close it', via: 'chat', threadId: asks.thread.id, at: at(10) }).file
    expect(updateThread(short, short.threads[0].id, { close: 'acked', user_words: 'close it', latest: TLDR }, 'task:lead-1', at(11)).thread.closed?.how).toBe('acked')
  })

  it('a close weighs the words the node quoted', () => {
    expect(Object.keys(getOp('thread_update')!.input)).toContain('user_words')
  })

  it('a thread the node opened files his reply under it', () => {
    const o = openThread(emptyThreads('lead-1'), { title: 'Mail needs your answer', text: 'The village library asks to confirm the shelf labels.', from: 'mail', user_kind: 'user_own', user_kind_why: 'It is his mail and his own choice', options: [{ label: 'Go ahead' }, { label: 'Hold it' }] }, 'task:lead-1', at(0))
    const r = fileMessage(o.file, { text: 'confirm it', via: 'follow-up', threadId: o.thread.id, at: at(1) })
    expect(r.created).toBe(false)
    expect(r.file.threads).toHaveLength(1)
    expect(r.thread.messages.map((m) => m.text)).toEqual(['confirm it'])
  })
})
