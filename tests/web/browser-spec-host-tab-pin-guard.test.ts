/**
 * Browser specs pin the folder picker to a host tab only through pinLocalHostTab
 * (tests/e2e/browser/draft-helpers.ts), which waits for the picker's list first.
 *
 * The host tabs render in the same commit as the path list: both come from GET
 * /api/sessions/working-dirs. A spec that asked a tab `isVisible()` right after the picker
 * opened read "no tabs" whenever that answer came late, skipped the pin and went on with the
 * All tab, where the field keeps a local path absolute (2026-12-05 on a loaded dev host:
 * session-path-selector.spec.ts expected `~/ps-fixture/...` and got `/tmp/walnut-pw-.../ps-fixture/...`,
 * a different case failing on each run). Seven files carried their own copy of the check;
 * some waited for the list first, some did not.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const DIR = path.resolve(import.meta.dirname, '../e2e/browser')
const HELPER_FILE = 'draft-helpers.ts'
const HELPER = 'export async function pinLocalHostTab('

function specFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? specFiles(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : []
  })
}

/** The lines [start, end) of the helper's own body in draft-helpers.ts. */
function helperRange(lines: string[]): [number, number] {
  const start = lines.findIndex((l) => l.startsWith(HELPER))
  if (start < 0) return [-1, -1]
  const end = lines.findIndex((l, i) => i > start && l === '}')
  return [start, end]
}

/** Lines that read a host tab's visibility as a snapshot: `<tab>.isVisible()`. */
function hostTabSnapshots(source: string, isHelperFile: boolean): number[] {
  const lines = source.split('\n')
  const [from, to] = isHelperFile ? helperRange(lines) : [-1, -1]
  // Names bound to a host tab locator (`const localTab = picker.locator('.sps-host-tab', ...)`).
  const names = new Set<string>()
  for (const line of lines) {
    const m = /\b(?:const|let)\s+(\w+)\s*=.*sps-host-tab/.exec(line)
    if (m) names.add(m[1])
  }
  const hits: number[] = []
  lines.forEach((line, i) => {
    if (i >= from && i < to) return
    if (/^\s*(\/\/|\/?\*)/.test(line)) return
    const inline = /sps-host-tab.*\.isVisible\(/.test(line)
    const named = [...names].some((n) => new RegExp(`\\b${n}\\.isVisible\\(`).test(line))
    if (inline || named) hits.push(i + 1)
  })
  return hits
}

describe('browser specs: a host tab is pinned only through pinLocalHostTab', () => {
  it('no spec asks a host tab isVisible() on its own', () => {
    const bad: string[] = []
    for (const file of specFiles(DIR)) {
      const rel = path.relative(DIR, file)
      for (const line of hostTabSnapshots(fs.readFileSync(file, 'utf8'), rel === HELPER_FILE)) bad.push(`${rel}:${line}`)
    }
    expect(bad, `call pinLocalHostTab(picker) from ${HELPER_FILE}: it waits for the list the tabs render with`).toEqual([])
  })

  it('the helper waits for the list before it looks for the tab', () => {
    const lines = fs.readFileSync(path.join(DIR, HELPER_FILE), 'utf8').split('\n')
    const [from, to] = helperRange(lines)
    expect(from, `${HELPER_FILE} exports pinLocalHostTab`).toBeGreaterThanOrEqual(0)
    const body = lines.slice(from, to)
    const listed = body.findIndex((l) => /sps-path-item.*toBeVisible/.test(l))
    const looked = body.findIndex((l) => /\.isVisible\(/.test(l))
    expect(listed, 'the helper waits for a listed row').toBeGreaterThanOrEqual(0)
    expect(looked, 'the helper reads the tab only after the row').toBeGreaterThan(listed)
  })

  it('catches a bare snapshot, named or inline, and leaves comments alone', () => {
    expect(hostTabSnapshots([
      "const localTab = page.locator('.sps-host-tab', { hasText: 'This Mac' })",
      'if (await localTab.isVisible()) await localTab.click()',
      "if (await picker.locator('.sps-host-tab').first().isVisible()) return",
      '// a bare localTab.isVisible() raced the fetch',
    ].join('\n'), false)).toEqual([2, 3])
  })
})
