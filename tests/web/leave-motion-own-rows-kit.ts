/**
 * What the linkedom tests of his own rows share (tests/web/leave-motion-own-rows.test.ts,
 * tests/web/leave-motion-own-rows-glide.test.ts): the rows of tests/web/thread-ack-rows.ts as
 * elements, a card with two answers he can acknowledge alone, a list in its root, and the steps of a
 * close (web/src/components/org/leave-motion.ts) on the page of tests/web/leave-motion-dom.ts.
 */
import { expect } from 'vitest'
import { FADE_AT_MS, FLIP_AHEAD_MS, coverMs } from '../../web/src/components/org/close-motion'
import { dom, frames, list, page, runTimers } from './leave-motion-dom'
import { ACK_ROWS, type AckRowKind } from './thread-ack-rows'

const { document } = dom
export const COVER = coverMs()
/** The clock that lets a copy leave the flow: with no still hold left to wait out, as short as can be (armFlip). */
export const FLIP_AT = Math.max(0, FADE_AT_MS - FLIP_AHEAD_MS)

/** Every row of one kind, by its file and name. */
export const membersOf = (kind: AckRowKind) => Object.entries(ACK_ROWS).flatMap(([file, rows]) => Object.entries(rows).filter(([, r]) => r.kind === kind).map(([name]) => ({ file: file.split('/').at(-1)!, name })))

/** An element standing for a row of the table: its test id, its tag and class, or a component's own box. */
export function rowOf(name: string): HTMLElement {
  const [tag, cls] = /^[a-z]+(\.|$)/.test(name) ? name.split('.') : ['div', undefined]
  const el = document.createElement(tag!) as unknown as HTMLElement
  if (cls) el.className = cls
  else if (name.startsWith('org-')) el.setAttribute('data-testid', name)
  else el.setAttribute('data-member', name)
  return el
}

/** A card with two answers he can acknowledge alone, each with its own Acknowledge, in a list of three cards. */
export function cardWithAnswers(prefix: string) {
  const ul = list(3, prefix)
  const card = ul.children[0] as HTMLElement
  card.textContent = ''
  const ol = document.createElement('ol')
  for (let k = 0; k < 2; k++) {
    const li = document.createElement('li')
    li.setAttribute('data-testid', 'org-thread-entry')
    li.setAttribute('data-entry', `e${k}`)
    li.setAttribute('data-ack-id', `m${k}`)
    const ack = document.createElement('button')
    ack.setAttribute('data-testid', 'org-thread-entry-ack')
    li.appendChild(ack)
    ol.appendChild(li)
  }
  card.appendChild(ol)
  return { ul, card, ol }
}

/** A list of cards in its root, the way the lists draw them (a group's list in the list's root). */
export function listInRoot(prefix: string, n = 4) {
  const ul = list(n, prefix)
  const root = document.createElement('div')
  document.getElementById('app')!.appendChild(root)
  root.appendChild(ul)
  return { root: root as unknown as HTMLElement, ul }
}

export const leaving = (root: Element) => root.querySelector('[data-leaving][data-testid^="thread"]') as HTMLElement | null
export const hidden = (el: HTMLElement) => el.style.display === 'none'

/** The flip's clock runs out (no flip while a row of his waits), then the cover: the copy leaves the flow. */
export async function toCover(copy: HTMLElement): Promise<void> {
  await runTimers((ms) => ms === FLIP_AT)
  expect(copy.style.position, 'no early flip while a row of his waits').not.toBe('absolute')
  await runTimers((ms) => ms === COVER)
}

/** Nothing is left hidden or kept anywhere in the list, and no copy. */
export function nothingLeft(): void {
  const app = document.getElementById('app')!
  expect(app.querySelectorAll('[data-leaving]').length, 'no copy and no row kept as it stood').toBe(0)
  expect(Array.from(app.querySelectorAll<HTMLElement>('*')).filter(hidden).map((el) => el.outerHTML), 'nothing hidden').toEqual([])
}

export async function endAll(): Promise<void> {
  for (let i = 0; i < 6; i++) { for (const a of page.played) if (!a.paused && !a.cancelled) a.done(); await frames() }
}
