/**
 * Browser specs place a full-screen sheet where web/src/styles/fullscreen-tab.css puts it: the
 * tab's full screen, a `--fullscreen-gutter` strip above and below (2026-10-27, "full screen is
 * the tab's"). The sheet it replaced sat 2.5vh from the top (globals.css, still there and always
 * overridden), and workflow-overview.spec.ts kept expecting that one: its "fullscreen sheet inside
 * the window" check failed on every run from then on, listed as a known failure, and hid what the
 * test checks after it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const DIR = path.join(ROOT, 'tests/e2e/browser')
const CSS = path.join(ROOT, 'web/src/styles/fullscreen-tab.css')

function specFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? specFiles(p) : /\.(ts|tsx)$/.test(e.name) ? [p] : []
  })
}

const sources = specFiles(DIR).map((f) => ({ rel: path.relative(DIR, f), text: fs.readFileSync(f, 'utf8') }))

describe('browser specs: a full-screen sheet keeps the gutter fullscreen-tab.css gives it', () => {
  const gutter = Number(/--fullscreen-gutter:\s*(\d+)px/.exec(fs.readFileSync(CSS, 'utf8'))?.[1])

  it('the CSS names its gutter', () => {
    expect(gutter).toBeGreaterThan(0)
  })

  it('every spec that names the gutter names the CSS value', () => {
    const named = sources.flatMap(({ rel, text }) =>
      [...text.matchAll(/\bFULLSCREEN_GUTTER\s*=\s*(\d+)/g)].map((m) => ({ rel, value: Number(m[1]) })))
    expect(named.length, 'workflow-overview.spec.ts names it').toBeGreaterThan(0)
    expect(named.filter((n) => n.value !== gutter).map((n) => `${n.rel}: ${n.value}`)).toEqual([])
  })

  it('no spec expects a sheet 2.5vh from the top', () => {
    const bad = sources.flatMap(({ rel, text }) => text.split('\n').flatMap((line, i) =>
      /^\s*(\/\/|\/?\*)/.test(line) ? []
        : /(\bvh|innerHeight|height)\s*\*\s*0\.025\b|0\.025\s*\*\s*(\bvh|innerHeight|\w*[Hh]eight)/.test(line) ? [`${rel}:${i + 1}`] : []))
    expect(bad, `a full-screen sheet starts at the ${gutter}px gutter (fullscreen-tab.css)`).toEqual([])
  })
})
