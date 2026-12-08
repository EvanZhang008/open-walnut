/**
 * Guard: every list of a node's threads groups by state under ONE rule
 * (web/src/components/org/thread-list-place.ts). A task's own Threads, beside its chat and in Threads
 * only, drew one flat list while the Org page grouped the same threads: a Waiting card sat right above
 * the cards To review, with no head between them.
 *
 *   1. The rule: with threads_fold_by_state on, every place groups; off, each place draws what it drew
 *      before (the Org rail and a lead's Threads only grouped while the Brief is off, the pane never).
 *   2. Every mount of OrgThreads names its place, a literal of THREAD_LIST_PLACES, each place at its one
 *      file, and none says "grouped or not" itself.
 *   3. OrgThreads takes grouped-or-not from useGroupsByState alone and draws the flat list only when not;
 *      a pick of the source chips draws its cards at once (none held behind the feed's dot).
 *   4. Every file that draws thread cards (a mount of a card or of a list's part, or an
 *      `org-thread-list`) is the list itself, a place of it, or a surface listed here as drawing one
 *      card, with why. A new one fails here until it is one of those; a listed one that no longer
 *      draws a card fails too. The list's parts are mounted by OrgThreads alone.
 *
 * The source is read with its comments blanked (tests/helpers/source-literals.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments, sourceLiterals } from '../helpers/source-literals'
import { THREAD_LIST_PLACES, groupsByState, type ThreadListPlace } from '../../web/src/components/org/thread-list-place'

const ROOT = path.resolve(import.meta.dirname, '../..')
const ORG = 'web/src/components/org'
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx$/.test(e.name)) out.push(p)
  }
  return out.sort()
}
const FILES = walk('web/src')
const codeOf = (f: string) => blankComments(fs.readFileSync(path.join(ROOT, f), 'utf8'))
/** The code with its strings blanked too, so a mount is a mount and not words. */
const bare = (code: string) => {
  let out = code
  for (const l of sourceLiterals(code)) if (l.quote !== '`') out = out.slice(0, l.start) + ' '.repeat(l.end - l.start) + out.slice(l.end)
  return out
}

/** What draws thread cards: the card kinds and the list's parts. */
const CARDS = ['ThreadItem', 'PoppedThreadCard']
const PARTS = ['OrgThreadsByState', 'OrgThreadsFlat', 'OrgThreadsWatching', 'ThreadTriageGroup']
const LIST = `${ORG}/OrgThreads.tsx`

/** Each place of the list and the one file that draws it there. */
const PLACES: Record<ThreadListPlace, string> = {
  'org-rail': `${ORG}/OrgTaskRail.tsx`,
  'chat-pane': 'web/src/components/sessions/SessionThreadsPane.tsx',
  'threads-only': 'web/src/components/sessions/ThreadsOnlyView.tsx',
}

/** The list's own parts, each drawn inside OrgThreads only. */
const LIST_PARTS: Record<string, string> = {
  [`${ORG}/OrgThreadsByState.tsx`]: 'the groups by state',
  [`${ORG}/OrgThreadsFlat.tsx`]: 'the flat list, drawn only when the place does not group',
  [`${ORG}/OrgThreadsWatching.tsx`]: 'Watching, a group of the list',
  [`${ORG}/ThreadTriageGroup.tsx`]: 'Pending triage, a group of the list',
}

/** Surfaces that draw one thread card, never a list of a node's threads: why. */
const ONE_CARD: Record<string, string> = {
  [`${ORG}/TopThread.tsx`]: 'the compact card above a chat: one card at a time with its pager, not a list',
  [`${ORG}/ThreadAskCard.tsx`]: 'a task row\'s or a chat strip\'s one held ask, drawn as its thread\'s card',
}

/** Every file that draws thread cards, and how: the components it mounts and whether it draws an org-thread-list. */
function drawers(): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const f of FILES) {
    // Read whole only a file that names one of them at all (the walk over every literal is slow).
    const raw = fs.readFileSync(path.join(ROOT, f), 'utf8')
    if (![...CARDS, ...PARTS, 'OrgThreads', 'org-thread-list'].some((w) => raw.includes(w))) continue
    const code = codeOf(f)
    const mounts = [...CARDS, ...PARTS, 'OrgThreads'].filter((c) => new RegExp(`<${c}\\b`).test(bare(code)))
    const list = sourceLiterals(code).some((l) => l.quote !== '/' && /(^|\s)org-thread-list(\s|$)/.test(l.value))
    if (mounts.length || list) out.set(f, [...mounts, ...(list ? ['org-thread-list'] : [])])
  }
  return out
}

describe('the one rule for a Threads list in groups by state', () => {
  it('groups at every place with threads_fold_by_state on; off, each place as before', () => {
    for (const place of THREAD_LIST_PLACES) {
      for (const briefOff of [false, true]) {
        for (const orgNode of [false, true]) {
          expect(groupsByState(place, { foldsOn: true, briefOff, orgNode }), `${place} on`).toBe(true)
          const before = briefOff && (place === 'org-rail' || (place === 'threads-only' && orgNode))
          expect(groupsByState(place, { foldsOn: false, briefOff, orgNode }), `${place} off, brief off ${briefOff}, node ${orgNode}`).toBe(before)
        }
      }
    }
    expect(Object.keys(PLACES).sort()).toEqual([...THREAD_LIST_PLACES].sort())
  })

  it('every mount of OrgThreads names its place and never decides the groups itself', () => {
    const mounts: Array<[string, string]> = []
    for (const f of FILES) {
      if (f === LIST || !fs.readFileSync(path.join(ROOT, f), 'utf8').includes('<OrgThreads')) continue
      const code = codeOf(f)
      for (const m of bare(code).matchAll(/<OrgThreads\b/g)) {
        const end = code.indexOf('/>', m.index!)
        const tag = code.slice(m.index!, end)
        expect(tag, `${f}: the list says grouped or not by its place only`).not.toMatch(/\bbyState\b|\bgrouped\b/)
        const place = /\bplace="([^"]+)"/.exec(tag)
        expect(place, `${f}: <OrgThreads> names its place with a literal`).not.toBeNull()
        mounts.push([place![1]!, f])
      }
    }
    expect(mounts.sort()).toEqual(Object.entries(PLACES).sort())
    // No caller reads the two switches to work it out beside the rule.
    for (const f of Object.values(PLACES)) expect(codeOf(f), f).not.toMatch(/useExperimental\('threads_fold_by_state'\)/)
  })

  it('OrgThreads takes grouped-or-not from the rule alone and draws the flat list only when not grouped', () => {
    const code = bare(codeOf(LIST))
    expect(codeOf(LIST)).toMatch(/const byState = useGroupsByState\(place, owner\);/)
    expect(code.match(/\bbyState\b/g)?.length, 'byState is set once and read for the groups').toBeGreaterThanOrEqual(2)
    expect(code).not.toMatch(/\bbyState\s*=(?![=>])(?!\s*useGroupsByState\()/)
    expect(code).toMatch(/const allGroups = useMemo\(\(\) => \(byState \? drawnGroups\(groupThreads\(/)
    // A pick of the source chips draws what it shows at once (filter before grouping, never news held behind the feed's dot).
    expect(code).toMatch(/<ThreadOriginFilter [^>]*onPick=\{\(p\) => \{ hold\.feed\?\.land\(\(all \?\? \[\]\)\.map\(\(t\) => t\.id\)\); origin\.setPick\(p\); \}\}/)
    const flat = [...code.matchAll(/<OrgThreadsFlat\b/g)]
    expect(flat).toHaveLength(1)
    expect(code.slice(Math.max(0, flat[0]!.index! - 40), flat[0]!.index!)).toMatch(/\{!groups && all !== null && \(\s*$/)
  })

  it('every file that draws thread cards is the list, a place of it, or one card listed here', () => {
    const found = drawers()
    const known = new Set([LIST, ...Object.values(PLACES), ...Object.keys(LIST_PARTS), ...Object.keys(ONE_CARD)])
    const unknown = [...found.keys()].filter((f) => !known.has(f))
    expect(unknown, 'a new surface draws thread cards: draw them through <OrgThreads place=...> (thread-list-place.ts), or list it in ONE_CARD with why').toEqual([])
    for (const f of known) expect(found.has(f), `${f} is listed but draws no thread card now: take it off`).toBe(true)
    // The places draw the list, nothing of its parts or cards beside it.
    for (const f of Object.values(PLACES)) expect(found.get(f), f).toEqual(['OrgThreads'])
    // The one-card surfaces draw a card, never the list or a part of it.
    for (const f of Object.keys(ONE_CARD)) expect(found.get(f)!.filter((m) => m === 'OrgThreads' || PARTS.includes(m)), f).toEqual([])
    // The list's parts are mounted by OrgThreads alone.
    for (const part of PARTS) {
      const at = [...found].filter(([, m]) => m.includes(part)).map(([f]) => f)
      expect(at, `<${part}> is drawn inside OrgThreads only`).toEqual([LIST])
    }
  })
})
