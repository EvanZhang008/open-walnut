import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { closePlan, LEFT_ENTRY, placeIndex, poppedSideClosed, sideMark, sideOpenNav } from '../../web/src/components/org/org-side-history'

/**
 * What a thing opened beside or over a page does to the browser history
 * (web/src/components/org/org-side-history.ts). 2026-12-13: on a wide window a task opened from an
 * Org thread card replaced the entry, so Back left Org for Home. The rule: an opening pushes one
 * entry, Back returns to where the user was on the page, and the panel's close agrees with Back.
 */
describe('the Org side panel history rule', () => {
  it('an opening over no panel pushes one marked entry', () => {
    expect(sideOpenNav(null, 'task:b', null)).toEqual({ state: { orgSide: true, over: null } })
  })
  it('an opening over a kept panel pushes too, and names the panel it covers', () => {
    expect(sideOpenNav('task:a', 'task:b', { orgPick: true })).toEqual({ state: { orgSide: true, over: 'task:a' } })
  })
  it('another opening from a pushed entry replaces it, keeping its mark', () => {
    const state = { orgSide: true, over: null }
    expect(sideOpenNav('task:a', 'task:b', state)).toEqual({ replace: true, state })
  })
  it('opening the thing already shown adds no entry (no Back that changes nothing)', () => {
    const state = { orgPick: true }
    expect(sideOpenNav('task:a', 'task:a', state)).toEqual({ replace: true, state })
  })
  it('the close goes Back from every entry an opening pushed, and closes the panel it was pushed over', () => {
    expect(closePlan({ orgSide: true, over: null })).toBe('back')
    // 2026-12-13: a phone opened on a link with a panel, another task, then ×: a step stayed behind.
    expect(closePlan({ orgSide: true, over: 'task:a' })).toBe('back-then-close')
    expect(closePlan({ orgPick: true })).toBe('replace')
    expect(closePlan(null)).toBe('replace')
  })
  it('reads only its own mark', () => {
    expect(sideMark({ orgSide: 'yes' })).toBeNull()
    expect(sideMark({ orgSide: true, over: '' })).toEqual({ orgSide: true, over: null })
  })
  it('a Back that takes the panel off the same node is a close; anything else is not', () => {
    const was = { node: 'main', open: 'task:a' }
    expect(poppedSideClosed(was, { node: 'main', open: null }, true)).toBe(true)
    expect(poppedSideClosed(was, { node: 'main', open: null }, false)).toBe(false)
    expect(poppedSideClosed(was, { node: 'other', open: null }, true)).toBe(false)
    expect(poppedSideClosed(was, { node: 'main', open: 'task:b' }, true)).toBe(false)
    expect(poppedSideClosed(null, { node: 'main', open: null }, true)).toBe(false)
  })
  it('a Back pressed before the opening was noted still reads as a Back (2026-12-22: the panel stayed)', () => {
    vi.stubGlobal('window', { location: { search: '?node=main' }, history: { state: { idx: 1 } } })
    try {
      // The page's note of the panel it drew runs after the Back: the browser is on the entry before it.
      const drawn = placeIndex('task:a')
      const after = placeIndex(null)
      expect(drawn).toBe(LEFT_ENTRY)
      expect(after).toBe(1)
      expect(poppedSideClosed({ node: 'main', open: 'task:a' }, { node: 'main', open: null }, drawn !== after)).toBe(true)
      // On its own entry the place has the browser's index, and a write in place keeps it.
      vi.stubGlobal('window', { location: { search: '?node=main&open=task%3Aa' }, history: { state: { idx: 2 } } })
      expect(placeIndex('task:a')).toBe(2)
    } finally { vi.unstubAllGlobals() }
  })
})

const root = path.resolve(__dirname, '../../web/src')
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return name === 'node_modules' ? [] : sources(full)
    return /\.(tsx?|jsx?)$/.test(name) ? [full] : []
  })
}
/** The source with comments blanked (same length, so offsets keep their lines): a comment that
 *  names `?open=` is not a write. */
const code = (file: string) => readFileSync(file, 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/.*$/gm, (m, pre: string) => pre + ' '.repeat(m.length - pre.length))
/** A write of the `open` param: set or append (across lines too), an object key handed to
 *  createSearchParams or a setter, or an address with `open=` built by hand. */
const OPEN_WRITE = /\.(?:set|append)\(\s*['"`]open['"`]|[?&]open=|createSearchParams\(\s*\{[^}]*\bopen\s*:/g
const lineOf = (src: string, at: number) => src.slice(0, at).split('\n').length
const body = (src: string, start: string): string => {
  const at = src.indexOf(start)
  expect(at, `${start} not found`).toBeGreaterThan(-1)
  return src.slice(at, src.indexOf('\n  }, [', at))
}

describe('every opening beside a page follows the rule (a new way in fails here)', () => {
  const org = path.join(root, 'pages/OrgPage.tsx')
  const taskbar = path.join(root, 'components/sessions/AppTaskbar.tsx')

  it('only the Org page and its taskbar fallback write `open`, and nothing builds an `open=` address by hand', () => {
    const writers = sources(root).flatMap((file) => {
      const src = code(file)
      return [...src.matchAll(OPEN_WRITE)].map((m) => `${path.relative(root, file)}:${lineOf(src, m.index!)}`)
    })
    const others = writers.filter((w) => !w.startsWith('pages/OrgPage.tsx:') && !w.startsWith('components/sessions/AppTaskbar.tsx:'))
    expect(others, 'open the thing through useOpenTask (it reaches OrgPage openSide), never by writing ?open=').toEqual([])
  })

  it('each write of `open` is in a function that takes its options from sideOpenNav, or a marked restore of a kept panel', () => {
    for (const file of [org, taskbar]) {
      const raw = readFileSync(file, 'utf8')
      const src = code(file)
      for (const m of src.matchAll(OPEN_WRITE)) {
        const at = m.index!
        const line = lineOf(src, at)
        const above = raw.split('\n').slice(Math.max(0, line - 4), line - 1).join('\n')
        // The function the write is in, from its start (the nearest callback or arrow function above).
        const starts = [...src.slice(0, at).matchAll(/=\s*(?:useCallback|useLeanCallback)\(|const \w+ = \([^)]*\) =>/g)]
        const from = starts.length ? starts[starts.length - 1].index! : 0
        // Its options are taken before the write, at the click (sideOpenNav reads the entry then).
        const ok = /\/\/ history: a restore/.test(above) || /sideOpenNav\(/.test(src.slice(from, at))
        expect(ok, `${path.relative(root, file)}:${line} writes ?open= without the history rule (sideOpenNav in its function, or "// history: a restore" above a restore)`).toBe(true)
      }
    }
  })

  it('the Org page opens beside it through sideOpenNav on every layout, and its close agrees with Back', () => {
    const src = readFileSync(org, 'utf8')
    const open = body(src, 'const openSide = useCallback(')
    expect(open).toMatch(/sideOpenNav\(/)
    expect(open).not.toMatch(/replace:\s*true|\bphone\b/)
    const close = body(src, 'const closeSide = useCallback(')
    expect(close).toMatch(/closePlan\(\)/)
    expect(close).toMatch(/plan !== 'replace'\) \{ navigate\(-1\)/)
    // The note of the place shown runs after its drawing: it takes that place's entry, not the browser's now.
    expect(src).toMatch(/const idx = placeIndex\(openParam\);\n\s+lastPlace\.current = /)
    // A close over a panel closes that one too, on the entry it lands on.
    expect(close).toMatch(/closeAfterBack\.current = entryIndex\(\)/)
  })

  it('an App\'s detail page pushes its opening the same way (Back returns to the grid)', () => {
    const src = readFileSync(path.join(root, 'pages/AppsPage.tsx'), 'utf8')
    const open = src.slice(src.indexOf('const openDetail = useCallback('), src.indexOf('}, [detailOpen, setParams])'))
    expect(open).toMatch(/state:\s*\{\s*fromApps:\s*true\s*\}/)
    expect(open).not.toMatch(/replace:\s*true/)
  })
})
