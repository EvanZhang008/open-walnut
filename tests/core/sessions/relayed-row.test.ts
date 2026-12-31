/**
 * The row a relayed Follow up's answer is delivered as (src/core/sessions/relayed-row.ts) takes the
 * relay's fate, the mark that its text was made from his words (his edit never replaces it), and the phone's stop fence only in the session the phone sent to. Every delivery that
 * carries such a row spreads these options (tests/core/org/thread-follow-up-paths-guard.test.ts).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { relayedRowOpts } from '../../../src/core/sessions/relayed-row.js'

describe('relayedRowOpts', () => {
  const r = { messageId: 'qm-mobile-orchard01', sessionId: 'sess-orchard', stopFence: 'stop-3' }

  it('a row into the session the phone sent to takes the fate and the phone\'s stop fence', () => {
    expect(relayedRowOpts(r, 'sess-orchard')).toEqual({ relayTaken: true, relayComposed: true, stopFence: 'stop-3' })
    expect(relayedRowOpts({ ...r, stopFence: null }, 'sess-orchard')).toEqual({ relayTaken: true, relayComposed: true, stopFence: null })
  })

  it('a row into another session (the letter\'s origin) takes the fate, never that session\'s fence check', () => {
    expect(relayedRowOpts(r, 'sess-greenhouse')).toEqual({ relayTaken: true, relayComposed: true })
  })

  it('no relay: nothing', () => {
    expect(relayedRowOpts(undefined, 'sess-orchard')).toEqual({})
  })
})

describe('the helper is a plain import on every send path', () => {
  // 2026-12-05: `await import('./relayed-row.js')` inside deliverToSession put a module load between a
  // send's caller and its row. A caller on a clock (a notice burst's flush) got its row one load late.
  // The helper is a leaf with no imports: every reader takes it with a static import.
  const SRC = path.resolve(__dirname, '../../../src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : [])

  it('no file loads it with a dynamic import (a type position `import(...).RelayedAs` is not a load)', () => {
    const loads = files(SRC).filter((f) => /import\(['"][^'"]*relayed-row\.js['"]\)(?!\.)/.test(fs.readFileSync(f, 'utf8')))
    expect(loads.map((f) => path.relative(SRC, f))).toEqual([])
  })

  it('it stays a leaf: no import of its own', () => {
    expect(fs.readFileSync(path.join(SRC, 'core/sessions/relayed-row.ts'), 'utf8')).not.toMatch(/^import /m)
  })
})
