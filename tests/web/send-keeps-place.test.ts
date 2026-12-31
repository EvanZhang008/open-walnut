/**
 * The user's own send takes a conversation to its end only when the view is there already (experiment
 * chat_send_keeps_place, web/src/utils/send-keeps-place.ts). A message can be about an earlier point
 * that is still being read, so a send from there must not jump to the newest message.
 */
import { describe, expect, it } from 'vitest'
import { SEND_NEAR_PX, sendGoesToEnd } from '../../web/src/utils/send-keeps-place'
import { anyOutOfView, drawnAsNotSent, failedOwnSendIds, newestOwnSend, ownSendCount } from '../../web/src/components/sessions/own-sends'

describe('sendGoesToEnd', () => {
  it('off: every send goes to the end, wherever the user reads', () => {
    expect(sendGoesToEnd({ keepsPlace: false, following: false, gapPx: 4000 })).toBe(true)
    expect(sendGoesToEnd({ keepsPlace: false, following: false, gapPx: null })).toBe(true)
  })

  it('on, reading earlier in the conversation: the send leaves the view in place', () => {
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: 4000 })).toBe(false)
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: SEND_NEAR_PX + 1 })).toBe(false)
  })

  it('on, the sent message lands where nothing is drawn (an earlier window of a long chat): it stays', () => {
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: null })).toBe(false)
  })

  it('on, following the end: the send goes there as before', () => {
    expect(sendGoesToEnd({ keepsPlace: true, following: true, gapPx: null })).toBe(true)
    expect(sendGoesToEnd({ keepsPlace: true, following: true, gapPx: 4000 })).toBe(true)
  })

  it('on, at the end with following turned off by something else (a card held it): the sent message lands in view, so it goes', () => {
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: -120 })).toBe(true)
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: 0 })).toBe(true)
    expect(sendGoesToEnd({ keepsPlace: true, following: false, gapPx: SEND_NEAR_PX })).toBe(true)
  })
})

describe('newestOwnSend', () => {
  const bubble = (queueId: string, adopted = false, page = 'main') => ({ queueId, adopted, page })

  it('is the last bubble the user sent here: one read from the queue is not an own send', () => {
    const list = [bubble('a'), bubble('b'), bubble('c', true)]
    expect(newestOwnSend(list)?.queueId).toBe('b')
    expect(ownSendCount(list)).toBe(2)
  })

  it('counts only the page shown when a page is given', () => {
    const list = [bubble('a', false, 'q1'), bubble('b', false, 'main'), bubble('c', false, 'q1')]
    expect(newestOwnSend(list, (m) => m.page === 'main')?.queueId).toBe('b')
  })

  it('is undefined with no own send', () => {
    expect(newestOwnSend([])).toBeUndefined()
    expect(newestOwnSend(null)).toBeUndefined()
    expect(newestOwnSend([bubble('a', true)])).toBeUndefined()
  })
})

describe('failedOwnSendIds', () => {
  const bubble = (queueId: string, status: 'pending' | 'delivered' | 'failed', extra: { adopted?: true; page?: string; waitsForConnection?: boolean; waitsFor?: string } = {}) => ({ queueId, status, ...extra })

  it('leaves out a failed bubble drawn as a calm waiting row: it sends itself, nothing for the user to do', () => {
    const list = [
      bubble('a', 'failed', { waitsForConnection: true }),
      bubble('b', 'failed', { waitsFor: 'engine_sign_in' }),
      bubble('c', 'failed', { waitsFor: 'agent_ready' }),
      bubble('d', 'failed'),
    ]
    expect(failedOwnSendIds(list)).toEqual(['d'])
  })

  it('the one predicate: red only when failed and neither wait applies', () => {
    expect(drawnAsNotSent({ status: 'failed' })).toBe(true)
    expect(drawnAsNotSent({ status: 'failed', waitsForConnection: false })).toBe(true)
    expect(drawnAsNotSent({ status: 'failed', waitsForConnection: true })).toBe(false)
    expect(drawnAsNotSent({ status: 'failed', waitsFor: 'agent_ready' })).toBe(false)
    expect(drawnAsNotSent({ status: 'pending' })).toBe(false)
  })

  it("lists the user's failed sends in the order sent, parked ones too (a parked row is a failed one)", () => {
    const list = [bubble('a', 'delivered'), bubble('b', 'failed'), bubble('c', 'pending'), bubble('d', 'failed')]
    expect(failedOwnSendIds(list)).toEqual(['b', 'd'])
  })

  it('leaves out a failed bubble that is not an own send here (read from the queue, or queued elsewhere)', () => {
    expect(failedOwnSendIds([bubble('a', 'failed', { adopted: true }), bubble('b', 'failed')])).toEqual(['b'])
  })

  it('counts only the page shown when a page is given', () => {
    const list = [bubble('a', 'failed', { page: 'q1' }), bubble('b', 'failed', { page: 'main' })]
    expect(failedOwnSendIds(list, (m) => m.page === 'main')).toEqual(['b'])
  })

  it('is empty with nothing failed, or nothing at all', () => {
    expect(failedOwnSendIds([bubble('a', 'pending'), bubble('b', 'delivered')])).toEqual([])
    expect(failedOwnSendIds([])).toEqual([])
    expect(failedOwnSendIds(null)).toEqual([])
    expect(failedOwnSendIds(undefined)).toEqual([])
  })
})

describe('anyOutOfView', () => {
  const room = { top: 100, bottom: 700 }

  it('is false when every failed row shows in the room, wholly or in part', () => {
    expect(anyOutOfView([{ top: 200, bottom: 260 }], room)).toBe(false)
    expect(anyOutOfView([{ top: 650, bottom: 800 }, { top: 40, bottom: 120 }], room)).toBe(false)
  })

  it('is true for a row under the room, above it, or not drawn at all', () => {
    expect(anyOutOfView([{ top: 700, bottom: 760 }], room)).toBe(true)
    expect(anyOutOfView([{ top: 20, bottom: 100 }], room)).toBe(true)
    expect(anyOutOfView([null], room)).toBe(true)
  })

  it('is true when only one of several is out of view, false with none to check', () => {
    expect(anyOutOfView([{ top: 200, bottom: 260 }, { top: 900, bottom: 960 }], room)).toBe(true)
    expect(anyOutOfView([], room)).toBe(false)
  })
})
