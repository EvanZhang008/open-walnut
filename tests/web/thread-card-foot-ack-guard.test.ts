/**
 * Guard: a boxed thread card's own Acknowledge (the one it keeps while no box has one, cardAckKept)
 * is the box's Acknowledge, in the card's answer row after the box and before Snooze, never a row of
 * its own (threads_card_boxes, review round 2, state K). With the switch off the card's Acknowledge
 * is today's, untouched.
 *
 * Read from the source: the card kinds are the files that mount ThreadCardBoxes. In each, today's
 * button (data-testid="org-thread-ack") is drawn only `!boxed`, and the boxed one is CardBoxFootAck,
 * drawn only `boxed`, after the card's composer. CardBoxFootAck's key has the class of the box's own
 * Acknowledge. The answer row's key rules (ask-card.css) leave it alone wherever they leave the
 * composer and the tools alone, and the room levels above a chat (top-thread.css) hide it where they
 * hide today's.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no mount. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')
/** The JSX expression `{...}` that opens at `from` (brace counting). */
function exprAt(src: string, from: number): string {
  let depth = 0
  for (let i = from; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(from, i + 1)
  }
  return src.slice(from)
}
/** The innermost `{` expression around index `at` that is a JSX child (starts on its own line). */
function enclosing(src: string, at: number): string {
  for (let i = at; i >= 0; i--) {
    if (src[i] !== '{') continue
    const e = exprAt(src, i)
    if (i + e.length > at && /\n\s*$/.test(src.slice(Math.max(0, i - 200), i))) return e
  }
  return ''
}

/** Files that mount ThreadCardBoxes but are no card of their own: the part of a card they draw, and why it has no Acknowledge. */
const CARD_PARTS: Record<string, string> = {
  // A card waiting on his decision never draws Acknowledge (2026-11-20): its decision box is answered by its choices and field.
  [`${ORG}/thread-card-decision.tsx`]: 'the decision body of the node\'s card (OrgThreads.tsx): a card waiting on his decision',
  [`${ORG}/ThreadDecisionOnly.tsx`]: 'that decision by itself, under the chat card that names its thread',
  // Its Acknowledge is the box's own (thread-card-boxes.tsx org-thread-entry-ack), at that box's foot.
  [`${ORG}/ThreadTimeList.tsx`]: 'one box of a card by itself, a conversation of the Time view: no card foot of its own',
}
/** A file that mounts the boxes: ThreadCardBoxes, or CardDecisionBoxes that the node's card draws them through (one tree, 2026-12-17). */
const BOXES_DOOR = /<(ThreadCardBoxes|CardDecisionBoxes)\b/
const CARD_KINDS = walk('web/src').filter((f) => BOXES_DOOR.test(code(f)) && !CARD_PARTS[f])

describe('a boxed card keeps its own Acknowledge as the box\'s, in the answer row', () => {
  it('finds the card kinds from the source', () => {
    expect(CARD_KINDS.sort()).toEqual([`${ORG}/OrgThreads.tsx`, `${ORG}/PoppedThreadCard.tsx`])
    // A card's part that mounts the boxes draws no Acknowledge of either kind.
    for (const f of Object.keys(CARD_PARTS)) {
      expect(walk('web/src').filter((x) => BOXES_DOOR.test(code(x)))).toContain(f)
      expect(code(f), f).not.toMatch(/data-testid="org-thread-ack"|<CardBoxFootAck\b/)
    }
  })

  for (const f of CARD_KINDS) {
    it(`${path.basename(f)}: today's Acknowledge only unboxed, the box's after the composer only boxed`, () => {
      const src = code(f)
      const today = [...src.matchAll(/data-testid="org-thread-ack"/g)]
      expect(today.length, f).toBeGreaterThan(0)
      for (const m of today) expect(enclosing(src, m.index!), f).toMatch(/^\{!boxed && /)
      const foot = [...src.matchAll(/<CardBoxFootAck\b/g)]
      expect(foot, f).toHaveLength(1)
      expect(enclosing(src, foot[0]!.index!), f).toMatch(/^\{boxed && /)
      // The card of a task below makes its one field once and mounts it at its end (`field`).
      const composer = Math.max(...['<FollowUp ', '<ReplyComposer', '{fieldAtEnd && !toThread && field}'].map((x) => src.lastIndexOf(x, foot[0]!.index!)))
      expect(composer, `${f}: drawn after the card's composer`).toBeGreaterThan(-1)
      expect(src.slice(composer, foot[0]!.index!), `${f}: right after it`).not.toMatch(/data-testid="org-thread-ack"/)
    })
  }

  it('its key is the box\'s own Acknowledge: the same class, no style of its own', () => {
    const boxes = code(`${ORG}/thread-card-boxes.tsx`)
    const fn = boxes.slice(boxes.indexOf('export function CardBoxFootAck'), boxes.indexOf('export function', boxes.indexOf('export function CardBoxFootAck') + 1))
    // The one definition of a message's keys (message-keys.ts), in both.
    for (const [src, id] of [[fn, 'org-thread-ack'], [boxes, 'org-thread-entry-ack']] as const) expect(src, id).toContain(`className={MESSAGE_KEYS.ack} data-testid="${id}"`)
    expect(fn).toMatch(/<span className="org-thread-foot-ack">/)
    // Only its place in the row is set (thread-card-boxes.css), nothing of its look.
    const css = read('web/src/styles/thread-card-boxes.css')
    const own = [...css.matchAll(/([^{}]*\.org-thread-foot-ack[^{}]*)\{([^}]*)\}/g)]
    expect(own.length).toBeGreaterThan(0)
    for (const [, , body] of own) expect(body).not.toMatch(/background|color|border|radius|font|padding|height/)
  })

  it('the answer row\'s key rules leave it alone wherever they leave the composer and tools alone', () => {
    const css = read('web/src/components/actions/ask-card.css')
    const lists = [...css.matchAll(/:not\(:is\(([^)]*\.ask-card-tools[^)]*)\) \*\)/g)].map((m) => m[1]!)
    expect(lists.length).toBeGreaterThan(5)
    for (const l of lists) expect(l, l).toContain('.org-thread-foot-ack')
  })

  it('above a chat, the room levels that hide today\'s Acknowledge hide it too', () => {
    const css = read('web/src/styles/top-thread.css')
    expect(css).toMatch(/\.org-thread-actions > :is\(\.btn, \.org-thread-closed, \.org-thread-foot-ack\)/)
  })
})
