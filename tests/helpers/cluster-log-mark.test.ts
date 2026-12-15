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

  it('finds every form of an offset into a cluster log, and nothing else', () => {
    const bad = [
      'const at = h.macLog().length',
      'const at = h.c.logs().mac.length',
      'const at = h.c.logs().replica.length',
      "const at = c.logs({ whole: false })['replica'].length",
      'const at = again.log().length',
      'const before = replica?.log().length',
      'const mac = h.c.logs().mac\nwaitFor(() => h.c.logs().mac.slice(0) && mac.length > 0)',
      'const log = again.log()\nconst at = log.length',
      'const { mac, replica: r } = h.c.logs()\nconst at = r.length',
    ]
    const good = [
      'const from = h.macLogMark()',
      'const since = () => h.macLogSince(from)',
      "expect(h.c.logs().mac).not.toContain('x')",
      "const mac = h.c.logs().mac\nexpect(mac.split('\\n').filter(Boolean)).toHaveLength(1)",
      'expect(authLog().length).toBe(before)',
      'const at = log.text.length',
      'const lines = h.c.logs().replica.split("\\n").length',
      ' * `macLog().length` taken as a mark reads nothing new (a comment)',
    ]
    for (const src of bad) expect(offsetsIntoLogs(src), src).not.toEqual([])
    for (const src of good) expect(offsetsIntoLogs(src), src).toEqual([])
  })

  it('is never an offset into a cluster log in the e2e tests or their helpers', () => {
    const root = path.join(import.meta.dirname, '..')
    const bad: string[] = []
    for (const dir of ['e2e', 'helpers']) {
      for (const f of fs.readdirSync(path.join(root, dir), { recursive: true }) as string[]) {
        if (!f.endsWith('.ts') || path.join(dir, f) === path.join('helpers', 'cluster-log-mark.test.ts')) continue
        const src = fs.readFileSync(path.join(root, dir, f), 'utf8')
        for (const line of offsetsIntoLogs(src)) bad.push(`tests/${dir}/${f}:${line}: ${src.split('\n')[line - 1]!.trim()}`)
      }
    }
    expect(bad, 'take a mark with macLogMark() and read after it with macLogSince(mark)').toEqual([])
  })
})

/** A cluster process's kept log, read whole: `macLog()`, any `.log()`, `logs(...)` or its `.mac`, `.replica`, `[...]`. */
const LOG = String.raw`(?:\bmacLog\(\)|\.log\(\)|\blogs\([^)]*\)(?:\??\.(?:mac|replica)\b|\[[^\]]+\])?)`
/** Its length taken straight away. */
const DIRECT = new RegExp(String.raw`${LOG}\??\.length\b`)
/** It held in a name (`const x = <log>`) or names (`const { mac, replica: r } = <logs()>`), as the statement's whole value. */
const HELD = new RegExp(String.raw`\b(?:const|let|var)\s+(\w+)\s*=\s*[\w.?!]*${LOG}\s*;?\s*$`)
const HELD_PARTS = new RegExp(String.raw`\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*[\w.?!]*\blogs\([^)]*\)\s*;?\s*$`)

/**
 * The lines (1-based) of `src` that take an offset into a cluster process's kept log: its length,
 * straight from the log or from a name that holds it. Such a length is the tail's, not a mark.
 */
function offsetsIntoLogs(src: string): number[] {
  const lines = src.split('\n')
  const held = new Set<string>()
  for (const line of lines) {
    const one = HELD.exec(line)
    if (one) held.add(one[1]!)
    const parts = HELD_PARTS.exec(line)
    if (parts) for (const p of parts[1]!.split(',')) { const name = p.split(':').at(-1)!.trim(); if (/^\w+$/.test(name)) held.add(name) }
  }
  const ofHeld = held.size ? new RegExp(String.raw`(?<![\w.])(?:${[...held].join('|')})\??\.length\b`) : null
  const comment = (line: string) => /^\s*(\*|\/\*|\/\/)/.test(line)
  return lines.flatMap((line, i) => (!comment(line) && (DIRECT.test(line) || ofHeld?.test(line)) ? [i + 1] : []))
}
