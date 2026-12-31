/**
 * Every place that widens the chat's render window leaves the live end first, or is a state
 * the follow cut stands down for. A window that follows the bottom is cut back to the default
 * tail (render-window.ts `follow`), so a widening that keeps `isAtBottom` true is undone in the
 * same pass: the row it widened for is never drawn (2026-11-10 review: a restored reading place
 * looped widen/cut until React's update depth limit, and a click in the user messages list
 * jumped nowhere).
 *
 * The scan lists each widening call (`setTruncationOffset(<not 0>)`, `setReviewFrom(<not null>)`, `showRows(` / `showRow(`, the
 * moves of the window to a row) and needs `isAtBottom.current = false` in the 14 lines before it,
 * or a reason below.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = path.resolve(__dirname, '../../web/src/components/sessions')

/** Leaving the live end: the write itself, or taking the box for a jump, which makes it (checked below). */
const LEAVES_END = /isAtBottom\.current = false|\btakeBox(?:ForJump)?\(el\)/

/** A widening that needs no `isAtBottom = false`, keyed by text on its own line, with why. */
const EXEMPT: Record<string, string> = {
  'setTruncationOffset((t) => (count > t ? count : t))': 'the showRows definition; each caller leaves the live end',
  'setTruncationOffset((t) => Math.min(t, events.fromStart))': 'useWindowEnd.ts: lowers the request to the rows drawn after a cut above; never widens',
  'setTruncationOffset(messages.length - start + added)': 'an older page landing: reached after Load earlier or a jump (both leave the live end) or a reading-place restore (held)',
  'setReviewFrom({ id: from })': 'the review pane holds the window (reviewHoldsWindow excludes the follow cut)',
}
/** A jump's one way to take the box: it leaves the live end (asserted below). */
const LEAVES_THE_END = /\btakeBoxForJump\(el\)/
/** Lines inside the question pages effect (stackMode excludes the follow cut). */
const STACK_MODE_MARK = 'if (!stackMode) return;'

describe('render window widenings', () => {
  it('a jump that takes the box leaves the live end', () => {
    const src = fs.readFileSync(path.join(DIR, 'SessionChatHistory.tsx'), 'utf8')
    const body = src.split('const takeBoxForJump = ')[1]?.split('}, []);')[0]
    expect(body).toContain('isAtBottom.current = false')
  })

  it('each one leaves the live end first or names why it need not', () => {
    const offenders: string[] = []
    let sites = 0
    for (const file of fs.readdirSync(DIR).filter((f) => /\.(ts|tsx)$/.test(f))) {
      const lines = fs.readFileSync(path.join(DIR, file), 'utf8').split('\n')
      lines.forEach((line, i) => {
        const widens = (/\bset(?:TruncationOffset\((?!0\))|ReviewFrom\((?!null\)))/.test(line)) || /\bshowRows?\(/.test(line)
        if (!widens || /^\s*(\/\/|\*)/.test(line) || /showRows?\??:|const showRows|showRow: /.test(line)) return
        sites++
        const before = lines.slice(Math.max(0, i - 14), i + 1).join('\n')
        if (LEAVES_END.test(before)) return
        if (LEAVES_THE_END.test(before)) return
        if (Object.keys(EXEMPT).some((k) => line.includes(k))) return
        if (lines.slice(Math.max(0, i - 14), i).some((l) => l.includes(STACK_MODE_MARK))) return
        offenders.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    const chat = fs.readFileSync(path.join(DIR, 'SessionChatHistory.tsx'), 'utf8')
    expect(chat, 'taking the box for a jump leaves the live end').toMatch(/const takeBoxForJump = [^\n]*\n(?:[^\n]*\n){0,4}?\s*isAtBottom\.current = false;/)
    expect(chat, 'Back takes the box the same way').toContain('takeBox: takeBoxForJump')
    expect(sites).toBeGreaterThanOrEqual(7)
    expect(offenders, 'set isAtBottom.current = false before widening, or add the site to EXEMPT with why').toEqual([])
  })
})
