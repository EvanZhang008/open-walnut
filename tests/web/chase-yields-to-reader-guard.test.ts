/**
 * A frame chase of the chat box (a function that writes the box and schedules itself again with
 * requestAnimationFrame) stops once the reader takes the box: before its write it asks his state
 * and returns.
 *
 * 2026-12-16, WebKit trace of tests/e2e/browser/session-reader-split.spec.ts on a loaded host: the
 * page drew about one frame a second, so the composer-prefill jump's seven frames ran for five
 * seconds after the reading split opened, and each wrote the chat below back to its end the moment
 * his wheel's scroll landed (scrollTop 351, then 1631 in the same millisecond). Frames are counted,
 * not timed, so a chase that does not ask whether he moved holds the box for as long as the page
 * is slow. The browser proof is that spec (its wheel must move the chat below); this finds a new
 * chase that writes the box without the check. A chase that gives way in another form (a stop the
 * reader's input sets, or an end once another writer moved the box) is listed in YIELDS with how.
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

/** The text of the block that opens at `open` (a `{`), braces matched; strings and comments are not told apart (enough for this code). */
function block(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

/** The chases that give way to the reader in another form than asking his state: how each does. */
const YIELDS: Record<string, string> = {
  'web/src/components/sessions/load-bottom-pin.ts: pin': 'the load pin: stopped by his wheel, finger, press, key or a landing he owns (its listeners set stopped), and after 15 s',
  'web/src/components/sessions/jump-landing.ts: finish': 'the last steps of a jump: over with any act of his (its listeners set `over`), and after a few writes',
  'web/src/hooks/useThreadLanding.ts: tick': 'a landing hold: stopped by his wheel, touch, press or key (READER_HOLD_INPUTS), and by its time limit',
  'web/src/hooks/useFoldAnchor.ts: step': 'a fold\'s row hold: released once anything else moved the box (scrollTop is not what it left)',
  'web/src/components/sessions/reader-anchor.ts: tick': 'a place\'s write against WebKit\'s revert: ends once the box is neither where it wrote nor where it was (another writer\'s place)',
  'web/src/pages/hold-strip-animation.ts: restore': 'puts back the offsets he had in a column that is closing, for the frames of its fade: the column leaves',
}

/** A write of a scroll box's offset, or of the shrink gap's helper that does one. */
const WRITE = /\.scrollTop\s*[+-]?=(?!=)|\bcloseShrinkGap\(\)|\.scroll(?:To|By)\(/
/** Before the write: his state read, and a return. */
const ASKS = /(?:!isAtBottom\.current|scrollIntentAt\.current\s*>\s*\w+)[\s\S]*?\breturn\b/

/** Each function that schedules itself with requestAnimationFrame and writes a box: name and body. */
function chases(src: string): { name: string; body: string }[] {
  const out: { name: string; body: string }[] = []
  const head = /(?:\bconst\s+(\w+)\s*=\s*\([^)]*\)(?:\s*:\s*\w+)?\s*=>\s*|\bfunction\s+(\w+)\s*\([^)]*\)(?:\s*:\s*\w+)?\s*)\{/g
  for (let m = head.exec(src); m; m = head.exec(src)) {
    const name = m[1] ?? m[2]
    const body = block(src, m.index + m[0].length - 1)
    if (new RegExp(`requestAnimationFrame\\(${name}\\)`).test(body) && WRITE.test(body)) out.push({ name, body })
  }
  return out
}

/** It asks before its first write. */
const asksTheReader = (body: string): boolean => {
  const at = body.search(WRITE)
  return ASKS.test(body.slice(0, at))
}

describe('a frame chase of the chat box gives way to the reader', () => {
  it('every chase that writes a box asks, before its write, whether he took it', () => {
    const bad: string[] = []
    const seen: string[] = []
    for (const f of files(DIR)) {
      for (const c of chases(fs.readFileSync(f, 'utf-8'))) {
        seen.push(`${path.relative(ROOT, f)}: ${c.name}`)
        if (!asksTheReader(c.body)) bad.push(`${path.relative(ROOT, f)}: ${c.name}`)
      }
    }
    expect(Object.keys(YIELDS).filter((k) => !bad.includes(k)), 'a listed chase that asks his state now, or is gone: take it off YIELDS').toEqual([])
    expect(seen.filter((s) => s.endsWith('SessionChatHistory.tsx: chase')).length, `the composer-prefill jump and the shrink gap chase are found (found: ${seen.join(', ')})`).toBe(2)
    expect(bad.filter((k) => !(k in YIELDS)), 'end the chase once the reader left the end (!isAtBottom.current) or asked the box to scroll after it began (scrollIntentAt.current > its start); one that gives way another way goes in YIELDS with how').toEqual([])
  })

  it('tells a chase that asks from one that does not, whatever its name or shape', () => {
    const one = (src: string) => chases(src).map((c) => asksTheReader(c.body))
    expect(one('const chase = () => {\n  const el = box\n  if (!el || scrollIntentAt.current > askedAt) return\n  el.scrollTop = el.scrollHeight\n  raf = requestAnimationFrame(chase)\n}')).toEqual([true])
    expect(one('const chase = () => {\n  if (!isShown(s) || !isAtBottom.current || selectionActive()) { owed = 0; return; }\n  closeShrinkGap()\n  requestAnimationFrame(chase)\n}')).toEqual([true])
    expect(one('function pin(): void {\n  if (\n    !isAtBottom.current\n  ) return\n  box.scrollTo(0, 1e9)\n  requestAnimationFrame(pin)\n}')).toEqual([true])
    expect(one('const chase = () => {\n  if (!el) return\n  el.scrollTop = el.scrollHeight\n  isAtBottom.current = true\n  requestAnimationFrame(chase)\n}'), 'setting isAtBottom is not asking it').toEqual([false])
    expect(one('const again = () => {\n  el.scrollTop = el.scrollHeight\n  if (!isAtBottom.current) return\n  requestAnimationFrame(again)\n}'), 'asked only after the write').toEqual([false])
    expect(one('const tick = () => {\n  count++\n  requestAnimationFrame(tick)\n}'), 'no write: not a chase').toEqual([])
    expect(one('const once = () => {\n  el.scrollTop = 0\n}'), 'not scheduled again: not a chase').toEqual([])
  })
})

describe('only the reader\'s own ask to scroll ends the jump\'s chase', () => {
  // 2026-12-17 review: READER_SCROLL_EVENT is also sent by Walnut's own moves (a kept place, a line
  // put back, a find). One sent before the chase's first frame (a line anchor putting its line back
  // as Ask about this grows the composer) ended the chase, and the chat stayed mid-history.
  const history = fs.readFileSync(path.join(DIR, 'components/sessions/SessionChatHistory.tsx'), 'utf-8')
  const bodyOf = (name: string) => {
    const at = history.indexOf(`const ${name} = (`)
    expect(at, name).toBeGreaterThan(0)
    return block(history, history.indexOf('{', history.indexOf('=>', at)))
  }
  const SETS = /scrollIntentAt\.current = /g

  it('it is set only by his wheel the box takes, his finger, his scroll keys and the bar title\'s tap', () => {
    const where = ['onWheel', 'onTouchMove', 'onKeyDown', 'onReaderScroll']
    const inside = where.reduce((n, f) => n + (bodyOf(f).match(SETS) ?? []).length, 0)
    expect(inside, `set nowhere but ${where.join(', ')}`).toBe((history.match(SETS) ?? []).length)
    expect(bodyOf('onWheel')).toMatch(/if \(wheelAsks\(el, e\) !== 0\) scrollIntentAt\.current = Date\.now\(\);/)
    expect(bodyOf('onKeyDown')).toMatch(/if \(!e\.ctrlKey && !e\.metaKey && !e\.altKey && \[[^\]]*\]\.includes\(e\.key\)\) scrollIntentAt\.current = Date\.now\(\);/)
    expect(bodyOf('onReaderScroll')).toMatch(/if \(readerAsked\(el\)\) scrollIntentAt\.current = Date\.now\(\);/)
  })

  it('the bar title\'s tap is the one READER_SCROLL_EVENT marked as his ask', () => {
    const marks = files(DIR).filter((f) => /askedByReader\.add\(/.test(fs.readFileSync(f, 'utf-8'))).map((f) => path.relative(ROOT, f))
    expect(marks).toEqual(['web/src/components/sessions/phone-session-layer.tsx'])
    const layer = fs.readFileSync(path.join(DIR, 'components/sessions/phone-session-layer.tsx'), 'utf-8')
    const tap = block(layer, layer.indexOf('{', layer.indexOf('export function scrollToLatestTurnStart(')))
    expect(layer.split('askedByReader.add(').length - 1).toBe(1)
    expect(tap).toMatch(/askedByReader\.add\(scroller\);\n\s*try \{ scroller\.dispatchEvent\(new Event\(READER_SCROLL_EVENT\)\); \} finally \{ askedByReader\.delete\(scroller\); \}/)
  })
})
