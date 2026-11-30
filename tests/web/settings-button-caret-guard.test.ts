/**
 * Guard: a settings key that opens a menu draws its caret in the key's own slot (SettingsButton
 * `caret`), never inside its label (2026-11-29 review of the Runs on row, 12: the caret wrapped in
 * the label touched the words of every such key). The class: any `<MenuCaret` written as a child of
 * a `<SettingsButton>` anywhere in web/src.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const WEB_SRC = join(__dirname, '../../web/src')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (name.endsWith('.tsx')) out.push(p)
  }
  return out
}

/** Each SettingsButton element's text, from its opening tag to its closing one. */
function settingsButtons(src: string): string[] {
  const out: string[] = []
  for (let at = src.indexOf('<SettingsButton'); at >= 0; at = src.indexOf('<SettingsButton', at + 1)) {
    const end = src.indexOf('</SettingsButton>', at)
    const selfClose = src.indexOf('/>', at)
    const open = src.indexOf('>', at)
    if (end < 0 || (selfClose >= 0 && selfClose < open + 1 && selfClose < end)) continue
    out.push(src.slice(at, end))
  }
  return out
}

describe('a settings key\'s caret has its own slot', () => {
  it('no SettingsButton carries a MenuCaret in its children', () => {
    const bad: string[] = []
    for (const file of walk(WEB_SRC)) {
      const src = readFileSync(file, 'utf8')
      if (!src.includes('<SettingsButton')) continue
      if (settingsButtons(src).some((b) => b.includes('<MenuCaret'))) bad.push(relative(WEB_SRC, file))
    }
    expect(bad, 'pass `caret` to SettingsButton instead of a MenuCaret child').toEqual([])
  })

  it('the key draws it after its label', () => {
    const key = readFileSync(join(WEB_SRC, 'components/settings/inputs/SettingsButton.tsx'), 'utf8')
    expect(key).toMatch(/<\/span>\s*\{caret && <MenuCaret \/>\}\s*<\/button>/)
    const css = readFileSync(join(WEB_SRC, 'styles/buttons.css'), 'utf8')
    expect(css).toMatch(/\.btn\.btn-with-caret \{ gap: 4px;/)
  })
})
