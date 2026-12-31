/**
 * What the lighter chat card says of itself (web/src/components/sessions/chat-card-lighter.tsx, chat-card-request.ts;
 * threads_light_card): the Request its words answer, and the one word at its foot.
 */
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { lighterGreyOf, lighterSaysOf } from '../../web/src/components/sessions/chat-card-lighter'
import { drawnRow, onCard, saidStart } from '../../web/src/components/sessions/chat-card-to-said'
import { requestOfCard, requestTitle } from '../../web/src/components/sessions/chat-card-request'

const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const ASK = 'Tuesday or later?'
const textOf = (node: unknown) => renderToStaticMarkup(node as never).replace(/<[^>]+>/g, '')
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
    expect(requestOfCard(thread(), { ask: ASK, asks: true })?.n).toBe(2)
    expect(requestOfCard(thread(false), { ask: ASK, asks: false })?.n).toBe(2)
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

describe('what the row at its foot says', () => {
  const now = Date.parse(at(60)), none = { greyed: false, said: null, line: null, asks: false, now }
  it('needs him while its answer is his to read, by the served status or by its key', () => {
    expect(lighterSaysOf({ ...none, asks: true })).toEqual({ needs: true, says: 'Needs you', did: false })
    expect(lighterSaysOf({ ...none, asks: true, said: { status: 'read' } })).toMatchObject({ needs: true })
    expect(lighterSaysOf({ ...none, asks: true, said: { status: 'wait', until: at(70) } }), 'put aside').toMatchObject({ needs: false, aside: true, says: expect.stringMatching(/^Snoozed until \d{1,2}:\d{2} [AP]M$/) })
  })
  it('a pick is said as every other card says it', () => {
    expect(textOf(lighterGreyOf('Chose Tuesday', 'Chose Tuesday'))).toBe('Replied (Chose Tuesday)')
    expect(lighterGreyOf('Replied', 'Replied')).toBe('Replied')
    expect(lighterGreyOf(undefined, 'Acknowledged')).toBe('Acknowledged')
  })
  it('what he did stands in the room of what it said, a long pick in its own', () => {
    expect(lighterSaysOf({ ...none, asks: true, greyed: 'Acknowledged' })).toEqual({ needs: false, says: 'Acknowledged', did: true })
    expect(lighterSaysOf({ ...none, greyed: 'Chose the later one of the two' })).toMatchObject({ did: false })
  })
  it('its quiet line where there is nothing to act on', () => {
    expect(lighterSaysOf({ ...none, line: 'Updated' })).toEqual({ needs: false, says: 'Updated', did: false })
  })
})

describe('the row his Reply stands in', () => {
  const row = (data: object) => ({ dataset: data }) as unknown as HTMLElement
  const drawn = [row({ messageId: 'tm-1' }), row({ messageId: 'tm-2' })], sent = [row({ queueId: 'qm-1' }), row({ queueId: 'qm-2' })]
  const history = { querySelectorAll: () => sent } as unknown as Element
  const key = { closest: () => ({ querySelectorAll: () => drawn }) } as unknown as Element
  it('is found by its send and its id, never by its words: he may say the same twice', () => {
    expect((drawnRow(history, 'qm-1') as HTMLElement).dataset.queueId).toBe('qm-1')
    expect(drawnRow(history, 'qm-9')).toBeUndefined()
    expect((onCard(key, 'tm-1') as HTMLElement).dataset.messageId).toBe('tm-1')
    expect(onCard(key, 'tm-9')).toBeUndefined()
  })
  it('one the server has not taken yet has no send id: no row is taken for it, the newest may be another\'s', () => {
    expect(drawnRow(history, undefined)).toBeUndefined()
  })
})

describe('the first words of his Reply', () => {
  it('are whole words that a narrow row holds, one long word cut', () => {
    expect(saidStart('Yes please')).toBe('Yes please')
    expect(saidStart('Thank you, and please put them away')).toBe('Thank you, and\u2026')
    expect(saidStart('Thank you for the barrel')).toBe('Thank you for\u2026')
    expect(saidStart('extraordinarily_long')).toBe('extraordinaril\u2026')
  })
})
