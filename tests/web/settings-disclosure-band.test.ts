/**
 * A Settings row that opens its details answers the pointer with one band: the row's own, edge to
 * edge, with no corner (the group's card clips it at the card's own corners).
 *
 * 2026-12-23, a sweep of the Settings panes: a hook's row (Settings, Hooks) drew its band with a
 * 4 px corner (`.hook-row-disclose`, the button that fills the row), beside the square band of the
 * disclosure rows of every other pane (`.settings-disclosure-row`).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

/** The classes of a Settings row's click area that opens its details. */
const DISCLOSURE = ['settings-disclosure-row', 'hook-row-disclose']

describe('a Settings row that opens its details has one band under the pointer', () => {
  it('no stylesheet gives the row\'s click area a corner of its own', () => {
    const own: string[] = []
    for (const file of walk(WEB_SRC, ['.css']).sort()) {
      const rel = path.relative(WEB_SRC, file)
      for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) {
        if (d.prop !== 'border-radius') continue
        for (const sel of d.selectors) {
          const last = sel.trim().split(/[\s>+~]+/).pop() ?? ''
          if (DISCLOSURE.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(last))) own.push(`${rel}:${d.line} ${sel} { border-radius: ${d.value} }`)
        }
      }
    }
    expect(own).toEqual([])
  })

  it('both draw the same fill under the pointer', () => {
    const fills = new Map<string, string>()
    for (const file of walk(WEB_SRC, ['.css']).sort()) {
      const rel = path.relative(WEB_SRC, file)
      for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) {
        if (d.prop !== 'background' && d.prop !== 'background-color') continue
        for (const sel of d.selectors) {
          const c = DISCLOSURE.find((x) => new RegExp(`\\.${x}:hover$`).test(sel.trim()))
          if (c) fills.set(c, d.value.trim())
        }
      }
    }
    expect([...fills.keys()].sort()).toEqual([...DISCLOSURE].sort())
    expect(new Set(fills.values()).size).toBe(1)
  })
})
