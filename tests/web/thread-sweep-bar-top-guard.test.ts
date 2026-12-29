/**
 * The bar row of a Threads list (the sweep's count, the list's keys: ThreadListBar.tsx) stays at the
 * top of its list's scroller (web/src/styles/thread-list-bar.css, `position: sticky; top: 0`, on the
 * row marked as the list's bar). A scroller whose top a header is drawn over says how much is covered
 * with `scroll-padding-top` (Threads only: the see-through session header), and a sticky row's top is
 * counted from the scroller's top less that scroll padding (measured in Chromium and in WebKit), so:
 *
 *  - the bar says `top: 0` and nothing else: an offset of its own is added to the scroll padding and
 *    leaves a strip of cards showing between the header and the bar (the first build of this did). The
 *    one other place is a row whose lines do not all fit (`data-tucks`): it stands higher by exactly the
 *    lines that go, and the lines that stay stick inside it from its own padding down, one under the
 *    other, so they start where the bar would and leave no strip;
 *  - every rule that pushes a Threads scroller's content down under a header (`padding-top`) says the
 *    same in `scroll-padding-top`, or the bar slides under that header.
 *
 * The rules are walked from the style sheets: a new one fails here.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const STYLES = join(__dirname, '../../web/src/styles')
/** The scrollers a Threads list is drawn in (OrgThreads.tsx's three hosts). */
const SCROLLERS = ['.org-rail-body', '.session-threads-body', '.threads-only-view']
/** The row while it stays at the top: the one marked as the list's bar (thread-focus.ts LIST_BAR). */
const STICKY = '.thread-list-bar[data-thread-list-bar]'

/** Every rule of a sheet as [selector, body], comments left out (flat sheets: an at-rule's inner rules are found by the same walk). */
function rulesOf(css: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const m of plain.matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.push([m[1]!.trim(), m[2]!])
  return out
}
const valueOf = (body: string, prop: string): string | undefined => new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`).exec(body)?.[1]?.trim()

describe('the bar of a Threads list under a covered top', () => {
  const rules = readdirSync(STYLES).filter((f) => f.endsWith('.css')).flatMap((f) => rulesOf(readFileSync(join(STYLES, f), 'utf8')).map(([sel, body]) => ({ file: f, sel, body })))
  const onScroller = rules.filter((r) => SCROLLERS.some((s) => r.sel.includes(s)))
  const covered = onScroller.filter((r) => valueOf(r.body, 'scroll-padding-top') !== undefined)

  it('finds the rules that cover a Threads scroller\'s top', () => {
    // Threads only under the session header, and the three places that header covers nothing.
    expect(covered.length).toBeGreaterThanOrEqual(4)
    expect(covered.every((r) => r.sel.includes('.threads-only-view'))).toBe(true)
  })

  it('a scroller pushed down under a header says the same to what scrolls into view, and to the bar', () => {
    const pushed = onScroller.filter((r) => valueOf(r.body, 'padding-top') !== undefined)
    expect(pushed.length).toBeGreaterThanOrEqual(4)
    const wrong = pushed.filter((r) => {
      const pad = valueOf(r.body, 'padding-top')!
      const scroll = valueOf(r.body, 'scroll-padding-top')
      // Nothing covered: both 0. Covered: the scroll padding names the same cover.
      return pad === '0' ? scroll !== '0' : !scroll || !scroll.includes(pad)
    }).map((r) => `${r.file}: ${r.sel}`)
    expect(wrong).toEqual([])
  })

  it('the bar keeps to the scroller\'s own top: no offset of its own, in any sheet', () => {
    // The row, and the sweep's own content in it (which had the place before the row was its own element).
    const bars = rules.filter((r) => /\.thread-(?:sweep|list-bar)(?![\w-])/.test(r.sel) && valueOf(r.body, 'top') !== undefined)
    const TUCKED = '.thread-list-bar[data-tucks]'
    expect(bars.map((r) => `${r.file}: ${r.sel} { top: ${valueOf(r.body, 'top')} }`)).toEqual([
      `thread-list-bar.css: ${STICKY} { top: 0 }`,
      `thread-list-bar.css: ${TUCKED} { top: calc(-1 * var(--bar-tucks)) }`,
      `thread-list-bar.css: ${TUCKED}::before { top: var(--bar-pad) }`,
      `thread-list-bar.css: ${TUCKED} > .thread-sweep > .thread-sweep-top { top: var(--bar-pad) }`,
      `thread-list-bar.css: ${TUCKED}:not(.thread-light-bar) > .thread-watch-bar { top: var(--bar-pad) }`,
      `thread-list-bar.css: ${TUCKED} > .thread-list-bar-keys { top: var(--bar-keys) }`,
      `thread-list-bar.css: ${TUCKED}:not([data-tucks-line]) > .thread-list-bar-line { top: calc(var(--bar-pad) + var(--bar-head) + var(--bar-gap)) }`,
    ])
    expect(rules.find((r) => r.sel === STICKY)?.body).toMatch(/position:\s*sticky/)
    // Nothing else of the row or of what is drawn in it takes a place of its own.
    const placed = rules.filter((r) => /\.thread-(?:sweep|list-bar)(?![\w-])/.test(r.sel) && /position:\s*(?:sticky|fixed)/.test(r.body)).map((r) => r.sel)
    expect(placed).toEqual([STICKY, ...bars.slice(2).map((r) => r.sel)])
  })

  /** The one rule that keeps the cards' layers to the parts that hold them (org-threads.css). */
  const keptRule = () => {
    const kept = ['org-threads.css', 'thread-list-bar.css', 'thread-sweep.css', 'thread-keys-below.css'].flatMap((f) => rulesOf(readFileSync(join(STYLES, f), 'utf8')).filter(([, body]) => /isolation:\s*isolate/.test(body)).map(([sel]) => ({ f, sel })))
    return { files: kept.map((k) => k.f), parts: (kept[0]?.sel ?? '').split(',').map((s) => s.trim()) }
  }

  it('the bar is one layer above the list: every part that holds cards keeps the layers its cards raise to itself', () => {
    const sheet = rulesOf(readFileSync(join(STYLES, 'thread-list-bar.css'), 'utf8'))
    expect(sheet.find(([sel]) => sel === STICKY)?.[1]).toMatch(/z-index:\s*1\b/)
    const { files, parts } = keptRule()
    expect(files, 'one rule, beside the dots it serves').toEqual(['org-threads.css'])
    // The cards' own raised layers: each is inside one of the parts named (the groups, a list or a group with no groups around it, the Tree).
    expect(parts).toEqual(['.org-threads > .org-thread-groups', '.org-threads > .org-thread-list', '.org-threads > .org-thread-group', '.org-threads > .org-threads-tree'])
    const raised = rulesOf(readFileSync(join(STYLES, 'org-threads.css'), 'utf8')).filter(([, body]) => /z-index:\s*[1-9]/.test(body)).map(([sel]) => sel)
    // A new raised layer of the list outside a card, a card's list or the dots' layer must be added to the rule above.
    const outside = raised.filter((sel) => !/\.org-thread\b|\.thread-ask-card|\.thread-feed-dot/.test(sel))
    expect(outside).toEqual([])
  })

  it('the cards keep their layers whatever the list draws: never only while its bar is kept at the top', () => {
    // In a narrow list the bar scrolls away with the cards (ThreadListBar.tsx barKeptAtTop). A rule that
    // hung on the kept bar let a card's pinned name (thread-keys-below.css, layer 4) be drawn over the
    // dot at the view's top edge (layer 1), and a tap on the dot opened the name's edit box
    // (2026-12-23, a phone at 390 px; in the page: tests/e2e/browser/thread-feed-top-dot-over-head.spec.ts).
    const { parts } = keptRule()
    expect(parts.length).toBeGreaterThan(0)
    expect(parts.filter((sel) => /:has\(|\[data-|\.is-|@/.test(sel)), 'no condition on the rule').toEqual([])
    // The pinned parts of a card are raised over the dots' layer number: only the rule above keeps them under it.
    const dot = Number(/z-index:\s*(\d+)/.exec(rulesOf(readFileSync(join(STYLES, 'org-threads.css'), 'utf8')).find(([sel]) => sel === '.thread-feed-dot')?.[1] ?? '')?.[1])
    const overs = [...readFileSync(join(STYLES, 'thread-keys-below.css'), 'utf8').matchAll(/--over-[a-z]+:\s*(\d+)/g)].map((m) => Number(m[1]))
    expect(dot).toBe(1)
    expect(Math.max(...overs)).toBeGreaterThan(dot)
  })

  it('the dots of the list\'s own layer stay above the cards and under the bar: that layer keeps nothing to itself and is written before the bar', () => {
    // Kept to itself, the layer would be drawn under the lists of cards written after it: the dot at
    // the view's top edge then sits under a group's head and a press on it folds the group.
    const { parts } = keptRule()
    expect(parts.filter((sel) => sel.includes('thread-feed-layer'))).toEqual([])
    // Same layer as the bar (1): the one written later is drawn on top.
    const list = readFileSync(join(__dirname, '../../web/src/components/org/OrgThreads.tsx'), 'utf8')
    const layer = list.indexOf('<FeedLayer ')
    const bar = list.indexOf('<ThreadListBar ')
    expect(layer).toBeGreaterThan(0)
    expect(bar).toBeGreaterThan(layer)
    expect(list.indexOf('<FeedLayer ', layer + 1), 'one feed layer').toBe(-1)
  })
})
