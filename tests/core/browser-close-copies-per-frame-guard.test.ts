/**
 * A browser spec reads the copies of a close (leave-motion.ts markLeaving: `thread-leaving`,
 * `thread-entry-leaving`) through watchCopies (tests/e2e/browser/thread-close-copies.ts), never by
 * collecting them frame by frame. A copy lives from the commit that took its card out to the end of its
 * fade and of the glides it started, and the page may draw no frame in that time: when a release lets
 * two cards go, the copy above takes over the glide below both, so the lower copy is done at its fade's
 * end, and Linux WebKit draws its first frame after a click about 200 ms late. 2026-12-19:
 * thread-clear-all-top.spec.ts counted copies per frame, saw one of the two of one close, and was red
 * 1 run in 3 in WebKit; the product had played both on one clock.
 *
 * The scan: every `querySelectorAll` of a copy (its testid, or COPY_ROWS) in tests/e2e/browser. The few
 * sites left read where each copy is drawn in frames that are judged only when dense (denseSample), or
 * promise that no copy, or at most one, is ever drawn (a frame missed can only miss a copy, never add
 * one); each is listed with why. The list only shrinks: a count that no longer matches must go down.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const REPO = path.resolve(__dirname, '../..')
const DIR = path.join(REPO, 'tests/e2e/browser')
/** The one place that reads copies as the page changes. */
const WATCHER = 'tests/e2e/browser/thread-close-copies.ts'

/** file (repo path): how many sites it has, and why each may read copies per frame. */
const ALLOWED: Record<string, { sites: number; why: string }> = {
  'tests/e2e/browser/thread-close-motion-helpers.ts': {
    sites: 2,
    why: 'watchFrames: where each copy is drawn and how faint, frame by frame; its frames are judged only where they are dense (denseSample, DENSE_FRAME_MS)',
  },
  'tests/e2e/browser/thread-layers.spec.ts': {
    sites: 1,
    why: 'promises no copy is ever drawn (a grey copy seen fails): a missed frame can only miss a copy',
  },
  'tests/e2e/browser/thread-reply-entries.spec.ts': {
    sites: 1,
    why: 'the card copies drawn beside an answer\'s close: never one, or at most one; a missed frame can only miss a copy',
  },
}

const SITE = /querySelectorAll(?:<[^>]*>)?\(\s*(?:COPY_ROWS\b|['"`]\[data-testid=\\?"?thread-(?:entry-)?leaving\b)/g

function files(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...files(full))
    else if (/\.(ts|mts)$/.test(e.name)) out.push(full)
  }
  return out
}

function sites(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const f of files(DIR)) {
    const rel = path.relative(REPO, f).split(path.sep).join('/')
    if (rel === WATCHER) continue
    const n = [...fs.readFileSync(f, 'utf8').matchAll(SITE)].length
    if (n) out[rel] = n
  }
  return out
}

describe('browser specs read close copies as the page changes, not per frame', () => {
  it('finds the sites it is meant to find', () => {
    expect('root?.querySelectorAll(\'[data-testid="thread-leaving"]\').length'.match(SITE)).toHaveLength(1)
    expect('document.querySelectorAll<HTMLElement>(\'[data-testid="thread-entry-leaving"]\')'.match(SITE)).toHaveLength(1)
    expect('el.querySelectorAll(COPY_ROWS)'.match(SITE)).toHaveLength(1)
    expect('copy.querySelectorAll(\'.org-thread-bubble\').length'.match(SITE)).toBeNull()
    expect(fs.readFileSync(path.join(REPO, WATCHER), 'utf8')).toContain('new MutationObserver(')
  })

  it('no spec collects copies frame by frame beyond the listed sites (use watchCopies)', () => {
    const found = sites()
    const extra = Object.entries(found).filter(([f, n]) => n > (ALLOWED[f]?.sites ?? 0)).map(([f, n]) => `${f}: ${n} site(s), ${ALLOWED[f]?.sites ?? 0} allowed`)
    expect(extra, `read copies with watchCopies (${WATCHER}): a frame may never be drawn while a copy lives`).toEqual([])
  })

  it('the list only shrinks: each count matches its file', () => {
    const found = sites()
    const stale = Object.entries(ALLOWED).filter(([f, a]) => (found[f] ?? 0) < a.sites).map(([f, a]) => `${f}: ${found[f] ?? 0} site(s) now, listed ${a.sites}`)
    expect(stale, 'lower the count in ALLOWED (or drop the entry)').toEqual([])
  })
})
