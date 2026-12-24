/**
 * What is lifted while it is dragged casts one shadow: `--drag-shadow` (standard.md, "Depth").
 *
 * 2026-12-24, the UI audit: ten rules drew a dragged thing's lift nine ways. A pinned task card
 * 0 4px 12px at 0.15, a pinned group 0 6px 18px at 0.22, a task row 0 8px 24px at 0.15, a group of
 * rows two layers, a Kanban card 0 8px 24px at 0.18, a Home board card the same at 0.2, a Watching
 * row 0 4px 14px at 0.16, a calendar event and its cursor chip 0 6px 18px at 0.28, a calendar rail
 * chip 0 8px 24px at 0.22.
 *
 * The class: a rule whose selector names a dragged thing (a class holding drag-overlay,
 * drag-preview, dragging, drag-cursor, move-ghost or chip-overlay) and that declares a
 * `box-shadow` with a blur. Its value is `var(--drag-shadow)`, or the rule is in OWN with why.
 *
 * What it cannot see: a lift drawn with `filter: drop-shadow()`, a dragged thing whose class says
 * nothing of the drag, and a shadow set from script.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const DRAGGED = /drag-overlay|drag-preview|dragging|drag-cursor|move-ghost|chip-overlay/
const TOKEN = 'var(--drag-shadow)'

/** `file: selectors` of a rule that names a dragged thing and keeps a shadow of its own, and why. */
const OWN: Record<string, string> = {
  'styles/board-kanban.css: .board-kanban .kanban-card, .kanban-drag-overlay .kanban-card, .kanban-card-detail': "the card's own shadow at rest, which the lifted copy starts from; its lift is the next rule's",
  'styles/board-kanban.css: .board-kanban .kanban-lanes.is-dragging .kanban-card:not(.is-placeholder):not(.kanban-card-pending):hover': 'the other cards keep their resting shadow under the pointer while one is dragged',
  'styles/globals.css: .cal-move-ghost-copy::after': "the copy mark on a moved event: a badge's own 1 px lift, not the event's",
  'styles/org-threads.css: .org-thread[data-copy="watching"].is-dragging': "a thread card in the Threads sheets (--shadow-md): its owner's to move",
}

const clean = (v: string) => v.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()
/** A ring or an inset line (no blur), or no shadow at all: not a lift. */
const noLift = (v: string) => v === 'none' || v.split(/,(?![^(]*\))/).every((layer) => /^(inset\s+)?0 0 0 [\d.]+px\b/.test(layer.trim()) || /^inset\b/.test(layer.trim()))

/** `file: selectors { box-shadow }` of every dragged thing that does not cast the one shadow. */
export function otherDragShadows(sheets: [string, string][]): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const [rel, text] of sheets) {
    for (const d of scanCss(rel, text)) {
      if (d.prop !== 'box-shadow') continue
      const selectors = d.selectors.map((s) => s.trim())
      if (!selectors.some((s) => DRAGGED.test(s))) continue
      const value = clean(d.value)
      if (value === TOKEN || noLift(value)) continue
      out.push({ key: `${rel}: ${selectors.join(', ')}`, value })
    }
  }
  return out
}

describe('what is dragged casts one shadow', () => {
  const sheets = walk(WEB_SRC, ['.css']).sort().map((f) => [path.relative(WEB_SRC, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8')] as [string, string])
  const found = otherDragShadows(sheets)

  it('finds a lift of its own, and passes the token, a ring and no shadow', () => {
    expect(otherDragShadows([['a.css', '.row-dragging { box-shadow: 0 4px 12px rgba(0,0,0,0.15); }']])).toEqual([{ key: 'a.css: .row-dragging', value: '0 4px 12px rgba(0,0,0,0.15)' }])
    expect(otherDragShadows([['a.css', '.x, .card-drag-preview { box-shadow: var(--shadow-md); }']])).toEqual([{ key: 'a.css: .x, .card-drag-preview', value: 'var(--shadow-md)' }])
    expect(otherDragShadows([['a.css', '.row-dragging { box-shadow: var(--drag-shadow); }\n.bar.is-dragging-over { box-shadow: inset 0 0 0 2px var(--accent); }\n.card-drag-overlay { box-shadow: none; }\n.card { box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3); }']])).toEqual([])
  })

  it('the token is one shadow, declared once', () => {
    const decls = sheets.flatMap(([rel, text]) => scanCss(rel, text).filter((d) => d.prop === '--drag-shadow').map((d) => `${rel}: ${clean(d.value)}`))
    expect(decls).toEqual(['styles/globals.css: 0 8px 24px rgba(0, 0, 0, 0.18)'])
    const uses = sheets.flatMap(([rel, text]) => scanCss(rel, text)).filter((d) => d.prop === 'box-shadow' && clean(d.value) === TOKEN)
    expect(uses.length).toBeGreaterThanOrEqual(10)
  })

  it('no dragged thing casts a shadow of its own', () => {
    expect(found.filter((f) => !(f.key in OWN)).map((f) => `${f.key} { box-shadow: ${f.value} }`), 'A thing lifted while dragged casts var(--drag-shadow), or its rule is listed in OWN with why').toEqual([])
  })

  it('every listed shadow of its own is still drawn', () => {
    const keys = found.map((f) => f.key)
    expect(Object.keys(OWN).filter((key) => !keys.includes(key)), 'it casts the one shadow now, or is gone: take it off the list').toEqual([])
  })
})
