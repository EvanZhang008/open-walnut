/**
 * An ask and its thread are one object, drawn once (2026-11-30: on a node's Needs you list a task
 * whose Needs you was its own thread's read 'Answer the thread "<title>"' with a box and nothing
 * else, while the task's Threads drew the same ask as a full card). Enumerated from the source:
 *
 *  1. Every web file that draws a task's Needs you (reads its status's ask or needs line, mounts the
 *     ask card or the Action needed block) is classified here. A `card` surface draws a status that
 *     stands for its thread (askThreadOf) as that thread's card (ThreadAskCard, RowAsks, or the chat
 *     top's TopThread); a `line` surface has room for one line and says the status's ask, which
 *     for such a status is the thread's own words (user-status.ts taskThreadNeeds); `none` reads the
 *     words for another purpose. A new file fails until it is classified.
 *  2. No file builds the pointer line 'Answer the thread "..."' (one owed-item key, kept for the
 *     records it matches, is listed with why).
 *  3. A task row mounts its asks through RowAsks only, and the node's Needs you row turns to the
 *     thread card before it draws the plain ask card.
 * The model's own tests: tests/core/thread-ask-status.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const rel = (f: string) => path.relative(ROOT, f)

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

const web = sources(path.join(ROOT, 'web/src')).map((f) => ({ file: rel(f), text: fs.readFileSync(f, 'utf8') }))
const server = sources(path.join(ROOT, 'src')).map((f) => ({ file: rel(f), text: fs.readFileSync(f, 'utf8') }))
const text = (file: string) => web.find((f) => f.file === file)!.text

/** A file that draws a task's Needs you: its words, its needs line, the ask card, the items block. */
const DRAWS_NEEDS = /\bneedsLineOf\(|\bneedsLineText\(|\buser_status\??\.ask\b|<ActionNeeded\b|<AskCardFrame\b|source === ['"]thread['"]/

type Kind = 'card' | 'line' | 'none'
const SURFACES: Record<string, { kind: Kind; why: string }> = {
  'web/src/components/org/OrgTaskRail.tsx': { kind: 'card', why: 'a node\'s Needs you list: AskRow draws ThreadAskCard' },
  'web/src/components/actions/RowAsks.tsx': { kind: 'card', why: 'under every task row (Home\'s sections, the other tabs): ThreadAskCard' },
  'web/src/components/actions/SessionActionStrip.tsx': { kind: 'card', why: 'the chat\'s top: its task\'s threads through TopThread (experiment top_thread); the strip lists only items' },
  'web/src/components/tasks/status-sections.ts': { kind: 'line', why: 'a row\'s own line' },
  'web/src/components/tasks/WaitingChip.tsx': { kind: 'line', why: 'a chip and its tooltip' },
  'web/src/components/tasks/limit-row.tsx': { kind: 'line', why: 'a usage-limit row line' },
  'web/src/components/tasks/SearchAskLine.tsx': { kind: 'line', why: 'a search hit folds its items to one line; a thread\'s ask is the row\'s own line' },
  'web/src/components/board/board-overview-model.ts': { kind: 'line', why: 'a Board overview line' },
  'web/src/components/board/board-status-model.ts': { kind: 'line', why: 'a Board status line' },
  'web/src/components/board/kanban/kanban-card-model.ts': { kind: 'line', why: 'a kanban card\'s line' },
  'web/src/components/sessions/SessionTaskbar.tsx': { kind: 'line', why: 'the task bar\'s one line' },
  'web/src/components/sessions/TaskQuickActions.tsx': { kind: 'line', why: 'a menu label' },
  'web/src/popout/ext-tasks-model.ts': { kind: 'line', why: 'the pop-out list\'s row line' },
  'web/src/components/org/org-channels-model.ts': { kind: 'line', why: 'the Org list\'s team line and the Needs you rows\' model (drawn by OrgTaskRail)' },
  'web/src/components/actions/ActionNeeded.tsx': { kind: 'none', why: 'the Action needed items: a thread is no item (action-needed.ts ACTION_KIND_OF_SOURCE)' },
  'web/src/components/actions/AskCard.tsx': { kind: 'none', why: 'the ask card\'s frame' },
  'web/src/components/org/OrgThreads.tsx': { kind: 'none', why: 'the thread card itself' },
  'web/src/components/org/PoppedThreadCard.tsx': { kind: 'none', why: 'a thread card of a task below' },
  'web/src/components/org/thread-card-answer.tsx': { kind: 'none', why: 'a thread card\'s answer row' },
  'web/src/components/org/org-answered.ts': { kind: 'none', why: 'tells an answered ask from a new one' },
  'web/src/components/org/OrgBrief.tsx': { kind: 'none', why: 'the Brief\'s freshness key' },
  'web/src/pages/OrgPage.tsx': { kind: 'none', why: 'a row\'s change key' },
}

describe('every surface that draws a task\'s Needs you draws its thread\'s as the thread', () => {
  const found = web.filter((f) => DRAWS_NEEDS.test(f.text)).map((f) => f.file).sort()

  it('every such surface is classified', () => {
    expect(found.length).toBeGreaterThan(10)
    expect(found.filter((f) => !SURFACES[f]), 'classify the new surface in SURFACES').toEqual([])
    // A listed file that no longer draws it leaves the list.
    expect(Object.keys(SURFACES).filter((f) => !found.includes(f)), 'drop the stale entry').toEqual([])
  })

  it.each(Object.entries(SURFACES).filter(([, s]) => s.kind === 'card').map(([f]) => f))('%s draws the thread card', (file) => {
    expect(text(file)).toMatch(/<ThreadAskCard\b|<RowAsks\b|<TopThread\b|<ThreadItem\b/)
  })

  it.each(Object.entries(SURFACES).filter(([, s]) => s.kind === 'line').map(([f]) => f))('%s says the status\'s own words', (file) => {
    // Its words come from the status (the thread's own for a thread's Needs you), never its own pointer.
    expect(text(file)).not.toMatch(/Answer the thread|Answer its thread/)
  })

  it('a task row mounts its asks through RowAsks, and the node\'s Needs you row turns to the thread first', () => {
    const rows = web.filter((f) => /<ActionNeeded\b(?![^>]*variant="strip")/.test(f.text)).map((f) => f.file).sort()
    expect(rows).toEqual(['web/src/components/actions/RowAsks.tsx', 'web/src/components/tasks/SearchAskLine.tsx'])
    const rail = text('web/src/components/org/OrgTaskRail.tsx')
    const row = rail.slice(rail.indexOf('function AskRow('))
    expect(row.indexOf('askThreadOf(task.user_status)')).toBeGreaterThan(0)
    expect(row.indexOf('askThreadOf(task.user_status)')).toBeLessThan(row.indexOf('<AskCardFrame'))
    expect(text('web/src/components/actions/RowAsks.tsx')).toMatch(/askThreadOf\(task\.user_status\)/)
  })
})

describe('no file builds the pointer line', () => {
  /** An owed item's text, matched against the records it was settled under: kept as written. */
  const KEPT: Record<string, string> = {
    'src/core/sessions/owed-waits.ts': 'threadItemText: the key settled owed items were stored under',
  }
  it('only the listed keys say "Answer the thread"', () => {
    const builders = [...web, ...server].filter((f) => /`Answer the thread|'Answer its thread/.test(f.text)).map((f) => f.file).sort()
    expect(builders).toEqual(Object.keys(KEPT).sort())
  })
})
