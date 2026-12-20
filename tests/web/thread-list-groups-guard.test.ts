/**
 * Guard: every list of a node's threads is ONE list, drawn in its state's groups at every place
 * (OrgThreads; since 2026-12-20 every place groups: the rule of where to group, threads_fold_by_state,
 * is part of Threads). A task's own Threads, beside its chat and in Threads only, had drawn one flat
 * list while the Org page grouped the same threads: a Waiting card sat right above the cards To
 * review, with no head between them.
 *
 *   1. Every mount of OrgThreads is at one of its places, each at its one file, and none says
 *      "grouped or not" itself; OrgThreads has no flat list and no grouping input; a pick of the source
 *      chips lands what it brings back through pickBrings (thread-origin.ts).
 *   2. Every file that draws thread cards (a mount of a card or of a list's part, or an
 *      `org-thread-list`) is the list itself, a place of it, or a surface listed here as drawing one
 *      card, with why. A new one fails here until it is one of those; a listed one that no longer
 *      draws a card fails too. The list's parts are mounted by OrgThreads alone.
 *   3. Each check fails on its mutation: a mount that says grouped or not, a flat list again, a new
 *      file that draws a list.
 *
 * The source is read with its comments blanked (tests/helpers/source-literals.ts), and compared with its
 * white space taken out, so a reformat moves nothing here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { blankComments, blankLiterals, sourceLiterals } from '../helpers/source-literals'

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
const PARTS = ['OrgThreadsByState', 'OrgThreadsWatching', 'ThreadTriageGroup', 'ThreadsFound']
const LIST = `${ORG}/OrgThreads.tsx`

/** Each place of the list and the one file that draws it there. */
const PLACES: Record<string, string> = {
  'org-rail': `${ORG}/OrgTaskRail.tsx`,
  'chat-pane': 'web/src/components/sessions/SessionThreadsPane.tsx',
  'threads-only': 'web/src/components/sessions/ThreadsOnlyView.tsx',
}

/** The list's own parts, each drawn inside OrgThreads only. */
const LIST_PARTS: Record<string, string> = {
  [`${ORG}/OrgThreadsByState.tsx`]: 'the groups by state',
  [`${ORG}/OrgThreadsWatching.tsx`]: 'Watching, a group of the list',
  [`${ORG}/ThreadTriageGroup.tsx`]: 'Pending triage, a group of the list',
  [`${ORG}/threads-found.tsx`]: 'the cards the list\'s search found, drawn again over the list by the list\'s own card',
}

/** Surfaces that draw one thread card, never a list of a node's threads: why. */
const ONE_CARD: Record<string, string> = {
  [`${ORG}/TopThread.tsx`]: 'the compact card above a chat: one card at a time with its pager, not a list',
  [`${ORG}/ThreadAskCard.tsx`]: 'a task row\'s or a chat strip\'s one held ask, drawn as its thread\'s card',
}

/** Every mount of OrgThreads outside the list: at its places only, or what is wrong with it. */
function mountProblems(files: readonly string[], read: Read): string[] {
  const out: string[] = []
  const mounts: string[] = []
  for (const f of files) {
    if (f === LIST || !read(f).includes('<OrgThreads')) continue
    const code = blankComments(read(f))
    for (const m of bare(code).matchAll(/<OrgThreads\b/g)) {
      const tag = code.slice(m.index!, code.indexOf('/>', m.index!))
      if (/\bbyState\b|\bgrouped\b/.test(tag)) out.push(`${f}: says grouped or not itself`)
      mounts.push(f)
    }
  }
  const want = Object.values(PLACES).sort()
  if (JSON.stringify(mounts.sort()) !== JSON.stringify(want)) out.push(`the mounts ${JSON.stringify(mounts)} are not one per place ${JSON.stringify(want)}`)
  return out
}

/** OrgThreads: always in groups (no flat list, no grouping input), a pick through pickBrings. */
function listProblems(read: Read): string[] {
  const out: string[] = []
  const code = bare(blankComments(read(LIST)))
  if (/\bbyState\??\s*[:=]/.test(code)) out.push('the list decides grouped or not')
  if (/<OrgThreadsFlat\b/.test(code)) out.push('the list draws a flat list')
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
  for (const f of found.keys()) if (!known.has(f)) out.push(`${f}: a new surface draws thread cards: draw them through <OrgThreads>, or list it in ONE_CARD with why`)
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

describe('one Threads list, in groups at every place', () => {
  it('every mount of OrgThreads is at its places and never decides the groups itself', () => {
    expect(mountProblems(FILES, disk)).toEqual([])
  })

  it('OrgThreads always draws its groups, never a flat list, and a chip pick lands through pickBrings', () => {
    expect(listProblems(disk)).toEqual([])
  })

  it('every file that draws thread cards is the list, a place of it, or one card listed here', () => {
    expect(drawerProblems(FILES, disk)).toEqual([])
  })

  it('each check fails on its mutation: a mount that says grouped, a flat list again, a new file that draws a list', () => {
    const pane = PLACES['chat-pane']!
    // 1. A mount that says grouped or not itself.
    expect(mountProblems(FILES, mutated(pane, (s) => swap(s, '<OrgThreads ', '<OrgThreads byState={true} '))).join('\n')).toMatch(/says grouped or not itself/)
    // 2. The list deciding again, or drawing a flat list.
    expect(listProblems(mutated(LIST, (s) => `${s}\nconst byState = true;\n`)).join('\n')).toMatch(/decides grouped or not/)
    expect(listProblems(mutated(LIST, (s) => `${s}\nexport const Flat = () => <OrgThreadsFlat />;\n`)).join('\n')).toMatch(/draws a flat list/)
    // A pick that lands every card again (a new one waiting behind its dot too).
    expect(listProblems(mutated(LIST, (s) => swap(s, 'hold.feed?.land(pickBrings(all ?? [], origin.pick, p))', 'hold.feed?.land((all ?? []).map((t) => t.id))'))).join('\n')).toMatch(/pickBrings/)
    // 3. A new file that draws a list, by a part of it or by its class.
    const fresh = 'web/src/components/garden/BedThreads.tsx'
    const add = (text: string): Read => (f) => (f === fresh ? text : disk(f))
    expect(drawerProblems([...FILES, fresh], add('export const Bed = () => <OrgThreadsByState groups={g} />;')).join('\n')).toMatch(/BedThreads\.tsx: a new surface draws thread cards/)
    expect(drawerProblems([...FILES, fresh], add('export const Bed = () => <ul className="org-thread-list" />;')).join('\n')).toMatch(/BedThreads\.tsx: a new surface draws thread cards/)
  })
})
