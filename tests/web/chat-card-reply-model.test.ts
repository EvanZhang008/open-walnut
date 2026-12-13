/**
 * A chat thread card's Reply (experiment threads_chat_cards; web/src/components/sessions/chat-card-reply-model.ts):
 * where his words are filed (the thread the card is of now, the box this part is, never a time, so it
 * reads nothing), and what the card shows after: his words and whether they still wait, read from the
 * thread as stored, so the same after a reload; a failed send shows nothing sent. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { chatReplies, replyTargetOf, sentRepliesOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { partStandingOf } from '../../web/src/components/sessions/chat-thread-card-model'
import { threadNow } from '../../web/src/components/sessions/hidden-card-lines-model'
import type { OrgThread } from '../../web/src/api/org-threads'

const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const SID = 'sess-garden-2'
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const EMPTY: ReadonlySet<string> = new Set()
const ROW_AT = at(20)
const ANSWER = 'The drip line on bed 3 is mended; the joint holds at full pressure now.'

type Msg = { id: string; at: string; text: string; re?: string | undefined; inBox?: true; key?: string; answer?: { at: string; text: string } }
function thread(id: string, messages: Msg[], extra: Record<string, unknown> = {}): OrgThread {
  return {
    id, title: 'Drip line', titled: true, state: 'answered', createdAt: at(120), updatedAt: at(1),
    messages: messages.map((m) => ({ via: 'chat', sid: SID, ...m, ...(m.answer ? { answer: { ...m.answer, part: true, sid: SID } } : {}) })),
    ...extra,
  } as unknown as OrgThread
}
const ASKED: Msg = { id: 'tm-00000000dd11', at: at(21), text: 'Is the drip line fixed?', answer: { at: ROW_AT, text: ANSWER } }

describe('where a chat card\'s Reply is filed', () => {
  it('the box this part is, by its ack id, and no time: the server reads nothing with it', () => {
    const t = thread('th-00000000dd01', [ASKED])
    const box = partStandingOf(t, EMPTY, NOW, { at: ROW_AT, streaming: false }, { words: ANSWER, closed: true }).answer?.box ?? null
    expect(box).toBe('tm-00000000dd11')
    expect(replyTargetOf(t, EMPTY, NOW, box)).toEqual({ threadId: 'th-00000000dd01', re: 'tm-00000000dd11' })
  })

  it('a part in no box (updated, missing): the card\'s newest open box', () => {
    const t = thread('th-00000000dd01', [ASKED], { reply: 'The pump is primed again.', replyAt: at(5), by: 'agent' })
    expect(replyTargetOf(t, EMPTY, NOW, null)).toEqual({ threadId: 'th-00000000dd01', re: 'description' })
  })

  it('a closed card takes no box: filed on the thread, naming none', () => {
    const t = thread('th-00000000dd01', [ASKED], { closed: { how: 'acked', at: at(2), by: 'agent' } })
    expect(replyTargetOf(t, EMPTY, NOW, 'tm-00000000dd11')).toEqual({ threadId: 'th-00000000dd01', re: null })
  })

  it('a merged thread\'s card files on the thread it was merged into', () => {
    const into = thread('th-00000000dd02', [ASKED])
    const merged = { ...thread('th-00000000dd03', []), mergedInto: { id: 'th-00000000dd02' } } as unknown as OrgThread
    const now = threadNow('th-00000000dd03', [merged, into] as never).thread
    expect(now.id).toBe('th-00000000dd02')
    const t = [merged, into].find((x) => x.id === now.id)!
    expect(replyTargetOf(t, EMPTY, NOW, 'tm-00000000dd11').threadId).toBe('th-00000000dd02')
  })
})

describe('what the card shows after his Reply', () => {
  const T_ID = 'th-00000000dd01'
  const ROW = { at: ROW_AT }
  const CARD = 'card-dd'
  const NONE: ReadonlyMap<string, string> = new Map()
  const MINE: Msg = { id: 'tm-00000000dd12', at: at(10), text: 'Can it wait until the weekend?', re: 'tm-00000000dd11', key: 'send-1' }
  const shown = (t: OrgThread, row: { at: string; turnAt?: string; box?: string | null } = ROW, sends = NONE, card = CARD) => sentRepliesOf(t, row, card, sends).map((r) => [r.m.id, r.waits])

  it('after the send, as stored (a reload, a second window): his words, waiting for an answer', () => {
    expect(shown(thread(T_ID, [ASKED, MINE]))).toEqual([['tm-00000000dd12', true]])
  })

  it('the answer arrives: the line goes, his words stay, whatever the answer did to the card\'s boxes', () => {
    const answered = { ...MINE, answer: { at: at(8), text: 'Yes, the weekend is fine.' } }
    expect(shown(thread(T_ID, [ASKED, answered]))).toEqual([['tm-00000000dd12', false]])
    // The answer also became the card's summary, and the box his Reply named is gone (`re` dropped, `inBox` kept).
    const { re: _re, ...bare } = answered
    const moved = thread(T_ID, [ASKED, { ...bare, inBox: true } as Msg], { reply: 'Yes, the weekend is fine.', replyAt: at(8), by: 'agent' })
    expect(shown(moved)).toEqual([['tm-00000000dd12', false]])
  })

  it('his words from before this card\'s words, or after the node\'s next words: another card\'s', () => {
    const before = { ...MINE, at: at(30) }
    expect(shown(thread(T_ID, [ASKED, before]))).toEqual([])
    // The node wrote again 15 minutes ago (a later card of the thread in the chat): his Reply 10 minutes ago is under that one.
    const later = thread(T_ID, [ASKED, { id: 'tm-00000000dd15', at: at(16), text: 'And the pump?', answer: { at: at(15), text: 'The pump is primed.' } }, MINE])
    expect(shown(later)).toEqual([])
    expect(shown(later, { at: at(15) })).toEqual([['tm-00000000dd12', true]])
    // A summary the node wrote in between ends the span the same way.
    expect(shown(thread(T_ID, [ASKED, MINE], { reply: 'The pump is primed.', replyAt: at(15), by: 'agent' }))).toEqual([])
  })

  it('a part its turn filed after the row: the span starts at that filing, and the card\'s own answer never ends it', () => {
    const FILED = at(18)
    const t = thread(T_ID, [{ ...ASKED, answer: { at: FILED, text: ANSWER } }, MINE])
    expect(shown(t, { at: ROW_AT, turnAt: FILED })).toEqual([['tm-00000000dd12', true]])
    // Sent between the row and that filing: before the card's words, so not under it.
    expect(shown(thread(T_ID, [{ ...ASKED, answer: { at: FILED, text: ANSWER } }, { ...MINE, at: at(19) }]), { at: ROW_AT, turnAt: FILED })).toEqual([])
  })

  it('a summary filed a moment after its row (no turn time on the row): the card\'s own box never ends its span', () => {
    const FILED = new Date(Date.parse(ROW_AT) + 1_300).toISOString()
    const t = thread(T_ID, [{ ...MINE, re: 'description' }], { reply: ANSWER, replyAt: FILED, by: 'agent' })
    expect(shown(t, { at: ROW_AT, box: 'description' })).toEqual([['tm-00000000dd12', true]])
    // The same card once a newer summary took the place of its words (in no box any more): the span it had is closed.
    const newer = thread(T_ID, [{ ...MINE, re: 'description' }], { reply: 'The pump is primed.', replyAt: at(12), by: 'agent' })
    expect(shown(newer, { at: ROW_AT, box: null })).toEqual([])
  })

  it('words he typed in the chat itself (no box): the chat draws them as his own row, never under a card', () => {
    const plain = { ...MINE, re: undefined }
    expect(shown(thread(T_ID, [ASKED, plain]))).toEqual([])
  })

  it('one filed with no box (a closed card, threads_box_input off): found by the send id this page holds, under the card it was sent from', () => {
    const plain = { ...MINE, re: undefined }
    const t = thread(T_ID, [ASKED, plain])
    chatReplies.add(CARD, 'send-1')
    expect(shown(t, ROW, chatReplies.all())).toEqual([['tm-00000000dd12', true]])
    expect(shown(t, ROW, chatReplies.all(), 'card-other')).toEqual([])
  })

  it('a send this page made from an older card of the thread stays under that card, never under two', () => {
    // Sent from the card of 20 minutes ago though the node wrote again 15 minutes ago.
    const t = thread(T_ID, [ASKED, { id: 'tm-00000000dd15', at: at(16), text: 'And the pump?', answer: { at: at(15), text: 'The pump is primed.' } }, MINE])
    const sends = new Map([['send-1', 'card-old']])
    expect(shown(t, ROW, sends, 'card-old')).toEqual([['tm-00000000dd12', true]])
    expect(shown(t, { at: at(15) }, sends, 'card-new')).toEqual([])
    // After a reload the page holds no send: under the card that was the node's newest word then.
    expect(shown(t, { at: at(15) }, NONE, 'card-new')).toEqual([['tm-00000000dd12', true]])
  })

  it('a row with no time shows only what this page sent from it; a failed send files nothing', () => {
    expect(shown(thread(T_ID, [ASKED, MINE]), { at: '' })).toEqual([])
    expect(shown(thread(T_ID, [ASKED]), ROW, chatReplies.all())).toEqual([])
  })
})
