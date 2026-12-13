/**
 * The room a session chat's rows are read in, and where a jump puts its target in it.
 *
 * The chat box runs on under what lies over it: the header's glass, a thread's card floating
 * below the header, the composer. The styles say how much, as the box's scroll padding
 * (chat-reading.css, session-scroll-glass.css), which is where the browser's own
 * `scrollIntoView` stops too. A target that fits the room lands in its middle. One taller than
 * the room, put in the middle, starts above the room: behind the card (2026-12-13, the user's
 * chat: a card 445 px tall left a room of 337 px, and a reply 1188 px tall jumped to showed its
 * middle, its first 426 px behind the card). It lands with its start at the room's top instead.
 */

/** A top and a bottom edge, in viewport pixels. */
export interface Edges { top: number; bottom: number }

/** The room of chat box `el`: the box less its scroll padding. `under`: the least kept clear at its bottom. */
export function chatRoom(el: HTMLElement, under = 0): Edges {
  const box = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const px = (v: string) => parseFloat(v) || 0;
  return { top: box.top + px(cs.scrollPaddingTop), bottom: box.bottom - Math.max(px(cs.scrollPaddingBottom), under) };
}

/** How a jump lands a target `height` px tall: the room's middle when it fits there, else its start at the room's top. */
export function jumpBlockFor(height: number, room: Edges): 'center' | 'start' {
  return height > room.bottom - room.top ? 'start' : 'center';
}

/** `jumpBlockFor` for `target` in chat box `box` (left out: the chat it is drawn in; none: the middle). */
export function jumpBlock(target: Element, box: HTMLElement | null = target.closest<HTMLElement>('.session-history')): 'center' | 'start' {
  return box ? jumpBlockFor(target.getBoundingClientRect().height, chatRoom(box)) : 'center';
}

/** How far the box scrolls for `passage` to stand in the middle of the room (never of the box: its top part lies under a card). */
export function roomMiddleShift(passage: Edges, room: Edges): number {
  return (passage.top + passage.bottom) / 2 - (room.top + room.bottom) / 2;
}
