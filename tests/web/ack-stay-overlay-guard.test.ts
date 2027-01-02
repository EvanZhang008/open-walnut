/**
 * The greyed stay is only a look over the card or box the user pressed (experiment threads_ack_stays):
 * it never changes a height. Every
 * surface that draws a stay reaches its look through the same two attributes (useAckStay.tsx
 * ackStayAttrs, useBoxStay: tests/web/ack-stay-guard.test.ts), so the rule is held where the look is:
 *  - every CSS rule that styles a greyed card or box (`[data-ack-stay]`, `[data-ack-stay-box]`) sets
 *    only colour, ground, outline colour, visibility and pointer properties (its controls hidden with
 *    their room kept), never one that lays out a box (display, a size, a space, a font);
 *  - its label ("Acknowledged", "Replied", "Moved to ...") is drawn out of the flow
 *    (`position: absolute`) in the room of the controls it stands in for, never as a new row. One
 *    exception, written under the label's own name so it is not a rule on the greyed box: in a box's
 *    foot of a list's card the label takes the place of the Acknowledge and menu in the foot's flow
 *    (thread-ack-stay.css, "A box's foot"), so it can never cover the box's time; the foot's height is
 *    held there by the browser (tests/e2e/browser/thread-box-clear.spec.ts, at every width).
 *  - with threads_keys_below a card's rows close up over the part that is gone, so no empty space is left
 *    (2026-12-23: 110 px and 175 px stood empty beside the field): `display: none` on a part of a row that keeps its
 *    height by the parts left in it (IN_ROW), no other property.
 *  - a card's one line (its row in the Tree, a card folded in the List) shares its ONE row between its words and the
 *    label that stands in it (IN_LINE): how wide each is, never how tall the row is
 *    (tests/e2e/browser/thread-tree-rows-fit.spec.ts measures the row as tall as it was, at every width).
 *  - a label in the flow is listed by its selector with what proves its card keeps its height (IN_FLOW).
 * A new rule on a greyed card that sets another property fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** Every CSS file the web builds: the styles folder, the popout, the apps, a component's own (review M4). */
const ROOT = 'web/src'
function cssFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? cssFiles(path.join(dir, d.name)) : d.name.endsWith('.css') ? [path.join(dir, d.name)] : []))
}
const STAY = /\[data-ack-stay(?:-box)?\]/
/** Its own label (and what is in it), the group head's count and the line a refused key leaves (it comes with that press) are laid out by their own rules: out of the flow, in the head, or under the key. */
const OWN_PARTS = /\.thread-ack-stay-label|\.thread-ack-stay-head|\.thread-ack-stay-ring|\.org-thread-write-failed/
/** What a greyed card or box may set: how it looks, never where or how big it is. */
const LOOK = /^(--[\w-]+|color|background(-color)?|border-color|box-shadow|opacity|visibility|pointer-events|cursor|filter)$/
/** Parts of a row of a card with its keys at the bottom that may go: its status, its read keys, the card's black key and what stood for it. */
const IN_ROW = /^\.org-thread\.is-keys-below\[data-ack-stay\](?::not\(\[data-ack-gone\]\))? .*> (\.org-conversation-status|\.org-thread-entry-ack|\.org-thread-box-menu|\.org-thread-ack-all)$/
const inRow = (r: Rule): boolean => r.props.every(([k, v]) => k === 'display' && v === 'none') && r.selector.split(/,\s*(?=\.org-thread)(?![^(]*\))/).every((s) => IN_ROW.test(s.trim()))
/**
 * A greyed line's words and title give the label standing in their row a share of its width (thread-keys-below.css,
 * "A greyed row"): the row is one line with or without the label, nothing wraps, so only widths change. On a live row
 * the same shares would stretch the title over the room its time and Show stand in, so the rule cannot be the row's
 * own. Its height is held by tests/e2e/browser/thread-tree-rows-fit.spec.ts. This selector and these two properties only.
 */
const IN_LINE = { selector: '.org-thread-folded[data-ack-stay-box] > .top-thread-line > :is(.org-thread-folded-words, .top-thread-line-title)', props: ['flex', 'min-width'] }
const inLine = (r: Rule): boolean => r.selector === IN_LINE.selector && r.props.every(([k]) => IN_LINE.props.includes(k))
/**
 * The card's own last row, whose keys go (IN_ROW), stays as tall as it stood at his press: the one rule here that keeps a height, for without
 * it every card under it moved up (2026-12-27: 32 px where its keys took two lines). The height is the row's own, read before the press
 * (keys-below.ts useKeysFoot); held by tests/e2e/browser/thread-card-ack-all.spec.ts. These two properties only.
 */
const IN_FOOT = { selector: /^\.org-thread\.is-keys-below\.is-keys-below\[data-ack-stay\] > :is\(\.org-thread-actions, \.ask-card-answer\)/, props: { 'min-height': 'var(--keys-row, 0px)', 'align-content': 'flex-start' } as Record<string, string> }
const inFoot = (r: Rule): boolean => IN_FOOT.selector.test(r.selector) && r.props.every(([k, v]) => IN_FOOT.props[k] === v)
/**
 * In a low room above a chat a sent tick list's Send goes, and its row is the options': the card has a height of its own there and the options
 * scroll in what is left of it, so nothing over, under or beside them moves. Held by tests/e2e/browser/top-card-half.spec.ts.
 */
const IN_TOP = /^\.session-top:is\(\[data-room="lean"\], \[data-room="min"\], \[data-room="box"\]\) \.top-thread-list :is\(\.thread-light\[data-ack-stay\], \.thread-light \[data-ack-stay-box\]\) \.light-choices (?:\.light-send)+$/
const inTop = (r: Rule): boolean => IN_TOP.test(r.selector) && r.props.every(([k, v]) => k === 'display' && v === 'none')
/**
 * The labels drawn in the flow, by the selector of their rule: why, and what proves the card keeps its height.
 * Any other rule that places a greyed card's or box's label places it out of the flow (`position: absolute`).
 */
const IN_FLOW: Record<string, string> = {
  // A card's one line: the label is in the line's own row between its words and Show, one key tall (24 px, the rule after it); the row as tall as it was: tests/e2e/browser/thread-tree-rows-fit.spec.ts.
  '.org-thread-folded[data-ack-stay-box] > .top-thread-line > .thread-ack-stay-label': 'web/src/styles/thread-keys-below.css',
  // The card in a chat (another task's file): no Acknowledge's room is kept there for the label to stand over, so it stands in the row's flow, one key tall; the row keeps its height: tests/e2e/browser/chat-thread-card-grey-now.spec.ts.
  '.chat-thread-card[data-ack-stay-box] .chat-thread-card-stay > .thread-ack-stay-label': 'web/src/styles/chat-thread-card.css',
}

type Rule = { file: string; selector: string; props: Array<[string, string]> }
function rules(): Rule[] {
  const out: Rule[] = []
  for (const f of cssFiles(ROOT)) {
    const css = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const props = m[2]!.split(';').map((d) => d.split(':')).filter((d) => d.length >= 2).map(([k, ...v]) => [k!.trim(), v.join(':').trim()] as [string, string])
      out.push({ file: f, selector: m[1]!.trim(), props })
    }
  }
  return out
}

describe('the greyed stay is only a look over what he pressed', () => {
  const all = rules()
  const stay = all.filter((r) => STAY.test(r.selector))

  it('finds the stay\'s rules, reading every folder the web keeps CSS in', () => {
    expect(stay.length).toBeGreaterThan(5)
    const dirs = new Set(all.map((r) => path.dirname(r.file)))
    for (const d of ['web/src/styles', 'web/src/popout', 'web/src/apps/mail']) expect(dirs.has(d), d).toBe(true)
  })

  it('no rule on a greyed card or box lays out a box: its height and every row below stay as they were', () => {
    const bad: string[] = []
    for (const r of stay) {
      // The label and what is inside it are drawn out of the flow (the last test holds that).
      if (OWN_PARTS.test(r.selector) || inRow(r) || inLine(r) || inFoot(r) || inTop(r)) continue
      for (const [k, v] of r.props) {
        // Kept out of the way as it stands: relative only places what is drawn over it.
        if (k === 'position' && v === 'relative') continue
        // No fade of its own: the new look is there at once, and nothing moves.
        if (k === 'transition' && v === 'none') continue
        if (!LOOK.test(k)) bad.push(`${r.file}: ${r.selector} { ${k}: ${v} }`)
      }
    }
    expect(bad).toEqual([])
  })

  it('its controls are hidden with their room kept, never taken out of the flow', () => {
    const hidden = stay.filter((r) => !OWN_PARTS.test(r.selector) && !inRow(r) && !inTop(r)).flatMap((r) => r.props.filter(([k]) => k === 'visibility' || k === 'display').map(([k, v]) => `${k}: ${v}`))
    expect(hidden).toContain('visibility: hidden')
    expect(hidden.filter((d) => d.startsWith('display'))).toEqual([])
  })

  it('its label is drawn out of the flow, in the room of the controls it stands in for', () => {
    // Every rule that places the label of a greyed card or box, not only the first one written (2026-12-23: a rule in
    // another file came first in the read and the test judged that one alone).
    // The word inside a label drawn as a slot of keys is a part of that label (`.is-slot > .thread-ack-stay-label`), placed by the slot: no label of a card.
    const part = (sel: string): boolean => (sel.match(/\.thread-ack-stay-label/g) ?? []).length > 1
    const placed = stay.filter((r) => /\.thread-ack-stay-label\s*$/.test(r.selector) && !part(r.selector) && r.props.some(([k]) => k === 'position'))
    expect(placed.some((r) => r.props.some(([k, v]) => k === 'position' && v === 'absolute')), 'the label\'s own rule').toBe(true)
    const inFlow = placed.filter((r) => !r.props.some(([k, v]) => k === 'position' && v === 'absolute'))
    expect(inFlow.filter((r) => IN_FLOW[r.selector] !== r.file).map((r) => `${r.file}: ${r.selector}`), 'a label in the flow that IN_FLOW does not name').toEqual([])
    // No entry outlives its rule.
    expect(Object.keys(IN_FLOW).filter((sel) => !inFlow.some((r) => r.selector === sel)), 'IN_FLOW names a rule that is gone').toEqual([])
    expect(stay.some(inLine), 'IN_LINE names a rule that is gone').toBe(true)
    // "Moved to ..." (leave-motion-stay.ts) is the same label, its own class beside it.
    expect(fs.readFileSync('web/src/components/org/leave-motion-stay.ts', 'utf8')).toMatch(/label\.className = 'thread-ack-stay-label /)
  })
})
