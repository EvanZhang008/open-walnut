/**
 * Every wait in the leader's handling of a host's frame is followed by a check that the link is
 * still open, before anything is applied or moved.
 *
 * 2026-12-16: the leader's facts, rows-part and rows-end handlers waited for a turn of their own
 * (nextTurn) and then applied. A link closed during that wait still applied, after the next link had
 * loaded the stored position, and that link's host replayed the same records: they applied twice
 * (tests/core/session-channel/lean-records.test.ts, links cut at 8 random points). The server's own
 * apply (leader-apply.ts) checks the link itself, but that does not count here: another apply path
 * may come in later. The class: in channel.ts attachLeaderChannel, every `await` inside a frame's
 * serial work, then any of its effects (EFFECTS) before an open check. A wait the work ends with
 * passes; a wait followed only by other waits or local reads passes.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const FILE = 'src/core/session-channel/channel.ts'
const MARKER = 'export function attachLeaderChannel('

/** What a frame's work does that must not happen on a closed link: an apply, the position, the link, the lean state. */
const EFFECTS: RegExp[] = [
  /(?<![.\w])o\.apply\w*!?\(/,
  /(?<![.\w])cursor\s*=(?!=)/,
  /(?<![.\w])rowsAt\s*=(?!=)/,
  /(?<![.\w])lean\s*=(?!=)/,
  /(?<![.\w])link\.send\(/,
  /(?<![.\w])scheduleAck\(/,
  /(?<![.\w])noteCaughtUp\(/,
]
/** The check: the work stops once the link is gone. */
const OPEN_CHECK = /if \(!open\) return\b/

/** `text` with comments and string contents blanked, newlines kept (offsets and lines stay). */
function codeOf(text: string): string {
  const out = text.split('')
  const blank = (i: number) => { if (out[i] !== '\n') out[i] = ' ' }
  let i = 0
  while (i < text.length) {
    const c = text[i]
    const n = text[i + 1]
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') blank(i++); continue }
    if (c === '/' && n === '*') { const end = text.indexOf('*/', i + 2); const stop = end < 0 ? text.length : end + 2; while (i < stop) blank(i++); continue }
    if (c === '\'' || c === '"' || c === '`') {
      i++
      while (i < text.length && text[i] !== c) { if (text[i] === '\\') blank(i++); if (c !== '`' || text[i] !== '\n') blank(i++); else i++ }
      i++
      continue
    }
    i++
  }
  return out.join('')
}

/** The block opened by the `{` at `open`: its end offset (after the `}`). */
function blockEnd(code: string, open: number): number {
  let d = 0
  for (let j = open; j < code.length; j++) {
    if (code[j] === '{') d++
    else if (code[j] === '}' && --d === 0) return j + 1
  }
  throw new Error(`no end of the block at ${open}`)
}

interface Wait { line: number; text: string; effect: string | null }

/** Each `await` in the serial work of attachLeaderChannel, and the first effect after it before an open check (null: none). */
function waits(): Wait[] {
  const text = fs.readFileSync(path.join(ROOT, FILE), 'utf8')
  const code = codeOf(text)
  const lines = text.split('\n')
  const codeLines = code.split('\n')
  const at = text.indexOf(MARKER)
  if (at < 0) throw new Error(`marker not found: ${MARKER}`)
  // The body opens at the last `{` of the signature's line (its return type has braces of its own).
  const fnEnd = blockEnd(code, code.lastIndexOf('{', text.indexOf('\n', at)))
  const lineOf = (pos: number) => code.slice(0, pos).split('\n').length
  const out: Wait[] = []
  for (const m of code.slice(at, fnEnd).matchAll(/serial\(async \(\) => \{/g)) {
    const open = at + m.index + m[0].length - 1
    const first = lineOf(open)
    const last = lineOf(blockEnd(code, open) - 1)
    for (let l = first; l <= last; l++) {
      if (!/(?<![.\w])await\b/.test(codeLines[l - 1]!)) continue
      let effect: string | null = null
      for (let k = l + 1; k <= last; k++) {
        const c = codeLines[k - 1]!
        if (OPEN_CHECK.test(c)) break
        // An effect on the next wait's own line counts too (an apply awaited right after a turn).
        if (EFFECTS.some((re) => re.test(c))) { effect = `${k}: ${lines[k - 1]!.trim()}`; break }
        if (/(?<![.\w])await\b/.test(c)) break
      }
      out.push({ line: l, text: lines[l - 1]!.trim(), effect })
    }
  }
  return out
}

describe('the leader checks its link is open after every wait in a frame\'s work', () => {
  it('finds the waits it guards (a handler that lost its serial work fails here)', () => {
    const all = waits()
    // The hello's position read, the facts' turn and apply, a part's and an end's turn and apply.
    expect(all.some((w) => w.text.includes('await o.loadCursor('))).toBe(true)
    expect(all.filter((w) => w.text.includes('await nextTurn()')).length).toBeGreaterThanOrEqual(3)
    expect(all.some((w) => w.text.includes('await o.apply('))).toBe(true)
  })

  it('no wait is followed by an apply, a move of the position or a send before an open check', () => {
    const bad = waits().filter((w) => w.effect !== null).map((w) => `${FILE}:${w.line}  ${w.text}  ->  ${w.effect}`)
    expect(bad, 'after this wait the link may be closed: check `if (!open) return` before the effect named').toEqual([])
  })
})
