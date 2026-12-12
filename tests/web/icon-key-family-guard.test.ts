/**
 * A key drawn as one of these icons alone is the family's icon key, `btn btn-icon` (standard.md,
 * the button family: "`.btn-icon`: an icon alone, the quiet tool, a circle: 28 px (24 px with
 * `.btn-sm`), its svg 16 px (14 px)"):
 *
 * - a key that steps, goes back or folds (a chevron, an arrow, a minus or a plus). 2026-12-12 UI
 *   audit: eight kinds were drawn by hand, 18 keys, in boxes of 22, 24 and 24 by 28 px, with icons
 *   of 12 to 18 px, four rest colours and four hover greys;
 * - a More key (the three dots). 2026-12-12: five kinds were drawn by hand, 10 keys: 24, 26 and
 *   28 px, two rest greys, two hover greys and one key with none, and three looks while its menu is
 *   open (a grey, the accent tint, nothing). The family's key says "my menu is open" one way.
 * - the "+" that adds to a tier or a project (2026-12-12: a 24 by 20 px capsule on Home, a 20 px
 *   circle on the Tasks page beside a 24 px family key, both muted with their own hover grey).
 * - a Refresh key (2026-12-12: the Turns view's had no rule at all, a bare 14 px glyph, beside the
 *   Changed view's 28 px family key).
 *
 * The class, in web/src: a `<button>` outside the family whose only child is one of these icons,
 * written `{ICON_X}` or through a namespace (`{ICONS.ICON_X}`). The list of keys still drawn by
 * hand is empty and stays so.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { walk } from './css-scan'
import { WEB_SRC, isBareButton } from './ui-standard-scan'

const FAMILY_ICON = /^\{(?:[A-Za-z_$][\w$]*\.)?ICON_(?:CHEVRON_(?:LEFT|RIGHT|DOWN)|ARROW_(?:LEFT|RIGHT|UP|DOWN)|MINUS|PLUS|MORE|REFRESH)\}$/
// An opening <button ...> (its attributes may hold braces three deep), one child, the closing tag.
const KEY = /<button\b((?:[^<>{}]|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*)>\s*(\{[\w$.]+\})\s*<\/button>/g

/** Class constants that name the family (`const HEADER_TOOL_CLASS = 'btn btn-ghost ...'`): a key whose className reads one is a family key. */
export function familyClassConstants(sources: string[]): Set<string> {
  const out = new Set<string>()
  for (const text of sources) for (const m of text.matchAll(/\bconst ([A-Z][A-Z0-9_]*) = '([^']*)'/g)) if (/(^|\s)btn(\s|$)/.test(m[2]!)) out.add(m[1]!)
  return out
}

/** `file:line class` of every step, back, fold or More key drawn outside the family. */
export function handMadeIconKeys(files: [string, string][], familyConstants = new Set<string>()): string[] {
  const out: string[] = []
  for (const [rel, text] of files) {
    for (const m of text.matchAll(KEY)) {
      if (!FAMILY_ICON.test(m[2]!) || !isBareButton(`<button${m[1]}>`)) continue
      if ([...m[1]!.matchAll(/\$\{([A-Z][A-Z0-9_]*)\}/g)].some((c) => familyConstants.has(c[1]!))) continue
      const cls = (m[1]!.match(/className=["{`'\s]*([A-Za-z][\w-]*)/)?.[1]) ?? '(no class)'
      out.push(`${rel}:${text.slice(0, m.index).split('\n').length} ${cls}`)
    }
  }
  return out
}

/** Keys still drawn by hand: none. Never add a line: a new key is `btn btn-icon btn-sm` and its own class for its place. */
const STILL_HAND_MADE = new Set<string>([])

describe("a step, back, fold, More or Refresh key is the family's icon key", () => {
  it('finds a chevron, an arrow, a minus, a plus, the three dots or the refresh arrows alone on a button outside the family', () => {
    expect(handMadeIconKeys([['a.tsx', '<button type="button" className="my-step" onClick={() => go(-1)}>{ICON_CHEVRON_LEFT}</button>']])).toEqual(['a.tsx:1 my-step'])
    expect(handMadeIconKeys([['a.tsx', '<div>\n<button\n  className="my-fold"\n  onClick={fold}\n>\n  {ICON_MINUS}\n</button></div>']])).toEqual(['a.tsx:2 my-fold'])
    expect(handMadeIconKeys([['a.tsx', '<button className="my-more" aria-haspopup="menu" onClick={(e) => menu.open(e, { id })}>{ICON_MORE}</button>']])).toEqual(['a.tsx:1 my-more'])
    expect(handMadeIconKeys([['a.tsx', '<button type="button" className="my-refresh" onClick={() => load()}>\n  {ICON_REFRESH}\n</button>']])).toEqual(['a.tsx:1 my-refresh'])
  })

  it('finds an icon read through a namespace', () => {
    expect(handMadeIconKeys([['a.tsx', '<button className="my-more">{ICONS.ICON_MORE}</button>']])).toEqual(['a.tsx:1 my-more'])
    expect(handMadeIconKeys([['a.tsx', '<button className="my-add">\n  {Icons.ICON_PLUS}\n</button>']])).toEqual(['a.tsx:1 my-add'])
  })

  it('passes the family key, a key with words and another icon', () => {
    expect(handMadeIconKeys([['a.tsx', '<button className="btn btn-icon btn-sm my-step" onClick={() => go(1)}>{ICON_CHEVRON_RIGHT}</button>']])).toEqual([])
    expect(handMadeIconKeys([['a.tsx', '<button className={on ? `btn btn-icon my-more ${extra}` : \'btn btn-icon my-more\'}>{ICONS.ICON_MORE}</button>']])).toEqual([])
    expect(handMadeIconKeys([['a.tsx', '<button className="my-back">{ICON_CHEVRON_LEFT} Back</button>']])).toEqual([])
    expect(handMadeIconKeys([['a.tsx', '<button className="my-send">{ICON_SEND}</button>']])).toEqual([])
  })

  it('passes a key that takes the family from a class constant', () => {
    const constants = familyClassConstants(["export const TOOL_CLASS = 'btn btn-ghost btn-sm my-tool';\nconst ROW_CLASS = 'my-row';"])
    expect([...constants]).toEqual(['TOOL_CLASS'])
    expect(handMadeIconKeys([['a.tsx', '<button className={`${TOOL_CLASS} my-more`}>{ICON_MORE}</button>']], constants)).toEqual([])
    expect(handMadeIconKeys([['a.tsx', '<button className={`${ROW_CLASS} my-more`}>{ICON_MORE}</button>']], constants)).toEqual(['a.tsx:1 (no class)'])
  })

  it('no new one is drawn by hand, and the list only gets shorter', () => {
    const files = walk(WEB_SRC, ['.tsx']).filter((f) => !/\.test\.tsx$/.test(f)).sort().map((f) => [path.relative(WEB_SRC, f), fs.readFileSync(f, 'utf8')] as [string, string])
    expect(files.length).toBeGreaterThan(300)
    const constants = familyClassConstants(walk(WEB_SRC, ['.ts', '.tsx']).filter((f) => !/\.test\.tsx?$/.test(f)).map((f) => fs.readFileSync(f, 'utf8')))
    expect(constants.has('HEADER_TOOL_CLASS')).toBe(true)
    const names = [...new Set(handMadeIconKeys(files, constants).map((f) => f.replace(/^(\S+?):\d+ /, '$1 ')))]
    expect(names.filter((n) => !STILL_HAND_MADE.has(n)), 'write `className="btn btn-icon btn-sm <its own class>"`; the own class keeps only its place (a margin), never a look').toEqual([])
    expect([...STILL_HAND_MADE].filter((k) => !names.includes(k)), 'these keys are the family key now: delete their lines from STILL_HAND_MADE').toEqual([])
  })
})
