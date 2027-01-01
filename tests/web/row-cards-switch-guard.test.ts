/**
 * Guard: every task list's cards under a row follow "Show thread cards" (experiment
 * task_list_cards_hidden, web/src/components/actions/RowAsks.tsx). Since 2026-12-17 the cards are
 * hidden by default, on Home's list too, and show only once the user turns them on.
 *
 * Read from the source:
 *   1. RowAsks itself draws nothing while the cards are hidden, and no module exports a check of a
 *      row's asks that skips the switch (useRowCards.ts: only useRowHasAsks).
 *   2. Every holder under a row (`...-actions-below" data-asks-for`) in web/src is a RowAsks mount
 *      whose condition is a value read from useRowHasAsks in the same component, or is listed below
 *      with why it is no card. A new list that draws cards under its rows fails here until it does.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ROW_ASKS = 'web/src/components/actions/RowAsks.tsx'
const SWITCH = 'web/src/components/actions/useRowCards.ts'
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
const walk = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
/** The source with comments left out, so a mention in a comment is no mount. */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n')

/** Holders under a row that draw no card, with why. */
const NOT_CARDS: Record<string, RegExp> = {
  // A search list folds a row's asks to one line with a Show button (SearchAskLine): the results scan.
  'web/src/components/tasks/TodoPanel.tsx': /data-asks-for=\{task\.id\}><SearchAskLine task=\{task\} \/>/,
  // The folded line's own card, drawn only after its Show button is pressed.
  'web/src/components/tasks/SearchAskLine.tsx': /className="search-ask-actions-below" data-asks-for=\{task\.id\}><ActionNeeded task=\{task\} \/>/,
}

describe('every list row\'s cards follow "Show thread cards"', () => {
  it('RowAsks draws nothing while they are hidden, and exports no check that skips the switch', () => {
    const exportsOf = (src: string) => [...src.matchAll(/export (?:function|const) (\w+)/g)].map((m) => m[1]).sort()
    const card = code(ROW_ASKS)
    expect(card).toMatch(/if \(!useRowCardsSwitch\(\)\.shown\) return null;/)
    expect(exportsOf(card)).toEqual(['RowAsks'])
    // The cards themselves have two mounts: a list's row, behind the switch, and a plugin's page, which
    // draws a task's asks beside the thing it is about and is no list of rows.
    expect(walk('web/src').filter((f) => /<TaskAsks\b/.test(code(f))).sort()).toEqual([ROW_ASKS, 'web/src/plugins/views.tsx'])
    const src = code(SWITCH)
    expect(exportsOf(src)).toEqual(['useRowCardsSwitch', 'useRowHasAsks'])
    expect(src).toMatch(/export function useRowHasAsks\(task: Task, isDone: boolean\): boolean \{\n\s*return useRowCardsSwitch\(\)\.shown && hasAsks\(task, isDone\);/)
  })

  const files = walk('web/src').filter((f) => /-actions-below" data-asks-for/.test(code(f)))
  it('finds the lists', () => {
    expect(files.sort()).toEqual(['web/src/components/tasks/SearchAskLine.tsx', 'web/src/components/tasks/StatusSections.tsx', 'web/src/components/tasks/TodoPanel.tsx'])
  })

  it.each(files)('%s: each holder under a row is gated by useRowHasAsks, or draws no card', (file) => {
    const src = code(file)
    const gates = [...src.matchAll(/const (\w+) = useRowHasAsks\(task, isDone\);/g)].map((m) => m[1]!)
    for (const line of src.split('\n').filter((l) => /-actions-below" data-asks-for/.test(l))) {
      if (NOT_CARDS[file]?.test(line)) continue
      const m = line.match(/(\w+) \? <div className="[a-z-]+-actions-below" data-asks-for=\{task\.id\}><RowAsks task=\{task\} \/><\/div>/)
      expect(m, `${file}: a row's cards drawn outside RowAsks behind useRowHasAsks:\n${line.trim()}`).not.toBeNull()
      expect(gates, `${file}: "${m![1]}" is not read from useRowHasAsks`).toContain(m![1])
    }
  })
})
