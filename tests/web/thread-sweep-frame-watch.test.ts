/**
 * What the keys do on the card the sweep is on (thread-sweep-frame.tsx SWEEP_AT) is read as the jump lands, and again whenever a mark
 * that held a key back goes. An answer under the view is marked as not yet on the screen, so its key is no key of the sweep's yet;
 * the jump brings it into the view and the mark goes, with nothing else changed on the card. The line that says "Enter
 * Acknowledge" stayed away unless the list happened to draw the card again (2026-12-31).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { SWEEP_AT, markSweepFrame, watchSweepFrame } from '../../web/src/components/org/thread-sweep-frame'
import { KEY_WAITS, UNSEEN } from '../../web/src/components/org/had-on-screen'
import { UNOPENED } from '../../web/src/components/org/long-answer'

const BOX = '<div class="org-thread-box"><button data-testid="org-thread-entry-ack">Acknowledge</button></div>'
const LIGHT = '<div class="org-request-response" data-needs-him><div class="light-opening"></div><button data-testid="org-response-ack">Acknowledge</button></div>'
/** A mark that holds the card's one key back: where it stands, on which card. */
const HELD_BACK: ReadonlyArray<{ mark: string; value: string; on: string; body: string; light?: boolean }> = [
  { mark: UNSEEN, value: '', on: '.org-thread-box', body: BOX },
  { mark: UNSEEN, value: '', on: '.org-request-response', body: LIGHT, light: true },
  { mark: UNOPENED, value: 'tm-1', on: '.light-opening', body: LIGHT, light: true },
  { mark: 'disabled', value: '', on: 'button', body: BOX },
  { mark: 'aria-disabled', value: 'true', on: 'button', body: BOX },
  { mark: 'data-live-room', value: '', on: 'button', body: BOX },
]
let dom: ReturnType<typeof parseHTML>

beforeEach(() => {
  dom = parseHTML('<!doctype html><html><body></body></html>')
  const g = globalThis as Record<string, unknown>
  g.document = dom.document; g.MutationObserver = (dom.window as unknown as Record<string, unknown>).MutationObserver
})
const ROOM = 'data-sweep-room'
const told = () => new Promise((r) => { setTimeout(r, 0) })

describe('the sweep reads what its keys do again when a mark that held a key back goes', () => {
  it.each(HELD_BACK)('$mark on $on', async ({ mark, value, on, body, light }) => {
    const frame = dom.document.createElement('li') as unknown as HTMLElement
    frame.className = light ? 'org-thread thread-light' : 'org-thread'
    frame.innerHTML = body
    dom.document.body.appendChild(frame as never)
    const held = frame.querySelector(on)!
    held.setAttribute(mark, value)
    markSweepFrame(frame)
    expect(frame.getAttribute(SWEEP_AT), 'the key is held back as the jump lands').toBe('')
    const stop = watchSweepFrame(frame, () => markSweepFrame(frame))
    held.removeAttribute(mark)
    await told()
    expect(frame.getAttribute(SWEEP_AT), 'the mark went, so Enter acknowledges').toBe('ack')
    // Nothing is read once the focus left the card.
    stop()
    held.setAttribute(mark, value)
    await told()
    expect(frame.getAttribute(SWEEP_AT)).toBe('ack')
  })
})

describe('the line that says "Enter Acknowledge" has its room from the landing on', () => {
  const drawn = (body: string, { light = false, grey = false } = {}) => {
    const frame = dom.document.createElement('li') as unknown as HTMLElement
    frame.className = light ? 'org-thread thread-light' : 'org-thread'
    if (grey) frame.setAttribute('data-ack-stay', '')
    frame.innerHTML = body
    dom.document.body.appendChild(frame as never)
    markSweepFrame(frame)
    return frame
  }
  const says = (frame: HTMLElement) => ({ at: frame.getAttribute(SWEEP_AT), room: frame.getAttribute(ROOM) })
  const landOn = (body: string, light = false) => says(drawn(body, { light }))
  const SEVERAL = `<div class="org-thread-box" ${KEY_WAITS}>${`<div class="org-request-response" ${UNSEEN}><button data-testid="org-response-ack">Acknowledge</button></div>`.repeat(2)}</div>`
  const unseen = (body: string) => body.replace(' class="', ` ${UNSEEN} class="`)

  it('on a card whose answer has not been on the screen yet: the line comes with nothing moved', () => {
    expect(landOn(unseen(BOX))).toEqual({ at: '', room: 'ack' })
    expect(landOn(BOX)).toEqual({ at: 'ack', room: 'ack' })
  })
  it('on a Request whose one key for several answers is not drawn until they have been on the screen', () => {
    expect(landOn(SEVERAL)).toEqual({ at: '', room: 'ack' })
    expect(landOn(SEVERAL.replace(` ${KEY_WAITS}`, ''))).toEqual({ at: '', room: null })
  })
  it('also where that mark comes to a Request with nothing else changed on the card', async () => {
    const frame = drawn(SEVERAL.replace(` ${KEY_WAITS}`, ''))
    const stop = watchSweepFrame(frame, () => markSweepFrame(frame))
    frame.querySelector('.org-thread-box')!.setAttribute(KEY_WAITS, '')
    await told()
    expect(says(frame)).toEqual({ at: '', room: 'ack' })
    stop()
  })
  it.each([
    ['whose key is drawn', unseen(BOX)],
    ['whose key waits', SEVERAL],
  ])('and none for a Request %s once the card, or the Request alone, is greyed', (_name, body) => {
    expect(says(drawn(body, { grey: true })), 'the card').toEqual({ at: '', room: null })
    expect(landOn(body.replace(' class="org-thread-box"', ' data-ack-stay-box="" class="org-thread-box"')), 'the Request').toEqual({ at: '', room: null })
  })
  it.each([
    ['has no Acknowledge', '<div class="org-thread-box"><button data-testid="org-thread-reply">Reply</button></div>', false],
    ['has its Acknowledge off', unseen(BOX).replace('<button', '<button disabled'), false],
    ['is the lighter one, which draws no such line', unseen(BOX), true],
    ['is the lighter one, with a Request whose key waits', SEVERAL, true],
  ])('and none on a card that %s', (_name, body, light) => {
    expect(landOn(body, light)).toEqual({ at: '', room: null })
  })
})
