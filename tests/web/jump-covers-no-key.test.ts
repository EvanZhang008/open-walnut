/**
 * The chat's round arrow never lies over what he presses (web/src/components/sessions/PhoneTimelinePills.tsx coversKey): a key or
 * a field of a thread's card, at any width, and on a phone an unanswered prompt card. A card's words may run under it, as the
 * chat's do. linkedom lays nothing out, so each box is given here. Invented garden data.
 */
import { parseHTML } from 'linkedom'
import { describe, expect, it } from 'vitest'
import { coversKey } from '../../web/src/components/sessions/PhoneTimelinePills'

type Box = [left: number, top: number, width: number, height: number]
const place = <E extends Element>(el: E, [left, top, width, height]: Box): E => {
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) })
  return el
}
/** A chat with the arrow at 173..217 by 400..444 and `html` beside it; each element's box from its data-box. */
function chat(html: string, arrowBox: Box = [173, 400, 44, 44]) {
  const { document } = parseHTML(`<html><body><div id="chat">${html}<button id="arrow"></button></div></body></html>`)
  for (const el of document.querySelectorAll('[data-box]')) place(el, el.getAttribute('data-box')!.split(' ').map(Number) as Box)
  const arrow = place(document.querySelector('#arrow')! as Element, arrowBox)
  return (phone: boolean) => coversKey(arrow, document.querySelector('#chat')!, phone)
}
const card = (inner: string) => `<section data-testid="chat-thread-card" data-box="16 100 326 400"><p data-box="28 380 300 90">Water the beds at dawn.</p>${inner}</section>`

describe('the arrow over a thread\'s card', () => {
  it.each([
    ['a key', '<button data-box="196 420 56 28">Reply</button>'],
    ['his Reply field', '<textarea data-box="28 410 260 40"></textarea>'],
  ])('%s under it: covers, on a phone and in a narrow chat alike', (_name, key) => {
    const covers = chat(card(key))
    expect([covers(true), covers(false)]).toEqual([true, true])
  })

  it('its words alone, or a key beside it: the arrow stays', () => {
    expect(chat(card(''))(true)).toBe(false)
    expect(chat(card('<button data-box="260 420 60 28">Acknowledge</button>'))(true)).toBe(false)
    expect(chat(card('<button data-box="196 300 56 28">Reply</button>'))(true)).toBe(false)
  })

  it('a key that is no card\'s is the chat\'s own: the arrow stays', () => {
    expect(chat('<button data-box="180 410 56 28">MD</button>')(true)).toBe(false)
  })
})

it('an unanswered prompt card counts whole, and on a phone alone', () => {
  const covers = chat('<div data-prompt-pending="true" data-box="16 380 326 120"></div>')
  expect([covers(true), covers(false)]).toEqual([true, false])
})

it('an arrow with no box covers nothing', () => {
  expect(chat(card('<button data-box="0 0 400 800">Reply</button>'), [0, 0, 0, 0])(true)).toBe(false)
})
