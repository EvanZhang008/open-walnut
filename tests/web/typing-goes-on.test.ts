/**
 * Words typed on after a send closed their box are no shortcuts (web/src/utils/typing-goes-on.ts):
 * in Quick sort, single letters and digits mark tasks done or put them in a tier, so the rest of a
 * sentence must not reach them. The rule on a small model of the page; Quick sort itself runs in
 * tests/e2e/browser/home-board-sort.spec.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const heard: Record<string, Array<(e: unknown) => void>> = {}
const on = { addEventListener: (type: string, fn: (e: unknown) => void) => { (heard[type] ??= []).push(fn) } }
const body = { tagName: 'BODY', closest: () => null }
const box = { tagName: 'TEXTAREA', closest: () => null, isConnected: true, readOnly: false, disabled: false }
const send = { tagName: 'BUTTON', closest: (sel: string) => (sel.includes('.wn-input-send') ? send : null), matches: () => false }
const stop = { ...send, closest: () => stop, matches: () => true }
const other = { tagName: 'BUTTON', closest: () => null }
const page: { active: unknown } = { active: body }

// The rule listens as it is loaded, so the page stands first.
vi.useFakeTimers()
vi.stubGlobal('window', { ...on })
vi.stubGlobal('document', { ...on, get activeElement() { return page.active } })
const rule = await import('../../web/src/utils/typing-goes-on')
const tell = (type: string, e: unknown) => heard[type]!.forEach((fn) => fn(e))
/** A key where the caret is; true when it is a word he is still typing. */
function press(key: string, mods: Partial<KeyboardEvent> = {}): boolean {
  const e = { key, target: page.active, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, timeStamp: performance.now(), ...mods } as unknown as KeyboardEvent
  tell('keydown', e)
  return rule.typingGoesOn(e)
}
const click = (target: unknown) => tell('pointerdown', { target, timeStamp: performance.now() })
const wait = (ms: number) => vi.advanceTimersByTime(ms)
const type = (words: string) => [...words].map((k) => { wait(80); return press(k) })

beforeEach(() => { Object.assign(box, { isConnected: true, readOnly: false }); page.active = body; click(other); wait(5_000) })

describe('words typed on', () => {
  it.each(['Enter', 'a click on Send'])('sent by %s, the box goes a moment later: every letter is still a word', (by) => {
    page.active = box
    type('please wrap up')
    if (by === 'Enter') press('Enter'); else click(send)
    wait(700) // the send is on its way
    page.active = body
    expect(type('add bed 1').every(Boolean)).toBe(true)
    wait(rule.GOES_ON_MS + 1)
    expect(press('d')).toBe(false)
  })
  it('a slow send, and he types on in the box that is still sending', () => {
    page.active = box
    press('Enter')
    type('and add one more row to the seed list, then')
    page.active = body
    expect(type(' d 1').every(Boolean)).toBe(true)
  })
  describe('a slow send that locks its box and then closes it', () => {
    /** He sends; the box is locked for `ms`, then gone with its card. */
    const slow = (ms: number, meanwhile: () => void = () => {}, after = 150) => {
      page.active = box
      type('please wrap up')
      press('Enter')
      box.readOnly = true
      meanwhile()
      wait(ms)
      Object.assign(box, { isConnected: false })
      page.active = body
      wait(after)
    }
    it('the first key comes the moment the box goes', () => {
      slow(6_030, undefined, 0)
      expect(press('d')).toBe(true)
    })
    it('the caret is in no box while the send is on its way', () => {
      slow(6_000, () => { page.active = body; wait(4_000); expect(press('d')).toBe(true) })
      expect(press('1')).toBe(true)
    })
    it('he waits for it, then goes on', () => {
      slow(6_000)
      wait(1_500)
      expect(type('dig 1 seed').every(Boolean)).toBe(true)
      wait(rule.GOES_ON_MS + 1)
      expect(press('d')).toBe(false)
    })
    it('he types and presses Enter meanwhile, stops, and goes on when it is gone', () => {
      slow(6_000, () => { type('and dig'); press('Enter') })
      wait(2_000)
      expect(press('d')).toBe(true)
    })
    it('he clicked elsewhere while he waited: the keys are shortcuts', () => {
      slow(2_000, () => click(other))
      expect(press('d')).toBe(false)
    })
    it('a send that failed and gave the box back is not waited for', () => {
      page.active = box
      press('Enter')
      box.readOnly = true
      wait(500)
      box.readOnly = false
      wait(5_000)
      Object.assign(box, { isConnected: false })
      page.active = body
      wait(150)
      expect(press('d')).toBe(false)
    })
  })
  it('a composer that stays open after its send is looked at for a second, no longer', () => {
    page.active = box
    press('Enter')
    wait(1_300)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('Send reached by Tab and pressed by the keyboard', () => {
    page.active = box
    type('done')
    press('Tab')
    page.active = send
    press('Enter')
    page.active = body
    expect(press('d')).toBe(true)
  })
  it('a sentence longer than the time after the send stays one while he types it', () => {
    page.active = box
    press('Enter')
    page.active = body
    expect(type('and then dig over the long bed behind the old shed, all 9 rows of it').every(Boolean)).toBe(true)
    wait(rule.GOES_ON_MS + 1)
    expect(press('1')).toBe(false)
  })
  it.each([
    ['double letters, typed slowly', 'add seeds and dig 12 rows', 700],
    ['a stop to think between any two keys', 'all dd 11 ss xx', 2_500],
  ])('%s', (_name, words, gap) => {
    page.active = box
    press('Enter')
    page.active = body
    expect([...words].map((k) => { wait(gap); return press(k) })).toEqual([...words].map(() => true))
  })
  it.each(['Backspace', 'Enter', '.'])('%s three times asks for no shortcut, and the words after it are words', (k) => {
    page.active = box
    press('Enter')
    page.active = body
    expect([k, k, k, 'd', '1'].map((key) => { wait(200); return press(key) })).toEqual([true, true, true, true, true])
  })
  it('the box goes in the middle of a word with a double letter', () => {
    page.active = box
    type('a')
    page.active = body
    expect(type('dd 111').every(Boolean)).toBe(true)
  })
  it('a held Shift or a chord in between ends nothing, and is no word itself', () => {
    page.active = box
    press('Enter')
    page.active = body
    expect(press('Shift')).toBe(false)
    expect(press('z', { metaKey: true })).toBe(false)
    expect(press('D')).toBe(true)
  })
})

describe('shortcuts as ever', () => {
  const sent = () => { page.active = box; type('done'); press('Enter'); wait(300); page.active = body }
  it('never having typed', () => { expect(press('d')).toBe(false) })
  it('after a pause, a slow send he waited for included', () => { sent(); wait(rule.GOES_ON_MS); expect(press('d')).toBe(false) })
  it('at the third press of the one key he asks for again and again, and from then on', () => {
    sent()
    expect([1, 2, 3, 4].map(() => { wait(400); return press('d') })).toEqual([true, true, false, false])
  })
  it('a key held down is not asked for again and again', () => {
    sent()
    expect([1, 2, 3, 4].map((n) => press('d', { repeat: n > 1 }))).toEqual([true, true, true, true])
  })
  it('after Stop, which sends nothing', () => { click(stop); expect(press('f')).toBe(false) })
  it.each(['Escape', 'Tab', 'ArrowRight', 'Home'])('after %s', (k) => {
    sent()
    expect(press(k)).toBe(false)
    expect(press('d')).toBe(false)
  })
  it('after a click anywhere but on a Send', () => { sent(); click(other); expect(press('d')).toBe(false) })
  it.each(['Escape', 'Tab'])('when %s in the box took the caret out of it', (k) => {
    page.active = box
    type('draft')
    press(k)
    page.active = body
    expect(press('r')).toBe(false)
  })
  it('when a box that only had the caret goes, nothing typed in it', () => {
    page.active = box
    wait(1_000)
    page.active = body
    expect(press('f')).toBe(false)
  })
})
