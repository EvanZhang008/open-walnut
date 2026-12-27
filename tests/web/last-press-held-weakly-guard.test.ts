/**
 * What he pressed last is kept by a weak reference.
 *
 * A module that keeps the element of a press keeps it until the next press. When that press closed a
 * chat, the button holds its whole column: about 1,400 DOM nodes stay in memory with their chat.
 * Found four times: utils/selection-echo.ts and utils/find-scope.ts (2026-11-09), the timer ring
 * (2026-12-26), components/sessions/jump-landing.ts (2026-12-27). The browser check of the effect is
 * tests/e2e/browser/session-column-close-releases-dom.spec.ts; this one names the line.
 */
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.join(__dirname, '../../web/src')

/** Kept while the button is down only, and cleared on its release. */
const CLEARED: Record<string, string> = {
  'utils/selection-guard.ts pointerDownTarget': 'cleared by pointerup, pointercancel and blur',
}

/** The module variables of a source that are given an event's own element as it is. */
function heldTargets(source: string): string[] {
  const held = new Set<string>()
  for (const [, name] of source.matchAll(/^(?:export )?let (\w+)/gm)) {
    for (const [, value] of source.matchAll(new RegExp(`(?<![\\w.])${name} = ([^;\\n]+)`, 'g'))) {
      if (/(?:^|[?:|&] ?)\w+\.(?:target|currentTarget|relatedTarget)(?: as [\w<>| ]+)?\s*(?:$|[:|&}]|\?\?)/.test(value)) held.add(name)
    }
  }
  return [...held]
}

describe('an element pressed last is held weakly', () => {
  it('reads the shapes it must catch, and only those', () => {
    const at = (line: string) => heldTargets(`let last: EventTarget | null = null;\nconst on = (e: Event) => { ${line} };`)
    expect(at('last = e.target;')).toEqual(['last'])
    expect(at('if (e.isTrusted) { at = 1; last = e.target; }')).toEqual(['last'])
    expect(at('last = e.target as HTMLElement;')).toEqual(['last'])
    expect(at('last = e.target instanceof Node ? e.target : null;')).toEqual(['last'])
    expect(at('last = e.target ? new WeakRef(e.target) : null;')).toEqual([])
    expect(at('last = e.target instanceof Element ? new WeakRef(e.target) : null;')).toEqual([])
    expect(at('last = inside(e.target) ? null : 1;')).toEqual([])
    expect(at('const target = e.target;')).toEqual([])
  })

  it('no module keeps an event\'s element, but the ones that let go of it', () => {
    const found = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f))
      .flatMap((f) => heldTargets(readFileSync(path.join(SRC, f), 'utf8')).map((name) => `${f.split(path.sep).join('/')} ${name}`))
    expect(found.sort(), 'keep it as new WeakRef(e.target), as utils/find-scope.ts does').toEqual(Object.keys(CLEARED).sort())
  })
})
