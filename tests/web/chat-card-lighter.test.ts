/**
 * What the lighter chat card says of itself (web/src/components/sessions/chat-card-lighter.tsx, chat-card-request.ts;
 * threads_light_card): the Request its words answer, and the one word at its foot.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { lighterSaysOf } from '../../web/src/components/sessions/chat-card-lighter'
import { foldsFromStart } from '../../web/src/components/sessions/chat-card-handled'
import { chatSaidKept, chatSaidOf, rowOfSend, rowOver, saysOnly } from '../../web/src/components/sessions/chat-card-reply-model'
import { askedOf, requestOfCard, requestTitle } from '../../web/src/components/sessions/chat-card-request'

const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const ASK = 'Tuesday or later?'
const reply = (id: string, min: number, extra: object) => ({ id: `rp-${id}`, name: 'A1', at: at(min), filedAt: at(min), placed: true, ...extra })
const his = (id: string, req: number, min: number, asks: string | undefined, replies: object[]) => ({ id, at: at(min), text: `words ${id}`, via: 'chat', req, round: 'A', ...(asks ? { asks } : {}), readsNothing: true, replies })
const thread = (asking = true) => ({
  id: 'th-1', title: 'Garden', createdAt: at(0), updatedAt: at(40), state: 'needs', ...(asking ? { ask: ASK, askId: 'ak-1' } : {}),
  messages: [
    his('m1', 1, 1, 'The seeds', [reply('1', 5, { kind: 'answer', from: 'answer', text: 'The seeds are in the shed.' })]),
    his('m2', 2, 10, 'The beds', [reply('2', 12, { kind: 'ask', from: 'ask', text: 'Watering takes an hour.', ask: ASK, askId: 'ak-1', ...(asking ? {} : { acted: { how: 'choice', at: at(13) } }) })]),
    his('m3', 3, 20, undefined, [reply('3', 22, { kind: 'answer', from: 'answer', text: 'It is dry.' })]),
  ],
}) as unknown as OrgThread

describe('the Request of a chat card', () => {
  it('is the one its stored reply stands under, by that reply\'s id: none for a card nothing says the reply of', () => {
    expect(requestOfCard(thread(), { reply: 'rp-1', asks: false })).toMatchObject({ n: 1, title: 'The seeds' })
    expect(requestOfCard(thread(), { reply: 'rp-9', asks: false })).toBeUndefined()
    expect(requestOfCard(thread(), { asks: false })).toBeUndefined()
  })
  it('of a decision is the one it is asked under, once he answered it too', () => {
    expect(requestOfCard(thread(), { asks: true })?.n).toBe(2)
    expect(requestOfCard(thread(false), { reply: 'rp-2', asks: false })?.n).toBe(2)
  })
  it('of a message with no title yet is the one it stands in on the page, none where the thread has no Request; and no title where it is the thread\'s own name', () => {
    const said = { reply: 'rp-3', asks: false }, t = thread()
    expect(requestOfCard(t, said)).toMatchObject({ n: 2, title: 'The beds' })
    expect(requestOfCard({ ...t, messages: t.messages.map(({ asks: _asks, ...m }: { asks?: string }) => m) } as unknown as OrgThread, said)).toBeUndefined()
    const h = { id: 'm1', n: 1, times: 1, title: 'Which film?' }
    expect(requestTitle(h, 'Which film')).toBe('')
    expect(requestTitle(h, 'Saturday')).toBe('Which film?')
  })
})

describe('what the card says of itself', () => {
  const now = Date.parse(at(60)), none = { greyed: false, said: null, line: null, asks: false, now }
  it('is a dot and no word while its answer is his to read, by the served status or by its key', () => {
    expect(lighterSaysOf({ ...none, asks: true })).toEqual({ needs: true, says: null })
    expect(lighterSaysOf({ ...none, asks: true, said: { status: 'read' } })).toEqual({ needs: true, says: null })
    expect(lighterSaysOf({ ...none, said: { status: 'read' } }), 'no word with no key either').toEqual({ needs: false, says: null })
  })
  it('is until when he put it aside, or its quiet line', () => {
    expect(lighterSaysOf({ ...none, asks: true, said: { status: 'wait', until: at(70) } })).toMatchObject({ needs: false, aside: true, says: expect.stringMatching(/^Snoozed until \d{1,2}:\d{2} [AP]M$/) })
    expect(lighterSaysOf({ ...none, line: 'Updated' })).toEqual({ needs: false, says: 'Updated' })
  })
  it('is nothing once he is through with it: its row has his press', () => {
    expect(lighterSaysOf({ ...none, asks: true, greyed: true, line: 'Updated' })).toEqual({ needs: false, says: null })
  })
})

describe('the words it answers', () => {
  const card = (msgId: string, min: number) => ({ role: 'assistant', text: 'An answer.', hidden: '<walnut-card thread="th-00000000000a"/>', timestamp: at(min), msgId })
  const said = (msgId: string, min: number, text: string) => ({ role: 'user', text, timestamp: at(min), msgId, thread: { id: 'th-1' } })
  const chat = chatSaidOf([said('u1', 1, 'Look at the seeds'), card('a1', 5), said('u2', 10, 'And the beds'), said('u3', 11, 'And the path'), card('a2', 15), said('u4', 20, 'Thanks')])
  it('are the message its stored reply stands under', () => {
    expect(askedOf(thread(), { reply: 'rp-1', asks: false })).toBe('m1')
    expect(askedOf(thread(), { reply: 'rp-9', asks: false })).toBeUndefined()
  })
  it('are those of its own question, where he was asked the very same words twice', () => {
    const t = thread(false), again = his('m4', 4, 25, 'The pots', [reply('4', 26, { kind: 'ask', from: 'ask', text: 'The pots need an hour too.', ask: ASK, askId: 'ak-2', acted: { how: 'choice', at: at(27) } })])
    const twice = { ...t, messages: [...t.messages, again] } as unknown as OrgThread
    expect(askedOf(twice, { reply: 'rp-2', asks: false })).toBe('m2')
    expect(askedOf(twice, { reply: 'rp-4', asks: false })).toBe('m4')
    expect(askedOf(twice, { asks: false }), 'nothing says which one it is').toBeUndefined()
  })
  it('stand right over it in the chat with no other card between, and only then is the card silent on them', () => {
    expect(rowOver(chat, 'a1', ['th-1'], 'Look at the seeds', at(1))).toBe('u1')
    expect(rowOver(chat, 'a2', ['th-1'], 'And the beds', at(10)), 'two of his messages over one card').toBe('u2')
    expect(rowOver(chat, 'a2', ['th-1'], 'Look at the seeds', at(1)), 'another card stands between').toBeUndefined()
    expect(rowOver(chat, 'a2', ['th-1'], 'Thanks', at(20)), 'under it').toBeUndefined()
  })
})

describe('the row of the chat that is what he wrote on a card', () => {
  const U = '0f9c0000-0000-4000-8000-000000000001', KEY = `qm-u-${U}`, LONG = 'Look at the back gate, is it okay to paint it?'
  const row = (msgId: string, min: number, text: string, more: object = {}) => ({ role: 'user', text, timestamp: at(min), msgId, thread: { id: 'th-1' }, ...more })
  const of = (rows: object[], key: string | undefined, text: string) => rowOfSend(chatSaidOf(rows), key, text)?.row
  it('is that very send by an id both keep, whatever its words hold of another\'s', () => {
    const rows = [row(U, 1, 'ok'), row('u2', 2, LONG), row('u3', 3, 'ok')]
    expect(of(rows, KEY, 'ok')).toBe(U)
    expect(of(rows, 'qm-other', 'ok'), 'its send is in another session').toBeUndefined()
    expect(of(rows, undefined, 'ok'), 'kept with no id').toBeUndefined()
    expect(of([row('queue-1', 1, 'ok', { sourceUuid: U })], KEY, 'ok'), 'taken while the agent worked').toBe('queue-1')
  })
  it('is none that holds more of his than that: a line made of several sends, by Claude Code or by Walnut', () => {
    expect(of([row('u1', 1, `ok\n${LONG}`, { mergedUuids: [U] })], KEY, 'ok')).toBeUndefined()
    expect(of([row(U, 1, `ok\n${LONG}`, { mergedUuids: ['another'] })], KEY, 'ok')).toBeUndefined()
    expect(of([row('u1', 1, `ok\n${LONG}`, { walnutMessageId: KEY })], KEY, 'ok')).toBeUndefined()
    expect(of([row('u1', 1, 'ok', { walnutMessageId: KEY })], KEY, 'ok'), 'the one send of its line').toBe('u1')
  })
  it('on its way is the row the chat has under that send\'s id, and says when that row has keys of its own', () => {
    const going = (status: string) => ({ kind: 'user', msg: { role: 'user', text: 'One more', timestamp: at(21), queueId: 'temp-1', threadId: 'th-1', status } })
    const said = (status: string) => rowOfSend(chatSaidKept(null, chatSaidOf([]), [going(status)]), 'temp-1', 'One more')
    expect(said('pending')).toMatchObject({ row: 'temp-1' })
    expect(said('pending')?.keys).toBeUndefined()
    expect(said('received')?.keys).toBe('received')
    expect(said('failed')?.keys).toBe('failed')
    expect(said('delivered')?.keys).toBeUndefined()
  })
  it('folds with the card only where it says those words alone', () => {
    const chat = chatSaidOf([row('u1', 1, 'Look  at it'), row('u2', 2, 'Look at it\nAnd the path')])
    expect(saysOnly(chat, 'u1', 'Look at it')).toBe(true)
    expect(saysOnly(chat, 'u2', 'Look at it')).toBe(false)
  })
})

describe('a card he is through with', () => {
  it('is folded as the page first draws it, but for one he pressed within the minute, which stands where he left it', () => {
    const now = 1_000_000
    expect(foldsFromStart(undefined, now)).toBe(true)
    expect(foldsFromStart(now - 59_000, now)).toBe(false)
    expect(foldsFromStart(now - 60_000, now)).toBe(true)
  })
})
