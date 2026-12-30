/**
 * The one rule of what a replica's notes copy leaves out (core/replication/keep-rule.ts):
 * a folder, or one note with or without `.md`, any letter case. The daemon's twin
 * (providers/host-replica-core.ts, inlined into both daemons) must answer the same for
 * every entry and path, so a note the Mac leaves out is refused the same way everywhere.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { cleanKeepEntries, cleanKeepEntry, leftOut, pictureMayBeLeftOut } from '../../../src/core/replication/keep-rule.js'
import { createHostReplica } from '../../../src/providers/host-replica-core.js'

const daemon = createHostReplica({
  fs, path, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'keep-rule-')), now: () => 1,
  keyOf: (v) => v.replace(/[^a-z0-9]/gi, '_'), hash: (s) => s.slice(0, 12), log: () => {},
})

const ENTRIES = ['garden', 'Bakery/Rye', 'journal/2000-01-01.md', ' /work/plans/ ', './drafts', 'a\\b', '', 'Notes.md']
const PATHS = [
  'garden/Seeds.md', 'GARDEN/x/y.md', 'gardens/a.md', 'garden.md', 'garden',
  'Bakery/Rye.md', 'bakery/rye.md', 'Bakery/Rye/1000.md', 'Bakery/Rye 1000.md',
  'journal/2000-01-01.md', 'journal/2000-01-01.md.md', 'journal/2000-01-02.md',
  'work/plans/a.md', 'work/plansx.md', 'drafts/a.md', 'a/b/c.md', 'a/bc.md', 'Notes.md', 'notes.md', 'Notes.md.md',
  'pictures/garden/beds.png', 'garden/beds.png',
]

describe('keep rule', () => {
  it('a folder and everything under it, one note with or without .md, any case', () => {
    expect(leftOut('garden/Seeds.md', ['garden'])).toBe(true)
    expect(leftOut('Garden/sub/a.md', ['garden'])).toBe(true)
    expect(leftOut('gardens/a.md', ['garden'])).toBe(false)
    expect(leftOut('garden.md', ['garden'])).toBe(true)
    expect(leftOut('Bakery/Rye.md', ['bakery/rye'])).toBe(true)
    expect(leftOut('Bakery/Rye 1000.md', ['bakery/rye'])).toBe(false)
    expect(leftOut('journal/2000-01-01.md', ['journal/2000-01-01.md'])).toBe(true)
    expect(leftOut('journal/2000-01-01.md.md', ['journal/2000-01-01.md'])).toBe(false)
    expect(leftOut('anything.md', [])).toBe(false)
  })

  it('entries are cleaned as typed: slashes forward, no ./ or slashes at the ends, empty ones dropped', () => {
    expect(cleanKeepEntry(' /work/plans/ ')).toBe('work/plans')
    expect(cleanKeepEntry('./drafts')).toBe('drafts')
    expect(cleanKeepEntry('a\\b')).toBe('a/b')
    expect(cleanKeepEntries(['', ' ', 'x', 3])).toEqual(['x', '3'])
    expect(cleanKeepEntries('garden')).toEqual([])
  })

  it('the daemon twin answers the same for every entry and path', () => {
    for (const p of PATHS) {
      for (const e of ENTRIES) expect(daemon.leftOut(p, [e]), `${p} / ${JSON.stringify(e)}`).toBe(leftOut(p, [e]))
      expect(daemon.leftOut(p, ENTRIES), p).toBe(leftOut(p, ENTRIES))
    }
  })
})

describe('a picture the copy does not have', () => {
  it('may be left out only where the entries reach: by its path, from the note\'s folder, or anywhere for a bare name', () => {
    const left = ['garden', 'library/labels.md']
    // Nothing left out: always a plain miss.
    expect(pictureMayBeLeftOut('scan.png', 'notes/a.md', [])).toBe(false)
    // A path into a left-out folder, as written or from the note's folder.
    expect(pictureMayBeLeftOut('garden/_attachment/beds.png', 'daily/2000-01-03.md', left)).toBe(true)
    expect(pictureMayBeLeftOut('_attachment/beds.png|300', 'Garden/Seeds.md', left)).toBe(true)
    expect(pictureMayBeLeftOut('../garden/beds.png', 'daily/today.md', left)).toBe(true)
    // A path elsewhere: a broken link, 404.
    expect(pictureMayBeLeftOut('_attachment/plan.png', 'library/plan.md', left)).toBe(false)
    expect(pictureMayBeLeftOut('../library/x.png', 'daily/today.md', left)).toBe(false)
    // A bare name resolves anywhere in the vault: it may be in a left-out folder.
    expect(pictureMayBeLeftOut('beds.png', 'daily/today.md', left)).toBe(true)
  })
})
