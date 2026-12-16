/**
 * His own send takes a conversation to its end only when he is there already (experiment
 * chat_send_keeps_place, web/src/utils/send-keeps-place.ts). 2026-12-15, the user: he read a point
 * earlier in a chat, wrote about it, and the send threw him to the newest message.
 */
import { describe, expect, it } from 'vitest'
import { SEND_NEAR_PX, sendGoesToEnd } from '../../web/src/utils/send-keeps-place'
import { newestOwnSend, ownSendCount } from '../../web/src/components/sessions/own-sends'

describe('sendGoesToEnd', () => {
  it('off: every send goes to the end, wherever he reads', () => {
    expect(sendGoesToEnd({ keepsPlace: false, following: false, gapPx: 4000 })).toBe(true)
    expect(sendGoesToEnd({ keepsPlace: false, following: false, gapPx: null })).toBe(true)
  })

  it('on, reading earlier in the conversation: the send leaves it where he reads', () => {
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: 4000 })).toBe(false)
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: SEND_NEAR_PX + 1 })).toBe(false)
  })

  it('on, his words land where nothing is drawn (an earlier window of a long chat): it stays', () => {
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: null })).toBe(false)
  })

  it('on, following the end: the send goes there as before', () => {
    expect(sendGoesToEnd({ keepsPlace: true, following: true, gapPx: null })).toBe(true)
    expect(sendGoesToEnd({ keepsPlace: true, following: true, gapPx: 4000 })).toBe(true)
  })

  it('on, at the end with following turned off by something else (a card held it): his words land in view, so it goes', () => {
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: -120 })).toBe(true)
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: 0 })).toBe(true)
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: SEND_NEAR_PX })).toBe(true)
  })
})

describe('newestOwnSend', () => {
  const bubble = (queueId: string, adopted = false, page = 'main') => ({ queueId, adopted, page })

  it('is the last bubble he sent here: one read from the queue is not his send', () => {
    const list = [bubble('a'), bubble('b'), bubble('c', true)]
    expect(newestOwnSend(list)?.queueId).toBe('b')
    expect(ownSendCount(list)).toBe(2)
  })

  it('counts only the page shown when a page is given', () => {
    const list = [bubble('a', false, 'q1'), bubble('b', false, 'main'), bubble('c', false, 'q1')]
    expect(newestOwnSend(list, (m) => m.page === 'main')?.queueId).toBe('b')
  })

  it('is undefined with nothing of his', () => {
    expect(newestOwnSend([])).toBeUndefined()
    expect(newestOwnSend(null)).toBeUndefined()
    expect(newestOwnSend([bubble('a', true)])).toBeUndefined()
  })
})
