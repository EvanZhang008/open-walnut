/**
 * A test reads a thread's move by the follow loop whole, and its own hand-off is never raced by it.
 *
 * 2026-12-18, tests/e2e/thread-follow.test.ts (red 1 of 3 by itself, on JSON files and on the
 * database): the follow loop's pass moves a thread in steps (thread-follow.ts runMove: the copy in,
 * then the source closed, then both nodes told). The test waited for the copy and read the rest at
 * once: the source still listed it, or the old VP's note was not there yet. And a test that listed a
 * task of another VP on a thread, then handed the request on (`hands_on`), raced the pass that
 * listing set off 5 s later: when the pass came first, the hand-off had nothing to move.
 *
 * So, in tests/e2e:
 *  - a test that waits (vi.waitFor) for a moved thread to arrive and then reads the source's side or
 *    a move's note (`movedTo`, `?closed=1`, `pendingStatusNote(`) settles the loop between the two
 *    (settleThreadFollowForTest);
 *  - a test that lists tasks on a thread and then hands a request on holds the loop
 *    (holdThreadFollowForTest).
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

/** Every `<name>(...)` call in `src` (chains like `it.skipIf(x)(` included), by bracket count. */
function calls(src: string, names: string): Array<{ start: number; end: number; text: string }> {
  const out: Array<{ start: number; end: number; text: string }> = []
  for (const m of src.matchAll(new RegExp(`(?<![\\w.$])(?:${names})(?:\\.\\w+)*(?:\\([^()]*\\))?\\(`, 'g'))) {
    let depth = 0
    let i = m.index + m[0].length - 1
    for (; i < src.length; i++) {
      if (src[i] === '(') depth++
      else if (src[i] === ')' && --depth === 0) break
    }
    out.push({ start: m.index, end: i, text: src.slice(m.index, i + 1) })
  }
  return out
}

const lineOf = (src: string, at: number) => src.slice(0, at).split('\n').length

/** Tests of `src` that read a move's later steps right after waiting for its copy. */
export function movesReadByTheirCopy(src: string): number[] {
  const out: number[] = []
  for (const t of calls(src, 'it|test')) {
    for (const w of calls(t.text, 'vi\\.waitFor')) {
      if (!w.text.includes('toContain(') || !/threads?Of\(|\/threads/.test(w.text)) continue
      const after = t.text.slice(w.end)
      const later = after.search(/pendingStatusNote\(|\.movedTo\b|closed=1/)
      if (later < 0) continue
      const settled = after.slice(0, later).includes('settleThreadFollowForTest(')
      if (!settled) out.push(lineOf(src, t.start))
      break
    }
  }
  return out
}

/** Tests of `src` that list tasks on a thread, then hand a request on, with the loop not held. */
export function handOffsRacingThePass(src: string): number[] {
  const out: number[] = []
  for (const t of calls(src, 'it|test')) {
    const listed = t.text.search(/'PATCH',\s*`\/tasks\/[^`]*\/threads\/[^`]*`,\s*\{[^}]*\btasks:\s*\[/)
    if (listed < 0) continue
    if (!/\bhands_on:/.test(t.text.slice(listed))) continue
    const hold = t.text.indexOf('holdThreadFollowForTest(')
    if (hold < 0 || hold > listed) out.push(lineOf(src, t.start))
  }
  return out
}

describe('a thread move is read whole, and a hand-off is not raced by the follow pass', () => {
  it('the check sees each shape and its cure', () => {
    const waited = "it('moves', async () => {\n  await vi.waitFor(async () => {\n    expect((await threadsOf(b, '?open=1')).map((t) => t.id)).toContain(id)\n  })\n"
    expect(movesReadByTheirCopy(`${waited}  expect(pendingStatusNote(sid)?.text).toMatch(/moved/)\n})\n`)).toEqual([1])
    expect(movesReadByTheirCopy(`${waited}  const left = (await threadsOf(a, '?closed=1'))[0]\n})\n`)).toEqual([1])
    expect(movesReadByTheirCopy(`${waited}  await settleThreadFollowForTest()\n  expect(pendingStatusNote(sid)?.text).toMatch(/moved/)\n})\n`)).toEqual([])
    // Only the copy is read: nothing of a later step.
    expect(movesReadByTheirCopy(`${waited}})\n`)).toEqual([])
    const listed = "it('hands on', async () => {\n  await api('PATCH', `/tasks/${a}/threads/${id}`, { tasks: [target], state: 'working' }, sid)\n  await api('POST', '/messages', { to: target, hands_on: rq }, sid)\n})\n"
    expect(handOffsRacingThePass(listed)).toEqual([1])
    expect(handOffsRacingThePass(listed.replace("async () => {\n", "async () => {\n  const release = holdThreadFollowForTest()\n"))).toEqual([])
    // A send naming the thread, not a hand-off of a request: the pass may run (Main's thread stays).
    expect(handOffsRacingThePass(listed.replace('hands_on: rq', 'thread: id'))).toEqual([])
  })

  it('no e2e test reads a move by its copy or hands on beside the follow pass', () => {
    const files = execFileSync('git', ['ls-files', '-z', 'tests/e2e'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0').filter((f) => /\.test\.[cm]?[jt]sx?$/.test(f))
    const found = files.flatMap((f) => {
      const src = readFileSync(path.join(ROOT, f), 'utf8')
      return [
        ...movesReadByTheirCopy(src).map((l) => `${f}:${l}: settle the follow loop before reading the move's later steps`),
        ...handOffsRacingThePass(src).map((l) => `${f}:${l}: hold the follow loop over the listing and the hand-off`),
      ]
    })
    expect(found, 'src/core/org/thread-follow.ts settleThreadFollowForTest / holdThreadFollowForTest').toEqual([])
  })
})
