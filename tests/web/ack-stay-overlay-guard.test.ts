/**
 * The greyed stay is only a look over the card or box he pressed (experiment threads_ack_stays): it
 * never changes a height (2026-12-08, the user: the grey only an overlay on the part he pressed). Every
 * surface that draws a stay reaches its look through the same two attributes (useAckStay.tsx
 * ackStayAttrs, useBoxStay: tests/web/ack-stay-guard.test.ts), so the rule is held where the look is:
 *  - every CSS rule that styles a greyed card or box (`[data-ack-stay]`, `[data-ack-stay-box]`) sets
 *    only colour, ground, outline colour, visibility and pointer properties (its controls hidden with
 *    their room kept), never one that lays out a box (display, a size, a space, a font);
 *  - its label ("Acknowledged", "Followed up", "Moved to ...") is drawn out of the flow
 *    (`position: absolute`) in the room of the controls it stands in for, never as a new row. One
 *    exception, written under the label's own name so it is not a rule on the greyed box: in a box's
 *    foot of a list's card the label takes the place of the Acknowledge and menu in the foot's flow
 *    (thread-ack-stay.css, "A box's foot"), so it can never cover the box's time; the foot's height is
 *    held there by the browser (tests/e2e/browser/thread-box-clear.spec.ts, at every width).
 *  - with threads_keys_below a card's rows close up over the part that is gone (2026-12-23, the user of an
 *    empty 110 px and 175 px beside his field: no holes): `display: none` on a part of a row that keeps its
 *    height by the parts left in it (IN_ROW), no other property.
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
const IN_ROW = /^\.org-thread\.is-keys-below\[data-ack-stay\](?::not\(\[data-ack-gone\]\))? .*> (\.org-conversation-status|:is\(\.org-thread-entry-ack, \.org-thread-box-menu\)|\.org-thread-ack-all)$/
const inRow = (r: Rule): boolean => r.props.every(([k, v]) => k === 'display' && v === 'none') && r.selector.split(/,\s*(?=\.org-thread)(?![^(]*\))/).every((s) => IN_ROW.test(s.trim()))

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
      if (OWN_PARTS.test(r.selector) || inRow(r)) continue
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
    const hidden = stay.filter((r) => !OWN_PARTS.test(r.selector) && !inRow(r)).flatMap((r) => r.props.filter(([k]) => k === 'visibility' || k === 'display').map(([k, v]) => `${k}: ${v}`))
    expect(hidden).toContain('visibility: hidden')
    expect(hidden.filter((d) => d.startsWith('display'))).toEqual([])
  })

  it('its label is drawn out of the flow, in the room of the controls it stands in for', () => {
    const label = stay.find((r) => /\.thread-ack-stay-label\s*$/.test(r.selector))
    expect(label, 'the label\'s own rule').toBeTruthy()
    expect(label!.props).toContainEqual(['position', 'absolute'])
    // "Moved to ..." (leave-motion-stay.ts) is the same label, its own class beside it.
    expect(fs.readFileSync('web/src/components/org/leave-motion-stay.ts', 'utf8')).toMatch(/label\.className = 'thread-ack-stay-label /)
  })
})
