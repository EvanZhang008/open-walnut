/**
 * When a chat thread card is greyed and what it says (web/src/components/sessions/chat-thread-card-grey.ts):
 * his Reply greys any kind from his Enter (its words on their way, before the server answers), once the
 * server took it, and once the stored thread holds it; a send that failed or was refused takes the grey
 * off again, and one never delivered greys nothing; his Acknowledge and a stored read grey as before; a light card
 * (it asks nothing of him) is always greyed, labelled only by his Reply, else its quiet word.
 */
import { describe, expect, it } from 'vitest'
import { NOTHING_WORD, cardGreyOf, chosenOn, greyedHead, headOverChoice, repliedOn } from '../../web/src/components/sessions/chat-thread-card-grey'
import { sentRepliesOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { READ_WORD, partStandingOf, pressNames } from '../../web/src/components/sessions/chat-thread-card-model'
import { status5Of, type Status5Thread } from '../../src/core/org/thread-status5'
import type { OrgThread } from '../../web/src/api/org-threads'

const none = { replied: false, pressed: false, read: false, acknowledged: false, mark: null as { by: string; at?: string } | null, earlier: false, boxFiledAt: null as number | null }

// Invented garden data: a card's row, the answer it drew, and one Follow up filed on its thread after it.
const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const ROW = { at: at(20) }
const CARD = 'card-compost'
const ASKED = { id: 'tm-00000000ee11', at: at(21), text: 'Is the compost bin turned?', via: 'chat', answer: { at: ROW.at, text: 'Turned this morning; it is warm in the middle.', part: true } }
const followUp = (delivery?: Record<string, unknown>) => ({ id: 'tm-00000000ee12', at: at(10), text: 'Add the leaf mould next week.', via: 'follow-up', key: 'send-ee', ...(delivery ? { delivery } : {}) })
const threadWith = (m: ReturnType<typeof followUp>): OrgThread => ({
  id: 'th-00000000ee01', title: 'Compost bin', titled: true, state: 'answered', createdAt: at(120), updatedAt: at(1), messages: [ASKED, m],
}) as unknown as OrgThread
/** Whether the card greys as replied for the stored Follow up, read as the card reads it (sentRepliesOf). */
const greys = (m: ReturnType<typeof followUp>) => repliedOn(sentRepliesOf(threadWith(m), ROW, CARD, new Map()), null)

describe('repliedOn: only his own words grey a card', () => {
  it('his own Follow up on the card greys it, stored or on its way once the server took it', () => {
    expect(greys(followUp())).toBe(true)
    expect(greys(followUp({ state: 'pending', at: at(10), by: 'human' }))).toBe(true)
    expect(greys(followUp({ state: 'delivered', at: at(10) }))).toBe(true)
    expect(repliedOn([], { text: 'Add the leaf mould next week.', at: at(10), id: 'tm-1' })).toBe(true)
  })
  it('his Reply greys the card from his Enter, with the send still pending (2026-12-14: it waited for the server, up to 4.8 s)', () => {
    expect(repliedOn([], { text: 'Add the leaf mould next week.', at: at(10) })).toBe(true)
    // Taken with no id to match it by: the grey his Enter gave stays.
    expect(repliedOn([], null, true)).toBe(true)
  })
  it('a message another task or an agent filed on the thread never does (2026-12-14 review), though the card still draws it', () => {
    for (const by of ['task:t-00000000ee77', 'agent']) {
      const m = followUp({ state: 'pending', at: at(10), by })
      expect(sentRepliesOf(threadWith(m), ROW, CARD, new Map()).map((r) => r.m.id)).toEqual(['tm-00000000ee12'])
      expect(greys(m)).toBe(false)
    }
  })
  it('never counts a refused or failed send (nothing on its way), nor a reply whose delivery ended for good', () => {
    expect(repliedOn([], null)).toBe(false)
    expect(repliedOn([], undefined)).toBe(false)
    expect(greys(followUp({ state: 'dropped', at: at(10) }))).toBe(false)
  })
})

describe('cardGreyOf', () => {
  it('a live card: nothing he did, or a card with no kind yet', () => {
    expect(cardGreyOf('ack', none)).toBeNull()
    expect(cardGreyOf(null, { ...none, replied: true })).toBeNull()
  })
  it('his Acknowledge here, or a read the store records, greys the foot as before', () => {
    expect(cardGreyOf('ack', { ...none, pressed: true })).toEqual({ seat: 'foot', word: undefined, replied: false, labelled: true, byMark: false })
    expect(cardGreyOf('read', { ...none, read: true, acknowledged: true })).toEqual({ seat: 'foot', word: undefined, replied: false, labelled: true, byMark: false })
    expect(cardGreyOf('read', { ...none, read: true })).toEqual({ seat: 'foot', word: READ_WORD, replied: false, labelled: true, byMark: false })
  })
  it('a light card asks nothing of him: greyed with no label, and his Reply labels it in its row', () => {
    // Seen with nothing for him: no label, its one quiet word (NOTHING_WORD) instead of an empty foot.
    expect(cardGreyOf('light', none)).toEqual({ seat: 'row', word: NOTHING_WORD, replied: false, labelled: false, byMark: false })
    expect(cardGreyOf('light', { ...none, read: true, pressed: true })?.labelled).toBe(false)
    expect(cardGreyOf('light', { ...none, replied: true })).toMatchObject({ seat: 'row', labelled: true, replied: true })
  })
  it('a quiet foot line keeps its words: the label stands beside them', () => {
    for (const k of ['replaced', 'updated', 'kept', 'missing'] as const) expect(cardGreyOf(k, { ...none, replied: true })?.seat).toBe('line')
  })
})

describe('greyedHead: a greyed card says the status of its thread, less what he did on it', () => {
  const badge = (label: string, group = 'read') => ({ label, dot: 'x', group })
  const grey = (more: object) => cardGreyOf('ack', { ...none, ...more })
  const NOW = Date.parse('2026-12-25T09:00:00.000Z')
  const iso = (min: number) => new Date(NOW + min * 60_000).toISOString()
  const NEWS = ['The parts came this morning.', 'Two of the parts are the wrong size.', 'The right ones come on Tuesday.']
  /** Three answers under three messages of his; those of `read` he has read. */
  const thread = (read: number[]) => ({
    id: 'th-0c0000000000', title: 'Parts for the gate', state: 'answered', createdAt: iso(-60), updatedAt: iso(-1),
    messages: NEWS.map((text, i) => ({ id: `tm-0c000000000${i}`, at: iso(i - 20), text: `And the parts, ${i}?`, via: 'chat', req: i + 1, answer: { text, at: iso(i - 10) }, ...(read.includes(i) ? { readAt: iso(-1) } : {}), replies: [{ id: `rp-0c000000000${i}`, name: `${'ABC'[i]}1`, at: iso(i - 10), filedAt: iso(i - 10), kind: 'answer', from: 'answer', text, ...(read.includes(i) ? { acted: { at: iso(-1), how: 'ack' } } : {}) }] })),
  }) as unknown as OrgThread
  /** What the card of answer `i` names when he presses it, as the chat reads it (partStandingOf). */
  const keys = (i: number) => { const t = thread([]); const a = partStandingOf({ ...t, status5: status5Of(t as unknown as Status5Thread, NOW) } as never, new Set(), NOW, { at: iso(i - 10), streaming: false }, { words: NEWS[i]!, closed: true }, true).answer!; return pressNames({ ack: a.ack!, ...(a.also ? { also: a.also } : {}) }) }
  const says = (g: ReturnType<typeof grey>, read: number[], done: number[], b = badge('Needs you')) => greyedHead(b, g, thread(read), done.flatMap(keys), NOW)

  it('his press on one of three unread answers: Needs you while another is unread, before and after the server has it', () => {
    expect(says(grey({ pressed: true }), [], [2])).toEqual(badge('Needs you'))
    expect(says(grey({ pressed: true }), [2], [2])).toEqual(badge('Needs you'))
    expect(says(grey({ pressed: true }), [1, 2], [2])).toEqual(badge('Needs you'))
    expect(says(grey({ replied: true }), [], [2]), 'his Reply too').toEqual(badge('Needs you'))
    expect(says(cardGreyOf('kept', { ...none, mark: { by: 'human' } }), [], []), 'his mark of a card with no box').toEqual(badge('Needs you'))
  })
  it('his press on the last unread one: no longer asked for at once', () => {
    expect(says(grey({ pressed: true }), [0, 1], [2])).toMatchObject({ label: 'Done', group: 'read' })
    expect(says(grey({ replied: true }), [0, 1], [2]).label).toBe('WIP')
  })
  it('leaves a white card, a light card and any other word as they are', () => {
    expect(says(null, [0, 1], [2]).label).toBe('Needs you')
    expect(says(cardGreyOf('light', none), [0, 1], [2]).label).toBe('Needs you')
    expect(says(grey({ pressed: true }), [0, 1], [2], badge('WIP')).label).toBe('WIP')
    expect(says(grey({ pressed: true }), [0, 1], [2], badge('Needs you', 'needs')), 'a decision on it still stands').toEqual(badge('Needs you', 'needs'))
  })
  it('his choice says its own word at the head only once no other answer is unread', () => {
    const asked = (read: number[]) => { const t = thread(read) as unknown as { state: string; options: object[]; messages: Array<{ replies: object[] }> }; t.state = 'needs'; t.options = [{ label: 'Oak' }, { label: 'Pine' }]; t.messages[2]!.replies = [{ ...t.messages[2]!.replies[0], kind: 'ask', ask: 'Oak or pine?', options: ['Oak', 'Pine'], acted: undefined }]; return t as unknown as OrgThread }
    expect(headOverChoice(badge('WIP'), asked([1]), NOW)).toMatchObject({ label: 'Needs you' })
    expect(headOverChoice(badge('WIP'), asked([0, 1]), NOW)).toBeNull()
  })
})

describe('chosenOn: what he chose is said after a reload too', () => {
  const T = Date.parse('2026-12-23T10:00:00Z')
  const said = (text: string, min: number, chose?: true) => ({ text, at: new Date(T + min * 60_000).toISOString(), ...(chose ? { chose } : {}) })
  it('his first choice among its options from its row on', () => {
    expect(chosenOn(['White', 'Green'], [said('Green', 1, true), said('White', 9, true)], T)).toBe('Chose Green')
    expect(chosenOn(['White', 'Green'], [said('White', -1, true)], T), 'chosen while the row was still written').toBe('Chose White')
  })
  it('never typed words, another card\'s choice, or one of another list', () => {
    expect(chosenOn(['White', 'Green'], [said('White', 1)], T)).toBeUndefined()
    expect(chosenOn(['White', 'Green'], [said('White', -60, true)], T)).toBeUndefined()
    expect(chosenOn(['White', 'Green'], [said('White', 9, true)], T, T + 5 * 60_000)).toBeUndefined()
    expect(chosenOn(['White', 'Green'], [said('Blue', 1, true)], T)).toBeUndefined()
    expect(chosenOn(undefined, [said('White', 1, true)], T)).toBeUndefined()
  })
})
