/**
 * A phone view's clock starts from a moment it keeps, never from `.now` in its body
 * (2026-12-09: the Threads list's `TimelineView(.periodic(from: .now, by: 60))` was made again on
 * every redraw, and its date was that redraw's moment; every card then read a new time and drew
 * again, 32 card bodies per redraw while he scrolled a heavy page). A schedule from `.now` gives
 * each redraw a fresh date, so whatever reads it can never be skipped as unchanged.
 *
 * KNOWN counts the sites each file held when this guard came; it only shrinks. A site whose
 * closure reads no date (`{ _ in`) is no member and is not counted.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const APP = path.resolve(__dirname, '../../ios-native/Walnut')
const SITE = /TimelineView\(\.periodic\(from: \.now,[^)]*\)\)\s*\{\s*(\w+)\s+in/g

const KNOWN: Record<string, number> = {
  'Views/Tasks/TeamStatusViews.swift': 3,
  'Views/Settings/FocusMusicView.swift': 1,
  'Views/Org/OrgBriefView.swift': 1,
  'Views/Approvals/ApprovalSheet.swift': 2,
}

function swiftFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...swiftFiles(p))
    else if (e.name.endsWith('.swift')) out.push(p)
  }
  return out
}

function sites(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of swiftFiles(APP)) {
    const src = fs.readFileSync(f, 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n')
    const n = [...src.matchAll(SITE)].filter((m) => m[1] !== '_').length
    if (n > 0) out[path.relative(APP, f)] = n
  }
  return out
}

describe('a view clock never starts at the redraw', () => {
  it('no file holds more clocks from .now than it did', () => {
    const over = Object.entries(sites()).filter(([f, n]) => n > (KNOWN[f] ?? 0)).map(([f, n]) => `${f} (${n})`)
    expect(over, `start these clocks from a kept moment (@State private var clockStart = Date()): ${over.join(', ')}`).toEqual([])
  })

  it('KNOWN shrinks with the code', () => {
    const now = sites()
    const stale = Object.entries(KNOWN).filter(([f, n]) => (now[f] ?? 0) < n).map(([f]) => f)
    expect(stale, 'lower these counts in KNOWN').toEqual([])
  })

  it('the Threads list ticks a minute clock in its state, with no TimelineView around it', () => {
    // Any TimelineView ties what it holds to the frame clock: around the whole list, every frame
    // he scrolled marked every card for update (2026-12-09, a time profile of a heavy page).
    const src = fs.readFileSync(path.join(APP, 'Views/Org/OrgThreadsView.swift'), 'utf8')
    const list = src.slice(src.indexOf('struct OrgThreadsView'), src.indexOf('\nstruct OrgThreadCard'))
    expect(list.length).toBeGreaterThan(1000)
    expect(list).not.toMatch(/TimelineView\(/)
    expect(list).toMatch(/@State private var minuteClock = Date\(\)/)
    expect(list).toMatch(/Task\.sleep\(for: \.seconds\(60\)\)/)
  })

  it('the place of the card a reveal follows is kept in a plain object, not in the list state', () => {
    // It changes on every frame he scrolls; a state of the list written that often marked the
    // whole list for update on each frame (2026-12-09, the same profile).
    const src = fs.readFileSync(path.join(APP, 'Views/Org/OrgThreadsView.swift'), 'utf8')
    expect(src).toMatch(/@State private var focusTop = OrgThreadFocusTop\(\)/)
    expect(src).not.toMatch(/\bfocusTop = \./)
  })
})
