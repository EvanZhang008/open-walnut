/**
 * Guard: a thread card's close keeps what he reads where it is (experiment threads_close_motion;
 * web/src/components/org/leave-motion-run.ts closeUp, leave-motion-parts.ts readsBelow). 2026-12-05,
 * a recording: the close held the scroll keeper down and pinned the scroll, so after the hold the rows
 * below glided up by the whole card (885 px) and the card under his pointer left the view.
 *
 * The class, read from the source (comments left out):
 *  - every write of a scroll in the close motion's files (web/src/components/org/leave-*.ts) is listed
 *    in WRITES with why; a new one fails until it is listed (a close that moves the scroll must ask
 *    what he reads, as closeUp does);
 *  - closeUp asks readsBelow once, and only closeUp does: when he reads below the card, the scroll
 *    takes the gap (never past its top), the copy stays where it is drawn, and the rows above glide
 *    down; else the rows below glide up as before;
 *  - every glide starts where its row is drawn (spots read before a running glide is stopped).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = process.cwd()
const DIR = path.join(ROOT, 'web/src/components/org')
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const files = fs.readdirSync(DIR).filter((f) => /^leave-.*\.ts$/.test(f)).sort()
const read = (f: string) => strip(fs.readFileSync(path.join(DIR, f), 'utf8'))

/** `file: the line as written (trimmed)` → why it writes the scroll. */
const WRITES: Record<string, string> = {
  'leave-motion-run.ts: if (Math.abs(b.scrollTop - to) >= 0.5) { markProgrammaticScroll(); b.scrollTop = to; }':
    'closeUp: the scroll where it stood (a clamp put back), or less by the gap when he reads below the card (readsBelow)',
}

describe('a close keeps what he reads where it is', () => {
  it('every scroll write of the close motion is listed', () => {
    const found = files.flatMap((f) => read(f).split('\n').filter((l) => /\.scroll(Top|Left)\s*=(?!=)|\.scrollTo\(|\.scrollBy\(|scrollIntoView\(/.test(l)).map((l) => `${f}: ${l.trim()}`))
    expect(found.filter((k) => !(k in WRITES)), 'a new scroll write in the close motion: list it in WRITES with why').toEqual([])
    expect(Object.keys(WRITES).filter((k) => !found.includes(k)), 'a listed write no longer in the source').toEqual([])
  })

  it('closeUp asks readsBelow, and the scroll takes the gap only when it can', () => {
    const run = read('leave-motion-run.ts')
    const body = run.slice(run.indexOf('export function closeUp('), run.indexOf('\nexport function settle('))
    expect(body).toContain('const keep = !surface && !!b && followers.length > 0 && readsBelow(out, root, b);')
    expect(body).toMatch(/const above = keep \? followersOf\(out, b!, \{ top: b!\.getBoundingClientRect\(\)\.top - gap, bottom: window\.innerHeight \}, true\) : \[\];/)
    expect(body).toMatch(/const before = spotsOf\(movers\);\s*for \(const f of movers\) stopSlide\(f\);/)
    expect(body).toContain('const to = shift >= 0.5 && st0 - shift >= 0 ? st0 - shift : st0;')
    expect(body).toContain('if (to !== st0) out.style.top = `${parseFloat(out.style.top) - (st0 - to)}px`;')
    expect(body).toContain('const moves = movers.map((f, i) => ({ el: f, glide: glideOf(f, before[i]!) }));')
    const callers = files.flatMap((f) => (read(f).match(/\breadsBelow\(/g) ?? []).map(() => f))
    expect(callers.sort()).toEqual(['leave-motion-parts.ts', 'leave-motion-run.ts'])
  })

  it('what he reads is the row under his resting pointer, else a focus he reads by; with none, a card whose top is above the view', () => {
    const parts = read('leave-motion-parts.ts')
    expect(parts).toMatch(/export function readAt\(root: HTMLElement\): Element \| null \{[\s\S]*?if \(p && !p\.touch && windowHis\(\)\)[\s\S]*?hovered\(hit\)[\s\S]*?focusReads\(a\)/)
    expect(parts).toMatch(/export function readsBelow\([\s\S]*?DOCUMENT_POSITION_FOLLOWING\);\s*return el\.getBoundingClientRect\(\)\.top < box\.getBoundingClientRect\(\)\.top - 0\.5;/)
  })
})
