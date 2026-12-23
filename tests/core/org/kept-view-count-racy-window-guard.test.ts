/**
 * The class guard of a test that counts kept node views right after it wrote the files they read
 * (2026-12-23, main CI: tests/core/org/node-view-readers.test.ts failed at times with "the kept view
 * answered: expected 2 to be 0"). A file changed less than RACY_MS ago is read each time and never
 * kept (src/utils/json-kept.ts), so on a quick run each read got a new list and computed its view
 * again: whether the count held was up to how long the lines between took.
 *
 * The rule: a test that counts views computed or hit steps past that window by itself, with
 * `_setRacyMsForTest` or a clock it moves on (`offset += ...`), or runs with nothing kept
 * (WALNUT_STORE_FREEZE = '0'), where every read computes whatever the window says.
 */
import { globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../../..')
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const COUNTS = (text: string) => /\b(?:nodeViewStats|nodeViewReaderCounts)\b/.test(text) && /\b(?:computed|hits)\b/.test(text)
const PAST_WINDOW = /\b_setRacyMsForTest\(|\boffset \+= |WALNUT_STORE_FREEZE = '0'/
const unready = (text: string) => { const c = code(text); return COUNTS(c) && !PAST_WINDOW.test(c) }

describe('tests that count kept node views', () => {
  const files = globSync('tests/**/*.test.ts', { cwd: ROOT }).filter((f) => !f.endsWith('racy-window-guard.test.ts'))
  const counting = files.filter((f) => COUNTS(code(readFileSync(path.join(ROOT, f), 'utf8'))))

  it('each steps past the window in which a file just written is not kept', () => {
    expect(counting.length, 'the scan finds the tests').toBeGreaterThanOrEqual(4)
    expect(counting.filter((f) => unready(readFileSync(path.join(ROOT, f), 'utf8'))),
      'a file just written is not kept for 100 ms: call _setRacyMsForTest(-1e15) in beforeAll (null in afterAll)').toEqual([])
  })

  it('finds a count with no step, and takes each kind of step', () => {
    const count = 'const n = nodeViewStats().computed\n'
    expect(unready(count)).toBe(true)
    expect(unready(`// _setRacyMsForTest(-1e15)\n${count}`), 'a comment is no step').toBe(true)
    expect(unready(`_setRacyMsForTest(-1e15)\n${count}`)).toBe(false)
    expect(unready(`offset += 150\n${count}`)).toBe(false)
    expect(unready('const n = nodeViewStats().rowsChecked\n'), 'rows, not views').toBe(false)
  })
})
