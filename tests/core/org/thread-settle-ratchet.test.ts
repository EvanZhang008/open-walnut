/**
 * Every path that closes a thread or marks its answers known is listed here with why it may (the
 * settled rule, src/core/org/thread-settle.ts; 2026-11-30: a thread closes without his reaction only
 * when nothing is left on it for him). The scan reads every source file that handles threads for a
 * close written as a value (`closed: { how ...`), a known mark (`known: { through ...`) or a read
 * receipt (`readAt: ...`), and counts them per file: a new one fails until it goes through the rule
 * or is listed with its reason. A node's own close goes through threads-model.ts updateThread, whose
 * one check is his reaction or the settled rule (closeSettles).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const WRITES = /closed: \{ (?:\.\.\.[A-Za-z.]+, )?how|known: \{ through|readAt: (?:seenAt|at|markAt|readAt|m\.readAt)\b/g

/** File -> [how many such writes, why each may stand without the settled rule]. */
const LISTED: Record<string, [number, string]> = {
  'src/core/org/thread-settle.ts': [1, 'the settled rule itself, and a done thread a day on: closed by Walnut with its reason'],
  'src/core/org/threads-model.ts': [7, 'his own reaction (recordReaction, preserveReaction, his known mark), a split-off source he reacted to (ackReaction), a node\'s close or known mark behind checkClose / knownThrough or the settled rule, and markSeen (the answers the settled rule found he read)'],
  'src/core/human-inbox/sign-in-card.ts': [2, 'the sign-in card: his own press on it, or its sign-in was done, with no message of his on it (isLive)'],
  'src/core/org/held-thread-model.ts': [3, 'a thread holding a letter or a Board choice: his own answer there, or the item it held is gone'],
  'src/core/org/thread-ended.ts': [1, 'pending threads only, out of his sight, whose work ended: no message on them still his (holdsForHim)'],
  'src/core/org/thread-layers.ts': [1, 'a parent that only groups, closed as it is made: no word of anyone is on it'],
  'src/core/org/thread-merged-record.ts': [2, 'a merge record: its messages and answers live on in the thread it went into'],
  'src/core/org/thread-ack-undo.ts': [2, 'an unread mark taken back: the read mark his message had before the mark, from the mark\'s own record, only while the words are the same; and, as a mark reopens a card he closed, a message whose reply he acted on keeps the time of that act'],
  'src/core/org/thread-acked-since.ts': [1, 'a thread an Undo brings back, all of it acknowledged by him while it was merged: his own act'],
  'src/core/org/thread-undoable.ts': [1, 'no thread: the mark on a split\'s record that the split closed the thread it left'],
  'src/core/org/thread-ack.ts': [1, 'his Acknowledge, placed in Closed'],
  'src/core/org/ask-threads.ts': [1, 'a thread Walnut opened for a task\'s question whose place came off, holding nothing of his unread (closeEndedAskThreads)'],
  'src/core/org/thread-supersede.ts': [1, 'an ask a newer ask replaced, nothing on its card still his (holdsForHim): the decision is asked there'],
  'web/src/components/org/thread-drawn-now.ts': [1, 'his own click, drawn before the server answers: an Acknowledge'],
  'web/src/components/org/thread-left.ts': [1, 'his own click, drawn before the server answers: "Acknowledge all" when it reads every entry left (answersReadOn, thread-answer-ack.ts ackClosesCard, the server\'s own rule)'],
  'src/core/org/thread-answer-ack.ts': [1, 'his own Acknowledge of one answer (ack_answer), holding words as of their own time; a node\'s only on his word, checked in updateThread as checkClose'],
  'src/core/org/organize/close.action.ts': [1, 'the Organize key, at his press: an answered thread whose every reply he has seen, with nothing waiting on him or owed to him (closeStay), closed with its reason, nothing marked read (threads_organize)'],
  'src/core/org/thread-complete-close.ts': [1, 'an answered thread of a task completed a day ago, quiet a day, nothing waiting on him: closed by Walnut into Done with its reason, nothing marked read (threads_complete_task_closes)'],
}

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...sources(rel)) } else if (/\.tsx?$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(rel)
  }
  return out
}

describe('every way a thread closes or reads as known without his reaction', () => {
  it('is the settled rule or listed with its reason', () => {
    const found: Record<string, number> = {}
    for (const rel of [...sources('src'), ...sources('web/src')]) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      // Only code that handles threads (their model or their web copy).
      if (!/OrgThread\b|threads-model/.test(text)) continue
      const n = text.match(WRITES)?.length ?? 0
      if (n) found[rel] = n
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(LISTED).map(([k, [n]]) => [k, n])))
  })

  it('a node\'s close is checked against his reaction or the settled rule, and only the rule writes its reason', () => {
    const model = fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf8')
    expect(model).toMatch(/!closeSettles\(file, cur, at\)\) checkClose\(/)
    for (const rel of [...sources('src'), ...sources('web/src')]) {
      if (rel === 'src/core/org/thread-settle.ts') continue
      expect(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel).not.toMatch(/settled: (?:why|'chat'|'day')\b/)
    }
  })

  // threads_reply_is_card (2026-12-03): a card's Follow up is no word in the chat, so the answers he
  // asked from cards wait for his Acknowledge (tests/core/org/thread-settle-composer.test.ts). Every
  // call of the rule hands the switch in, and the rule reads it for the question's row and his later words.
  it('every call of settleVerdict or settleFile outside the rule is the one settle pass', () => {
    const run = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-settle-run.ts'), 'utf8')
    // Its clock is the pass's own when the recheck pass hands one in (settleActsWaitedOut), else the time of the call.
    expect(run).toMatch(/const opts = \(\): SettleOpts & \{ except\?: ReadonlySet<string> \} => \(\{ now: (?:now \?\? )?Date\.now\(\), tasks: known\.byId, extras,/)
    for (const rel of sources('src')) {
      if (rel === 'src/core/org/thread-settle.ts' || rel === 'src/core/org/thread-settle-run.ts') continue
      expect(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel).not.toMatch(/\bsettle(?:Verdict|File)\(/)
    }
  })

  // A close Walnut makes by itself (the settled rule, a done thread's day, any new one) asks the one
  // check of what still waits on him (thread-settle.ts waitsOnHim): a decision asked in a task, a
  // linked task still running or asking him, a watch, a word of his. Every function that writes such
  // a close (settledThread) calls it, itself or through settleVerdict.
  it('every close Walnut makes by itself asks the one "nothing waits on him" check', () => {
    const skipped: string[] = []
    for (const rel of sources('src')) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      if (!text.includes('settledThread(')) continue
      // Top-level functions, each to the next.
      const chunks = text.split(/\n(?=(?:export )?(?:async )?function )/)
      for (const c of chunks) {
        const name = /function (\w+)/.exec(c)?.[1] ?? '?'
        if (name === 'settledThread' || !/\bsettledThread\(/.test(c)) continue
        if (!/\bwaitsOnHim\(|\bsettleVerdict\(/.test(c)) skipped.push(`${rel} ${name}`)
      }
    }
    expect(skipped).toEqual([])
    const rule = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-settle.ts'), 'utf8')
    expect(rule).toMatch(/export function settleVerdict[\s\S]*?const waits = waitsOnHim\(t, file, opts\)/)
    // A completed task's answered threads (thread-complete-close.ts): its one writer judges each by its verdict, which asks it.
    const done = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-complete-close.ts'), 'utf8')
    expect(done).toMatch(/export function completeCloseVerdict[\s\S]*?const waits = waitsOnHim\(t, file, opts\)/)
    expect(done).toMatch(/export function completeCloseFile[\s\S]*?completeCloseVerdict\(t, file, task, \w+\)\.closes[\s\S]*?completeClosedThread\(/)
    for (const rel of sources('src')) if (rel !== 'src/core/org/thread-complete-close.ts') expect(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel).not.toMatch(/\bcompleteClosedThread\(/)
    // The Organize key's close (organize/close.action.ts): its one writer closes only what closeStay lets through, which asks it.
    const organize = fs.readFileSync(path.join(ROOT, 'src/core/org/organize/close.action.ts'), 'utf8')
    expect(organize).toMatch(/export function closeStay[\s\S]*?const waits = waitsOnHim\(t, file[^\n]*\n\s*if \(waits\) return waits === 'unread' \? 'unseen' : 'waits';/)
    expect(organize).toMatch(/export function closeFile[\s\S]*?closeStay\(t, file, ctx, shared\) !== null\) return t;[\s\S]*?organizeClosed\(/)
    for (const rel of sources('src')) if (rel !== 'src/core/org/organize/close.action.ts') expect(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel).not.toMatch(/\borganizeClosed\(/)
  })
})
