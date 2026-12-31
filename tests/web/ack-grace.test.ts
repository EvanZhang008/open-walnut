/**
 * The wait of his Acknowledge of a decision (web/src/components/org/ack-grace.ts): it goes once, after its Undo is over; Undo, or
 * another answer of his to that decision from any place that draws it, takes it back; putting the cards away sends it at once.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// The page's window, before the module listens on it: only its clicks matter here.
const page = vi.hoisted(() => { const w = new EventTarget(); (globalThis as { window?: unknown }).window = w; return w })
import { ACK_GRACE_MS, UNDONE, ackOver, ackWaits, afterGrace, sendAcksNow, undoAck } from '../../web/src/components/org/ack-grace'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { sendAcksNow(); vi.useRealTimers() })
afterAll(() => { delete (globalThis as { window?: unknown }).window })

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
      const click = new Event('click', { cancelable: true })
      for (const [name, value] of Object.entries({ timeStamp: made, clientX: x, clientY: y })) Object.defineProperty(click, name, { value })
      // After the module's own listener, as the key under the pointer hears it.
      page.addEventListener('click', press, { once: true })
      page.dispatchEvent(click)
      page.removeEventListener('click', press)
    }
    // The page's clock stands past every press below, as it does when a page hears one (input-time.ts).
    await vi.advanceTimersByTimeAsync(10_000)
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
    // Acknowledge, Undo beside it, Acknowledge again, all within half a second: three presses of his.
    at(3000, 100, 100, () => { void afterGrace('th-1', async () => true) })
    at(3200, 150, 100, () => { undoAck('th-1') })
    at(3400, 100, 100, next)
    expect(next, 'a press after his Undo is a new one').toHaveBeenCalledTimes(2)
    // Undo stands where Acknowledge comes back: its second press asks for nothing.
    at(5000, 100, 100, () => { void afterGrace('th-1', async () => true) })
    at(7000, 100, 100, () => { undoAck('th-1') })
    at(7200, 101, 100, next)
    expect(next, 'a double press on Undo is one Undo').toHaveBeenCalledTimes(2)
    // Pressed on and on at one place, it is one press until the hand paused.
    at(7600, 100, 100, next); at(8000, 100, 100, next)
    expect(next).toHaveBeenCalledTimes(2)
    at(8600, 100, 100, next)
    expect(next).toHaveBeenCalledTimes(3)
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
