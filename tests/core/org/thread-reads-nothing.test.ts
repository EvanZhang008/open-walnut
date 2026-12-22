/**
 * A follow-up typed in the chat is no receipt (experiment threads_reply_is_card, phase 2b;
 * threads-model.ts readsNothingNow, thread-view.ts readsWhatCameBefore): with the switch in force, a
 * message of his that is not a plain reaction is filed as reading nothing before it. A Follow up typed
 * on the thread's own card is filed with the mark too (for the node's other threads), but on its card
 * it reads what the card showed (reads-nothing.ts readsNothingOnItsThread, 2026-12-04): q1, a1, then
 * q2 on the card a minute later reads a1 (tests/core/org/thread-follow-up-receipt.test.ts has every
 * order). His "ok thanks" still reads the answer; his answer to a decision answers it as before. The
 * mark travels with the message through a merge, a split, a move and a reload, and is still his word
 * on the thread since his Acknowledge. With the switch off nothing is marked, and data written before
 * the mark reads as before with it on. Invented farm data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  emptyThreads, fileMessage, mergeThreads, moveThreadIn, normalizeThreads, setAnswers,
  splitThreadMessage, type OrgThread, type ThreadsFile,
} from '../../../src/core/org/threads-model.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { cardView, exchangesOf, lineWordsSinceAck, readsAsReaction, readsWhatCameBefore } from '../../../src/core/org/thread-view.js'
import { isKnown } from '../../../src/core/org/thread-known.js'
import { ackAnswerOn } from '../../../src/core/org/thread-answer-ack.js'

const T0 = Date.UTC(2026, 11, 3, 9, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'lead-farm'
const BY = `task:${NODE}` as const
const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
afterEach(() => inForce(false))

const A1 = 'Two gates need new hinges: the north gate and the barn gate.'
const A2 = 'The farm shop has them and delivers on Thursday.'
const A3 = 'Ordered: two hinges and a latch, for Thursday.'

const answer = (f: ThreadsFile, id: string, text: string, min: number) => setAnswers(f, new Map([[id, { text, at: at(min) }]])).file
const only = (f: ThreadsFile, id?: string): OrgThread => (id ? f.threads.find((t) => t.id === id)! : f.threads[0]!)
const entryKeys = (t: OrgThread) => cardView(t, new Set(), { reply: true }).entries!.map((e) => e.key)

/**
 * q1, a1, then a minute after each answer the next question as a Follow up on the card, then its
 * answer. Each answer leaves the card answered, and he put it aside before the last question.
 */
function askReadAskAgain(): { f: ThreadsFile; id: string; ids: string[] } {
  let f = fileMessage(emptyThreads(NODE), { text: 'Which gates need new hinges?', via: 'chat', at: at(0) }).file
  const id = only(f).id
  const ids = [only(f).messages[0]!.id]
  f = answer(f, ids[0]!, A1, 1)
  for (const [text, a, min] of [['Where do we get them?', A2, 3], ['Then order them, and a latch.', A3, 6]] as const) {
    const aside = min === 6 ? { snoozed: { until: at(600), at: at(min - 1.5) } } : {}
    f = { ...f, threads: f.threads.map((t) => (t.id === id ? { ...t, state: 'answered' as const, ...aside } : t)) }
    const r = fileMessage(f, { text, via: 'follow-up', at: at(min - 1), threadId: id })
    f = answer(r.file, r.message.id, a, min)
    ids.push(r.message.id)
  }
  return { f, id, ids }
}

describe('a follow-up reads nothing before it (switch in force)', () => {
  it('q1, a1, then a minute later q2 on the card, a2, then q3 on the card, a3: each Follow up reads the answer it was typed under, a3 is the one entry', () => {
    inForce(true)
    const { f, id, ids } = askReadAskAgain()
    const t = only(f, id)
    // Filed with the mark (the first too: a merge may take it under another thread's answers); each
    // Follow up writes its receipt on its card's answers (readAt), as a plain reaction does.
    expect(t.messages.map((m) => m.readsNothing)).toEqual([true, true, true])
    expect(t.messages.map((m) => m.readAt)).toEqual([at(5), at(5), undefined])
    // Everything else filing does stays: he spoke again, so it is the node's turn, and no longer put aside.
    expect(t.state).toBe('working')
    expect(t.snoozed).toBeUndefined()
    expect(entryKeys(t)).toEqual([ids[2]])
    const acked = ackAnswerOn(t, ids[2]!, at(8))
    expect(acked.ok).toBe(true)
    if (!acked.ok) return
    expect(entryKeys({ ...t, messages: acked.messages })).toEqual([])
  })

  it('q1, a1, then q2 and q3 typed in the chat into the thread: a1 and a2 stay entries, each to acknowledge', () => {
    inForce(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'Which gates need new hinges?', via: 'chat', at: at(0) }).file
    const id = only(f).id
    const ids = [only(f).messages[0]!.id]
    f = answer(f, ids[0]!, A1, 1)
    for (const [text, a, min] of [['Where do we get them?', A2, 3], ['Then order them, and a latch.', A3, 6]] as const) {
      // A chat message Walnut filed under this thread (its card answer, or the node's own pick): no Follow up.
      const r = fileMessage(f, { text, via: 'chat', at: at(min - 1), threadId: id })
      f = answer(r.file, r.message.id, a, min)
      ids.push(r.message.id)
    }
    const t = only(f, id)
    expect(t.messages.map((m) => m.readsNothing)).toEqual([true, true, true])
    expect(t.messages.some((m) => m.readAt)).toBe(false)
    expect(t.known).toBeUndefined()
    expect(t.reactedAt).toBeUndefined()
    expect(entryKeys(t)).toEqual(ids)
  })

  // The timing join is retired (2026-12-19): his chat message right after his last one joins nothing now.
  // One a join filed before (old data, its marks built here) keeps reading nothing once its check takes the join mark off.
  it('typed in the chat right after his last message: joined for its timing no more; an old join and its check keep the mark', () => {
    inForce(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'Which gates need new hinges?', via: 'chat', at: at(0) }).file
    const q1 = only(f).messages[0]!.id
    f = answer(f, q1, A1, 1)
    const r = fileMessage(f, { text: 'Where do we get them?', via: 'chat', at: at(2), joinRecent: 3 * 60_000 })
    expect(r.joined).toBeUndefined()
    expect(r.thread.id).not.toBe(only(f).id)
    const old = { ...only(f), messages: [...only(f).messages, { ...r.message, joined: 'recent' as const, readsNothing: true }] }
    // The node checked it is this subject: the join mark comes off, the reading-nothing mark stays.
    const checked = { ...old, messages: old.messages.map((m) => { const { joined: _j, ...rest } = m; return rest }) }
    expect(readsAsReaction(checked.messages[1]!)).toBe(true)
    expect(readsWhatCameBefore(checked.messages[1]!)).toBe(false)
    expect(exchangesOf(checked)[0]!.known).toBe(false)
  })

  it('q1, a1, then "ok thanks": a1 is read, no entry', () => {
    inForce(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'Which gates need new hinges?', via: 'chat', at: at(0) }).file
    const q1 = only(f).messages[0]!.id
    f = answer(f, q1, A1, 1)
    // In the chat, past the join window: the reaction path, as before.
    const chat = fileMessage(f, { text: 'ok thanks', via: 'chat', at: at(10), joinRecent: 3 * 60_000 })
    expect(chat.joined).toBe('reaction')
    expect(chat.message.readsNothing).toBeUndefined()
    expect(entryKeys(chat.thread)).toEqual([])
    // Typed on the card (a Follow up): read the same.
    const card = fileMessage(f, { text: 'ok thanks', via: 'follow-up', at: at(10), threadId: only(f).id })
    expect(card.message.readsNothing).toBeUndefined()
    expect(card.thread.messages[0]!.readAt).toBe(at(10))
    expect(entryKeys(card.thread)).toEqual([])
  })

  it('a follow-up typed in the chat, filed as its own thread and merged into the open one by the node\'s merge line: the earlier answer stays an entry', () => {
    inForce(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'Which gates need new hinges?', via: 'chat', at: at(0) }).file
    const open = only(f).id
    const q1 = only(f).messages[0]!.id
    f = answer(f, q1, A1, 1)
    const r = fileMessage(f, { text: 'And do the barn doors need them too?', via: 'chat', at: at(30), joinRecent: 3 * 60_000 })
    expect(r.created).toBe(true)
    expect(r.message.readsNothing).toBe(true)
    const merged = mergeThreads(answer(r.file, r.message.id, A2, 31), r.thread.id, open, BY, at(32)).thread
    expect(merged.messages.map((m) => m.readsNothing)).toEqual([true, true])
    expect(merged.messages[0]!.readAt).toBeUndefined()
    expect(entryKeys(merged)).toEqual([q1, r.message.id])
  })

  it('he answers a decision by typing: answered as today', () => {
    inForce(true)
    let f = fileMessage(emptyThreads(NODE), { text: 'How bad is the barn roof?', via: 'chat', at: at(0) }).file
    const q1 = only(f).messages[0]!.id
    f = answer(f, q1, 'Two tiles are loose; rain is due on Friday.', 1)
    const asked: OrgThread = { ...only(f), state: 'needs', ask: 'Repair the roof now or after the harvest?', options: [{ id: 'op-now', label: 'Repair now' }, { id: 'op-later', label: 'After the harvest' }] }
    f = { ...f, threads: [asked] }
    const r = fileMessage(f, { text: 'Repair it now, before the rain.', via: 'follow-up', at: at(5), threadId: asked.id })
    expect(r.message.readsNothing).toBeUndefined()
    expect(r.thread.state).toBe('working')
    expect(r.thread.options).toBeUndefined()
    expect(r.thread.messages[0]!.readAt).toBe(at(5))
  })

  it('the mark travels: a split, a move to another node and a reload keep it', () => {
    inForce(true)
    const { f, id, ids } = askReadAskAgain()
    const split = splitThreadMessage(f, id, ids[2]!, BY, at(9))
    expect(split.thread.messages.find((m) => m.id === ids[2])!.readsNothing).toBe(true)
    const moved = moveThreadIn(emptyThreads('lead-yard'), only(f, id), { task: NODE, title: 'Farm' }, BY, at(9)).thread
    expect(moved.messages.map((m) => m.readsNothing)).toEqual([true, true, true])
    expect(entryKeys(moved)).toEqual([ids[2]])
    const reread = only(normalizeThreads(JSON.parse(JSON.stringify(f)), NODE), id)
    expect(reread.messages.map((m) => m.readsNothing)).toEqual([true, true, true])
    // Only `true` is the mark: anything else read from disk is dropped.
    const odd = JSON.parse(JSON.stringify(f)) as ThreadsFile
    ;(odd.threads[0]!.messages[1] as { readsNothing?: unknown }).readsNothing = 'yes'
    expect(only(normalizeThreads(odd, NODE), id).messages[1]!.readsNothing).toBeUndefined()
  })

  it('a marked message after his Acknowledge still counts as his word (lineWordsSinceAck, quietSinceAck)', () => {
    const t = {
      state: 'pending', ackedAt: at(5), replyAt: at(7), lineReplyAt: at(7), reply: 'Still checking the hinges.',
      messages: [
        { id: 'tm-1', at: at(0), text: 'Which gates?', answer: { text: A1, at: at(1) } },
        { id: 'tm-2', at: at(6), text: 'And the latch?', readsNothing: true },
      ],
    }
    expect(lineWordsSinceAck(t)).toBe(false)
    expect(isKnown(t)).toBe(false)
    // Without his message, the line's words since the Acknowledge are no news, and it is known.
    const quiet = { ...t, messages: t.messages.slice(0, 1) }
    expect(lineWordsSinceAck(quiet)).toBe(true)
    expect(isKnown(quiet)).toBe(true)
  })
})

describe('switch off, and data from before the mark', () => {
  it('switch off: nothing is marked, and a follow-up reads the answer before it as today', () => {
    const { f, id, ids } = askReadAskAgain()
    const t = only(f, id)
    expect(t.messages.some((m) => m.readsNothing)).toBe(false)
    expect(t.messages.map((m) => m.readAt)).toEqual([at(5), at(5), undefined])
    expect(entryKeys(t)).toEqual([ids[2]])
  })

  it('a thread stored before the mark reads as today with the switch on', () => {
    // The same exchanges, as an older build stored them: the follow-ups carry no mark (and no receipts written yet).
    const stored = {
      version: 1, taskId: NODE, threads: [{
        id: 'th-000000000a01', title: 'Gate hinges', state: 'answered', createdAt: at(0), updatedAt: at(6),
        messages: [
          { id: 'tm-000000000a11', at: at(0), text: 'Which gates need new hinges?', via: 'chat', answer: { text: A1, at: at(1) } },
          { id: 'tm-000000000a12', at: at(2), text: 'Where do we get them?', via: 'follow-up', answer: { text: A2, at: at(3) } },
          { id: 'tm-000000000a13', at: at(5), text: 'Then order them, and a latch.', via: 'follow-up', answer: { text: A3, at: at(6) } },
        ],
      }],
    }
    const off = only(normalizeThreads(JSON.parse(JSON.stringify(stored)), NODE))
    const viewOff = cardView(off, new Set(), { reply: true })
    inForce(true)
    const on = only(normalizeThreads(JSON.parse(JSON.stringify(stored)), NODE))
    expect(cardView(on, new Set(), { reply: true })).toEqual(viewOff)
    expect(entryKeys(on)).toEqual(['tm-000000000a13'])
    // A new message typed in the chat and filed here carries the mark and reads nothing; the older ones still read what came before them.
    const r = fileMessage({ version: 1, taskId: NODE, threads: [on] }, { text: 'Is the latch the long one?', via: 'chat', at: at(9), threadId: on.id })
    expect(r.message.readsNothing).toBe(true)
    expect(entryKeys({ ...r.thread, messages: setAnswers({ version: 1, taskId: NODE, threads: [r.thread] }, new Map([[r.message.id, { text: 'Yes, the long one.', at: at(10) }]])).file.threads[0]!.messages }))
      .toEqual(['tm-000000000a13', r.message.id])
  })
})
