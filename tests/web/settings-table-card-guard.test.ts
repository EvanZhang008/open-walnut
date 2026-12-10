/**
 * A table on a Settings page sits in a white card (standard.md, "Page grounds": a page made of cards
 * is grey with white cards, the user's pick of 2026-11-29).
 *
 * 2026-12-10, the UI audit: Settings drew its tables two ways. Page Use, Suggestion Accuracy and
 * Usage & Costs had theirs in a card; Walnut Health's alarms and Real Use's tools, requests, page
 * errors and watches were drawn straight on the grey ground.
 *
 * What this reads: every `<table>` in web/src/components/settings and web/src/components/usage. In
 * its own file it must stand inside a card: `SettingsDataCard`, `SettingsGroup`, or an element whose
 * class is a Settings row or group. A table whose card is in another file (its component is drawn
 * inside one) is named in DRAWN_ELSEWHERE, with where.
 *
 * What it cannot see: a list of data that is not a `<table>` (Real Use's notes), a card built by a
 * class of its own, a table a plugin draws on its own page, and whether a DRAWN_ELSEWHERE component
 * still stands where its entry says.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { keyFiles } from './ui-standard-scan'
import { className, elements, type El } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')
const SCOPE = /^web\/src\/components\/(?:settings|usage)\//

/** `<file>` of a table whose card is drawn by another file, and where. */
const DRAWN_ELSEWHERE: Record<string, string> = {
  'web/src/components/usage/TaskCostBreakdown.tsx': 'a task of Usage & Costs opens to it inside the "Cost per task" group (UsageSection.tsx, its `listed` rows)',
  'web/src/components/settings/sections/UsageTables.tsx': 'no screen draws it (the test below holds that): the day one does, it draws it in a card',
}

const CARD_TAG = /^(?:SettingsDataCard|SettingsGroup)$/
const CARD_CLASS = /(?:^|[\s'"`])settings-(?:row|group)(?=[\s'"`]|$)/
const inCard = (el: El): boolean => {
  for (let up = el.parent; up; up = up.parent) if (CARD_TAG.test(up.name) || CARD_CLASS.test(className(up.attrs))) return true
  return false
}

/** The line of every `<name>` in a TSX source that stands in no card of its own file. */
export function findBare(src: string): number[] {
  return elements(src).filter((el) => el.name === 'table' && !inCard(el)).map((el) => el.line)
}

describe('a table on a Settings page sits in a card', () => {
  it('the scan catches what it guards and passes what it does not', () => {
    expect(findBare('<section>\n<h4>Tools</h4>\n<table className="ru-table"><tbody /></table>\n</section>')).toEqual([3])
    expect(findBare('<SettingsDataCard><table className="ru-table"><tbody /></table></SettingsDataCard>')).toEqual([])
    expect(findBare('<SettingsGroup heading="Opened"><div className="settings-row settings-row-stacked" data-wide="true"><table /></div></SettingsGroup>')).toEqual([])
    expect(findBare('<div className={`settings-row ${wide}`}><table /></div>')).toEqual([])
    // A class that only starts like a row's or a group's (a group's footer stands on the ground), and a card of another page.
    expect(findBare('<div className="settings-rowdy"><table /></div>')).toEqual([1])
    expect(findBare('<p className="settings-group-footer"><table /></p>')).toEqual([1])
    expect(findBare('<div className="settings-group-block"><table /></div>')).toEqual([1])
    expect(findBare('<div className="card"><table /></div>')).toEqual([1])
  })

  it('every table of Settings and Usage stands in a card', () => {
    const files = keyFiles(['.tsx']).filter((f) => SCOPE.test(relative(ROOT, f)) && !/\.test\.|\.spec\./.test(f))
    expect(files.length, 'the scan sees the Settings screens').toBeGreaterThan(150)
    const sources = new Map(files.map((f) => [relative(ROOT, f), readFileSync(f, 'utf8')]))
    const hits: string[] = []
    const used = new Set<string>()
    let tables = 0
    for (const [file, src] of sources) {
      tables += elements(src).filter((el) => el.name === 'table').length
      const bare = findBare(src)
      if (!bare.length) continue
      if (file in DRAWN_ELSEWHERE) used.add(file)
      else hits.push(...bare.map((line) => `${file}:${line}`))
    }
    expect(tables, 'the scan sees the tables it guards').toBeGreaterThan(7)
    expect(hits, 'a table on a Settings page stands in a card: wrap it in `SettingsDataCard` (web/src/components/settings/SettingsDataCard.tsx), or make it a stacked row of its `SettingsGroup`').toEqual([])
    expect(Object.keys(DRAWN_ELSEWHERE).filter((f) => !used.has(f)), 'a DRAWN_ELSEWHERE entry that no longer matches goes').toEqual([])
    const drawsUnused = keyFiles(['.tsx', '.ts']).filter((f) => /from ['"][^'"]*\/UsageTables(?:\.js)?['"]/.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))
    expect(drawsUnused, 'UsageTables.tsx is named above as drawn by no screen: a screen that draws it puts its table in a card, and its entry goes').toEqual([])
  })
})
