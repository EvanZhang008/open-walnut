/**
 * Guard: the shared hover tip (web/src/components/common/hover-tip.ts) owns its attribute, and no
 * stylesheet draws a tip of its own from it (2026-11-29 review of the Runs on row, M1: the hover tip
 * read `[data-tip]`, which a message's time already used for its own CSS ::after tip, so once the
 * hover tip was installed every timestamp showed two tips and the native title).
 *
 * The class: an attribute a CSS pseudo-element draws (`content: attr(data-x)`) that the hover tip
 * also reads. Every such attribute in web/src is listed from the stylesheets themselves, so a new one
 * that takes the hover tip's name fails here.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const WEB_SRC = join(__dirname, '../../web/src')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

const files = walk(WEB_SRC)
const css = files.filter((f) => f.endsWith('.css')).map((f) => readFileSync(f, 'utf8'))
const hoverTip = readFileSync(join(WEB_SRC, 'components/common/hover-tip.ts'), 'utf8')

/** The attribute the hover tip reads, from its selector. */
const hoverAttr = /const SELECTOR = '\[(data-[a-z-]+)\]'/.exec(hoverTip)?.[1]

describe('the hover tip owns its attribute', () => {
  it('reads one attribute of its own', () => {
    expect(hoverAttr).toBe('data-hover-tip')
    expect(hoverTip).toMatch(/el\.dataset\.hoverTip\b/)
  })

  it('no stylesheet draws a tip from it, and no CSS tip uses its name', () => {
    const drawn = new Set<string>()
    for (const sheet of css) for (const m of sheet.matchAll(/attr\((data-[a-z-]+)\)/g)) drawn.add(m[1]!)
    expect([...drawn], 'an attribute a pseudo-element draws').not.toContain(hoverAttr)
    for (const sheet of css) {
      // A selector that styles the hover tip's attribute with a pseudo-element of its own.
      expect(sheet).not.toMatch(new RegExp(`\\[${hoverAttr}[^\\]]*\\][^{,]*::?(after|before)`))
    }
  })

  it('an element with a CSS tip of its own never carries the hover tip too (the message time)', () => {
    const meta = readFileSync(join(WEB_SRC, 'components/sessions/MessageMetaRow.tsx'), 'utf8')
    const time = /<span className="msg-time"[^>]*>/.exec(meta)?.[0] ?? ''
    expect(time).toContain('data-tip=')
    expect(time).not.toContain(hoverAttr!)
  })
})
