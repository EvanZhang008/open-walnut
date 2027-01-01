/**
 * Where a thread card stands in its column, and where the rows of it start and end (2026-12: after a redesign the cards
 * were narrow, with blank at both sides; the title, the words, the status and the keys of one card stood on different left edges).
 * One measure for every view that draws a card: the Threads lists, the card above a chat, a card in the chat.
 */
import { expect, type Locator } from '@playwright/test'

/** The rows of a card's head, which start on one line. */
const HEAD = { title: '.org-thread-title, .thread-time-head, .chat-thread-card-head', line: '.org-thread-tldr:not(.org-request-about)' }
/** The rows of its messages, which start on one line; his own stand at the right, as in a chat, and only end on one. */
const ROWS = {
  name: '.org-request-title', about: '.org-request-about', words: '.org-request-words', time: '.org-request-foot > .org-request-when',
  /* A card in the chat has one edge for its head and its words. */ chat: '.chat-thread-card-head', handled: '.org-request-fold-key', choices: '[data-testid="org-answer-option"]', question: '[data-testid="org-thread-decision-question"]', said: '[data-testid="chat-thread-card-words"], [data-testid="org-thread-compact-words"]',
}
/** Those of them that run to the end of the message, and its keys: they end on one line. */
const ENDS = { his: '.org-request-said .session-msg-user', words: ROWS.words, keys: '.org-request-foot-end', choices: ROWS.choices }
/** Drawn as a block of its own colour: the block's edge is what he sees. */
const BLOCKS = ['his', 'choices']

interface CardLines { card: string; room: [number, number]; sides: [number, number]; head: Record<string, number>; rows: Record<string, number>; ends: Record<string, number> }

const measure = async (cards: Locator, column: Locator): Promise<CardLines[]> => cards.evaluateAll((all, { col, head, rows, ends, blocks }) => {
  const box = col as HTMLElement, style = getComputedStyle(box), at = box.getBoundingClientRect(), pane = box.parentElement!.getBoundingClientRect()
  const left = at.left + box.clientLeft + parseFloat(style.paddingLeft), right = at.left + box.clientLeft + box.clientWidth - parseFloat(style.paddingRight)
  const round = (n: number) => Math.round(n * 2) / 2
  /** Where the first words, icon or status dot of `el` start, not the empty room before them (a key's own, that its fill takes under the pointer). */
  const start = (el: Element): number => {
    const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange(), at: number[] = Array.from(el.querySelectorAll('svg, i, .status-dot')).filter(seen).map((x) => x.getBoundingClientRect().left)
    while (texts.nextNode()) {
      if (!texts.currentNode.textContent!.trim() || !seen(texts.currentNode.parentElement!)) continue
      range.selectNodeContents(texts.currentNode)
      at.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0.5).map((r) => r.left))
    }
    return Math.min(...at)
  }
  const seen = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(el).visibility !== 'hidden' }
  return all.filter(seen).map((card) => {
    const b = card.getBoundingClientRect()
    const each = (of: Record<string, string>, px: (el: Element, name: string) => number) => Object.fromEntries(Object.entries(of).flatMap(([name, sel]) => Array.from(card.querySelectorAll(sel)).filter(seen).map((el, i) => [`${name} ${i + 1}`, round(px(el, name))] as const).filter(([, n]) => Number.isFinite(n))))
    const starts = (el: Element, name: string) => (blocks.includes(name) ? el.getBoundingClientRect().left : start(el)) - b.left
    return { card: (card.textContent ?? '').replace(/\s+/g, ' ').slice(0, 60), room: [round(b.left - left), round(right - b.right)] as [number, number], sides: [round(b.left - pane.left), round(pane.right - b.right)] as [number, number], head: each(head, starts), rows: each(rows, starts), ends: each(ends, (el) => b.right - el.getBoundingClientRect().right) }
  })
}, { col: (await column.first().elementHandle())!, head: HEAD, rows: ROWS, ends: ENDS, blocks: BLOCKS })

/** What is wrong with each card of `cards` in its `column`, in words. `blank`: how much room a card may leave at each side of the pane the column stands in, px; null: not asked. */
const wrongIn = (all: CardLines[], blank: number | null): string[] => all.flatMap(({ card, room, sides, head, rows, ends }) => {
  const oneEdge = (what: string, of: Record<string, number>) => { const at = Object.values(of); return at.length && Math.max(...at) - Math.min(...at) > 1.5 ? [`${what} on different edges: ${JSON.stringify(of)}`] : [] }
  return [
    ...(room.some((px) => Math.abs(px) > 1.5) ? [`narrower than its column by ${room.join(' and ')} px`] : []),
    ...(blank !== null && (sides.some((px) => px > blank) || Math.abs(sides[0] - sides[1]) > 1.5) ? [`${sides.join(' and ')} px of blank at its sides`] : []),
    ...oneEdge('the head starts', head), ...oneEdge('its rows start', rows), ...oneEdge('its rows end', ends),
  ].map((w) => `"${card}": ${w}`)
})

/** Every card of `cards` fills its column, and its rows start on one line and end on one. `least`: how many rows there must be to read, so an empty page says nothing. */
export async function expectCardLines(cards: Locator, column: Locator, { least, blank = 16.5 }: { least: number; blank?: number | null }): Promise<void> {
  // A list draws the cards he sees in the frame of the press and the others right after (cards-soon.tsx): measured once they are there.
  let all: CardLines[] = []
  await expect.poll(async () => { all = await measure(cards, column); return all.reduce((n, c) => n + Object.keys(c.head).length + Object.keys(c.rows).length, 0) }, { message: 'rows to measure', timeout: 15_000 }).toBeGreaterThanOrEqual(least)
  expect(wrongIn(all, blank)).toEqual([])
}
