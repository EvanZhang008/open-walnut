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

type Msg = { id: string; at: string; text: string; re?: string; key?: string; answer?: { at: string; text: string } }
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
  const target = { threadId: 'th-00000000dd01', re: 'tm-00000000dd11' }
  const MINE: Msg = { id: 'tm-00000000dd12', at: at(10), text: 'Can it wait until the weekend?', re: 'tm-00000000dd11', key: 'send-1' }

  it('after the send, as stored (a reload, a second window): his words, waiting for an answer', () => {
    const t = thread(target.threadId, [ASKED, MINE])
    expect(sentRepliesOf(t, target, ROW_AT, EMPTY).map((r) => [r.m.id, r.waits])).toEqual([['tm-00000000dd12', true]])
  })

  it('the answer arrives: the line goes, his words stay', () => {
    const t = thread(target.threadId, [ASKED, { ...MINE, answer: { at: at(8), text: 'Yes, the weekend is fine.' } }])
    expect(sentRepliesOf(t, target, ROW_AT, EMPTY).map((r) => [r.m.id, r.waits])).toEqual([['tm-00000000dd12', false]])
  })

  it('a message naming the box from before the reply row, or another box: not this card\'s', () => {
    const before = { ...MINE, at: at(30) }
    const other = { ...MINE, id: 'tm-00000000dd13', re: 'description' }
    expect(sentRepliesOf(thread(target.threadId, [ASKED, before, other]), target, ROW_AT, EMPTY)).toEqual([])
  })

  it('one filed with no box (a closed card): found by the send id this page holds', () => {
    const plain = { ...MINE, re: undefined }
    const t = thread(target.threadId, [ASKED, plain])
    expect(sentRepliesOf(t, { ...target, re: null }, ROW_AT, EMPTY)).toEqual([])
    chatReplies.add('card-dd', 'send-1')
    expect(sentRepliesOf(t, { ...target, re: null }, ROW_AT, chatReplies.get('card-dd')).map((r) => r.m.id)).toEqual(['tm-00000000dd12'])
  })

  it('filed with no box (threads_box_input off sends the card\'s one field\'s way): found by the send id alone', () => {
    // The row sends `re` only with the switch on (chat-card-reply.tsx ReplyRow); off, the message carries none.
    const plain = { ...MINE, id: 'tm-00000000dd14', key: 'send-2', re: undefined }
    const t = thread(target.threadId, [ASKED, plain])
    expect(sentRepliesOf(t, target, ROW_AT, EMPTY)).toEqual([])
    expect(sentRepliesOf(t, target, ROW_AT, new Set(['send-2'])).map((r) => [r.m.id, r.waits])).toEqual([['tm-00000000dd14', true]])
  })

  it('a failed send files nothing: nothing shows, the field keeps his words (FollowUp)', () => {
    const t = thread(target.threadId, [ASKED])
    expect(sentRepliesOf(t, target, ROW_AT, chatReplies.get('card-none'))).toEqual([])
  })
})
