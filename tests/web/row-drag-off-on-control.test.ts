/**
 * A control inside a native drag handle row keeps the row's drag off through a press that began on
 * it (web/src/components/tasks/TierProjectLabel.tsx, rowDragOffOnControl).
 *
 * 2026-12-01: the pinned tier's project label turned its drag off as the pointer entered its fold
 * chevron and back on as the pointer left it, even with the button still held. A press that slipped
 * off the 13px chevron onto the label started a project drag, the browser sent no click, and nothing
 * folded (tests/e2e/browser/tab-press-reflow.spec.ts, the pinned tier case, failed in CI on it).
 *
 * Members, from the source: every pointer enter or leave handler under web/src that sets an
 * element's `draggable`. Each must be the one helper, which re-arms only once the press ended.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../web/src')
const HELPER = path.join(SRC, 'components/tasks/TierProjectLabel.tsx')

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name)
    if (d.isDirectory()) return sources(p)
    return /\.(tsx|ts)$/.test(d.name) ? [p] : []
  })
}

describe('a control in a drag handle row keeps the drag off through its press', () => {
  it('no pointer enter or leave handler sets draggable inline', () => {
    const inline = sources(SRC).flatMap((file) => {
      const text = fs.readFileSync(file, 'utf8')
      return [...text.matchAll(/onPointer(?:Enter|Leave)=\{[^\n]*\.draggable\s*=/g)].map(() => path.relative(SRC, file))
    })
    expect(inline, 'spread rowDragOffOnControl(inert) from TierProjectLabel.tsx instead').toEqual([])
  })

  it('the helper re-arms on leave only when no button is held, else when the press ends', () => {
    const text = fs.readFileSync(HELPER, 'utf8')
    const helper = text.slice(text.indexOf('export function rowDragOffOnControl'), text.indexOf('export interface TierProjectLabelRowProps'))
    expect(helper).toMatch(/e\.buttons & 1\) === 0/)
    expect(helper).toMatch(/addEventListener\('pointerup', end, true\)/)
    expect(helper).toMatch(/addEventListener\('pointercancel', end, true\)/)
    expect((text.match(/\{\.\.\.rowDragOffOnControl\(inert\)\}/g) ?? []).length, 'the chevron and the actions both use it').toBe(2)
  })
})
