/**
 * A card closes on his reaction to it (src/core/org/thread-settle.ts reactedOnCard; 2026-12-13, the lead's decision on
 * his words): rule 3 of the settled close counts as seen only his words filed on this card, or the node's
 * seen mark on words of his about it; his words in the same chat about something else leave the card
 * open. A done card still closes a day on.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { numbered, readUpTo } from '../../helpers/numbered-threads.js'
import { emptyThreads, fileMessage, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { drawDoneGroup } from '../../../src/core/org/thread-done-kind.js'
import { closeSettles, doneDayFile, settleFile, settleVerdict } from '../../../src/core/org/thread-settle.js'

const TASK = 'orchard-lead'
const T0 = Date.parse('2026-12-13T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 120 * 60_000
const SID = 'sess-orchard-1'

/** He asks about pruning in the chat, gets the chat reply a minute later; `then` is what he does next. */
function asked(then: 'other_card' | 'ok_on_card' | 'seen_mark' | 'nothing', thread: Partial<OrgThread> = {}): { file: ThreadsFile; id: string } {
  const one = fileMessage(emptyThreads(TASK), { text: 'When should the apple trees be pruned?', via: 'chat', sid: SID, at: at(0), newThreadId: 'th-prune01' })
  const q = one.thread.messages[0]
  const okWords = { id: 'm-ok-1', text: 'ok thanks', via: 'chat' as const, sid: SID, at: at(10) }
  const answered: OrgThread = {
    ...one.thread, state: 'answered', reply: 'Prune in late winter, before the buds open.', replyAt: at(1.2), lineReplyAt: at(1.2), reply_by: `task:${TASK}`,
    messages: [{ ...q, answer: { text: 'Late winter, while the trees are dormant.', at: at(1), sid: SID } }, ...(then === 'ok_on_card' ? [okWords] : [])],
    ...thread,
  }
  let file: ThreadsFile = { ...one.file, threads: [answered] }
  // His next words in that chat on another subject, filed on another card.
  if (then === 'other_card' || then === 'seen_mark') file = fileMessage(file, { text: 'Is the irrigation timer set for tonight?', via: 'chat', sid: SID, at: at(10), newThreadId: 'th-water02' }).file
  // The node's seen mark, through the one write a card line's seen="yes" and thread_update's seen make
  // (status-thread-line.ts planThreadWrites: patch known 'all' by the node), at the end of the turn his words started.
  if (then === 'seen_mark') file = updateThread(file, answered.id, { known: 'all' }, 'agent', at(11)).file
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

  // 2026-12-23: a holding answer and a question to him, each under an answered line, were closed by his next question on another subject.
  it.each([
    ['a holding answer', 'On it, I will report back.'],
    ['a question, the reason after it', 'The note to Ana is drafted. Should I send it to her? I recommend yes: she asked twice.'],
    ['a request with no question mark', 'The note to Ana is drafted. Please tell me whether I send it.'],
    ['a question at the end', 'The note to Ana is drafted. Should I send it?'],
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

  it('a node\'s own close is let through only when the card settles by the same rule', () => {
    const other = asked('other_card')
    const t = other.file.threads.find((x) => x.id === other.id)!
    expect(closeSettles(other.file, t, new Date(NOW).toISOString())).toBe(false)
    const ok = asked('ok_on_card')
    expect(closeSettles(ok.file, ok.file.threads[0], new Date(NOW).toISOString())).toBe(true)
  })
})
