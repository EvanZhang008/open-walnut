/**
 * A copy news moved keeps the end of the stay his press gave its card (2026-12-10 UI review 1: the copy
 * started a new 5 minutes), and its "Moved to" link is the shared link key (UI review 4). Garden data.
 */
import { describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { ACK_STAY_MS } from '../../web/src/components/org/ack-stay'
import { holdInStay, stayEndOf } from '../../web/src/components/org/leave-motion-stay'

describe('the copy\'s stay end', () => {
  it('is the card\'s own stay end, a greyed box\'s, or a fresh stay for a card he never pressed', () => {
    const { document } = parseHTML('<li></li>')
    const card = document.querySelector('li') as unknown as HTMLElement
    expect(stayEndOf(card, 1_000)).toBe(1_000 + ACK_STAY_MS)
    const box = document.createElement('div')
    box.setAttribute('data-ack-until', '90000')
    card.append(box)
    expect(stayEndOf(card, 1_000)).toBe(90_000)
    card.setAttribute('data-ack-until', '60000')
    expect(stayEndOf(card, 1_000)).toBe(60_000)
    expect(stayEndOf(card, 70_000), 'an end gone by is no end').toBe(70_000 + ACK_STAY_MS)
  })
  it('holdInStay keeps the stay end the motion was told, and draws the shared link key', () => {
    const { document, HTMLElement } = parseHTML('<li class="org-thread"><div class="org-thread-actions"><button>Acknowledge</button></div></li>')
    const el = document.querySelector('li') as unknown as HTMLElement
    vi.stubGlobal('HTMLElement', HTMLElement)
    const { label, stop } = (() => { try { return holdInStay(el, el, { word: 'Moved to', name: 'Needs you', show: () => {}, until: 120_000 }, () => {}, 1_000) } finally { vi.unstubAllGlobals() } })()
    expect(el.getAttribute('data-ack-until')).toBe('120000')
    expect(label.querySelector('button')?.className).toBe('btn btn-link thread-stay-went-link')
    stop()
  })
})
