/**
 * Guard: no list draws a thread inside another thread's card (experiment threads_layers, 2026-12-03,
 * the user: the layered display was too complicated; every thread is its own card, and a thread under
 * another carries one line, "Parent: <parent title>", the title a button). Before, a parent thread was
 * one card whose branches were rows inside it (and opened as cards inside it), drawn by one function
 * every list went through; this is the guard of the class that came back the other way: a list, or
 * a card, drawing cards in cards.
 *
 * The class, read from the source:
 *  - every file that holds a list of thread cards (`<ul className="org-thread-list ...">`) is one of
 *    the list renderers below, and each such list sits in the list's own component, never inside
 *    the card component (ThreadCard, ThreadItem) of OrgThreads.tsx;
 *  - a thread's card is built only by a list renderer or a surface that draws one card (the top of a
 *    chat, a task's held ask): `<ThreadItem` and `card(t)` calls stand in those files, after the
 *    card component, never in it;
 *  - the nested display's vocabulary is gone from the web source (a parent card, its rows, its
 *    drag), and the view rule exports nothing of it;
 *  - the parent is read in one place: only the line and the Tree read a thread's parent;
 *  - server: every answer of a node's thread cards (a `markShared(` of the routes) still carries the
 *    parent the line reads (`parent`, from threadParents), so the phone and older clients keep it.
 * A new list or call fails with its file and line.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** Files that hold a list of thread cards, each with what it draws. */
const LISTS: Record<string, string> = {
  'web/src/components/org/OrgThreads.tsx': 'the flat layout\'s lists, each thread its own card',
  'web/src/components/org/OrgThreadsByState.tsx': 'the groups layout, each thread its own card in its own group',
  'web/src/components/org/OrgThreadsFlat.tsx': 'the flat layout\'s open, snoozed, in-progress and closed lists, each thread its own card',
  'web/src/components/org/OrgThreadsWatching.tsx': 'Watching: copies of threads that are each drawn in their own group too',
  'web/src/components/org/ThreadTimeList.tsx': 'Time by conversation: what is for him, and the rest under one line; a thread of a task below is its one card',
  'web/src/components/org/TopThread.tsx': 'the top of a chat draws one card at a time, stepping through them',
  'web/src/components/org/ThreadAskCard.tsx': 'a task\'s held ask drawn as its one card outside its Threads',
  'web/src/components/org/ThreadRefCard.tsx': 'one thread\'s card under a chat reply that names it, or where he clicked it',
  'web/src/components/org/ThreadTriageGroup.tsx': 'Pending triage: messages not filed yet',
  'web/src/components/org/threads-found.tsx': 'the threads the view\'s search found, each its own card again in the layer over the list, in rank order',
}
/** Files that build a thread's card (by ThreadItem or the list's `card`). */
const BUILDERS = ['web/src/components/org/OrgThreads.tsx', 'web/src/components/org/OrgThreadsByState.tsx', 'web/src/components/org/OrgThreadsFlat.tsx', 'web/src/components/org/OrgThreadsWatching.tsx', 'web/src/components/org/TopThread.tsx', 'web/src/components/org/ThreadAskCard.tsx', 'web/src/components/org/ThreadRefCard.tsx']
/** Where the card component of OrgThreads.tsx ends and the list component starts. */
const LIST_COMPONENT = 'export const OrgThreads = memo(function OrgThreads('
/** The names of the nested display, gone from the web source. */
const NESTED = ['org-thread-parent"', 'org-thread-branch', 'org-thread-under', 'ThreadParentCard', 'ThreadBranchRow', 'drawEntries', 'layerLists', 'layerFlatLists', 'layerThreadGroups', 'plainLists', 'useLayerLists', 'LayerDragArea', 'LayerGrip', 'jumpToParent', 'LayerNote']
/** Who reads a thread's parent in the web. */
// The cards' Tree (thread-cards-tree-model.ts parentsHere) reads the same parentLines.
const PARENT_READERS = ['web/src/components/org/ThreadParentLine.tsx', 'web/src/components/org/thread-cards-tree-model.ts']

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}
const lineAt = (code: string, i: number) => code.slice(0, i).split('\n').length
const files = walk('web/src').map((f) => f.split(path.sep).join('/'))
const read = (f: string) => fs.readFileSync(f, 'utf8')
/** Code without comments, so a word in a note is no use of it. */
const codeOf = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

/** The lists of thread cards in `code` that stand before `from` (inside a card component). */
export function listsInCards(code: string, from: string): string[] {
  const at = code.indexOf(from)
  if (at < 0) return []
  return [...code.matchAll(/<ul\s+className="org-thread-list\b/g)].filter((m) => m.index! < at).map((m) => `line ${lineAt(code, m.index!)}`)
}
/** Calls that build a thread's card (`<ThreadItem`, `card(t`) in `code` before `from`. */
export function cardsInCards(code: string, from: string): string[] {
  const at = code.indexOf(from)
  return [...code.matchAll(/<ThreadItem\b|(?<![\w.])card\(\w/g)].filter((m) => at < 0 || m.index! < at).map((m) => `line ${lineAt(code, m.index!)}`)
}

describe('no list draws a thread inside another thread\'s card', () => {
  it('only the known list renderers hold a list of thread cards', () => {
    const holding = files.filter((f) => /<ul\s+className="org-thread-list\b/.test(codeOf(read(f))))
    expect(holding.sort()).toEqual(Object.keys(LISTS).sort())
    for (const why of Object.values(LISTS)) expect(why.length).toBeGreaterThan(20)
  })

  it('the lists stand in the list component, never in the card component', () => {
    expect(listsInCards(codeOf(read('web/src/components/org/OrgThreads.tsx')), LIST_COMPONENT)).toEqual([])
  })

  it('only the list renderers and the one-card surfaces build a thread card, and not inside a card', () => {
    const building = files.filter((f) => /<ThreadItem\b/.test(codeOf(read(f))) || (/org\/OrgThreads/.test(f) || /org\/OrgThreadsByState/.test(f) || /org\/OrgThreadsWatching/.test(f)) && /(?<![\w.])card\(\w/.test(codeOf(read(f))))
    expect(building.sort()).toEqual([...BUILDERS].sort())
    expect(cardsInCards(codeOf(read('web/src/components/org/OrgThreads.tsx')), LIST_COMPONENT)).toEqual([])
  })

  it('the nested display is gone: no parent card, no rows, no drag', () => {
    const found = files.flatMap((f) => NESTED.filter((w) => codeOf(read(f)).includes(w)).map((w) => `${f}: ${w}`))
    expect(found).toEqual([])
    const view = read('src/core/org/thread-layers-view.ts')
    for (const w of ['layerLists', 'layerFlatLists', 'layerThreadGroups', 'plainLists', 'ParentEntry', 'LayerRow', 'UnderMark']) expect(view, w).not.toContain(w)
  })

  it('the parent of a thread is read in one place: the line and the Tree', () => {
    const readers = files.filter((f) => /\b(threadParents|parentLines|moveTargets)\b/.test(codeOf(read(f))))
    expect(readers.sort()).toEqual([...PARENT_READERS].sort())
  })

  it('the check catches a list in a card and a card built in a card', () => {
    const code = `function ThreadCard() { return <ul className="org-thread-list">{x}</ul> }\nexport const OrgThreads = memo(function OrgThreads() {}`
    expect(listsInCards(code, LIST_COMPONENT)).toEqual(['line 1'])
    expect(listsInCards('export const OrgThreads = memo(function OrgThreads() { return <ul className="org-thread-list"/> }', LIST_COMPONENT)).toEqual([])
    expect(cardsInCards('function ThreadCard() { return <li>{card(t)}</li> }\nexport const OrgThreads = memo(function OrgThreads() {}', LIST_COMPONENT)).toEqual(['line 1'])
    expect(cardsInCards('function ThreadCard() { return <ThreadItem t={t} /> }\nexport const OrgThreads = memo(function OrgThreads() {}', LIST_COMPONENT)).toEqual(['line 1'])
    expect(cardsInCards('export const OrgThreads = memo(function OrgThreads() { return <ThreadItem t={t} /> }', LIST_COMPONENT)).toEqual([])
  })

  it('every server answer of a node\'s thread cards carries its place in the tree', () => {
    const bad: string[] = []
    for (const f of walk('src/web/routes').map((x) => x.split(path.sep).join('/'))) {
      const lines = read(f).split('\n')
      lines.forEach((l, i) => {
        if (!/\bmarkShared\(/.test(l) || /function markShared/.test(l)) return
        if (!lines.slice(Math.max(0, i - 3), i + 1).some((x) => /\blayers\?\.get\(/.test(x))) bad.push(`${f}:${i + 1}`)
      })
    }
    expect(bad, 'add the thread\'s fields (thread-layers-served.ts layerFields) to the answer').toEqual([])
    // Over all of the node's own threads, Walnut's placements left out while its switch is off (branchesDrawn).
    expect(read('src/core/org/thread-layers-served.ts')).toMatch(/branchesDrawn\(mine\b/)
    // An answer that carries one stored thread as a write returned it would count nothing below it: inItsTree adds its fields.
    for (const f of ['org-threads-v1.ts', 'thread-items-v1.ts', 'thread-parents-v1.ts']) expect(read(`src/web/routes/${f}`), f).not.toMatch(/(?:task_id:.*|json\(\{ )\b(?:thread|from): (?:out|r|opened|joined)\.\w+[,\s}]/)
  })
})
