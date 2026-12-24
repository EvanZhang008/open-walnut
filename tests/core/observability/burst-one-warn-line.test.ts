/**
 * One memory burst raises one alarm. The health monitor counts every kind of warn/error line on
 * its own, so a detail of a burst (its profile, heap walk, footprint) logged at warn rings a
 * second alarm, with a second fix task, for the event `memory burst` already reports
 * (2026-12-24: "memory burst" and "memory burst profile" went into ALARM in the same second).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = path.resolve(__dirname, '../../../src')
const LINE = /\.(warn|error|info)\(\s*['"`](memory burst[^'"`]*)['"`]/g

/** The event itself, and a detail that could not be read (a failure of its own). */
const MAY_WARN = ['memory burst', 'memory burst footprint unreadable']

function burstLines(): Array<{ level: string; message: string; file: string }> {
  const out: Array<{ level: string; message: string; file: string }> = []
  for (const rel of fs.readdirSync(SRC, { recursive: true }) as string[]) {
    if (!rel.endsWith('.ts')) continue
    const text = fs.readFileSync(path.join(SRC, rel), 'utf8')
    for (const m of text.matchAll(LINE)) out.push({ level: m[1]!, message: m[2]!, file: rel })
  }
  return out
}

describe('the log lines of a memory burst', () => {
  const lines = burstLines()

  it('finds the details of a burst (the scan works)', () => {
    const messages = lines.map((l) => l.message)
    expect(messages).toEqual(expect.arrayContaining(['memory burst profile', 'memory burst heap', 'memory burst footprint']))
  })

  it('only the burst itself is a warn line; its details log at info', () => {
    const loud = lines.filter((l) => l.level !== 'info' && !MAY_WARN.includes(l.message))
    expect(loud.map((l) => `${l.file}: ${l.level} "${l.message}"`), 'log a detail of a burst at info: at warn it raises an alarm of its own').toEqual([])
  })
})
