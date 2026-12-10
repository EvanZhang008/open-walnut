/**
 * An editor made to take the caret gets it once it has a layout box (web/src/utils/focus-when-laid-out.ts).
 *
 * 2026-12-10: a new note's editor was focused by tiptap's own autofocus, once, a tick after mount;
 * in 3 of 4 Chromium runs it had no box yet then (getClientRects() empty), the focus landed nowhere
 * and the caret stayed on the New note button (quick-question-names.spec.ts went red on main).
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { focusWhenLaidOut } from '../../web/src/utils/focus-when-laid-out'

type Fake = { isConnected: boolean; boxes: number; getClientRects: () => { length: number }; contains: (n: unknown) => boolean }
const frames: Array<() => void> = []
const g = globalThis as Record<string, unknown>
let active: unknown = null
const body = { tag: 'body' }

function fakeEl(boxes = 0): Fake {
  const el: Fake = { isConnected: true, boxes, getClientRects: () => ({ length: el.boxes }), contains: (n) => n === el }
  return el
}
function runFrame(): void { const f = frames.shift(); f?.() }

beforeEach(() => {
  frames.length = 0
  active = body
  g.document = { get activeElement() { return active }, body }
  g.requestAnimationFrame = (f: () => void) => { frames.push(f); return frames.length }
  g.cancelAnimationFrame = () => { frames.length = 0 }
})
afterEach(() => { delete g.document; delete g.requestAnimationFrame; delete g.cancelAnimationFrame })

describe('focusWhenLaidOut', () => {
  it('waits for the box: no focus while it has none, one focus the frame it has one', () => {
    const el = fakeEl(0)
    let focused = 0
    focusWhenLaidOut(el as never, () => { focused++ })
    expect(focused).toBe(0)
    runFrame(); runFrame()
    expect(focused).toBe(0)
    el.boxes = 1
    runFrame()
    expect(focused).toBe(1)
    runFrame()
    expect(focused).toBe(1)
  })

  it('focuses at once when the box is there', () => {
    let focused = 0
    focusWhenLaidOut(fakeEl(1) as never, () => { focused++ })
    expect(focused).toBe(1)
  })

  it('never takes the caret back from where the person put it meanwhile', () => {
    const button = { tag: 'button' }
    active = button
    const el = fakeEl(0)
    let focused = 0
    focusWhenLaidOut(el as never, () => { focused++ })
    active = { tag: 'another input' }
    el.boxes = 1
    runFrame()
    expect(focused).toBe(0)
  })

  it('waits while the element is not on the page yet (tiptap moves its editor in later), and gives up after its time', () => {
    let focused = 0
    const el = fakeEl(1)
    el.isConnected = false
    focusWhenLaidOut(el as never, () => { focused++ })
    runFrame()
    expect(focused).toBe(0)
    el.isConnected = true
    runFrame()
    expect(focused).toBe(1)
    let late = 0
    const never = fakeEl(0)
    focusWhenLaidOut(never as never, () => { late++ }, 0)
    never.boxes = 1
    runFrame()
    expect(late).toBe(0)
  })

  it('no editor in web/src uses tiptap autofocus (it focuses once, maybe before a box): focusWhenLaidOut instead', () => {
    const root = path.join(__dirname, '../../web/src')
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.(tsx?|jsx?)$/.test(e.name)) {
          const src = fs.readFileSync(p, 'utf8')
          if (!/from '@tiptap\//.test(src)) continue
          for (const m of src.matchAll(/\bautofocus:\s*([^,\n}]+)/g)) if (m[1].trim() !== 'false') hits.push(`${path.relative(root, p)}: autofocus: ${m[1].trim()}`)
        }
      }
    }
    walk(root)
    expect(hits).toEqual([])
  })
})
