/**
 * A test that spies on an element's focus waits for the call.
 *
 * Components give the focus back in a later frame (`requestAnimationFrame`, so the element is
 * on the page again): VoiceAccuracyTakes returns it to the row a dialog came from that way. A
 * test that checked the spy right after the dialog was gone passed on an idle machine and failed
 * on a busy CI runner (CI run 47753775895, tests/web/voice-accuracy-detail.test.ts: "expected
 * spy to be called at least once"), because the frame had not run yet.
 *
 * The class: a spy put on an element's `focus` (`el.focus = spy`) whose call is asserted outside
 * `vi.waitFor`. A new one fails here until it waits. (That it is NOT called is checked at once:
 * there is nothing to wait for.)
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '..', '..')

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) testFiles(p, out)
    else if (/\.test\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** Lines that assert a focus spy's call without waiting for it. */
export function bareFocusAsserts(src: string): string[] {
  const spies = [...src.matchAll(/\.focus = (\w+)\s*$/gm)].map((m) => m[1])
  if (!spies.length) return []
  return src.split('\n').filter((line) => spies.some((s) =>
    new RegExp(`expect\\(${s}\\)\\.toHaveBeenCalled`).test(line) && !line.includes('waitFor')))
}

describe('a focus spy is waited for', () => {
  it('no test asserts a focus spy outside vi.waitFor', () => {
    const offenders: string[] = []
    for (const file of testFiles(join(ROOT, 'tests', 'web'))) {
      if (file === __filename) continue
      for (const line of bareFocusAsserts(readFileSync(file, 'utf8'))) offenders.push(`${relative(ROOT, file)}: ${line.trim()}`)
    }
    expect(offenders, 'wrap it: await vi.waitFor(() => expect(spy).toHaveBeenCalled())').toEqual([])
  })

  it('finds the shape it guards', () => {
    expect(bareFocusAsserts("row.focus = focus\nexpect(focus).toHaveBeenCalled()\n")).toHaveLength(1)
    expect(bareFocusAsserts("row.focus = focus\nexpect(focus).not.toHaveBeenCalled()\n")).toEqual([])
    expect(bareFocusAsserts("row.focus = focus\nawait vi.waitFor(() => expect(focus).toHaveBeenCalled())\n")).toEqual([])
  })
})
