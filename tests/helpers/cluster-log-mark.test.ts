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

  it('is never an offset into a cluster log in the e2e tests', () => {
    const dir = path.join(import.meta.dirname, '..', 'e2e')
    const bad: string[] = []
    const offset = /(macLog\(\)|logs\([^)]*\)\.mac|\.log\(\))\.length/
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((line, i) => { if (offset.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`) })
    }
    expect(bad, 'take a mark with macLogMark() and read after it with macLogSince(mark)').toEqual([])
  })
})
