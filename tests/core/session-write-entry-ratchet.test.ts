/**
 * Every session writer notes its store epoch at its entry, before its first await
 * (session-tracker.ts sessionWriteCall), and hands that note to withWriteLock.
 *
 * Why: a writer that awaits before it notes the epoch (ensureSessionInit, a snapshot read, an
 * import) can be waiting there when a test closes or wipes the store. It then notes the new epoch
 * and writes its row into the store opened after (tests/core/session-store-epoch.test.ts, "the
 * same turn" cases). The epoch must be the one of the moment the write was called.
 *
 * The rule, read from the source of src/core/session-tracker.ts and src/core/session-db.ts:
 *   - a function that calls withWriteLock passes it an identifier, made by
 *     `const <id> = sessionWriteCall(...)` before the function's first await;
 *   - an exported function that reaches withWriteLock through an internal writer of the same file
 *     calls that writer before its own first await (or as the first await itself), so the
 *     internal writer's note is still made at the export's call.
 * A writer added without its note fails here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const FILES = ['src/core/session-tracker.ts', 'src/core/session-db.ts']

interface Fn { name: string; exported: boolean; body: string }

/** Comments out of the text (so an "await" in a comment is no await). Strings stay. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, pre: string) => pre + ' '.repeat(m.length - pre.length))
}

/** The top-level functions of a file: each body runs from its signature's `{` to the next `}` at column 0. */
function topLevelFunctions(raw: string): Fn[] {
  const src = stripComments(raw)
  const out: Fn[] = []
  const re = /^(export )?(?:async )?function (\w+)\s*(?:<[^\n(]*>)?\(/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    let j = m.index + m[0].length - 1
    let depth = 0
    for (; j < src.length; j++) {
      if (src[j] === '(') depth++
      else if (src[j] === ')' && --depth === 0) break
    }
    // The body's `{`: the first one after the parameters at the end of a line (a return type may hold braces).
    const open = src.slice(j).search(/\{\s*\n/)
    if (open < 0) continue
    const start = j + open
    const close = src.indexOf('\n}', start)
    out.push({ name: m[2], exported: !!m[1], body: src.slice(start, close < 0 ? src.length : close + 2) })
  }
  return out
}

const firstAwait = (body: string): number => {
  const i = body.search(/\bawait\b/)
  return i < 0 ? Infinity : i
}

/** What breaks the rule in one file's source, one line each. */
function entryNoteProblems(file: string, raw: string): { problems: string[]; writers: string[] } {
  const fns = topLevelFunctions(raw)
  const problems: string[] = []
  const writers = new Set<string>()
  for (const f of fns) {
    if (f.name === 'withWriteLock') continue
    const calls = [...f.body.matchAll(/\bwithWriteLock\(\s*([^,)]+)/g)].map((c) => c[1].trim())
    if (calls.length === 0) continue
    writers.add(f.name)
    for (const arg of new Set(calls)) {
      if (!/^[A-Za-z_$][\w$]*$/.test(arg)) { problems.push(`${file} ${f.name}: withWriteLock(${arg}, ...) is not handed a sessionWriteCall note`); continue }
      const note = f.body.search(new RegExp(`\\bconst ${arg} = sessionWriteCall\\(`))
      if (note < 0) problems.push(`${file} ${f.name}: ${arg} is not made by sessionWriteCall in this function`)
      else if (note > firstAwait(f.body)) problems.push(`${file} ${f.name}: sessionWriteCall comes after the first await`)
    }
  }
  // An export reaching withWriteLock through an internal writer calls it before its own first await.
  const internal = fns.filter((f) => !f.exported && writers.has(f.name)).map((f) => f.name)
  for (const f of fns) {
    if (!f.exported || writers.has(f.name)) continue
    for (const w of internal) {
      const call = f.body.search(new RegExp(`(?<![\\w.])${w}\\(`))
      if (call < 0) continue
      const before = f.body.slice(0, call)
      const awaits = [...before.matchAll(/\bawait\b/g)]
      const asFirstAwait = awaits.length === 1 && /\bawait\s+$/.test(before)
      if (awaits.length > 0 && !asFirstAwait) problems.push(`${file} ${f.name}: calls the writer ${w} after an await (its note would be late)`)
    }
  }
  return { problems, writers: [...writers] }
}

describe('every session writer notes its store epoch before its first await', () => {
  it('session-tracker.ts and session-db.ts', () => {
    const all: string[] = []
    const writers: string[] = []
    for (const file of FILES) {
      const r = entryNoteProblems(file, fs.readFileSync(path.join(ROOT, file), 'utf8'))
      all.push(...r.problems)
      writers.push(...r.writers)
    }
    expect(all, 'note the epoch first: `const writeCall = sessionWriteCall(<label>)` as the writer\'s first statement, then withWriteLock(writeCall, ...)').toEqual([])
    // The scan sees the writers (a scan that finds none passes for nothing).
    expect(writers).toEqual(expect.arrayContaining(['createSessionRecord', 'updateSessionRecord', 'completeTaskSessions', 'applyHostChannelBatch', 'retaskSessionRows', 'sweepOrphanedCancelledSnapshots']))
    expect(writers.length).toBeGreaterThanOrEqual(17)
  })

  it('a writer that notes nothing, or notes after an await, or an export that reaches an internal writer late, is named', () => {
    const src = [
      'export async function noNote(): Promise<void> {',
      '  await ensureSessionInit();',
      "  return withWriteLock('tracker.x', async () => {});",
      '}',
      'export async function lateNote(): Promise<void> {',
      '  await ensureSessionInit();',
      "  const writeCall = sessionWriteCall('tracker.y');",
      '  return withWriteLock(writeCall, async () => {});',
      '}',
      'export async function goodNote(): Promise<void> {',
      "  const writeCall = sessionWriteCall('tracker.z');",
      '  // an await in a comment is no await',
      '  await ensureSessionInit();',
      '  return withWriteLock(writeCall, async () => {});',
      '}',
      'async function inner(): Promise<void> {',
      "  const writeCall = sessionWriteCall('tracker.w');",
      '  await ensureSessionInit();',
      '  await withWriteLock(writeCall, async () => {});',
      '}',
      'export async function callsInnerFirst(): Promise<void> {',
      '  await inner();',
      '}',
      'export async function callsInnerLate(): Promise<void> {',
      '  await somethingElse();',
      '  await inner();',
      '}',
      '',
    ].join('\n')
    expect(entryNoteProblems('x.ts', src).problems).toEqual([
      "x.ts noNote: withWriteLock('tracker.x', ...) is not handed a sessionWriteCall note",
      'x.ts lateNote: sessionWriteCall comes after the first await',
      'x.ts callsInnerLate: calls the writer inner after an await (its note would be late)',
    ])
  })
})
