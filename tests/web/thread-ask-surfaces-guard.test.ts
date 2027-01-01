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
 *  3. A task row mounts its asks through RowAsks (TaskAsks) only, and the node's Needs you row turns to the
 *     thread card before it draws the plain ask card.
 *  4. Experiment ask_threads: a task's ask item a thread holds (user-status.ts heldAskThreadOf) is
 *     that thread's card on every surface that mounts the task's items, and that item is left out of
 *     its Action needed block there; each file that mounts the item cards (ActionNeeded, AskCard,
 *     ThreadAskCard) says how, so a new one fails until it does.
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

/**
 * A file that draws a task's Needs you: it handles a status or an alert of one (`user_status`,
 * UserStatus, the rail's OrgAlertView, its askSummary, the needs line) and reads its words, through
 * any alias (`s.ask` after `const s = task.user_status`, `{ ask } = ...`, `a.ask`, askSummary(a)),
 * or mounts the ask card or the Action needed block.
 */
const HANDLES_STATUS = /\buser_status\b|\bUserStatus\b|\bOrgAlertView\b|\baskSummary\b|\bneedsLineOf\b|\bneedsLineText\b/
const READS_WORDS = /\.ask\b|\baskSummary\(|\{[^}]*\bask\b[^}]*\}\s*=|\bneedsLineOf\(|\bneedsLineText\(|<ActionNeeded\b|<AskCardFrame\b/
const drawsNeeds = (t: string): boolean => HANDLES_STATUS.test(t) && READS_WORDS.test(t)

type Kind = 'card' | 'top' | 'line' | 'none'
const SURFACES: Record<string, { kind: Kind; why: string }> = {
  'web/src/components/org/OrgTaskRail.tsx': { kind: 'card', why: 'a node\'s Needs you list: AskRow draws ThreadAskCard' },
  'web/src/components/actions/TaskAsks.tsx': { kind: 'card', why: 'under every task row (RowAsks: Home\'s sections, the other tabs) and in a plugin\'s page: ThreadAskCard' },
  'web/src/components/org/ThreadAskCard.tsx': { kind: 'card', why: 'the thread card for a task\'s Needs you: ThreadItem' },
  'web/src/components/actions/SessionActionStrip.tsx': { kind: 'top', why: 'the chat\'s top: a task that keeps threads draws them through TopThread (experiment top_thread); the strip lists only items' },
  'web/src/components/tasks/status-sections.ts': { kind: 'line', why: 'a row\'s own line' },
  'web/src/components/tasks/WaitingChip.tsx': { kind: 'line', why: 'a chip and its tooltip' },
  'web/src/components/tasks/limit-row.tsx': { kind: 'line', why: 'a usage-limit row line' },
  'web/src/components/tasks/quick-sort-model.ts': { kind: 'line', why: 'a quick-sort row\'s line' },
  'web/src/components/tasks/AnsweredForLine.tsx': { kind: 'line', why: 'the line of an answer given in his place' },
  'web/src/components/tasks/SearchAskLine.tsx': { kind: 'line', why: 'a search hit folds its items to one line; a thread\'s ask is the row\'s own line' },
  'web/src/components/board/board-overview-model.ts': { kind: 'line', why: 'a Board overview line' },
  'web/src/components/board/board-status-model.ts': { kind: 'line', why: 'a Board status line' },
  'web/src/components/board/kanban/kanban-card-model.ts': { kind: 'line', why: 'a kanban card\'s line' },
  'web/src/components/sessions/SessionTaskbar.tsx': { kind: 'line', why: 'the task bar\'s one line' },
  'web/src/components/sessions/TaskQuickActions.tsx': { kind: 'line', why: 'a menu label' },
  'web/src/popout/ext-tasks-model.ts': { kind: 'line', why: 'the pop-out list\'s row line' },
  'web/src/components/org/org-channels-model.ts': { kind: 'line', why: 'the Org list\'s team line and the Needs you rows\' model (drawn by OrgTaskRail)' },
  'web/src/components/org/org-ask-form.ts': { kind: 'line', why: 'askSummary: the words of a rail row, drawn by OrgTaskRail, which turns a thread\'s Needs you to its card first' },
  'web/src/components/actions/ActionNeeded.tsx': { kind: 'none', why: 'the Action needed items: a thread is no item (action-needed.ts ACTION_KIND_OF_SOURCE)' },
  'web/src/components/org/thread-card-decision.tsx': { kind: 'none', why: 'the thread card\'s own decision; the items it reads are what else a close left him, one line above the choices' },
  'web/src/components/org/OrgThreads.tsx': { kind: 'none', why: 'the thread card itself' },
  'web/src/components/org/ThreadChoiceAnswer.tsx': { kind: 'none', why: 'a thread\'s Board choice, answered on the thread card' },
  'web/src/components/org/ThreadDecisionOnly.tsx': { kind: 'none', why: 'a thread\'s own decision, drawn inside that thread\'s card in the chat; the status item it reads is the held ask of that thread' },
  'web/src/components/org/ThreadLetterAnswer.tsx': { kind: 'none', why: 'a thread\'s decision letter, answered on the thread card' },
  'web/src/components/org/org-answered.ts': { kind: 'none', why: 'tells an answered ask from a new one' },
  'web/src/components/org/OrgBrief.tsx': { kind: 'none', why: 'the Brief\'s freshness key' },
  'web/src/hooks/status-prediction.ts': { kind: 'none', why: 'the store\'s predicted status, drawn by the surfaces above' },
}

/** The mount of the thread's card in a card surface, guarded by askThreadOf (or the held thread, ask_threads) on the same statement. */
const GUARDED_MOUNT: Record<string, RegExp[]> = {
  'web/src/components/org/OrgTaskRail.tsx': [
    /if \(task && askThreadOf\(task\.user_status\)\) return <ThreadAskCard\b/,
    // The held ask's card keeps the list's Quote, left of its Snooze.
    /const heldThread = useHeldAskThread\(task\);[\s\S]*if \(task && held\) return <ThreadAskCard\b[^>]*tools=\{quote\}/,
  ],
  'web/src/components/actions/TaskAsks.tsx': [
    /const held = useHeldAskThread\(task\);/,
    /\{askThreadOf\(task\.user_status\) \|\| held \? <ThreadAskCard\b/,
    /<ActionNeeded task=\{task\} \{\.\.\.\(held \? \{ accepts: \(i: \{ id: string \}\) => i\.id !== held\.item \}/,
  ],
  'web/src/components/org/ThreadAskCard.tsx': [
    /const own = askThreadOf\(task\.user_status\);\s*const held = own \? null : heldAskThreadOf\(task\.user_status\);[\s\S]*if \(!ref \|\| \(held && !t\)\) return null;[\s\S]*<ThreadItem\b/,
  ],
}

/**
 * Every file that mounts a task's item cards, and how its ask a thread holds is drawn there
 * (ask_threads): the held thread's card with the item left out, or why it is not.
 */
const HELD_MOUNTS: Record<string, { why: string; re?: RegExp }> = {
  'web/src/components/actions/TaskAsks.tsx': { why: 'under every task row: the held thread\'s card, the item left out', re: /useHeldAskThread\(task\)/ },
  'web/src/components/org/OrgTaskRail.tsx': { why: 'a node\'s Needs you list: the held thread\'s card with Quote', re: /useHeldAskThread\(task\)/ },
  'web/src/components/actions/SessionActionStrip.tsx': { why: 'the strip above a holder only\'s chat: the held thread\'s card, the item left out (a keeper\'s top lists the thread itself: stripItems)', re: /const held = useHeldAskThread\(task\);[\s\S]*\{held && <ThreadAskCard\b[\s\S]*it\.id !== held\?\.item/ },
  'web/src/components/org/OrgThreads.tsx': { why: 'the thread card itself: its held AskCard is the item, under threads_one_card or ask_threads', re: /const held = holds && !closed && !asked \? t\.heldAsk : undefined;/ },
  'web/src/components/actions/ActionNeeded.tsx': { why: 'the item cards themselves, mounted by the files above' },
  'web/src/components/org/thread-card-decision.tsx': { why: 'the thread card drawn as boxes: its held ask card\'s parts (useAskCardParts) in its decision box, its tools in the card\'s foot (round 2, B1; one tree with the other kinds, 2026-12-17)', re: /const ask = useAskCardParts\(kind === 'held' && heldItem && owner && held \? \{\s*task: owner, item: heldItem,/ },
  'web/src/components/tasks/SearchAskLine.tsx': { why: 'a search hit folded to one line; opened, its items as a search result (the answer still files on the thread: thread-capture.ts)' },
}

describe('every surface that draws a task\'s Needs you draws its thread\'s as the thread', () => {
  const found = web.filter((f) => drawsNeeds(f.text)).map((f) => f.file).sort()

  it('the matcher sees an aliased read', () => {
    expect(drawsNeeds('const s = task.user_status; return s?.ask')).toBe(true)
    expect(drawsNeeds('const { ask } = task.user_status ?? {}')).toBe(true)
    expect(drawsNeeds('function Row({ a }: { a: OrgAlertView }) { return a.ask }')).toBe(true)
    expect(drawsNeeds('const { summary } = askSummary(a)')).toBe(true)
    expect(drawsNeeds('const t = thread.ask')).toBe(false)
  })

  it('every such surface is classified', () => {
    expect(found.length).toBeGreaterThan(10)
    expect(found.filter((f) => !SURFACES[f]), 'classify the new surface in SURFACES').toEqual([])
    // A listed file that no longer draws it leaves the list.
    expect(Object.keys(SURFACES).filter((f) => !found.includes(f)), 'drop the stale entry').toEqual([])
  })

  it.each(Object.entries(SURFACES).filter(([, s]) => s.kind === 'card').map(([f]) => f))('%s mounts the thread\'s card only behind askThreadOf', (file) => {
    expect(GUARDED_MOUNT[file], `${file}: name its guarded mount in GUARDED_MOUNT`).toBeDefined()
    for (const re of GUARDED_MOUNT[file]!) expect(text(file)).toMatch(re)
  })

  it('every file that mounts a task\'s item cards draws its held ask as the thread (ask_threads)', () => {
    // useAskCardParts: an ask card's own parts, drawn in the frame of the place that calls it.
    const mounts = web.filter((f) => /<ActionNeeded\b|<AskCard\b|<ThreadAskCard\b|\buseAskCardParts\(/.test(f.text)).map((f) => f.file).sort()
    expect(mounts, 'a new file mounting the item cards: say in HELD_MOUNTS how a held ask draws there').toEqual(Object.keys(HELD_MOUNTS).sort())
    for (const [f, m] of Object.entries(HELD_MOUNTS)) if (m.re) expect(text(f), `${f}: ${m.why}`).toMatch(m.re)
  })

  it('the chat\'s top draws a task\'s threads through TopThread', () => {
    const strip = text('web/src/components/actions/SessionActionStrip.tsx')
    // threads_modes: a leader turned off draws none (keepsThreads with the switch).
    expect(strip).toMatch(/keepsThreads\(task, everyTask, modes\)\) return <SessionTop\b/)
    expect(strip).toMatch(/<TopThread\b/)
  })

  it.each(Object.entries(SURFACES).filter(([, s]) => s.kind === 'line').map(([f]) => f))('%s says the status\'s own words', (file) => {
    // Its words come from the status (the thread's own for a thread's Needs you), never its own pointer.
    expect(text(file)).not.toMatch(/Answer the thread|Answer its thread/)
  })

  it('a task row mounts its asks through RowAsks (TaskAsks), and the node\'s Needs you row turns to the thread first', () => {
    const rows = web.filter((f) => /<ActionNeeded\b(?![^>]*variant="strip")/.test(f.text)).map((f) => f.file).sort()
    expect(rows).toEqual(['web/src/components/actions/TaskAsks.tsx', 'web/src/components/tasks/SearchAskLine.tsx'])
    const rail = text('web/src/components/org/OrgTaskRail.tsx')
    const row = rail.slice(rail.indexOf('function AskRow('))
    expect(row.indexOf('askThreadOf(task.user_status)')).toBeGreaterThan(0)
    expect(row.indexOf('askThreadOf(task.user_status)')).toBeLessThan(row.indexOf('<AskCardFrame'))
  })

  it('an answer on the card counts on the click: the rail passes its answers, the card predicts otherwise', () => {
    expect(text('web/src/components/org/OrgTaskRail.tsx')).toMatch(/<ThreadAskCard [^>]*onAnswer=\{answers\.start\}/)
    const card = text('web/src/components/org/ThreadAskCard.tsx')
    expect(card).toMatch(/predictAnswered\(/)
    expect(card).toMatch(/const settle = answered\(task\.id\);[\s\S]*await threadFollowUp\(send, sessionId\)\(/)
    // Its own x is the list's fold; the thread's x is off in this mount.
    expect(card).toMatch(/foldable=\{false\}/)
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
