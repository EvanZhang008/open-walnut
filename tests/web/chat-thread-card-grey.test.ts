/**
 * When a chat thread card is greyed and what it says (web/src/components/sessions/chat-thread-card-grey.ts):
 * his Reply greys any kind once the server took it or the stored thread holds it; a send that failed or
 * was never delivered greys nothing; his Acknowledge and a stored read grey as before; a light card
 * (it asks nothing of him) is always greyed, labelled only by his Reply.
 */
import { describe, expect, it } from 'vitest'
import { cardGreyOf, repliedOn } from '../../web/src/components/sessions/chat-thread-card-grey'
import { READ_WORD } from '../../web/src/components/sessions/chat-thread-card-model'

const none = { replied: false, pressed: false, read: false, acknowledged: false }

describe('repliedOn', () => {
  it('counts a stored reply, or one on its way the server took', () => {
    expect(repliedOn([{ undelivered: false }], null)).toBe(true)
    expect(repliedOn([], { id: 'tm-1' })).toBe(true)
  })
  it('never counts words still on their way, nor a reply whose delivery ended for good', () => {
    expect(repliedOn([], { id: undefined })).toBe(false)
    expect(repliedOn([], null)).toBe(false)
    expect(repliedOn([{ undelivered: true }], null)).toBe(false)
  })
})

describe('cardGreyOf', () => {
  it('a live card: nothing he did, or a card with no kind yet', () => {
    expect(cardGreyOf('ack', none)).toBeNull()
    expect(cardGreyOf(null, { ...none, replied: true })).toBeNull()
  })
  it('his Acknowledge here, or a read the store records, greys the foot as before', () => {
    expect(cardGreyOf('ack', { ...none, pressed: true })).toEqual({ seat: 'foot', word: undefined, replied: false, labelled: true })
    expect(cardGreyOf('read', { ...none, read: true, acknowledged: true })).toEqual({ seat: 'foot', word: undefined, replied: false, labelled: true })
    expect(cardGreyOf('read', { ...none, read: true })).toEqual({ seat: 'foot', word: READ_WORD, replied: false, labelled: true })
  })
  it('a light card asks nothing of him: greyed with no label, and his Reply labels it in its row', () => {
    expect(cardGreyOf('light', none)).toEqual({ seat: 'row', word: undefined, replied: false, labelled: false })
    expect(cardGreyOf('light', { ...none, read: true, pressed: true })?.labelled).toBe(false)
    expect(cardGreyOf('light', { ...none, replied: true })).toMatchObject({ seat: 'row', labelled: true, replied: true })
  })
  it('a quiet foot line keeps its words: the label stands beside them', () => {
    for (const k of ['replaced', 'updated', 'kept', 'missing'] as const) expect(cardGreyOf(k, { ...none, replied: true })?.seat).toBe('line')
  })
})
