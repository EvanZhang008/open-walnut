/**
 * Guard: every list of a node's threads groups by state under ONE rule
 * (web/src/components/org/thread-list-place.ts). A task's own Threads, beside its chat and in Threads
 * only, drew one flat list while the Org page grouped the same threads: a Waiting card sat right above
 * the cards To review, with no head between them.
 *
 *   1. The rule: with threads_fold_by_state on, every place groups; off, each place draws what it drew
 *      before (the Org rail and a lead's Threads only grouped while the Brief is off, the pane never).
 *   2. Every mount of OrgThreads names its place, a literal of THREAD_LIST_PLACES, each place at its one
 *      file, and none says "grouped or not" itself nor reads the switch beside the rule.
 *   3. OrgThreads takes grouped-or-not from useGroupsByState alone and draws the flat list only when not;
 *      a pick of the source chips lands what it brings back through pickBrings (thread-origin.ts).
 *   4. Every file that draws thread cards (a mount of a card or of a list's part, or an
 *      `org-thread-list`) is the list itself, a place of it, or a surface listed here as drawing one
 *      card, with why. A new one fails here until it is one of those; a listed one that no longer
 *      draws a card fails too. The list's parts are mounted by OrgThreads alone.
 *   5. Each check fails on its mutation: a mount without a place, a second grouping rule, a new file
 *      that draws a list.
 *
 * The source is read with its comments blanked (tests/helpers/source-literals.ts), and compared with its
 * white space taken out, so a reformat moves nothing here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments, blankLiterals, sourceLiterals } from '../helpers/source-literals'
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
/** A file's text: the tree's, or a mutation's. */
type Read = (f: string) => string
const disk: Read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')
/** The code with its strings blanked too, so a mount is a mount and not words. */
const bare = (code: string) => blankLiterals(code, (l) => l.quote !== '`')
/** White space out: what a reformat changes. */
const squash = (s: string) => s.replace(/\s+/g, '')

/** What draws thread cards: the card kinds and the list's parts. */
const CARDS = ['ThreadItem', 'PoppedThreadCard']
const PARTS = ['OrgThreadsByState', 'OrgThreadsFlat', 'OrgThreadsWatching', 'ThreadTriageGroup', 'ThreadsFound', 'ConversationList']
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
  [`${ORG}/ThreadTimeList.tsx`]: 'the Time view by conversation: the list\'s threads, one row per conversation, in place of its cards',
  [`${ORG}/threads-found.tsx`]: 'the cards the list\'s search found, drawn again over the list by the list\'s own card',
}

/** Surfaces that draw one thread card, never a list of a node's threads: why. */
const ONE_CARD: Record<string, string> = {
  [`${ORG}/TopThread.tsx`]: 'the compact card above a chat: one card at a time with its pager, not a list',
  [`${ORG}/ThreadRefCard.tsx`]: 'one thread\'s card under a chat reply that names it, or floating where he clicked it (threads_ref_cards)',
  [`${ORG}/ThreadAskCard.tsx`]: 'a task row\'s or a chat strip\'s one held ask, drawn as its thread\'s card',
}

/** Every mount of OrgThreads outside the list: its place, or what is wrong with it. */
function mountProblems(files: readonly string[], read: Read): string[] {
  const out: string[] = []
  const mounts: Array<[string, string]> = []
  for (const f of files) {
    if (f === LIST || !read(f).includes('<OrgThreads')) continue
    const code = blankComments(read(f))
    for (const m of bare(code).matchAll(/<OrgThreads\b/g)) {
      const tag = code.slice(m.index!, code.indexOf('/>', m.index!))
      if (/\bbyState\b|\bgrouped\b/.test(tag)) out.push(`${f}: says grouped or not itself`)
      const place = /\bplace\s*=\s*["']([^"']+)["']/.exec(tag)
      if (!place) out.push(`${f}: <OrgThreads> names no place by a literal`)
      else mounts.push([place[1]!, f])
    }
    if (/useExperimental\(\s*['"]threads_fold_by_state['"]\s*\)/.test(code)) out.push(`${f}: reads threads_fold_by_state beside the rule`)
  }
  const want = Object.entries(PLACES).sort()
  if (JSON.stringify(mounts.sort()) !== JSON.stringify(want)) out.push(`the mounts ${JSON.stringify(mounts)} are not one per place ${JSON.stringify(want)}`)
  return out
}

/** OrgThreads: grouped-or-not from the rule alone, the flat list only when not grouped, a pick through pickBrings. */
function listProblems(read: Read): string[] {
  const out: string[] = []
  const code = bare(blankComments(read(LIST)))
  const flat = squash(code)
  if (!squash(blankComments(read(LIST))).includes('constbyState=useGroupsByState(place,owner);')) out.push('byState is not taken from useGroupsByState(place, owner)')
  if ((code.match(/\bbyState\s*=(?![=>])/g)?.length ?? 0) !== 1) out.push('byState is set more than once')
  // No grouping input of its own: a byState prop, or the switches the rule reads.
  if (/\bbyState\??\s*:/.test(code)) out.push('the list takes byState as an input')
  if (/useExperimental\(\s*['"](threads_fold_by_state|brief_off)['"]\s*\)/.test(blankComments(read(LIST)))) out.push('the list reads a grouping switch beside the rule')
  // Kept for the cards in a turn where they were drawn (turn-groups.ts useTurnGroups), built from byState.
  if (!flat.includes('constallGroups=useTurnGroups(useMemo(()=>(byState?')) out.push('the groups are not built from byState')
  const flats = [...code.matchAll(/<OrgThreadsFlat\b/g)]
  if (flats.length !== 1) out.push(`<OrgThreadsFlat> is drawn ${flats.length} times`)
  else if (!squash(code.slice(Math.max(0, flats[0]!.index! - 60), flats[0]!.index!)).endsWith('{!groups&&all!==null&&(')) out.push('<OrgThreadsFlat> is drawn when grouped')
  // A pick of the source chips lands what it brings back, and only that (thread-origin.ts pickBrings).
  const filter = /<ThreadOriginFilter\b/.exec(code)
  const tag = filter ? squash(blankComments(read(LIST)).slice(filter.index, blankComments(read(LIST)).indexOf('/>', filter.index))) : ''
  if (!tag.includes('hold.feed?.land(pickBrings(')) out.push('a chip pick does not land through pickBrings')
  return out
}

/** Every file that draws thread cards, and how: the components it mounts and whether it draws an org-thread-list. */
function drawers(files: readonly string[], read: Read): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const f of files) {
    // Read whole only a file that names one of them at all (the walk over every literal is slow).
    const raw = read(f)
    if (![...CARDS, ...PARTS, 'OrgThreads', 'org-thread-list'].some((w) => raw.includes(w))) continue
    const code = blankComments(raw)
    const mounts = [...CARDS, ...PARTS, 'OrgThreads'].filter((c) => new RegExp(`<${c}\\b`).test(bare(code)))
    const list = sourceLiterals(code).some((l) => l.quote !== '/' && /(^|\s)org-thread-list(\s|$)/.test(l.value))
    if (mounts.length || list) out.set(f, [...mounts, ...(list ? ['org-thread-list'] : [])])
  }
  return out
}

/** What is wrong with the files that draw thread cards. */
function drawerProblems(files: readonly string[], read: Read): string[] {
  const out: string[] = []
  const found = drawers(files, read)
  const known = new Set([LIST, ...Object.values(PLACES), ...Object.keys(LIST_PARTS), ...Object.keys(ONE_CARD)])
  for (const f of found.keys()) if (!known.has(f)) out.push(`${f}: a new surface draws thread cards: draw them through <OrgThreads place=...> (thread-list-place.ts), or list it in ONE_CARD with why`)
  for (const f of known) if (!found.has(f)) out.push(`${f} is listed but draws no thread card now: take it off`)
  // The places draw the list, nothing of its parts or cards beside it.
  for (const f of Object.values(PLACES)) if (JSON.stringify(found.get(f)) !== JSON.stringify(['OrgThreads'])) out.push(`${f} draws ${JSON.stringify(found.get(f))} beside the list`)
  // The one-card surfaces draw a card, never the list or a part of it.
  for (const f of Object.keys(ONE_CARD)) if ((found.get(f) ?? []).some((m) => m === 'OrgThreads' || PARTS.includes(m))) out.push(`${f} draws the list or a part of it`)
  // The list's parts are mounted by OrgThreads alone.
  for (const part of PARTS) {
    const at = [...found].filter(([, m]) => m.includes(part)).map(([f]) => f)
    if (JSON.stringify(at) !== JSON.stringify([LIST])) out.push(`<${part}> is drawn outside OrgThreads: ${at.join(', ')}`)
  }
  return out
}

/** The tree with one file's text changed (a mutation), or one file added. */
const mutated = (file: string, change: (src: string) => string): Read => (f) => (f === file ? change(disk(f)) : disk(f))
const swap = (src: string, from: string, to: string) => {
  if (!src.includes(from)) throw new Error(`the mutation's text is gone: ${from}`)
  return src.replace(from, to)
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
    expect(mountProblems(FILES, disk)).toEqual([])
  })

  it('OrgThreads takes grouped-or-not from the rule alone and draws the flat list only when not grouped', () => {
    expect(listProblems(disk)).toEqual([])
  })

  it('every file that draws thread cards is the list, a place of it, or one card listed here', () => {
    expect(drawerProblems(FILES, disk)).toEqual([])
  })

  it('each check fails on its mutation: a mount without a place, a second grouping rule, a new file that draws a list', () => {
    const pane = PLACES['chat-pane']
    // 1. A mount without a place.
    expect(mountProblems(FILES, mutated(pane, (s) => swap(s, 'place="chat-pane"', '')))).toContain(`${pane}: <OrgThreads> names no place by a literal`)
    // 2. A second grouping rule: a place says it itself, a place reads the switch, the list sets it again.
    expect(mountProblems(FILES, mutated(pane, (s) => swap(s, 'place="chat-pane"', 'place="chat-pane" byState={true}'))).join('\n')).toMatch(/says grouped or not itself/)
    expect(mountProblems(FILES, mutated(pane, (s) => `${s}\nconst foldsOn = () => useExperimental('threads_fold_by_state');\n`)).join('\n')).toMatch(/reads threads_fold_by_state beside the rule/)
    expect(listProblems(mutated(LIST, (s) => swap(s, 'const byState = useGroupsByState(place, owner);', "const byState = useExperimental('brief_off');"))).length).toBeGreaterThan(0)
    expect(listProblems(mutated(LIST, (s) => swap(s, '{!groups && all !== null && (', '{all !== null && ('))).join('\n')).toMatch(/drawn when grouped/)
    // A pick that lands every card again (a new one waiting behind its dot too).
    expect(listProblems(mutated(LIST, (s) => swap(s, 'hold.feed?.land(pickBrings(all ?? [], fromTasks.pick, p))', 'hold.feed?.land((all ?? []).map((t) => t.id))'))).join('\n')).toMatch(/pickBrings/)
    // A reformat of the same code is no mutation.
    expect(listProblems(mutated(LIST, (s) => swap(s, 'const byState = useGroupsByState(place, owner);', 'const byState =\n    useGroupsByState(place, owner);')))).toEqual([])
    // 3. A new file that draws a list, by a part of it or by its class.
    const fresh = 'web/src/components/garden/BedThreads.tsx'
    const add = (text: string): Read => (f) => (f === fresh ? text : disk(f))
    expect(drawerProblems([...FILES, fresh], add('export const Bed = () => <OrgThreadsFlat folds={f} />;')).join('\n')).toMatch(/BedThreads\.tsx: a new surface draws thread cards/)
    expect(drawerProblems([...FILES, fresh], add('export const Bed = () => <ul className="org-thread-list" />;')).join('\n')).toMatch(/BedThreads\.tsx: a new surface draws thread cards/)
  })
})
