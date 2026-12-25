/**
 * The id of a thread that was merged into another still names that thread, at every way in that
 * takes a thread id from a node or a person (src/core/org/threads-model.ts threadIdNow).
 *
 * 2026-11-27, real use: a thread handed to a task was merged into the task's own thread there. The
 * task kept the id it had been told, and five of its card lines in a day were refused as naming no
 * thread of its own, so the card stopped moving. One fix at one way in would leave the next one
 * open, so this guard lists the ways in from the source and fails when a new one appears unlisted.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')

function tsFiles(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...tsFiles(p))
    else if (e.name.endsWith('.ts')) out.push(p)
  }
  return out
}

/** The body of a function declared in a file: from its `function <name>(` to the next top-level declaration. */
function bodyOf(file: string, fn: string): string {
  const src = read(file)
  const at = src.indexOf(`function ${fn}(`)
  expect(at, `${fn} in ${file}`).toBeGreaterThan(-1)
  const next = src.slice(at + 1).search(/\n(?:export |async |function |const |\/\*\*)/)
  return next < 0 ? src.slice(at) : src.slice(at, at + 1 + next)
}

describe('a merged thread\'s id names the thread it is under, at every way in', () => {
  it('every thread route reads its :thread through threadNowOf, and merge_into through mergeIntoNow', () => {
    const src = read('src/web/routes/org-threads-v1.ts')
    const routes = src.split(/\norgThreadsV1Router\./).slice(1).filter((r) => /^\w+\('[^']*:thread/.test(r))
    expect(routes.length).toBeGreaterThanOrEqual(5)
    for (const r of routes) {
      const name = r.slice(0, r.indexOf('\n'))
      // The Undo of a merge is pressed on the merged thread's own row too: its id is that record's, never the thread it is under.
      if (name.includes("/threads/:thread/undo'")) { expect(r).toMatch(/const id = threadIdOf\(req\)/); continue }
      expect(r, name).toContain('threadNowOf(req, ')
      // The id as the URL wrote it is never the route's id.
      expect(r, name).not.toMatch(/const id = threadIdOf\(req\)/)
    }
    const merges = src.match(/const mergeInto = .*/g) ?? []
    expect(merges.length).toBeGreaterThanOrEqual(2)
    for (const m of merges) expect(m).toContain('await mergeIntoNow(')
  })

  // Each reader of a reply's card lines, and what it does with them.
  const CARD_READERS: Record<string, 'writes threads' | 'shows them' | 'asks only whether' | 'cuts them for the chat'> = {
    // A transcript row's hidden lines: does its turn hold an opening line? No id is read from them
    // (threads_card_stream: such a reply is never filed whole, whatever thread it names).
    'src/core/org/thread-answer-rows.ts': 'asks only whether',
    'src/core/org/reply-card.ts': 'writes threads',
    // The text outside every pair of a turn that opened threads (ReplyTurn.unpaired), moved out of reply-card.ts: no id is read from it.
    'src/core/org/turn-unpaired.ts': 'asks only whether',
    'src/core/org/reply-card-stop.ts': 'writes threads',
    // A held reply's decision, stored before the turn's end.
    'src/core/org/reply-held-decision.ts': 'writes threads',
    // The turn end's settling of a thread filed for now: the reason a line gives to keep it apart is
    // read from the thread the line names now.
    'src/core/org/thread-for-now.ts': 'writes threads',
    // threads_reply_is_card: a lines-only final reply takes its parts from the turn's earlier words,
    // whose lines are read as they name threads now, as the cards they speak for are.
    'src/core/org/reply-card-earlier.ts': 'writes threads',
    // The developer fold under a reply draws its card lines: it writes nothing, and finds the thread
    // a merged id is under now from the chat's own threads (threadNow, their `was`).
    'web/src/components/sessions/hidden-card-lines-model.ts': 'shows them',
    // Which replies of one turn hold its newest card of a thread, so the turn's fold leaves them out: ids of
    // the same turn are compared with each other, and no thread is looked up by one.
    'web/src/components/sessions/kept-cards.ts': 'asks only whether',
    // The chat's thread cards (threads_chat_cards): the reply cut into its threads' parts, by the id
    // each line wrote; the card that draws a part finds the thread that id is under now (threadNow).
    'src/lib/card-chat-pieces.ts': 'cuts them for the chat',
  }
  /** Where a reader that only cuts the lines finds a merged id's thread now. */
  const DRAWN_BY: Record<string, string> = { 'src/lib/card-chat-pieces.ts': 'web/src/components/sessions/chat-thread-card.tsx' }

  it('every reader of a reply\'s card lines is listed, and finds a merged id\'s thread (cardsNow where it writes, threadNow where it shows)', () => {
    const readers = [...tsFiles('src'), ...tsFiles('web/src')]
      // The reader's own modules (a turn read as one, the live card's words) are the reader itself.
      .filter((f) => !['src/lib/card-tag.ts', 'src/lib/card-turn.ts', 'src/lib/card-stream.ts'].includes(f) && /\breadCard(?:Tags|Turn)\(/.test(read(f)))
      .sort()
    expect(readers).toEqual(Object.keys(CARD_READERS).sort())
    // A writer names lines as threads are now with cardsNow, or per message of a turn with turnLinesNow (cardsNow on each).
    for (const f of readers) {
      const kind = CARD_READERS[f]
      if (kind === 'asks only whether') continue
      if (kind === 'cuts them for the chat') { expect(read(DRAWN_BY[f]!), f).toMatch(/\bthreadNow\(/); continue }
      expect(read(f), f).toMatch(kind === 'writes threads' ? /\b(?:cardsNow|turnLinesNow)\(/ : /\bthreadNow\(/)
    }
  })

  // The functions a thread id from outside reaches below the routes.
  const DOORS: Array<[file: string, fn: string]> = [
    ['src/core/org/threads-store.ts', 'fileThreadMessage'],
    ['src/core/org/thread-handoff-run.ts', 'handOffThread'],
    ['src/core/org/thread-tree-merge.ts', 'mergeAcrossNodes'],
    ['src/core/org/reply-card-decision.ts', 'cardsNowRead'],
    // The status question's lines and marks (its ids come from its own list, seconds old).
    ['src/core/sessions/status-threads.ts', 'applyThreadLines'],
  ]

  // holdersOf (thread-elsewhere.ts) finds the holder of an id on any node and reads it there through threadIdNow.
  it.each(DOORS)('%s %s reads the id through threadIdNow', (file, fn) => {
    expect(bodyOf(file, fn)).toMatch(/threadIdNow\(|linesNow\(|holdersOf\(/)
    expect(bodyOf('src/core/org/thread-elsewhere.ts', 'holdersOf')).toContain('threadIdNow(')
  })

  it('both kinds of line are made one per thread by the one resolver', () => {
    expect(bodyOf('src/core/org/reply-card-decision.ts', 'cardsNowRead')).toContain('linesNow(')
    expect(bodyOf('src/core/org/reply-card-decision.ts', 'cardsNow')).toContain('cardsNowRead(')
    expect(bodyOf('src/core/sessions/status-threads.ts', 'applyThreadLines')).toContain('linesNow(')
  })

  // A thread merged on another task: the merge there keeps its id (mergeThreads), then the pointer
  // it left says what it joined. 2026-11-29, real use: pointers from before the id was kept named
  // threads with no record of them, and a card line with such an id was refused.
  it('a pointer says its thread was merged elsewhere only after the merge that keeps its id, and older pointers are read at every start', () => {
    const writers = tsFiles('src').filter((f) => /movedTo: \{[^}]*\bmerged\b/.test(read(f)))
    // recordsOut: a merge record leaving with the thread it was merged into, which holds its id already.
    expect(writers.sort()).toEqual(['src/core/org/thread-merged-record.ts', 'src/core/org/threads-store.ts'])
    expect(bodyOf('src/core/org/threads-store.ts', 'markMergedThere')).toContain('merged: into.id')
    const callers = tsFiles('src').filter((f) => f !== 'src/core/org/threads-store.ts' && read(f).includes('markMergedThere(')).sort()
    expect(callers).toEqual(['src/core/org/thread-tree-merge.ts'])
    for (const f of callers) {
      const src = read(f)
      const merge = src.indexOf('store.mergeThread(')
      expect(merge, f).toBeGreaterThan(-1)
      expect(src.indexOf('markMergedThere('), f).toBeGreaterThan(merge)
    }
    const merge = bodyOf('src/core/org/threads-model.ts', 'mergeThreads')
    expect(merge).toMatch(/const wasIds = \[\.\.\.new Set\(\[fromId/)
    expect(merge).toMatch(/\bwas: wasIds,/)
    // The pointers an older build left: one pass after every start, through the store's own write.
    expect(read('src/web/server.ts')).toMatch(/const \{ startKeepMergedIds \} = await import\('\.\.\/core\/org\/thread-merged-ids\.js'\)[\s\S]{0,120}mergedIdsHandle = startKeepMergedIds\(\)/)
    const pass = bodyOf('src/core/org/thread-merged-ids.ts', 'keepOldMergedIds')
    expect(pass).toContain('movedTo')
    expect(pass).toContain('keepMergedIdsOn(')
    expect(bodyOf('src/core/org/threads-store.ts', 'keepMergedIdsOn')).toContain('mutateThreads(')
  })

  // Every file that reads a thread id from a request or an op's arguments, and the door it hands
  // it to (a string the file must hold). A new file that takes one is listed here with its door.
  const TAKES_AN_ID: Record<string, string> = {
    'src/web/routes/org-threads-v1.ts': 'threadNowOf(req, ',
    'src/web/routes/messages-v1.ts': 'handOffThread(',
    'src/web/routes/task-v1.ts': 'handOffThread(',
    'src/web/routes/api-v1.ts': 'handOffThread(',
    // His chat message that names a thread is filed through fileThreadMessage (session send path).
    'src/web/routes/session-chat.ts': 'threadId',
    'src/web/routes/session-send-v1.ts': 'threadId',
    // The ops call the thread routes above.
    'src/ops/org-threads.ts': '/threads/${encodeURIComponent(threadId)}',
    // A refusal's corrected call only writes the caller's own ids back in words, after the route above
    // refused the call: it reads no thread and hands no id on.
    'src/ops/thread-corrected-call.ts': "keep: ['id', 'merge_into']",
  }

  it('every route or op file that takes a thread id is listed with the door it goes through', () => {
    const takes = /str\(b, 'thread'\)|str\(b\.thread\)|str\('thread'\)|body\??\.threadId|data\.threadId|\bthreadArg\b|'merge_into'/
    const found = [...tsFiles('src/web'), ...tsFiles('src/ops')]
      // A Board's own threads are another object (board-v1.ts).
      .filter((f) => f !== 'src/web/routes/board-v1.ts' && takes.test(read(f)))
      .sort()
    expect(found).toEqual(Object.keys(TAKES_AN_ID).sort())
    for (const [f, door] of Object.entries(TAKES_AN_ID)) expect(read(f), f).toContain(door)
  })
})
