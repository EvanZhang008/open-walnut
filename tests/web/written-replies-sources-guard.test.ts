/**
 * Every way rows come into a session chat is covered by the chat's read of the replies as written
 * (web/src/components/sessions/written-replies.tsx), so every reply the chat holds can draw its
 * thread cards and its hidden lines in place. 2026-12-11: rows an older page brought ("Load
 * earlier turns", `fetchSessionHistoryBefore`) were older than anything the written-replies tail
 * read returned, so their cards never drew.
 *
 * The members are enumerated from the source: every function useSessionHistory.ts imports from an
 * api or cache module and calls. A new one fails here until it is listed with how its rows get
 * their written text, and the read named for it must still be made by written-replies.tsx.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../..')
const HOOK = fs.readFileSync(path.join(ROOT, 'web/src/hooks/useSessionHistory.ts'), 'utf8')
const WRITTEN = fs.readFileSync(path.join(ROOT, 'web/src/components/sessions/written-replies.tsx'), 'utf8')

/** Each row source of the chat, and the written-replies read that covers its rows (null: its rows are copies of rows a listed read brought). */
const SOURCES: Record<string, { how: string; read: 'tail' | 'before' | null }> = {
  fetchSessionHistory: { how: 'the tail, the backfilled window, deltas and the full read: rows the raw tail read covers, and older pages the rows above what it covered', read: 'tail' },
  fetchSessionHistoryBefore: { how: 'an older page ("Load earlier turns", a gap fill): read by the same page read with raw=1', read: 'before' },
  takeSessionOpenHistory: { how: 'the open\'s first read, made before the chat mounted: the same rows as the tail read', read: 'tail' },
  getHistoryCache: { how: 'the in-memory copy of rows a listed read brought', read: null },
  idbGetHistory: { how: 'the stored copy of rows a listed read brought', read: null },
}

/** Functions imported from an `@/api/*` or `@/cache/*` module and called in the hook (writers and trackers bring no rows). */
function rowSources(src: string): string[] {
  const names = new Set<string>()
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*'@\/(?:api|cache)\/[^']+'/g)) {
    for (const part of m[1]!.split(',')) {
      const name = part.replace(/^\s*type\s+/, '').split(/\s+as\s+/).pop()!.trim()
      if (!name || /^[A-Z0-9_]+$/.test(name) || /^(set|track|note|keep)[A-Z]/.test(name)) continue
      if (new RegExp(`\\b${name}\\(`).test(src)) names.add(name)
    }
  }
  return [...names].sort()
}

describe('every row source of the chat gets its written text', () => {
  it('the hook\'s row sources are exactly the listed ones', () => {
    expect(rowSources(HOOK)).toEqual(Object.keys(SOURCES).sort())
  })

  it('the reads named for them are made by the written-replies read, with raw', () => {
    const reads = new Set(Object.values(SOURCES).map((s) => s.read))
    if (reads.has('tail')) expect(WRITTEN).toMatch(/fetchSessionHistory\(sessionId, \{[^}]*raw: true/)
    if (reads.has('before')) expect(WRITTEN).toMatch(/fetchSessionHistoryBefore\([^)]*\{ raw: true \}\)/)
  })
})
