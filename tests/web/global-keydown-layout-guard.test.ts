/**
 * Guard: a keydown listener on the document or the window reads layout only once it knows the key
 * is its own (2026-12-02: the task search's Cmd+K and / listener read the main page's rects on every
 * key, so the Enter that sent a thread card's Follow up paid a forced layout of the whole page before
 * the frame that takes the card away: 45 to 84 ms in WebKit).
 *
 * The class, read from the source of the web: a named handler passed to
 * `document|window.addEventListener('keydown', handler)`. Its body may read layout
 * (getClientRects, getBoundingClientRect, checkVisibility, offset and client sizes, getComputedStyle)
 * only after its first test of the key (`.key`, `.code`, `isCommand(` and the like).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const LAYOUT = /\.(getClientRects|getBoundingClientRect|checkVisibility)\(|\.(offsetWidth|offsetHeight|offsetParent|clientHeight|clientWidth|scrollHeight)\b|getComputedStyle\(/
const KEY = /\.(key|code|keyCode)\b|isCommand\(|matchesShortcut|isShortcut|shortcut|hotkey/i

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}

/** The global keydown handlers of one file that read layout before they look at the key. */
export function layoutBeforeKey(file: string, src: string): string[] {
  const out: string[] = []
  for (const m of src.matchAll(/(?:document|window)\.addEventListener\(\s*['"]keydown['"]\s*,\s*([A-Za-z_$][\w$]*)/g)) {
    const name = m[1]!
    const def = new RegExp(`(?:function\\s+${name}\\s*\\([^)]*\\)\\s*(?::[^{]+)?\\{|const\\s+${name}\\s*=\\s*(?:useCallback\\()?\\s*\\([^)]*\\)\\s*(?::[^=]+)?=>\\s*\\{)`).exec(src)
    if (!def) continue
    let i = def.index + def[0].length
    for (let depth = 1; i < src.length && depth; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') depth-- }
    const body = src.slice(def.index + def[0].length, i)
    const layout = body.search(LAYOUT)
    const key = body.search(KEY)
    if (layout >= 0 && (key < 0 || layout < key)) out.push(`${file}:${src.slice(0, def.index).split('\n').length} ${name}`)
  }
  return out
}

describe('a global keydown listener reads layout only for its own keys', () => {
  const files = walk('web/src').map((f) => f.split(path.sep).join('/'))

  it('finds the global keydown listeners', () => {
    const listeners = files.filter((f) => /(?:document|window)\.addEventListener\(\s*['"]keydown['"]/.test(fs.readFileSync(f, 'utf8')))
    expect(listeners).toEqual(expect.arrayContaining(['web/src/components/tasks/TodoSearchBar.tsx']))
  })

  it('none reads layout before it looks at the key', () => {
    const bad = files.flatMap((f) => layoutBeforeKey(f, fs.readFileSync(f, 'utf8')))
    expect(bad, 'test the key first, then read layout').toEqual([])
  })

  it('catches the shape it was written for', () => {
    const before = `useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const main = inputRef.current?.closest('.main-page');
      if (!main?.getClientRects().length) return;
      if (isCommand(e, 'task.search')) { e.preventDefault(); reveal(); }
    }
    document.addEventListener('keydown', handleKeyDown);
  }, []);`
    expect(layoutBeforeKey('x.tsx', before)).toEqual(['x.tsx:2 handleKeyDown'])
    const after = before.replace(`      const main = inputRef.current?.closest('.main-page');
      if (!main?.getClientRects().length) return;
      if (isCommand(e, 'task.search')) { e.preventDefault(); reveal(); }`, `      if (!isCommand(e, 'task.search')) return;
      if (!inputRef.current?.closest('.main-page')?.getClientRects().length) return;
      e.preventDefault(); reveal();`)
    expect(layoutBeforeKey('x.tsx', after)).toEqual([])
  })
})
