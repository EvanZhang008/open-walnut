/**
 * The keyboard's ring is 2 px of the accent at full strength (standard.md: "Every button and choice
 * control keeps a visible 2 px `--accent` focus ring for the keyboard").
 *
 * 2026-12-24, the UI audit: of 135 `:focus-visible` rules that draw a ring, 124 drew that one. Six
 * drew a fainter or another one: the accent mixed with transparent at 45 % (a badge that is a key),
 * 50 % and 60 % (a change card's stage row and its segment, the transfer dialog's option, a draft's
 * workspace key), and a 1 px grey line (a session note's keys), which on a grey ground is close to
 * nothing.
 *
 * The class: a rule with `:focus-visible` in its selector that declares `outline` as anything but
 * the ring, `none` or `0` (a field shows its edge and a menu row its fill instead: other guards).
 * The browser extension's panel writes its own accent (`--walnut-accent`), which is the same ring.
 *
 * What it cannot see: a ring set by the longhands (`outline-color`, `outline-width`), by a
 * `box-shadow`, or under `:focus` alone, and how far the ring stands off (1 px or 2 px outside, 2 px
 * inside a row that would clip it).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const RING = '2px solid var(--accent)'
const SAME_RING = [RING, 'none', '0', '2px solid var(--walnut-accent)', '2px solid var(--walnut-accent, var(--accent))']

/** `file: selector` of a rule with a ring of its own, and why. */
const OWN: Record<string, string> = {
  'styles/composer-controls.css: .model-picker-row:focus-visible': 'a picked row here is filled with the accent tint: the ring is the text colour, so the keyboard\'s row is not read as the picked one',
  'styles/composer-controls.css: .session-control-option:focus-visible': 'a picked row here is filled with the accent tint: the ring is the text colour, so the keyboard\'s row is not read as the picked one',
}

export function otherRings(): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const file of walk(WEB_SRC, ['.css']).sort()) {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) {
      if (d.prop !== 'outline') continue
      const value = d.value.replace(/\s*!important$/, '').replace(/\s+/g, ' ').trim()
      if (SAME_RING.includes(value)) continue
      for (const s of d.selectors) if (s.includes(':focus-visible')) out.push({ key: `${rel}: ${s.trim()}`, value })
    }
  }
  return out
}

describe('the keyboard\'s ring is 2 px of the accent', () => {
  const found = otherRings()

  it('finds the rings (the scan itself works)', () => {
    const all = walk(WEB_SRC, ['.css']).flatMap((f) => scanCss(f, fs.readFileSync(f, 'utf8'))).filter((d) => d.prop === 'outline' && d.selectors.some((s) => s.includes(':focus-visible')))
    expect(all.filter((d) => d.value.trim() === RING).length).toBeGreaterThanOrEqual(120)
  })

  it('no rule draws the keyboard another ring', () => {
    expect(found.filter((f) => !(f.key in OWN)).map((f) => `${f.key} { outline: ${f.value} }`), `Draw ${RING}`).toEqual([])
  })

  it.each(Object.keys(OWN))('%s still draws a ring of its own', (key) => {
    expect(found.map((f) => f.key), `${key} draws the family's ring now, or is gone: take it off the list`).toContain(key)
  })
})
