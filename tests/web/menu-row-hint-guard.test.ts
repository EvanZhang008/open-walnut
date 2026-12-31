/**
 * A menu row's hint (`task-kebab-group-hint`: the quiet words that say what a closed row holds, or
 * where a task stands) is a part of the row itself: a child of the row's button, beside its label.
 * There it takes the row's free room, stands at the right before the chevron, and is the one cut
 * when the two do not fit (session-kebab-groups.css).
 *
 * Written inside the label it is drawn as more words of the label, right after them, so two rows of
 * one menu say the same kind of thing in two places: one at the row's right edge, one beside the name.
 *
 * What this reads (web/src, comments removed): every element with the hint's class, whose parent
 * must be the row (`task-kebab-item`). What it cannot see: a hint whose class is built from a
 * variable, and what the scan itself cannot see (key-row-scan.ts).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walk } from './css-scan'
import { className, elements, has } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')
const HINT = 'task-kebab-group-hint'
const ROW = 'task-kebab-item'

/** Lines of every hint of a source, and of those whose parent is not the row. */
export function menuRowHints(src: string): { all: number[]; stray: number[] } {
  const hints = elements(src).filter((el) => has(className(el.attrs), HINT))
  return {
    all: hints.map((el) => el.line),
    stray: hints.filter((el) => !el.parent || !has(className(el.parent.attrs), ROW)).map((el) => el.line),
  }
}

describe("a menu row's hint is a part of the row, beside its label", () => {
  it('the scan catches a hint written inside a label and passes one beside it', () => {
    const inside = '<button className="task-kebab-item task-kebab-team-toggle">\n<span className="task-kebab-team-label">{name}<span className="task-kebab-group-hint"> on {place}</span></span>\n</button>'
    expect(menuRowHints(inside)).toEqual({ all: [2], stray: [2] })
    const beside = '<button className="task-kebab-item task-kebab-group-toggle">\n<span className={`task-kebab-group-label${hint ? \' with-hint\' : \'\'}`}>{label}</span>\n{hint && <span className="task-kebab-group-hint">{hint}</span>}\n</button>'
    expect(menuRowHints(beside)).toEqual({ all: [3], stray: [] })
    // A class that only starts with the hint's name is another thing.
    expect(menuRowHints('<div><span className="task-kebab-group-hint-old">x</span></div>')).toEqual({ all: [], stray: [] })
  })

  it('every menu row hint of web/src stands in its row, beside the label', () => {
    const files = walk(join(ROOT, 'web', 'src'), ['.tsx'])
    expect(files.length, 'the scan sees the components it guards').toBeGreaterThan(500)
    let seen = 0
    const hits: string[] = []
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      if (!src.includes(HINT)) continue
      const { all, stray } = menuRowHints(src)
      seen += all.length
      for (const line of stray) hits.push(`${relative(ROOT, f)}:${line}: a hint that is not a child of its row`)
    }
    expect(seen, 'the scan sees the hints it guards').toBeGreaterThanOrEqual(2)
    expect(hits).toEqual([])
  })
})
