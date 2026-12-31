/**
 * A card closes on the user's reaction to it (src/core/org/thread-settle.ts reactedOnCard): rule 3 of the
 * settled close counts as seen only the user's words filed on this card, or the node's seen mark on words
 * about it; words in the same chat about something else leave the card open, since they do not show that
 * its answer was read. A done card still closes a day on.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { numbered, readUpTo } from '../../helpers/numbered-threads.js'
import { emptyThreads, fileMessage, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { drawDoneGroup } from '../../../src/core/org/thread-done-kind.js'
import { doneDayFile, settleFile, settleVerdict } from '../../../src/core/org/thread-settle.js'

const TASK = 'orchard-lead'
const T0 = Date.parse('2026-12-13T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 120 * 60_000
const SID = 'sess-orchard-1'

/** He asks about pruning in the chat, gets the chat reply a minute later; `then` is what he does next. */
function asked(then: 'other_card' | 'ok_on_card' | 'seen_mark' | 'nothing', thread: Partial<OrgThread> = {}): { file: ThreadsFile; id: string } {
  const one = fileMessage(emptyThreads(TASK), { text: 'When should the apple trees be pruned?', via: 'chat', sid: SID, at: at(0), newThreadId: 'th-prune01' })
  const q = one.thread.messages[0]
  // His ok, which the agent marked as asking nothing (its emoji on it): only the agent says what his words were.
  const okWords = { id: 'm-ok-1', text: 'ok thanks', via: 'follow-up' as const, sid: SID, at: at(10), asksNothing: { by: `task:${TASK}`, at: at(10.5) } }
  const answered: OrgThread = {
    ...one.thread, state: 'answered', reply: 'Prune in late winter, before the buds open.', replyAt: at(1.2), lineReplyAt: at(1.2), reply_by: `task:${TASK}`,
    messages: [{ ...q, ...(then === 'ok_on_card' ? { readAt: at(10) } : {}), answer: { text: 'Late winter, while the trees are dormant.', at: at(1), sid: SID } }, ...(then === 'ok_on_card' ? [okWords] : [])],
    ...(then === 'ok_on_card' ? { entriesRead: { description: at(1.2) } } : {}),
    ...thread,
  }
  let file: ThreadsFile = { ...one.file, threads: [answered] }
  // His next words in that chat on another subject, filed on another card.
  if (then === 'other_card' || then === 'seen_mark') file = fileMessage(file, { text: 'Is the irrigation timer set for tonight?', via: 'chat', sid: SID, at: at(9), newThreadId: 'th-water02' }).file
  // His words about it in the chat, filed there: the node names them.
  if (then === 'seen_mark') file = fileMessage(file, { text: 'ok, got it', via: 'chat', threadId: 'th-water02', sid: SID, at: at(10) }).file
  // The node's seen mark, through the one write a card line's seen="yes" and thread_update's seen make
  // (status-thread-line.ts planThreadWrites: patch known 'all' by the node), at the end of the turn his words started.
  if (then === 'seen_mark') file = updateThread(file, answered.id, { known: 'all' }, 'agent', at(11), undefined, { hisAt: at(10) }).file
  return { file: numbered(file, at(31), then === 'ok_on_card' ? { [answered.id]: at(10) } : then === 'seen_mark' ? { [answered.id]: at(11) } : {}), id: answered.id }
}

const verdict = (f: { file: ThreadsFile; id: string }) => settleVerdict(f.file.threads.find((t) => t.id === f.id)!, f.file, { now: NOW })
const stays = (f: { file: ThreadsFile; id: string }) => { const v = verdict(f); return v.closes ? 'closes' : v.why }

afterEach(() => { drawDoneGroup(false) })

describe('only his words on or about this card read its answer', () => {
  it('his words on another card in the same chat leave this card open', () => {
    const f = asked('other_card')
    expect(stays(f)).toBe('unread')
    expect(settleFile(f.file, { now: NOW }).closed).toEqual([])
  })

  it('his ok filed on this card closes it, read as of his ok', () => {
    const f = asked('ok_on_card')
    expect(verdict(f)).toEqual({ closes: true, seenAt: at(10) })
    const r = settleFile(f.file, { now: NOW })
    expect(r.closed).toEqual([f.id])
    expect(r.file.threads[0].closed).toMatchObject({ by: 'agent', settled: 'chat' })
  })

  it('the node\'s seen mark on his words about it (filed elsewhere) closes it; his words alone do not', () => {
    const marked = asked('seen_mark')
    // The real mark: his answer carries a read time (his last words), the card a known mark by the node.
    const t = marked.file.threads.find((x) => x.id === marked.id)!
    expect(t.messages[0].readAt).toBe(at(10))
    expect(t.known).toMatchObject({ by: 'agent', at: at(11) })
    expect(stays(marked)).toBe('closes')
    expect(stays(asked('other_card'))).toBe('unread')
  })

  // A holding answer or a question to the user, under an answered line, must not be closed by a next question on another subject.
  it.each([
    ['a holding answer', 'On it, I will report back.'],
    ['a question, the reason after it', 'The seed list is drafted. Should I send it to Alice? I recommend yes: the beds are ready.'],
    ['a request with no question mark', 'The seed list is drafted. Please tell me whether I send it.'],
    ['a question at the end', 'The seed list is drafted. Should I send it?'],
  ])('%s: his words about something else leave it open', (_name, words) => {
    const f = asked('other_card', { reply: words })
    const t = f.file.threads.find((x) => x.id === f.id)!
    t.messages[0] = { ...t.messages[0], answer: { text: words, at: at(1), sid: SID } }
    expect(stays(f)).toBe('unread')
  })

  it('an unread summary written after his reaction on the card keeps it open', () => {
    const f = asked('ok_on_card', { reply: 'Prune in late winter; and the pear needs it too.', replyAt: at(30), lineReplyAt: at(30) })
    expect(stays(f)).toBe('unread')
  })

  it('a done card still closes by itself a day after its newest answer, once nothing on it is unread', () => {
    drawDoneGroup(false)
    const f = asked('nothing', { doneAt: at(2) })
    expect(doneDayFile(f.file, { now: T0 + 30 * 3600_000 }).closed).toEqual([])
    expect(doneDayFile(readUpTo(f.file, { [f.id]: at(2) }), { now: T0 + 30 * 3600_000 }).closed).toEqual([f.id])
  })

})
