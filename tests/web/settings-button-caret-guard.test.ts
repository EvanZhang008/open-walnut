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

/**
 * Keys that keep their caret in the label while the experiment plugin_backend_on_host runs, so they
 * look as before for everyone with it off (2026-11-30 review, blocker 4); they take `caret` when the
 * experiment ends. The list only shrinks.
 */
const KEPT_AS_BEFORE: Record<string, string> = {
  'components/settings/sections/AddHostMenu.tsx': 'Remote Hosts\' Add host key, as before the experiment',
  'components/settings/sections/HostProfileDisclosure.tsx': 'a host\'s Kind key, as before the experiment',
}

describe('a settings key\'s caret has its own slot', () => {
  it('no SettingsButton carries a MenuCaret in its children', () => {
    const bad: string[] = []
    const kept: string[] = []
    for (const file of walk(WEB_SRC)) {
      const src = readFileSync(file, 'utf8')
      if (!src.includes('<SettingsButton')) continue
      if (!settingsButtons(src).some((b) => b.includes('<MenuCaret'))) continue
      const at = relative(WEB_SRC, file)
      if (KEPT_AS_BEFORE[at]) kept.push(at)
      else bad.push(at)
    }
    expect(bad, 'pass `caret` to SettingsButton instead of a MenuCaret child').toEqual([])
    // A kept key that took `caret` leaves the list.
    expect(kept.sort(), 'drop a key from KEPT_AS_BEFORE once it passes `caret`').toEqual(Object.keys(KEPT_AS_BEFORE).sort())
  })

  it('the key draws it after its label', () => {
    const key = readFileSync(join(WEB_SRC, 'components/settings/inputs/SettingsButton.tsx'), 'utf8')
    expect(key).toMatch(/<\/span>\s*\{caret && <MenuCaret \/>\}\s*<\/button>/)
    const css = readFileSync(join(WEB_SRC, 'styles/buttons.css'), 'utf8')
    expect(css).toMatch(/\.btn\.btn-with-caret \{ gap: 4px;/)
  })
})
