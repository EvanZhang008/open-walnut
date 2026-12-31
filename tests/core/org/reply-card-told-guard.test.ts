/**
 * Guard: at a turn's end every card line that is not written reaches the session that wrote it
 * (src/core/org/reply-card-told.ts).
 *
 * 2026-11-30, production: half the turn ends that wrote card lines had no Stop check of them, and
 * the lines their end refused (a merge, a decision lacking a field, a line for a closed thread) were
 * only a log row. The node believed them written. So in src/core/org/reply-card.ts and its
 * reading of the state lines (reply-card-lines.ts):
 *  - every refusal is built by a `refusal.<kind>(` builder (never an object literal with a reason);
 *  - each reaches `refuse(`, the one function that collects them, and `refused.push(` appears only
 *    inside it; `tellRefusals(`, which logs and tells them, is called once, with what it collected;
 *  - every catch of a line's write calls `refuse(`;
 *  - no log row of its own says a line was not read, not written or refused.
 * Read from the source, so a new way to drop a line fails here with its file and line.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'

/** Read as one text: the turn's end, then the state lines it reads. */
const FILES = ['src/core/org/reply-card.ts', 'src/core/org/reply-card-lines.ts']
const rows = FILES.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').map((text, i) => ({ text, at: `${file}:${i + 1}` })))
/** The code without its comments, line for line (a word in a comment drops nothing). */
const code = rows.map(({ text }) => text.replace(/^\s*(\/\/|\*|\/\*\*).*$/, '').replace(/(?<=[\s;,{}()])\/\/ .*$/, ''))
const at = (i: number) => rows[i]!.at

/** The lines [start, end) of the function whose header matches `head`, by brace depth. */
function bodyOf(head: RegExp): [number, number] {
  const start = code.findIndex((l) => head.test(l))
  expect(start, String(head)).toBeGreaterThanOrEqual(0)
  let depth = 0
  for (let i = start; i < code.length; i++) {
    for (const ch of code[i]) { if (ch === '{') depth++; if (ch === '}') depth-- }
    if (depth === 0 && i > start) return [start, i + 1]
  }
  return [start, code.length]
}
const lines = (re: RegExp) => code.flatMap((l, i) => (re.test(l) ? [i] : []))

describe('every refusal of a turn\'s end goes through the one function that logs and tells it', () => {
  it('refusals are built by the builders, never as a literal with a reason', () => {
    const literal = lines(/\{\s*thread:[^}]*\breason:/)
    expect(literal.map(at), 'build it with refusal.<kind>( from reply-card-told.ts').toEqual([])
    expect(lines(/\brefusal\.\w+\(/).length).toBeGreaterThan(5)
  })

  it('refused.push( only inside refuse, and cardLines hands its refusals to it', () => {
    const [apply0, apply1] = bodyOf(/^export async function applyReplyCards\(/)
    const refuseDef = lines(/const refuse = \(/)
    expect(refuseDef.map(at)).toHaveLength(1)
    const pushes = lines(/\brefused\.push\(|\brefusals\.push\(/)
    const [cards0, cards1] = bodyOf(/^export function cardLines\(/)
    const outside = pushes.filter((i) => i !== refuseDef[0] && !(i >= cards0 && i < cards1))
    expect(outside.map(at), 'a line dropped outside refuse(').toEqual([])
    // What cardLines refused goes to refuse( where it is called.
    for (const i of lines(/\bcardLines\(/).filter((n) => n !== cards0)) {
      if (!/const readLines = \(of = cards\) => cardLines\(/.test(code[i])) { expect(code.slice(i, i + 3).join('\n'), at(i)).toMatch(/refuse\(\.\.\.lines\.refused\)/); continue }
      // Read under a name: once for its plan alone, which cards the lines open; the read that writes hands on what was refused.
      const reads = lines(/\breadLines\((?!of = )/).filter((n) => n !== i)
      expect(reads.filter((n) => !/openedByLines\(nowFile, readLines\(cards\.flatMap\(\(c\) => \[c, \.\.\.\(c\.also \?\? \[\]\)\]\)\)\.fields\.threads/.test(code[n])).map((n) => /refuse\(\.\.\.lines\.refused\)/.test(code.slice(n, n + 3).join('\n'))), at(i)).toEqual([true])
    }
    // Told once, at the end, with what was collected; and the answer is what it told.
    const tells = lines(/\btellRefusals\(/).filter((i) => !/^import /.test(code[i]))
    expect(tells.map(at)).toHaveLength(1)
    expect(tells[0]).toBeGreaterThan(apply0)
    expect(tells[0]).toBeLessThan(apply1)
    expect(code[tells[0]]).toMatch(/refusals: refused\b/)
  })

  it('every catch of a line\'s write refuses it', () => {
    const [apply0, apply1] = bodyOf(/^export async function applyReplyCards\(/)
    const catches = lines(/\bcatch \((err|e)\)/).filter((i) => !(i > apply0 && i < apply1 && /^\s{2}\} catch \(err\) \{$/.test(code[i])))
    expect(catches.length).toBeGreaterThan(2)
    for (const i of catches) expect(code.slice(i, i + 2).join('\n'), at(i)).toMatch(/\brefuse\(/)
  })

  it('no log row of its own drops a line', () => {
    const rows = lines(/log\.\w+\.(info|warn|error|debug)\(\s*'[^']*(not read|not written|refused|no thread named|dropped|moves? nothing|yield)/)
    expect(rows.map(at), 'tell it through refuse( instead').toEqual([])
  })

  // Review 2026-11-30: a line that yielded to the turn's own thread_update was only a log row, so a
  // result given only in the line sat on no card.
  it('a line that yields to the turn\'s own thread_update and says otherwise is refused', () => {
    const [cards0, cards1] = bodyOf(/^export function cardLines\(/)
    const body = code.slice(cards0, cards1).join('\n')
    expect(body).toMatch(/const opWrote = opWroteThisTurn\(t, op\);[\s\S]*?if \(opWrote && !part\.part\) \{[\s\S]*?refused\.push\(refusal\.yielded\(c, !op\?\.since\)\)/)
  })

  // Review 2026-11-30: a throw part way through the writes dropped every refusal collected and the row.
  it('what was collected is told and logged in a finally, whatever throws', () => {
    const [apply0, apply1] = bodyOf(/^export async function applyReplyCards\(/)
    const body = code.slice(apply0, apply1).join('\n')
    const fin = body.indexOf('} finally {')
    expect(fin).toBeGreaterThan(0)
    expect(body.indexOf('tellRefusals(')).toBeGreaterThan(fin)
    expect(body.indexOf("'reply card lines applied'")).toBeGreaterThan(fin)
  })
})
