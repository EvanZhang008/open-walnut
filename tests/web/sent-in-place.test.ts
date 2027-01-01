/**
 * What he sent from a message's Reply is said once, and moves nothing: by the place he wrote it in, or by the box of the
 * message it was filed as, never both and never neither (web/src/components/org/sent-in-place.ts).
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, OrgThreadMessage } from '../../web/src/api/org-threads'
import { withFootSent } from '../../web/src/components/org/foot-sent'
import { answerNow, asSaid, boxesBesideSent, filedAs, pairSends, sendOf, sentNow, settle } from '../../web/src/components/org/sent-in-place'
import type { CardBox, CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'

type Box = CardBox<OrgThreadMessage>
const message = (id: string, text: string) => ({ id, text, at: '2026-12-01T10:00:00.000Z' }) as OrgThreadMessage
const box = (id: string, text: string, more: Partial<Box> = {}): Box => ({ key: id, ackId: id, kind: 'waiting', messages: [message(id, text)], at: '', ack: null, ...more })
const card = (...open: Box[]): CardBoxes<OrgThreadMessage> => ({ decision: null, open, earlier: [] }) as unknown as CardBoxes<OrgThreadMessage>
const thread = { id: 'th-00000000000a', messages: [message('a', 'Water it.')] } as unknown as OrgThread
const old = box('a', 'Water it.')

describe('the words he sent from a Reply', () => {
  it('an emoji put on the message they are filed as stands on them where he wrote them', () => {
    const reactions = [{ emoji: '\u{1F44D}', at: '2026-12-01T10:01:00.000Z' }]
    expect(asSaid(sentNow(thread, 'Watered.', { from: 'reply', height: 80 }), { ...message('b', 'Watered.'), reactions }).reactions).toEqual(reactions)
  })
  const s = sentNow(thread, ' Water it. ', { from: 'reply', height: 80 })
  const cases: [string, Box[], string[], boolean][] = [
    ['not filed yet: the same words from before are another message', [old], ['a'], false],
    ['filed, nothing on them yet: their place says them', [old, box('b', 'Water it.')], ['a'], false],
    ['"on it" came: its box says them', [old, box('b', 'Water it.', { kind: 'holding', text: 'On it.' })], ['a', 'b'], true],
    ['the answer is being written', [old, box('b', 'Water it.', { live: true })], ['a', 'b'], true],
    ['answered', [old, box('b', 'Water it.', { kind: 'answer', text: 'Watered.' })], ['a', 'b'], true],
    ['told they wait no longer, the answer elsewhere on the thread', [old, box('b', 'Water it.', { waits: false })], ['a', 'b'], true],
    ['handed to a task', [old, box('b', 'Water it.', { handedTo: ['fig-1'] })], ['a', 'b'], true],
    ['one box with another message of his', [old, box('b', 'Water it.', { messages: [message('b', 'Water it.'), message('c', 'And the fern.')] })], ['a', 'b'], true],
  ]
  for (const [name, open, drawn, said] of cases) {
    it(name, () => {
      const beside = boxesBesideSent(card(...open), [s])
      expect(beside.boxes.open.map((b) => b.key)).toEqual(drawn)
      expect(beside.said.has(s)).toBe(said)
    })
  }
  // 2026-12-24: questions in a row wait in one box, and the second drew them both under the field that said them.
  describe('questions in a row, waiting in one box', () => {
    const fern = sentNow(thread, 'And the fern.', { from: 'reply', height: 80 })
    const row = (more: Partial<Box> = {}) => box('b', 'Water it.', { messages: [message('b', 'Water it.'), message('c', 'And the fern.')], ...more })
    it('each said by its place: the box is left out', () => {
      const beside = boxesBesideSent(card(old, row()), [s, fern])
      expect(beside.boxes.open.map((b) => b.key)).toEqual(['a'])
      expect([...beside.said]).toEqual([])
    })
    it('an answer on them: the box says them both, and neither place does', () => {
      const beside = boxesBesideSent(card(old, row({ kind: 'answer', text: 'Watered, the fern too.' })), [s, fern])
      expect(beside.boxes.open.map((b) => b.key)).toEqual(['a', 'b'])
      expect([...beside.said]).toEqual([s, fern])
    })
    it('one he asked before and the one he sent: the box keeps what it had, by the same name', () => {
      const beside = boxesBesideSent(card(old, row()), [fern])
      expect(beside.boxes.open.map((b) => [b.key, b.messages.map((m) => m.id)])).toEqual([['a', ['a']], ['b', ['b']]])
      expect(beside.said.has(fern)).toBe(false)
    })
  })
  it('pictures are drawn by their box as soon as it is there', () => {
    const p = sentNow(thread, '', { from: 'reply', height: 80, pictures: true })
    expect(boxesBesideSent(card(old, box('p', '')), [p]).said.has(p)).toBe(true)
  })
  it('words the server keeps clipped are still his', () => {
    const long = 'Peg it at the corners. '.repeat(500), l = sentNow(thread, long, { from: 'reply', height: 80 })
    expect(boxesBesideSent(card(box('l', long.slice(0, 8000))), [l]).boxes.open).toEqual([])
  })
  it('the same boxes with nothing standing or nothing left out: nothing is drawn again', () => {
    const c = card(old)
    expect(boxesBesideSent(c, []).boxes).toBe(c)
    expect(boxesBesideSent(c, [s]).boxes).toBe(c)
  })
})

// 2026-12-26: five readers each found his message again by its words, so the same words sent twice were one send to some of them.
describe('one record per send: each is one stored message, and no message is two', () => {
  let no = 0
  const on = () => ({ id: `th-00000000010${no++}`, messages: [message('a', 'Water it.')] }) as unknown as OrgThread
  const to = (id: string, text: string, re?: string) => ({ ...message(id, text), ...(re ? { re } : {}) }) as OrgThreadMessage
  it('the same words sent as replies to two messages: each is the one filed under its own, whichever the server files first', () => {
    const t = on(), one = sentNow(t, 'Do it', { from: 'reply', re: 'a' }), two = sentNow(t, 'Do it', { from: 'reply', re: 'b' })
    pairSends(t.id, [to('m2', 'Do it', 'b'), to('m1', 'Do it', 'a')])
    expect([one.filed, two.filed]).toEqual(['m1', 'm2'])
  })
  it('sent twice in a row to one message: the first filed is the first he sent, and the second waits for its own', () => {
    const t = on(), one = sentNow(t, 'go', { from: 'foot', re: 'a' }), two = sentNow(t, 'go', { from: 'foot', re: 'a' })
    expect(one.key, 'two of one millisecond are two').not.toBe(two.key)
    pairSends(t.id, [to('m1', 'go', 'a')])
    expect([one.filed, two.filed]).toEqual(['m1', undefined])
    expect([filedAs(one, to('m1', 'go')), filedAs(two, to('m1', 'go'))]).toEqual([true, false])
    pairSends(t.id, [to('m1', 'go', 'a'), to('m2', 'go', 'a')])
    expect(two.filed).toBe('m2')
  })
  it('the list\'s own guess of his words is that send\'s, and so is the stored one after it', () => {
    const t = on(), s = sentNow(t, 'go', { from: 'foot' })
    expect([sendOf(t.id, to('local-x', 'go')), s.filed]).toEqual([s, undefined])
    expect([sendOf(t.id, to('m1', 'go')), s.filed]).toEqual([s, 'm1'])
  })
  it('one that did not go is no message; one another task sent for him is not his', () => {
    const t = on(), s = sentNow(t, 'go', { from: 'foot' })
    expect(sendOf(t.id, { ...to('m0', 'go'), delivery: { state: 'pending', by: 'agent' } } as never)).toBeUndefined()
    settle(s, 'failed')
    expect(sendOf(t.id, to('m1', 'go'))).toBeUndefined()
  })
})

// 2026-12-28: his reply in a Request left the messages beside it on "Needs you" till the server had answered.
describe('what his words from a Reply read', () => {
  const at = '2026-12-01T10:00:00.000Z', said = (n: number) => ({ id: `rp-00000000000${n}`, name: `A${n}`, kind: 'answer', from: 'answer', at, filedAt: at, text: `Bed ${n} is dug.` })
  const beds = (...more: OrgThreadMessage[]) => ({ id: 'th-00000000000b', title: 'Beds', state: 'answered', createdAt: at, updatedAt: at, messages: [{ ...message('tm-000000000001', 'Are they dug?'), via: 'chat', req: 1, round: 'A', replies: [said(1), said(2)] }, { ...message('tm-000000000002', 'And the path?'), via: 'chat', req: 2, round: 'B', asks: 'The path', replies: [{ ...said(3), name: 'B1' }] }, ...more] }) as unknown as OrgThread
  const acts = (t: OrgThread) => t.messages.flatMap((m) => ((m as unknown as { replies?: Array<{ acted?: { how: string } }> }).replies ?? []).map((r) => r.acted?.how))
  it('all of that Request is read from his press on, no message of his is added, and nothing is drawn over what the server holds', () => {
    const t = beds(), s = sentNow(t, 'Plant them on Monday', { from: 'reply', re: 'tm-000000000001', replies: ['A1'] })
    const now = withFootSent(t, [s])
    expect(acts(now)).toEqual(['reply', 'reply', undefined])
    expect(now.messages).toHaveLength(2)
    expect(acts(withFootSent(t, [sentNow(t, 'ok, thanks', { from: 'reply', re: 'tm-000000000001', replies: ['A1'] })])), 'a thanks reads its Request as any words do').toEqual(['reply', 'reply', undefined])
    const filed = beds({ ...message('tm-000000000003', 'Plant them on Monday'), re: 'tm-000000000001', via: 'follow-up' } as OrgThreadMessage)
    expect(withFootSent(filed, [s])).toBe(filed)
    // Taken to another card later, it is read here by the server's word alone.
    expect(withFootSent(t, [s])).toBe(t)
  })
})

describe('his answer to a question, whatever form it is kept in', () => {
  const answered = (id: string, askId: string, text: string) => ({ ...message(id, text), via: 'follow-up', onQuestion: { askId, named: true } }) as OrgThreadMessage
  it('is told by the question it answers: one to a task\'s own question is kept as "Answer to ..."', () => {
    const t = { id: 'th-00000000000b', messages: [] }, s = answerNow(t, 'The oak, by the wall', 'tree', false, 'ask-1')
    expect(filedAs(s, answered('m1', 'ask-2', 'The oak, by the wall')), 'the same words to another question').toBe(false)
    expect(filedAs(s, answered('m2', 'ask-1', 'Answer to "Which tree goes by the gate?": The oak, by the wall'))).toBe(true)
    expect(filedAs(s, answered('m3', 'ask-1', 'And a stake for it.')), 'what he writes on with').toBe(false)
    expect(s.filed).toBe('m2')
  })
  // The server refuses it, he edits it in the field and sends it again: the message is what he sent last, whichever way it is told.
  it.each(['ask-1', undefined])('one that did not go is over as he answers again (question id: %s)', (askId) => {
    const t = { id: `th-00000000001${askId ? 0 : 1}`, messages: [] }, refused = answerNow(t, 'The oak', 'tree', false, askId), again = answerNow(t, 'The oak, by the wall', 'tree', false, askId)
    const m = askId ? answered('m1', askId, 'Answer to "Which tree?": The oak, by the wall') : message('m1', 'The oak, by the wall')
    expect(sendOf(t.id, m)).toBe(again)
    expect([refused.filed, again.filed]).toEqual([undefined, 'm1'])
  })
  it('one drawn anew is the same send, and one the server took, its message still to come, stands beside the next', () => {
    const t = { id: 'th-000000000012', messages: [] }, first = answerNow(t, 'The oak', 'tree', false, 'ask-1')
    expect(answerNow(t, 'The oak', 'tree', false, 'ask-1')).toBe(first)
    settle(first, 'taken')
    const next = answerNow(t, 'The ash', 'tree again', false, 'ask-1')
    expect([sendOf(t.id, answered('m1', 'ask-1', 'The oak')), sendOf(t.id, answered('m2', 'ask-1', 'The ash'))]).toEqual([first, next])
  })
  it('a message of an agent that names the question is none of his', () => {
    const t = { id: 'th-000000000013', messages: [] }, s = answerNow(t, 'The oak', 'tree', false, 'ask-1'), by = (who: string, id: string) => ({ ...answered(id, 'ask-1', 'The oak'), delivery: { state: 'pending', by: who } }) as unknown as OrgThreadMessage
    expect([sendOf(t.id, by('task:garden', 'm1')), sendOf(t.id, by('human', 'm2'))]).toEqual([undefined, s])
  })
  it('one that names no question is told by its words', () => {
    expect(filedAs(answerNow({ id: 'th-00000000000c', messages: [] }, 'The ash', 'tree', false, 'ask-1'), message('m4', 'The ash'))).toBe(true)
  })
})
