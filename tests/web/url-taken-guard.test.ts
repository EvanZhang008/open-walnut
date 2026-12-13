/**
 * A page that reads a value from its own URL and removes it says so (web/src/utils/url-taken.ts
 * takeFromUrl), so the app is never mounted a second time under it: the second mount would read
 * the bare URL and lose the value.
 *
 * 2026-12-12, the nightly browser specs: /open-ref on a browser's first run. Its first mount took
 * the reference off the address; the user's prefs answered a moment later and the app mounted
 * again (ui-prefs-remount.ts); the page then read "This reference is not valid" where its Open
 * button had been. The class is "an address rewrite that drops a value only a component holds".
 *
 * The guard: every raw `history.replaceState(` in web/src is listed here with why it drops nothing
 * a second mount needs. A new one fails until its author either calls takeFromUrl instead, or
 * adds it to the list with that reason. Rewrites through the router are not counted (url-taken.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const SRC = path.join(ROOT, 'web/src')

/** Raw rewrites, by file, with how many each has and why a second mount loses nothing. */
const RAW: Record<string, { count: number; why: string }> = {
  'web/src/utils/url-taken.ts': { count: 1, why: 'takeFromUrl itself' },
  'web/src/hooks/useUrlSync.ts': { count: 1, why: 'writes Home\'s own state into the URL: a mount reads it back' },
  'web/src/components/notes/usePhoneNoteLayer.tsx': { count: 1, why: 'writes the open note into the URL: a mount reads it back' },
  'web/src/utils/open-link.ts': { count: 1, why: 'the link is kept in module memory until the person acts on it' },
  'web/src/components/settings/usePhoneSettingsPane.ts': { count: 1, why: 'a history.state marker, the address is unchanged' },
  'web/src/components/inbox/item-drafts.ts': { count: 2, why: 'history.state only, the address is unchanged' },
  'web/src/hooks/usePhoneOverlayHistory.ts': { count: 3, why: 'layer markers in history.state; the one address it writes is the layer\'s base page' },
  'web/src/api/sign-in-gate.ts': { count: 1, why: 'the mark of a restored sign-in, read by the gate before the console mounts' },
  'web/src/components/passwords/VaultBrowser.tsx': { count: 1, why: 'the item goes to the page\'s kept view (usePageView): a mount reads it back' },
  'web/src/components/drawing/ExcalidrawCanvas.tsx': { count: 1, why: 'a library link with a bad value: nothing was taken' },
  'web/src/api/browser-pair.ts': { count: 1, why: 'the pair code, traded before the console mounts' },
}

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sources(p)
    return /\.tsx?$/.test(e.name) ? [p] : []
  })
}

/** How many address rewrites `text` makes itself (comments left out). */
export function rawRewrites(text: string): number {
  return text.split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\bhistory\.replaceState\(/.test(line)).length
}

describe('a value read from the URL and removed is taken through url-taken.ts', () => {
  it('every raw history.replaceState in web/src is listed with why a second mount loses nothing', () => {
    const found: Record<string, number> = {}
    for (const file of sources(SRC)) {
      const n = rawRewrites(fs.readFileSync(file, 'utf8'))
      if (n > 0) found[path.relative(ROOT, file)] = n
    }
    const listed = Object.fromEntries(Object.entries(RAW).map(([file, { count }]) => [file, count]))
    expect(found, 'a page that drops a value it read from its URL calls takeFromUrl (web/src/utils/url-taken.ts); a rewrite that drops nothing joins RAW with its reason').toEqual(listed)
  })

  it('the pages that take a value say so', () => {
    for (const file of ['web/src/pages/OpenAgentRefPage.tsx', 'web/src/components/drawing/ExcalidrawCanvas.tsx']) {
      expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).toMatch(/\btakeFromUrl\(/)
    }
    // /open-ref says it at the read, before its first commit: the address is rewritten in an effect.
    expect(fs.readFileSync(path.join(ROOT, 'web/src/pages/OpenAgentRefPage.tsx'), 'utf8')).toMatch(/useState\(\(\) => \{\s*const ref = parseAgentRef\(window\.location\.href\);\s*if \(ref\) markUrlValueTaken\(\);/)
  })

  it('the late-prefs remount asks before it mounts again', () => {
    const remount = fs.readFileSync(path.join(SRC, 'utils/ui-prefs-remount.ts'), 'utf8')
    expect(remount).toMatch(/!urlValueTaken\(\) && host\.canRemount\(\)/)
  })

  it('counts a rewrite, and not a comment about one', () => {
    expect(rawRewrites('window.history.replaceState(window.history.state, \'\', \'/open-ref\')')).toBe(1)
    expect(rawRewrites('  target.history.replaceState(s, \'\', p)\n  history.replaceState(null, \'\')')).toBe(2)
    expect(rawRewrites('// history.replaceState(state, \'\') kept the marker\n * history.replaceState(')).toBe(0)
    expect(rawRewrites('takeFromUrl(\'/open-ref\')')).toBe(0)
  })
})
