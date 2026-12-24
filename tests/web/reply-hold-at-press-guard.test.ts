/**
 * A box that keeps its height for a stay holds it from his press, never from a later render
 * (2026-12-10, the old Threads list at 390 and 800 px, the list scrolled to its end: his Follow up
 * scrolled it 63 to 82 px). ChatInput empties its field and resets the field's height itself
 * (resetInput) before it calls the send, so the box was shorter for a moment, and a layout read in
 * that moment (React putting the focus back) let the browser scroll a list at its end up; the render
 * that held the height came after. ReplyComposer pins its height in the capture of the send key's
 * click and of Enter, which run before ChatInput's own handlers, and lets it go when nothing holds it.
 *
 * Read from source: the pin in ReplyComposer, the order in ChatInput that makes it needed, and every
 * height hold of a sent box being ReplyComposer's (a new one must hold from the press too).
 * Browser case: tests/e2e/browser/thread-list-every-press-stays.spec.ts (toListEnd).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const WEB_SRC = path.resolve(import.meta.dirname, '../../web/src')
const read = (rel: string) => fs.readFileSync(path.join(WEB_SRC, rel), 'utf8')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

describe('a held reply box holds its height from the press', () => {
  it('ChatInput still empties the field before it sends (the reason the pin is needed)', () => {
    const src = read('components/chat/ChatInput.tsx')
    const body = src.slice(src.indexOf('const dispatchSend = ('))
    expect(body.indexOf('resetInput(true)')).toBeGreaterThan(0)
    expect(body.indexOf('resetInput(true)')).toBeLessThan(body.indexOf('const result = cb('))
  })

  it('ReplyComposer pins the box at the send key and at Enter, in the capture phase', () => {
    const src = read('components/chat/ReplyComposer.tsx')
    const click = src.split('\n').find((l) => l.includes('onClickCapture=')) ?? ''
    // The send key, by its test id (onSendKey), the one read of every press on it.
    expect(click).toContain('onSendKey(e.target)')
    expect(src).toMatch(/const onSendKey = [^\n]*\[data-testid="\$\{sendTestId\}"\]/)
    expect(click).toContain('pin()')
    // Enter first lets go of an option waiting for this field (answer-fields.tsx sends: it writes no style and reads no layout), then pins.
    expect(src).toMatch(/onKeyDownCapture=\{\(e\) => \{ if \(e\.key === 'Enter'\) \{ answerField\.sends\(\); pin\(\); \} \}\}/)
    const pin = src.slice(src.indexOf('const pin = () => {'), src.indexOf('const send = async'))
    expect(pin).toContain('el.style.minHeight = `${pressed.current}px`')
    // Let go when nothing holds it: no send came, or the list holds no press.
    expect(pin).toContain('release()')
    // After a send, held until the send settles, never let go at a frame the stay may not have drawn by.
    const send = src.slice(src.indexOf('const send = async'))
    // A failed send lets go at once; a settled one lets go after (holdOnSend: after the render its settle brings).
    expect(send).toContain('try { ok = await sent; } catch (e) { release(); throw e; }')
    expect(send).toMatch(/if \(holdOnSend && !holding\.current\) \{ setSettles\(\(n\) => n \+ 1\); return ok; \}\s*release\(\);/)
    expect(send).not.toContain('requestAnimationFrame(release)')
  })

  it('every height hold of a sent box is ReplyComposer holdHeight', () => {
    const holders = walk(WEB_SRC)
      .filter((f) => /\bholdHeight\s*[?:]/.test(fs.readFileSync(f, 'utf8')) && /interface \w+Props/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(WEB_SRC, f))
    expect(holders).toEqual(['components/chat/ReplyComposer.tsx'])
  })
})
