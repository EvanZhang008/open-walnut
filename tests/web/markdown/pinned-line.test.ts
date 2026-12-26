/**
 * On a narrow list the row under a card's name goes as he scrolls, and the head keeps its height, so nothing under it moves
 * (web/src/components/org/pinned-line.ts). The browser walk sees it drawn; here is what the head is told.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { holdTall, letLineGo, linesUnder, lineRow, sawTall, tallOf, wrapAnew } from '../../../web/src/components/org/pinned-line'

// The suite's DOM lends only some of its globals.
vi.stubGlobal('getComputedStyle', () => ({ paddingBottom: '10px', paddingTop: '0px', lineHeight: '22px', getPropertyValue: (name: string) => (name === '--line-goes' && narrowList ? '1' : '') }))
vi.stubGlobal('requestAnimationFrame', (f: () => void) => setTimeout(f, 0))
const rect = (el: Element, top: number, height: number) => {
  const box = { top, height, bottom: top + height, left: 0, right: 350, width: 350 }
  Object.defineProperty(el, 'getBoundingClientRect', { configurable: true, value: () => box })
  Object.defineProperty(el, 'getClientRects', { configurable: true, value: () => [box] })
}
let narrowList = true
const frame = () => new Promise((r) => setTimeout(r, 1))
function card(narrow: boolean) {
  narrowList = narrow
  document.body.innerHTML = `<ul><li class="org-thread"><div class="org-thread-head"><span class="org-thread-title">Bed 3</span><span class="org-thread-tldr">Dug over</span></div></li></ul>`
  const li = document.querySelector<HTMLElement>('.org-thread')!, head = document.querySelector<HTMLElement>('.org-thread-head')!
  // 12 above, a name of two lines (46), 2 between, a row of 20, 10 under.
  rect(li, 100, 900); rect(head, 100, 90); rect(head.querySelector('.org-thread-tldr')!, 160, 20)
  return { li, head }
}
const gone = (head: HTMLElement) => head.style.getPropertyValue('--line-gone') || ''
const scrolled = async (li: HTMLElement, to: number) => { rect(li, to, 900); const e = document.createEvent('Event'); e.initEvent('scroll', true); li.dispatchEvent(e); await frame() }
let done = () => {}
afterEach(() => { done(); done = () => {} })

describe('the row under a pinned name', () => {
  it('is told how much of it has gone, never more than it has, and is whole again at the top', async () => {
    const { li, head } = card(true)
    expect(lineRow(head)).toBe(20)
    letLineGo(head, li, 20); done = () => letLineGo(head, li, 0)
    await frame()
    expect(gone(head)).toBe('')
    await scrolled(li, 92)
    expect(gone(head)).toBe('8px')
    await scrolled(li, -400)
    expect(gone(head)).toBe('20px')
    await scrolled(li, 100)
    expect(gone(head)).toBe('')
  })

  it('in an item of By conversation the title keeps its first line, as tall as it was, and is whole again at the top', async () => {
    document.body.innerHTML = '<ul><li class="thread-time-item"><div class="org-request-title"><h4 class="org-request-head">Which plants came through the frost?</h4></div></li></ul>'
    const li = document.querySelector<HTMLElement>('li')!, head = document.querySelector<HTMLElement>('.org-request-title')!
    // 12 above, a title of two lines (44), 6 under; the head stands 40 under the item's top.
    rect(li, 60, 900); rect(head, 100, 62); rect(head.firstElementChild!, 112, 44)
    expect(linesUnder(head)).toBe(26)
    letLineGo(head, li, 26, 40); done = () => letLineGo(head, li, 0)
    await frame()
    expect([gone(head), head.hasAttribute('data-one-line')]).toEqual(['', false])
    await scrolled(li, 50)
    expect([gone(head), head.hasAttribute('data-one-line')]).toEqual(['10px', false])
    await scrolled(li, -400)
    expect([gone(head), head.hasAttribute('data-one-line'), head.style.getPropertyValue('--name-full')]).toEqual(['26px', true, '62px'])
    await scrolled(li, 60)
    expect([gone(head), head.hasAttribute('data-one-line')]).toEqual(['', false])
  })

  it('stays where the list is wide, and is let go of as its card leaves', async () => {
    expect(lineRow(card(false).head)).toBe(0)
    const { li, head } = card(true)
    letLineGo(head, li, 20)
    await scrolled(li, 0)
    expect(gone(head)).toBe('20px')
    letLineGo(head, li, 0)
    expect(gone(head)).toBe('')
    await scrolled(li, -50)
    expect(gone(head)).toBe('')
  })
})

describe('a head his press holds', () => {
  const kept = (head: HTMLElement) => [head.hasAttribute('data-kept-tall'), head.style.getPropertyValue('--head-kept') || '', head.style.getPropertyValue('--line-kept') || '']
  it('keeps the height and the lines it had before the press, until it is let go', () => {
    const { head } = card(true), line = head.querySelector('.org-thread-tldr')!
    rect(line, 160, 44)
    sawTall(head, tallOf(head))
    const done = holdTall(head)!
    expect(kept(head)).toEqual([true, '90px', '2'])
    // Its line is shorter now: what the next press keeps is still the height before this one.
    rect(line, 160, 22)
    sawTall(head, tallOf(head))
    expect(kept(head)).toEqual([true, '90px', '2'])
    done()
    expect(kept(head)).toEqual([false, '', ''])
  })
  it('is let go at another width: the phone turned, and its words wrap anew', () => {
    const { head } = card(true)
    sawTall(head, tallOf(head))
    holdTall(head)
    sawTall(head, { ...tallOf(head), wide: 800 })
    expect(kept(head)).toEqual([false, '', ''])
  })
  it('one never drawn before the press is left as it is', () => expect(holdTall(card(true).head)).toBeUndefined())
  it('a pinned title is whole again at another width, before it is read', () => {
    const { head } = card(true)
    head.setAttribute('data-one-line', ''); head.style.setProperty('--name-full', '62px')
    wrapAnew(head)
    expect([head.hasAttribute('data-one-line'), head.style.getPropertyValue('--name-full') || '']).toEqual([false, ''])
  })
})
