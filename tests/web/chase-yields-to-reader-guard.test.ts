/**
 * A chase (a write of the chat box repeated over the next few frames) stops once the reader takes
 * the box: it reads his state each frame and returns.
 *
 * 2026-12-16, WebKit trace of tests/e2e/browser/session-reader-split.spec.ts on a loaded host: the
 * page drew about one frame a second, so the composer-prefill jump's seven frames ran for five
 * seconds after the reading split opened, and each wrote the chat below back to its end the moment
 * his wheel's scroll landed (scrollTop 351, then 1631 in the same millisecond). Frames are counted,
 * not timed, so a chase that does not ask whether he moved holds the box for as long as the page
 * is slow. A new chase that writes the box without such a check fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const DIR = path.join(ROOT, 'web/src')

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name)
    return d.isDirectory() ? files(p) : /\.tsx?$/.test(d.name) ? [p] : []
  })
}

/** Each `const chase = () => {` body (up to its closing `};` at the same indent) that writes a scrollTop. */
export function chases(src: string): string[] {
  const out: string[] = []
  const head = /^(\s*)const chase = \(\) => \{\n/gm
  for (let m = head.exec(src); m; m = head.exec(src)) {
    const end = src.indexOf(`\n${m[1]}};`, m.index + m[0].length)
    const body = src.slice(m.index + m[0].length, end < 0 ? undefined : end)
    if (/scrollTop\s*[+-]?=|closeShrinkGap\(\)/.test(body)) out.push(body)
  }
  return out
}

/** The body returns when the reader is no longer following, or when his input came after the chase began. */
export const asksTheReader = (body: string): boolean =>
  /^\s*if \(.*(?:!isAtBottom\.current|lastUserInput\.current > \w+).*\).*return\b/m.test(body)

describe('a chase of the chat box gives way to the reader', () => {
  it('every chase that writes the box asks whether he took it', () => {
    const bad: string[] = []
    let seen = 0
    for (const f of files(DIR)) {
      for (const body of chases(fs.readFileSync(f, 'utf-8'))) {
        seen++
        if (!asksTheReader(body)) bad.push(`${path.relative(ROOT, f)}: ${body.trim().split('\n')[0]}`)
      }
    }
    expect(seen, 'the composer-prefill jump and the shrink gap chase are found').toBeGreaterThanOrEqual(2)
    expect(bad, 'end the chase once the reader left the end (!isAtBottom.current) or gave input after it began (lastUserInput.current > its start)').toEqual([])
  })

  it('tells a chase that asks from one that does not', () => {
    const asks = chases('  const chase = () => {\n    if (!el || lastUserInput.current > askedAt) return;\n    el.scrollTop = el.scrollHeight;\n  };\n')
    const shrink = chases('  const chase = () => {\n    if (!isShown(s) || !isAtBottom.current || selectionActive()) { owed = 0; return; }\n    closeShrinkGap();\n  };\n')
    const blind = chases('  const chase = () => {\n    if (!el) return;\n    el.scrollTop = el.scrollHeight;\n    isAtBottom.current = true;\n  };\n')
    const noWrite = chases('  const chase = () => {\n    count++;\n  };\n')
    expect([asks.length, shrink.length, blind.length, noWrite.length]).toEqual([1, 1, 1, 0])
    expect(asksTheReader(asks[0])).toBe(true)
    expect(asksTheReader(shrink[0])).toBe(true)
    expect(asksTheReader(blind[0]), 'setting isAtBottom is not asking it').toBe(false)
  })
})
