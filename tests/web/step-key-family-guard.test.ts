/**
 * A key that steps, goes back or folds, drawn as an icon alone (a chevron, an arrow, a minus or a
 * plus), is the family's icon key: `btn btn-icon btn-sm` (standard.md, the button family: "`.btn-icon`:
 * an icon alone, the quiet tool, a circle: 28 px (24 px with `.btn-sm`), its svg 16 px (14 px)").
 *
 * 2026-12-12 UI audit: eight kinds of these keys were drawn by hand, 18 keys: 22 px, 24 px and 24 by
 * 28 px boxes, icons of 12, 14, 16 and 18 px, four rest colours (one of them the accent) and four
 * hover greys. The first four kinds are the family's key now: the pager of a card that asks more
 * than once, the month's two steps in the date picker, the filter menu's Back and the Org page's
 * Back on a phone. The other four are listed below until they move.
 *
 * The class, in web/src: a `<button>` outside the family whose only child is one of the direction
 * icons. The list holds the keys still drawn by hand, as `file class`; it only gets shorter.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk } from './css-scan'
import { WEB_SRC, isBareButton } from './ui-standard-scan'

const STEP_ICON = /^\{ICON_(?:CHEVRON_(?:LEFT|RIGHT|DOWN)|ARROW_(?:LEFT|RIGHT|UP|DOWN)|MINUS|PLUS)\}$/
// An opening <button ...> (its attributes may hold braces three deep), one child, the closing tag.
const KEY = /<button\b((?:[^<>{}]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*)>\s*(\{[A-Z_0-9]+\})\s*<\/button>/g

/** `file:line class` of every step, back or fold key drawn outside the family. */
export function handMadeStepKeys(files: [string, string][]): string[] {
  const out: string[] = []
  for (const [rel, text] of files) {
    for (const m of text.matchAll(KEY)) {
      if (!STEP_ICON.test(m[2]!) || !isBareButton(`<button${m[1]}>`)) continue
      const cls = (m[1]!.match(/className=["{`'\s]*([A-Za-z][\w-]*)/)?.[1]) ?? '(no class)'
      out.push(`${rel}:${text.slice(0, m.index).split('\n').length} ${cls}`)
    }
  }
  return out
}

/** Step, back and fold keys still drawn by hand. Never add a line: a new key is `btn btn-icon btn-sm`. */
const STILL_HAND_MADE = new Set<string>([
  'components/approvals/ApprovalPrompts.tsx approval-minimize',
  'components/hosts/HostConnectCard.tsx approval-minimize',
  'components/notes/slash-commands/NoteLinkPanel.tsx notes-task-search-back',
  'components/notes/slash-commands/TaskSearchPanel.tsx notes-task-search-back',
  'components/org/TopThread.tsx top-thread-step',
  'components/sessions/ThreadMap.tsx thread-map-icon',
])

describe("a step, back or fold key is the family's icon key", () => {
  it('finds a chevron, an arrow, a minus or a plus alone on a button outside the family', () => {
    expect(handMadeStepKeys([['a.tsx', '<button type="button" className="my-step" onClick={() => go(-1)}>{ICON_CHEVRON_LEFT}</button>']])).toEqual(['a.tsx:1 my-step'])
    expect(handMadeStepKeys([['a.tsx', '<div>\n<button\n  className="my-fold"\n  onClick={fold}\n>\n  {ICON_MINUS}\n</button></div>']])).toEqual(['a.tsx:2 my-fold'])
  })

  it('passes the family key, a key with words and another icon', () => {
    expect(handMadeStepKeys([['a.tsx', '<button className="btn btn-icon btn-sm my-step" onClick={() => go(1)}>{ICON_CHEVRON_RIGHT}</button>']])).toEqual([])
    expect(handMadeStepKeys([['a.tsx', '<button className="my-back">{ICON_CHEVRON_LEFT} Back</button>']])).toEqual([])
    expect(handMadeStepKeys([['a.tsx', '<button className="my-more">{ICON_MORE}</button>']])).toEqual([])
  })

  it('no new step, back or fold key is drawn by hand, and the list only gets shorter', () => {
    const files = walk(WEB_SRC, ['.tsx']).filter((f) => !/\.test\.tsx$/.test(f)).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string])
    expect(files.length).toBeGreaterThan(300)
    const names = [...new Set(handMadeStepKeys(files).map((f) => f.replace(/^(\S+?):\d+ /, '$1 ')))]
    expect(names.filter((n) => !STILL_HAND_MADE.has(n)), 'write `className="btn btn-icon btn-sm <its own class>"`; the own class keeps only its place (a margin), never a look').toEqual([])
    expect([...STILL_HAND_MADE].filter((k) => !names.includes(k)), 'these keys are the family key now: delete their lines from STILL_HAND_MADE').toEqual([])
  })
})
