/**
 * A Settings row's one text action is the plain small key (standard.md, the key family: `.btn-sm` is
 * the key of "rows, toolbars, settings", and "a text label with no fill reads as bare text").
 *
 * 2026-12-31, the UI audit: the app update row of Settings > General and the row under it that
 * changes the Mac app drew their only key as the quiet key (the stable key's `secondary`), so
 * "Download" and "Restart to Switch" stood at the row's end as bare words until the pointer was over
 * them, in a pane whose other rows end in a switch or a filled key.
 *
 * What this reads (web/src/components/settings; comments removed): the stable key (`StableButton`),
 * which is never `secondary` there, and every Settings key (`SettingsButton`) written
 * `variant="ghost"` with no other key under the same parent, whose words must only dismiss.
 *
 * What it cannot see: a key whose variant is an expression (the condition is the author's to get
 * right), a quiet key drawn as a plain `<button>` (the standard scan reads those), and what the scan
 * itself cannot see (key-row-scan.ts).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { walk } from './css-scan'
import { DISMISSAL, SETTINGS_KEY, braceValues, elements, keysOf, settingsVariant, under, type El } from './key-row-scan'

const ROOT = join(__dirname, '..', '..')
const SETTINGS = join(ROOT, 'web', 'src', 'components', 'settings')
const STABLE_KEY = 'StableButton'

/** Every stable key of a source with its line, in the source and in the markup its props hold (a row's `control`). */
export function stableKeys(text: string, lineBase = 0): { el: El; line: number }[] {
  const out: { el: El; line: number }[] = []
  for (const el of elements(text)) {
    if (el.name === STABLE_KEY) out.push({ el, line: lineBase + el.line })
    if (!el.attrs.includes('<')) continue
    const attrsAt = el.innerStart - 1 - el.attrs.length
    for (const v of braceValues(el.attrs)) {
      if (v.text.includes('<')) out.push(...stableKeys(v.text, lineBase + text.slice(0, attrsAt + v.at).split('\n').length - 1))
    }
  }
  return out
}

/** Lines of a stable key written `secondary` (the quiet look). */
export function quietStableKeys(src: string): number[] {
  return stableKeys(src)
    .filter(({ el }) => /(?:^|\s)secondary(?=\s|\/|$)/.test(el.attrs.replace(/\{[^{}]*\}/g, '{}')))
    .map(({ line }) => line)
}

/** `{ line, words }` of a quiet Settings key that stands alone and does more than dismiss. */
export function loneQuietKeys(src: string): { line: number; words: string }[] {
  const isKey = (name: string) => name === 'button' || name === SETTINGS_KEY || name === STABLE_KEY
  return keysOf(src, true)
    .filter((k) => k.el.name === SETTINGS_KEY && settingsVariant(k.el.attrs) === 'ghost' && !DISMISSAL.test(k.words))
    .filter((k) => !k.el.parent || !under(k.el.parent).some((x) => x !== k.el && isKey(x.name)))
    .map((k) => ({ line: k.line, words: k.words.replace(/\s+/g, ' ').trim() }))
}

describe("a Settings row's one text action is the plain key", () => {
  it('the scan catches what it guards and passes what it does not', () => {
    expect(quietStableKeys('<Row control={<StableButton label={label} labels={LABELS} onClick={go}\n  secondary testId="x" />} />')).toEqual([1])
    expect(quietStableKeys('<Row control={<StableButton label={label} labels={LABELS} onClick={go} testId="x" />} />')).toEqual([])
    // A value that only holds the word is not the prop.
    expect(quietStableKeys('<StableButton label={secondary ? a : b} labels={LABELS} onClick={go} />')).toEqual([])
    expect(loneQuietKeys('<Row control={<SettingsButton variant="ghost" onClick={go}>Refresh</SettingsButton>} />')).toEqual([{ line: 1, words: 'Refresh' }])
    // A dismissal, a key beside another key, and the plain key are left alone.
    expect(loneQuietKeys('<Row control={<SettingsButton variant="ghost" onClick={go}>Close</SettingsButton>} />')).toEqual([])
    expect(loneQuietKeys('<div><SettingsButton variant="ghost" onClick={a}>Skip</SettingsButton><SettingsButton variant="primary" onClick={b}>Save</SettingsButton></div>')).toEqual([])
    expect(loneQuietKeys('<Row control={<SettingsButton onClick={go}>Refresh</SettingsButton>} />')).toEqual([])
  })

  it('no row of web/src/components/settings draws its one text action as the quiet key', () => {
    const files = walk(SETTINGS, ['.tsx'])
    expect(files.length, 'the scan sees the panes it guards').toBeGreaterThan(100)
    let stable = 0
    const hits: string[] = []
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      stable += stableKeys(src).length
      for (const line of quietStableKeys(src)) hits.push(`${relative(ROOT, f)}:${line}: a stable key written secondary`)
      for (const h of loneQuietKeys(src)) hits.push(`${relative(ROOT, f)}:${h.line}: a lone quiet key "${h.words}"`)
    }
    expect(stable, 'the scan sees the stable keys it guards').toBeGreaterThanOrEqual(2)
    expect(hits).toEqual([])
  })
})
