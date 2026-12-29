/**
 * Every write a thread card sends says its refusal or a lost connection ON that card, in plain words
 * (web/src/components/org/thread-write-failure.tsx; 2026-12-07: three refused presses flashed the
 * button and put a raw server sentence at the top of the list). Read from the source, comments left
 * out (tests/helpers/source-literals.ts):
 *  - the write calls of the web's thread API (api/org-threads.ts) are made only by the node's thread
 *    store, which keeps one failure per thread, and by the files named in API_CALLERS with their own
 *    line (a new direct caller would fail with no card to say it);
 *  - every file whose code sends a card write through the store (`state.update(`, `state.takeBack(`,
 *    `leave.patch(`) is in WRITERS, naming the file whose line says its failure; each of those draws
 *    the line (CardWriteFailure, or the card's own failure line for a card of a task below);
 *  - the store never puts a server's sentence on screen: no list-wide "did not save" line.
 * And the words themselves: a refusal because the card changed says so; a server not reached says
 * that; nothing repeats the server's own sentence.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { blankComments } from '../helpers/source-literals'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { ApiError } from '../../web/src/api/api-error'
import { CHANGED_WORDS, CLOSED_WORDS, MERGED_WORDS, NOT_SAVED_WORDS, TOO_MANY_WORDS, UNDO_BUSY_WORDS, UNREACHED_WORDS, failureHere, failureOfPatch, failureWords } from '../../web/src/components/org/thread-write-failure'

const ORG = 'web/src/components/org'
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name).split(path.sep).join('/')
  return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []
})
const code = (f: string) => blankComments(fs.readFileSync(f, 'utf8'))

/**
 * The calls of the thread APIs that write, read from their source (an async function whose body posts,
 * patches or deletes): the thread API itself, the Compact calls on a node's threads
 * (threads_compact), which change what a card draws as any write does, and the Organize calls
 * (threads_organize): a run, a merge he undoes, and a prompt he saves.
 */
const APIS = ['web/src/api/org-threads.ts', 'web/src/api/org-threads-compact.ts', 'web/src/api/org-organize.ts']
function writeCalls(): string[] {
  const out: string[] = []
  for (const api of APIS) {
    const src = code(api)
    const re = /export async function (\w+)\(/g
    let m: RegExpExecArray | null
    while ((m = re.exec(src))) {
      const next = src.indexOf('export ', m.index + 1)
      const body = src.slice(m.index, next < 0 ? undefined : next)
      if (/\b(?:api(?:Patch|Post|Put|Delete)|keepWrite)\b/.test(body)) out.push(m[1]!)
    }
  }
  return out
}

/** Files that call a write of the thread API directly, and where its failure is said. */
const API_CALLERS: Record<string, string> = {
  'web/src/components/org/useOrgThreads.ts': 'the node\'s thread store: each failure kept per thread, said on its card',
  'web/src/components/org/thread-follow-up-send.ts': 'replyBelow, his reply on a card of a task below: it throws why, said in that card (org-thread-popped-failed) or, on a reference card, by the card\'s own leave.words (OrgThreads.tsx), his words kept in the box',
  'web/src/components/org/useThreadCompact.ts': 'the Compact rows of a card\'s menu (threads_compact): a call that did not go is kept per drawn card and said on that card\'s own line (OrgThreads.tsx and PoppedThreadCard.tsx read useCompactFailure into CardWriteFailure; thread-compact-menu-guard.test.ts)',
  'web/src/components/org/useThreadOrganize.ts': 'a press of Organize (threads_organize), which changes no card: a message that did not go is said in its panel with Retry (ThreadOrganizeRun.tsx)',
  'web/src/components/org/useThreadOrganizeMerges.ts': 'his Undo of a merge (threads_organize): a call that did not go is kept on that merge and said on its row, which stays (ThreadOrganizeMerges.tsx thread-organize-pair-refused)',
  'web/src/components/org/useWatchedThreads.ts': 'his watch marks on a thread of a task below that this list does not name (threads_watch_bar): no card of it is drawn here to say a failure on, so the bar is read again and its key goes back to where the server has it',
  'web/src/components/org/ThreadOrganizePrompt.tsx': 'his own version of an Organize prompt, saved or reset: a refusal is said under the field in the server\'s sentence (thread-organize-prompt-failed), his words kept in the field',
}

/** Every file that sends a card write through the store, and the file whose line says its failure. */
const WRITERS: Record<string, string> = {
  'web/src/components/org/useLeaveCard.ts': 'web/src/components/org/OrgThreads.tsx',
  'web/src/components/org/OrgThreads.tsx': 'web/src/components/org/OrgThreads.tsx',
  // His title or description, written in place: the field keeps his words and says it under them.
  'web/src/components/org/thread-words-edit.tsx': 'web/src/components/org/thread-words-edit.tsx',
  'web/src/components/org/PoppedThreadCard.tsx': 'web/src/components/org/PoppedThreadCard.tsx',
  'web/src/components/org/thread-card-answer.tsx': 'web/src/components/org/OrgThreads.tsx',
  'web/src/components/org/thread-card-boxes.tsx': 'web/src/components/org/thread-card-boxes.tsx',
  'web/src/components/org/RequestCard.tsx': 'web/src/components/org/RequestCard.tsx',
  'web/src/components/org/EachResponse.tsx': 'web/src/components/org/EachResponse.tsx',
  'web/src/components/org/thread-light-conversation.tsx': 'web/src/components/org/thread-light-conversation.tsx',
  'web/src/components/org/thread-light-answer.tsx': 'web/src/components/org/thread-light-answer.tsx',
  // One answer's Snooze (answerSnooze): on that answer's row; in the chat beside its menu (sessions/chat-card-lighter.tsx).
  'web/src/components/org/thread-light-snooze.tsx': 'web/src/components/org/thread-light-answer.tsx',
  // His Undo of what an agent did to the thread: on that Undo's own line.
  'web/src/components/org/ThreadUndoLine.tsx': 'web/src/components/org/ThreadUndoLine.tsx',
  // Holding words seen on his screen, written quietly (writeSeen): no press of his, so a refused one says nothing.
  'web/src/components/org/thread-box-seen.ts': 'web/src/components/org/thread-card-boxes.tsx',
  // The combined box's own "Acknowledge n replies" (threads_compact): the card's write of several replies, no one box's, so its failure is the card's line.
  'web/src/components/org/CardAckAll.tsx': 'web/src/components/org/OrgThreads.tsx',
  'web/src/components/org/ThreadCompactBox.tsx': 'web/src/components/org/OrgThreads.tsx',
  'web/src/components/org/thread-reply-entries.tsx': 'web/src/components/org/thread-reply-entries.tsx',
  // A task attached or dropped: a refused one is said in the open picker, over the rows he presses.
  'web/src/components/org/ThreadTaskChips.tsx': 'web/src/components/org/ThreadTaskChips.tsx',
  // The greyed list's own write (threads_ack_stays): passes his control on to the store unchanged.
  'web/src/components/org/useAckStay.tsx': 'web/src/components/org/OrgThreads.tsx',
  // The eye beside a card's name, and the bar's marks on a thread the list names (threads_watch_bar): the store's write, on that card's line.
  'web/src/components/org/ThreadWatchBar.tsx': 'web/src/components/org/OrgThreads.tsx',
  'web/src/components/org/useWatchedThreads.ts': 'web/src/components/org/OrgThreads.tsx',
  // A thread's card in a task's chat (threads_chat_cards): its Acknowledge and Undo; a refused or skipped one is said beside the key.
  'web/src/components/sessions/chat-thread-card.tsx': 'web/src/components/sessions/chat-thread-card.tsx',
}
/** Where card writes are sent from: the Org surfaces, and the chat's thread cards. */
const CARD_DIRS = [ORG, 'web/src/components/sessions']
const WRITE = /\b(?:state\.(?:update|takeBack)|leave\.patch|given\.update)\(/

/** The arguments of each `leave.patch(` call inside the elements carrying `testid` (balanced parentheses). */
function patchArgs(src: string, testid: string): string[][] {
  const out: string[][] = []
  for (const m of src.matchAll(new RegExp(`data-testid="${testid}"`, 'g'))) {
    const end = src.indexOf('</button>', m.index)
    const el = src.slice(m.index, end < 0 ? undefined : end)
    const at = el.indexOf('leave.patch(')
    if (at < 0) continue
    let depth = 0
    const args: string[] = []
    let cur = ''
    for (const ch of el.slice(at + 'leave.patch('.length)) {
      if (depth === 0 && ch === ')') { args.push(cur.trim()); break }
      if (depth === 0 && ch === ',') { args.push(cur.trim()); cur = ''; continue }
      if ('([{'.includes(ch)) depth++
      if (')]}'.includes(ch)) depth--
      cur += ch
    }
    out.push(args)
  }
  return out
}

describe('every thread card write says its failure on the card', () => {
  it('found the thread API\'s writes', () => {
    expect(writeCalls()).toEqual(expect.arrayContaining(['patchOrgThread', 'undoOrgThreadChange', 'replyOnOrgThread', 'runThreadsCompact', 'undoThreadsCompact']))
  })

  it('only the store (and the callers named) call a write of the thread API', () => {
    // One read and one test a file: a test per call read every file of web/src again for each of the calls (25 s of CPU).
    const anyCall = new RegExp(`\\b(?:${writeCalls().join('|')})\\(`)
    const callers = files('web/src').filter((f) => !APIS.includes(f) && anyCall.test(code(f)))
    expect(callers.sort()).toEqual(Object.keys(API_CALLERS).sort())
  })

  it('every file sending a card write is classed, and the file it names draws the line', () => {
    const writers = CARD_DIRS.flatMap(files).filter((f) => WRITE.test(code(f)))
    expect(writers.sort()).toEqual(Object.keys(WRITERS).sort())
    for (const home of new Set(Object.values(WRITERS))) {
      const src = code(home)
      expect(/<CardWriteFailure\b/.test(src) || /leave\.failure/.test(src), `${home} draws no failure line`).toBe(true)
    }
    // Every card that offers that Snooze draws its line.
    for (const f of CARD_DIRS.flatMap(files).filter((x) => /(?<!function )\banswerSnooze\(/.test(code(x)))) expect(/<CardWriteFailure\b[^>]*\bbox=/.test(code(f)), `${f}: a Snooze with no line of its own`).toBe(true)
    // A Compact call that did not go is said on the card's own line, beside the store's failure.
    expect(code('web/src/components/org/OrgThreads.tsx')).toMatch(/<CardWriteFailure failure=\{leave\.failure \?\? compactFailed\} \/>/)
    // A box's own Acknowledge is said in that box: every file with one draws the box's line.
    for (const f of files(ORG).filter((x) => /<button\b[^>]*data-testid="org-thread-entry-ack"/.test(fs.readFileSync(x, 'utf8')))) {
      expect(/<CardWriteFailure\b[^>]*\bbox=/.test(code(f)), `${f}: a box's Acknowledge with no line of its own`).toBe(true)
    }
  })

  it('the store keeps every refused write as its card\'s failure, in his words', () => {
    const src = code('web/src/components/org/useOrgThreads.ts')
    expect(src).toMatch(/node\.failures\.set\(threadId, failureOfPatch\(patch, failureWords\(err\), opts\?\.box\)\)/)
  })

  it('the store never puts a server sentence above the list', () => {
    const src = code('web/src/components/org/useOrgThreads.ts')
    expect(src).not.toMatch(/did not (?:save|split)/)
    expect(src).not.toMatch(/setWriteError/)
  })
})

describe('the words', () => {
  const body = (code: string) => ({ error: { code, message: 'The description in thread th-1 changed after he saw it (he saw the one of 2026-12-07T17:50:58.000Z)' } })
  it('a card that changed while he read it says so, never the server\'s sentence', () => {
    const w = failureWords(new ApiError(409, 'raw', body('thread_changed')))
    expect(w).toBe(CHANGED_WORDS)
    expect(w).not.toMatch(/th-|2026|he saw/)
  })
  it('a server not reached, a thread closed meanwhile, anything else', () => {
    expect(failureWords(new TypeError('Failed to fetch'))).toBe(UNREACHED_WORDS)
    expect(failureWords(new ApiError(504, 'Gateway Timeout'))).toBe(UNREACHED_WORDS)
    expect(failureWords(new ApiError(409, 'raw', body('thread_closed')))).toBe(CLOSED_WORDS)
    expect(failureWords(new ApiError(409, 'raw', body('thread_merged')))).toBe(MERGED_WORDS)
    expect(failureWords(new ApiError(500, 'boom'))).toBe(NOT_SAVED_WORDS)
  })
  // 2026-12-26: a press that named too many messages said "Try again", and could never work.
  it('a press that names more than one press may read never says to try it again', () => {
    expect(failureWords(new ApiError(400, 'raw', body('too_many')))).toBe(TOO_MANY_WORDS)
    expect(TOO_MANY_WORDS).not.toMatch(/again/i)
  })
  it('an Undo the server could not start just now says to press it again, not that the server was not reached', () => {
    expect(failureWords(new ApiError(503, 'raw', body('undo_busy')))).toBe(UNDO_BUSY_WORDS)
    expect(failureWords(new ApiError(503, 'Service Unavailable'))).toBe(UNREACHED_WORDS)
  })
  // 2026-12-08 review R3: a card's Acknowledge naming one entry (threads_card_boxes off) was filed on a
  // box no surface drew, so its failure showed nowhere. The control that sent the write says where.
  it('a failure is said where the control that sent the write is: a box\'s own Acknowledge in its box, anything else on the card', () => {
    const one = { ack_answers: [{ id: 'tm-0000be0011', at: 'x' }] }
    expect(failureHere(failureOfPatch(one, 'w')), 'the card\'s own Acknowledge naming one entry: the card\'s line').toEqual({ how: 'ack', why: 'w' })
    expect(failureHere(failureOfPatch(one, 'w', 'tm-0000be0011'), 'tm-0000be0011'), 'that box\'s own Acknowledge: its line').toEqual({ how: 'ack', why: 'w', box: 'tm-0000be0011' })
    expect(failureHere(failureOfPatch(one, 'w', 'tm-0000be0011')), 'never also the card\'s').toBeNull()
    // In the source: every box's own Acknowledge says it is the box, every card's own does not.
    for (const f of files(ORG)) {
      const src = code(f)
      for (const args of patchArgs(src, 'org-thread-entry-ack')) expect(args.length, `${f}: a box's Acknowledge that does not name its box (${args.join(', ')})`).toBe(2)
      for (const args of patchArgs(src, 'org-thread-ack')) expect(args.length, `${f}: the card's Acknowledge names a box`).toBe(1)
    }
    expect(code('web/src/components/org/useLeaveCard.ts')).toMatch(/state\.update\(threadId, patch, card, \{ \.\.\.\(box !== undefined \? \{ box \} : \{\}\)/)
  })

  it('a box\'s own Acknowledge is that box\'s; the card\'s Acknowledge, a snooze, a watch are the card\'s', () => {
    expect(failureOfPatch({ ack_answers: [{ id: 'description', at: 'x' }] }, 'w', 'description')).toEqual({ how: 'ack', why: 'w', box: 'description' })
    expect(failureOfPatch({ ack_answers: [{ id: 'description', at: 'x' }, { id: 'tm-1', at: 'y' }] }, 'w')).toEqual({ how: 'ack', why: 'w' })
    expect(failureOfPatch({ close: 'acked' }, 'w')).toEqual({ how: 'ack', why: 'w' })
    expect(failureOfPatch({ snooze: '2026-12-08T09:00:00.000Z' }, 'w').how).toBe('snooze')
    expect(failureOfPatch({ watch: true }, 'w').how).toBe('watch')
    expect(failureOfPatch({ reopen: true }, 'w').how).toBe('reopen')
  })
  it('each line says only its own: the card\'s, a box\'s, never his words\' (their box says those)', () => {
    const card = { how: 'ack' as const, why: 'w' }
    const box = { how: 'ack' as const, why: 'w', box: 'tm-1' }
    expect(failureHere(card)).toBe(card)
    expect(failureHere(card, 'tm-1')).toBeNull()
    expect(failureHere(box)).toBeNull()
    expect(failureHere(box, 'tm-1')).toBe(box)
    expect(failureHere({ how: 'follow-up', why: 'Not sent.' })).toBeNull()
  })
})
