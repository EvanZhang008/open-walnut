/**
 * A mark in a cluster process's log is a count of what it wrote (replica-cluster.ts KeptLog `seen`),
 * read back with logSince: the harness keeps only a tail of each log, and an offset into that tail
 * (`macLog().length`, then `.slice(at)`) reads nothing new once the tail is full. 2026-12-15:
 * host-judge-handover-restart-e2e W3 waited 120 s for a line the Mac had logged, because its
 * mark was the 20,000-char tail's length.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { logSince, type KeptLog } from './replica-cluster.js'

/** The harness's way to keep a log: its last `cap` chars and the count of all. */
function keep(log: KeptLog, s: string, cap: number): void {
  log.text = (log.text + s).slice(-cap)
  log.seen = (log.seen ?? 0) + s.length
}

describe('a mark in a kept log', () => {
  it('reads what came after it even once the tail is full', () => {
    const log: KeptLog = { text: '' }
    keep(log, 'x'.repeat(50), 40)
    const mark = log.seen!
    keep(log, 'host resume: no answer', 40)
    expect(logSince(log, mark)).toBe('host resume: no answer')
    expect(logSince(log, log.seen!)).toBe('')
    // The old way: an offset into the tail finds nothing new.
    expect(log.text.slice(40)).toBe('')
  })

  it('finds every form of a mark taken from a cluster log, and nothing else', () => {
    const bad = [
      'const at = h.macLog().length',
      'const at = h.c.logs().mac.length',
      'const at = h.c.logs().replica.length',
      "const at = c.logs({ whole: false })['replica'].length",
      'const at = again.log().length',
      'const before = replica?.log().length',
      'const lines = h.c.logs().replica.split("\\n").length',
      "const at = h.macLog().indexOf('host resume:')",
      "const at = again.log().lastIndexOf('host resume:')",
      'const mac = h.c.logs().mac\nwaitFor(() => h.c.logs().mac.slice(0) && mac.length > 0)',
      'const log = again.log()\nconst at = log.length',
      'const mac = h.c.logs().mac\nconst at = mac.split("\\n").length',
      "const mac = h.c.logs().mac\nconst at = mac.indexOf('x')",
      'const { mac, replica: r } = h.c.logs()\nconst at = r.length',
      'const at = macLog.text.length',
      // A name held in a case marks there.
      "it('a', () => {\n  const mac = h.c.logs().mac\n  const at = mac.length\n})",
    ]
    const good = [
      'const from = h.macLogMark()',
      'const since = () => h.macLogSince(from)',
      "expect(h.c.logs().mac).not.toContain('x')",
      "const mac = h.c.logs().mac\nexpect(mac.split('\\n').filter(Boolean)).toHaveLength(1)",
      'expect(authLog().length).toBe(before)',
      'const n = message.text.length',
      ' * `macLog().length` taken as a mark reads nothing new (a comment)',
      // A name held in one case is another case's own name there.
      "it('a', () => {\n  const mac = h.c.logs().mac\n})\nit('b', () => {\n  const mac = [1]\n  expect(mac.length).toBe(1)\n})",
    ]
    for (const src of bad) expect(marksInLogs(src, 'tests/e2e/x.test.ts'), src).not.toEqual([])
    for (const src of good) expect(marksInLogs(src, 'tests/e2e/x.test.ts'), src).toEqual([])
    // The kept log's own tail length: only the harness that keeps it counts with it.
    expect(marksInLogs('logRef.seen = logRef.text.length', 'tests/helpers/replica-cluster.ts')).toEqual([])
    expect(marksInLogs('const at = logRef.text.length', 'tests/helpers/leader-again.ts')).toEqual([1])
  })

  it('is never a mark taken from a cluster log in the e2e tests or their helpers', () => {
    const root = path.join(import.meta.dirname, '..')
    const bad: string[] = []
    for (const dir of ['e2e', 'helpers']) {
      for (const f of fs.readdirSync(path.join(root, dir), { recursive: true }) as string[]) {
        const rel = `tests/${dir}/${f.split(path.sep).join('/')}`
        if (!f.endsWith('.ts') || rel === 'tests/helpers/cluster-log-mark.test.ts') continue
        const src = fs.readFileSync(path.join(root, dir, f), 'utf8')
        for (const line of marksInLogs(src, rel)) bad.push(`${rel}:${line}: ${src.split('\n')[line - 1]!.trim()}`)
      }
    }
    expect(bad, 'take a mark with macLogMark() and read after it with macLogSince(mark)').toEqual([])
  })
})

/** A cluster process's kept log, read whole: `macLog()`, any `.log()`, `logs(...)` or its `.mac`, `.replica`, `[...]`. */
const LOG = String.raw`(?:\bmacLog\(\)|\.log\(\)|\blogs\([^)]*\)(?:\??\.(?:mac|replica)\b|\[[^\]]+\])?)`
/** What makes a mark of a log: its length, its count of lines, a position in it. */
const MARK = String.raw`(?:\??\.length\b|\.split\([^)]*\)\.length\b|\.(?:lastIndexOf|indexOf)\()`
/** A mark taken straight from the log. */
const DIRECT = new RegExp(String.raw`${LOG}${MARK}`)
/** It held in a name (`const x = <log>`) or names (`const { mac, replica: r } = <logs()>`), as the statement's whole value. */
const HELD = new RegExp(String.raw`\b(?:const|let|var)\s+(\w+)\s*=\s*[\w.?!]*${LOG}\s*;?\s*$`)
const HELD_PARTS = new RegExp(String.raw`\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*[\w.?!]*\blogs\([^)]*\)\s*;?\s*$`)
/** A kept log's own tail (KeptLog.text): only replica-cluster.ts, which keeps it, counts with its length. */
const TAIL = /\b\w*[lL]og\w*\??\.text\??\.length\b/
const TAIL_KEEPER = 'tests/helpers/replica-cluster.ts'
/** Where a case of a test file starts: a name held in it is that case's own. */
const CASE = /^\s*(?:it|test|beforeEach|beforeAll|afterEach|afterAll)(?:\.\w+)?\(/

/**
 * The lines (1-based) of `src` (the file `file`, from the repository root) that take a mark from a
 * cluster process's kept log: its length, its count of lines or a position in it, straight from the
 * log or from a name that holds it. Such a mark is the tail's, not a count of what it wrote. A name
 * held inside a case marks only in that case; one held before the first case, in every case.
 */
function marksInLogs(src: string, file: string): number[] {
  const lines = src.split('\n')
  const comment = (line: string) => /^\s*(\*|\/\*|\/\/)/.test(line)
  let at = 0
  const caseOf = lines.map((line) => (CASE.test(line) ? ++at : at))
  const held = new Map<number, Set<string>>()
  const hold = (c: number, name: string) => { if (!held.has(c)) held.set(c, new Set()); held.get(c)!.add(name) }
  lines.forEach((line, i) => {
    if (comment(line)) return
    const one = HELD.exec(line)
    if (one) hold(caseOf[i]!, one[1]!)
    const parts = HELD_PARTS.exec(line)
    if (parts) for (const p of parts[1]!.split(',')) { const name = p.split(':').at(-1)!.trim(); if (/^\w+$/.test(name)) hold(caseOf[i]!, name) }
  })
  return lines.flatMap((line, i) => {
    if (comment(line)) return []
    const c = caseOf[i]!
    const names = [...(held.get(0) ?? []), ...(c > 0 ? held.get(c) ?? [] : [])]
    const ofHeld = names.length ? new RegExp(String.raw`(?<![\w.])(?:${names.join('|')})${MARK}`) : null
    return DIRECT.test(line) || ofHeld?.test(line) || (file !== TAIL_KEEPER && TAIL.test(line)) ? [i + 1] : []
  })
}
