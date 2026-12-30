// @vitest-environment happy-dom
/**
 * The wait of his Acknowledge of a decision (web/src/components/org/ack-grace.ts): it goes once, after its Undo is over; Undo, or
 * another answer of his to that decision from any place that draws it, takes it back; putting the cards away sends it at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACK_GRACE_MS, UNDONE, ackOver, ackWaits, afterGrace, sendAcksNow, undoAck } from '../../web/src/components/org/ack-grace'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { sendAcksNow(); vi.useRealTimers() })

describe('an Acknowledge waits for its Undo', () => {
  it('and goes once', async () => {
    const send = vi.fn(async () => true), went = afterGrace('th-1', send)
    await vi.advanceTimersByTimeAsync(ACK_GRACE_MS - 1)
    expect(send).not.toHaveBeenCalled()
    expect(ackWaits('th-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(await went).toBe(true)
    expect(ackWaits('th-1')).toBe(false)
    sendAcksNow()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('is taken back under any name the decision goes by', async () => {
    const send = vi.fn(async () => true), went = afterGrace(['th-1', 'lt-1'], send)
    expect(undoAck('lt-1')).toBe(true)
    expect(await went).toBe(UNDONE)
    expect(ackWaits('th-1')).toBe(false)
    await vi.advanceTimersByTimeAsync(ACK_GRACE_MS)
    expect(send).not.toHaveBeenCalled()
  })

  it('goes at once when he puts the greyed cards away, one time for all its names', async () => {
    const send = vi.fn(async () => true), went = afterGrace(['th-1', 'lt-1'], send)
    sendAcksNow()
    expect(await went).toBe(true)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('takes the second press of a fast double one away from whatever came under the pointer', async () => {
    const at = (made: number, x: number, y: number, press: () => void) => {
      const key = document.body.appendChild(document.createElement('button'))
      key.addEventListener('click', press)
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })
      Object.defineProperty(click, 'timeStamp', { value: made })
      key.dispatchEvent(click)
      key.remove()
    }
    const next = vi.fn(), elsewhere = vi.fn()
    at(1000, 100, 100, () => void afterGrace('th-1', async () => true))
    // The page was busy with the first for a while: the hand was not.
    await vi.advanceTimersByTimeAsync(900)
    at(1200, 104, 98, next)
    expect(next, 'the next question, an Undo, a Reply').not.toHaveBeenCalled()
    at(1300, 100, 300, elsewhere)
    expect(elsewhere, 'a press at another place is his').toHaveBeenCalledTimes(1)
    at(1600, 104, 98, next)
    expect(next, 'and so is one that comes later').toHaveBeenCalledTimes(1)
    undoAck('th-1')
  })

  it('tells once, when its own press is over and no other', async () => {
    const over = vi.fn()
    void afterGrace('th-1', async () => true); void afterGrace('th-2', async () => true)
    ackOver('th-1', over)
    undoAck('th-2')
    expect(over).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(ACK_GRACE_MS)
    sendAcksNow()
    expect(over).toHaveBeenCalledTimes(1)
  })

  it('says why it did not go', async () => {
    const went = afterGrace('th-1', async () => { throw new Error('closed') })
    const said = expect(went).rejects.toThrow('closed')
    await vi.advanceTimersByTimeAsync(ACK_GRACE_MS)
    await said
  })
})
