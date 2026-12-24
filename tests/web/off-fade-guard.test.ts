/**
 * What is off fades to one strength: `--off-fade` (standard.md, "The off key").
 *
 * 2026-12-24, the UI audit: fifteen rules faded a field, a switch, a tick box, a group or a card
 * that is off, at five strengths: 0.55 (the family's switch and tick box, six rules), 0.6 (seven:
 * a name field, a repository field, a select, a pairing field, the answer box, a routine's card, a
 * locked settings row), 0.5 (the idle compaction's share), 0.7 (the transfer dialog's fields). The
 * user, 2026-11-21, of controls that each had a look: "why they are not even consistent".
 *
 * So the strength is a token, defined once in `globals.css`, and a rule for an off state that sets
 * an opacity sets it to the token, or to 1 where it takes a fade back. A key never fades at all:
 * its off look is `--btn-off-text` (`ui-standard-ratchet`, `fadedKey`).
 *
 * The class: a rule whose selector names an off state (`:disabled`, `[disabled]`, an ARIA or data
 * `disabled` that is true, or a class that ends in `disabled`) and that declares `opacity`. A
 * `:not(:disabled)` is not an off state. What it cannot see: an off state under another name
 * (`is-off`, `locked`, `muted`), and a fade set by an inline style.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { WEB_SRC } from './ui-standard-scan'

const TOKEN = 'var(--off-fade)'

/** `file: selector` of a rule that still fades at a strength of its own, and why. */
const NOT_MOVED: Record<string, string> = {
  'styles/thread-stack-chrome.css: .thread-tree-disclosure[data-disabled="true"]': 'a thread tree\'s fold with nothing under it: not moved yet',
}

const OFF = /:disabled|\[disabled\]|\[aria-disabled=['"]?true|\[data-disabled=['"]?true|[.-]disabled(?![\w-])/
export const namesOff = (selector: string) => OFF.test(selector.replace(/:not\([^()]*(\([^()]*\))?[^()]*\)/g, ''))

export function offFades(): { key: string; value: string }[] {
  const out: { key: string; value: string }[] = []
  for (const file of walk(WEB_SRC, ['.css']).sort()) {
    const rel = path.relative(WEB_SRC, file).split(path.sep).join('/')
    for (const d of scanCss(rel, fs.readFileSync(file, 'utf8'))) {
      if (d.prop !== 'opacity') continue
      for (const s of d.selectors) {
        if (namesOff(s)) out.push({ key: `${rel}: ${s.trim()}`, value: d.value.replace(/\s*!important$/, '').trim() })
      }
    }
  }
  return out
}

describe('what is off fades to one strength', () => {
  const found = offFades()
  const own = found.filter((f) => f.value !== TOKEN && f.value !== '1')

  it('the strength is one token, defined once', () => {
    const defs = scanCss('styles/globals.css', fs.readFileSync(path.join(WEB_SRC, 'styles/globals.css'), 'utf8')).filter((d) => d.prop === '--off-fade')
    expect(defs.map((d) => `${d.selectors.join(', ')} ${d.value.trim()}`)).toEqual([':root 0.55'])
  })

  it('finds the fades (the scan itself works)', () => {
    expect(found.filter((f) => f.value === TOKEN).length).toBeGreaterThanOrEqual(15)
    expect(namesOff('.wn-check:disabled')).toBe(true)
    expect(namesOff(".settings-row[aria-disabled='true'] .toggle-switch")).toBe(true)
    expect(namesOff('.hook-card-disabled')).toBe(true)
    expect(namesOff('.answer-box.is-disabled')).toBe(true)
    expect(namesOff('.qp-option[data-recommended]:not(:disabled) .qp-option-desc')).toBe(false)
    expect(namesOff('.disabled-note-title')).toBe(false)
  })

  it('no off state fades at a strength of its own', () => {
    expect(own.filter((f) => !(f.key in NOT_MOVED)).map((f) => `${f.key} { opacity: ${f.value} }`), `Fade with ${TOKEN}`).toEqual([])
  })

  it.each(Object.keys(NOT_MOVED))('%s still fades at a strength of its own', (key) => {
    expect(own.map((f) => f.key), `${key} reads the token now, or is gone: take it off the list`).toContain(key)
  })
})
