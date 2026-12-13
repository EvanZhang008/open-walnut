/**
 * Where a jump puts its target in a session chat (web/src/utils/chat-room.ts): in the room the chat
 * shows rows in, the box less what lies over it. 2026-12-13, the user's chat: a thread's card 445 px
 * tall over the chat's top left a room of 337 px (box 0 to 900, the composer's 118 px under it); a
 * jump to a reply 1188 px tall put the reply's middle in the room's middle, so its first 426 px
 * stood behind the card.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatRoom, jumpBlock, jumpBlockFor, roomMiddleShift } from '../../web/src/utils/chat-room'

const rect = (top: number, height: number) => ({ top, bottom: top + height, height }) as DOMRect
/** A chat box on the page with what lies over its top and bottom as its scroll padding. */
const box = (top: number, height: number, padTop: string, padBottom: string) => {
  const el = { getBoundingClientRect: () => rect(top, height) } as unknown as HTMLElement
  vi.stubGlobal('getComputedStyle', (asked: unknown) => (asked === el ? { scrollPaddingTop: padTop, scrollPaddingBottom: padBottom } : { scrollPaddingTop: '', scrollPaddingBottom: '' }))
  return el
}
afterEach(() => vi.unstubAllGlobals())

describe('the room a chat shows rows in', () => {
  it('is the box less its scroll padding: the card over its top, the composer under it', () => {
    expect(chatRoom(box(0, 900, '445px', '118px'))).toEqual({ top: 445, bottom: 782 })
  })
  it('with no scroll padding said (auto) it is the box; `under` keeps a least room clear at the bottom', () => {
    expect(chatRoom(box(100, 600, 'auto', 'auto'))).toEqual({ top: 100, bottom: 700 })
    expect(chatRoom(box(100, 600, 'auto', '2px'), 8)).toEqual({ top: 100, bottom: 692 })
    expect(chatRoom(box(100, 600, 'auto', '40px'), 8)).toEqual({ top: 100, bottom: 660 })
  })
})

describe('a jump\'s target', () => {
  const room = { top: 445, bottom: 782 }
  it('that fits the room lands in its middle', () => {
    expect(jumpBlockFor(120, room)).toBe('center')
    expect(jumpBlockFor(337, room)).toBe('center')
  })
  it('taller than the room lands with its start at the room\'s top: in the middle its start is behind the card', () => {
    expect(jumpBlockFor(338, room)).toBe('start')
    expect(jumpBlockFor(1188, room)).toBe('start')
  })
  it('is measured against the chat it is drawn in; outside any chat it lands in the middle', () => {
    const chat = box(0, 900, '445px', '118px')
    const row = (height: number, within: HTMLElement | null) => ({ getBoundingClientRect: () => rect(0, height), closest: () => within }) as unknown as Element
    expect(jumpBlock(row(1188, chat))).toBe('start')
    expect(jumpBlock(row(200, chat))).toBe('center')
    expect(jumpBlock(row(1188, null))).toBe('center')
    // The box named by the caller wins over the one the row is in.
    expect(jumpBlock(row(500, null), chat)).toBe('start')
  })
  it('a passage goes to the middle of the room, not of the box', () => {
    // A passage 20 px tall at 200: the room\'s middle is 613.5, the box\'s 450.
    expect(roomMiddleShift({ top: 200, bottom: 220 }, room)).toBe(-403.5)
    expect(roomMiddleShift({ top: 603.5, bottom: 623.5 }, room)).toBe(0)
  })
})
