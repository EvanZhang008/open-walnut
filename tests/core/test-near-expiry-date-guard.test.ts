/**
 * A test that gives a thing an end written as a date ("expiresAt: '2030-01-01…'") and reads it by the real clock passes until that
 * day and fails on every machine from then on, with nothing changed (2027-01-01: a confirmed plan written to end that midnight).
 * Such an end is counted from the clock (Date.now() + …), or so far off that nobody meets it (2099). A file that sets its own clock is free.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const END = /\b(?:\w*until|\w*expir(?:es|y|ation)\w*|\w*deadline|notAfter|validTo)['"]?\s*[:=]\s*(?:Date\.parse\(|new Date\()?['"`](\d{4}-\d{2}-\d{2})/gi
const OWN_CLOCK = /setSystemTime|useFakeTimers|clock\.(?:install|setFixedTime|setSystemTime)|\bnow: \(\) =>/

/** The ends written in `text` that are still to come and will be met: "<line>: <date>". */
export function nearEnds(text: string, today: string): string[] {
  if (OWN_CLOCK.test(text)) return []
  return [...text.matchAll(END)].filter((m) => m[1]! >= today && m[1]! < '2090').map((m) => `${text.slice(0, m.index).split('\n').length}: ${m[1]}`)
}

describe('an end a test writes as a date', () => {
  it('is found when it is still to come, and not when it is past, far off, counted or under the test\'s own clock', () => {
    const at = (line: string) => nearEnds(`const a = 1\n${line}`, '2026-06-01')
    expect(at("const p = { expiresAt: '2027-01-01T00:00:00Z' }")).toEqual(['2: 2027-01-01'])
    expect(at("snoozed: { until: '2026-07-02T09:00:00.000Z' }")).toEqual(['2: 2026-07-02'])
    expect(at("const expiresAt = Date.parse('2030-01-01T00:00:00Z')")).toEqual(['2: 2030-01-01'])
    expect(at("const p = { expiresAt: '2026-01-01T00:00:00Z' }")).toEqual([])
    expect(at("const p = { expiresAt: '2099-01-01T00:00:00Z' }")).toEqual([])
    expect(at('const p = { expiresAt: new Date(Date.now() + 1000).toISOString() }')).toEqual([])
    expect(at("const deps = { now: () => clock, expiresAt: '2027-01-01T00:00:00Z' }")).toEqual([])
    expect(at("vi.setSystemTime(0); const p = { expiresAt: '2027-01-01T00:00:00Z' }")).toEqual([])
  })

  it('no test holds one that its clock will reach', () => {
    const today = new Date().toISOString().slice(0, 10)
    const files = execFileSync('git', ['ls-files', '--', 'tests/*.ts', 'src/*.test.ts', 'web/*.test.ts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').filter((f) => f && !f.endsWith('test-near-expiry-date-guard.test.ts'))
    expect(files.length).toBeGreaterThan(1000)
    const bad = files.flatMap((f) => (fs.existsSync(path.join(ROOT, f)) ? nearEnds(fs.readFileSync(path.join(ROOT, f), 'utf8'), today).map((l) => `${f}:${l}`) : []))
    expect(bad, 'count the end from Date.now(), or write 2099').toEqual([])
  })
})
