/**
 * Guard (threads_reply_is_card, 2026-12-03: a reply with words for him under a working or waiting
 * line was holding words, so every reader kept its card out of his sight): "a reply for him he has
 * not read" is ONE predicate (thread-answer-facts.ts unreadReplyOf, answerForHim; thread-view.ts
 * hasUnreadReply, unreadReplyAbove), and every reader that decides whether a card is in his sight,
 * counted, or has an Acknowledge asks it.
 *
 * Read from the source, never from a list of today's callers alone:
 *  1. Every function in the thread code that reads the holding fact (isInterim, heldOpen) is found
 *     by the function it is in. Each either asks the predicate in that function, or is listed below
 *     with why its decision is not "is this in his sight" (the node still owes the answer, the
 *     writer, a snooze's end, the drawing of a held row whose key asks it). A new one fails here
 *     until it is one or the other.
 *  2. The readers that decide sight, the count, the group and the keys are named, and each asks it.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}
/** The code that keeps or draws threads and his messages. */
const THREAD_CODE = /^(src\/core\/org\/|src\/ops\/org-|src\/core\/sessions\/status-|web\/src\/components\/org\/)/
const FACTS = 'src/core/org/thread-answer-facts.ts'
const FILES = [...walk('src'), ...walk('web/src')].filter((f) => THREAD_CODE.test(f) && f !== FACTS)
/** Comments out, each column kept (a comment's end never pulls a brace to the line's start). */
const code = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
  .replace(/^\s*\/\/.*$/gm, '')

const HOLD = /\b(?:isInterim|heldOpen)\b/
const UNREAD = /\b(?:unreadReplyOf|answerForHim|hasUnreadReply|unreadReplyAbove)\b/
const DECL = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*=)/
const NEXT_DECL = /^(?:export )?(?:async )?(?:function\s+\w+|const\s+\w+\s*=|interface\b|type\b)/

/** `file > function` -> that function's code. */
function functions(f: string): Map<string, string> {
  const lines = code(f).split('\n')
  const out = new Map<string, string>()
  lines.forEach((line, i) => {
    const m = DECL.exec(line)
    if (!m) return
    let end = lines.length
    // It ends at a line that only closes it (a props type's `}) {` is no end), or where the next one starts.
    for (let k = i + 1; k < lines.length; k++) if (/^\}[;)]*\s*$/.test(lines[k]!)) { end = k + 1; break } else if (NEXT_DECL.test(lines[k]!)) { end = k; break }
    out.set(`${f} > ${m[1] ?? m[2]}`, lines.slice(i, end).join('\n'))
  })
  return out
}
const ALL = new Map(FILES.flatMap((f) => [...functions(f)]))

/** Readers of the holding fact whose decision is not his sight, each with why. */
const NOT_SIGHT: Record<string, string> = {
  'src/core/org/reply-part-answers.ts > partAnswers': 'the writer: which messages a turn\'s part is filed under',
  'src/core/org/reply-part.ts > turnMessages': 'the writer: the messages a turn answers',
  'src/core/org/thread-answer-write.ts > setAnswers': 'the writer: whether a result may fill a held answer',
  'src/core/org/thread-answered-check.ts > answerOne': 'the answered check: which messages a found answer goes under',
  'src/core/org/thread-answer-ack.ts > ackAnswersOn': 'whether the Acknowledge leaves his question owed (the card goes back to work): each answer it reads asks ackAnswerOn',
  'src/core/org/thread-card-entries.ts > cardEntriesOf': 'holding words are never an entry: the card draws them as the held row, whose key asks unreadReplyOf',
  'src/core/org/thread-done-kind.ts > doneKind': 'a card that owes an answer never reads finished',
  'src/core/org/thread-done-kind.ts > owesAnswer': 'the node still owes his question its answer',
  'src/core/org/thread-ended.ts > hisWordOpen': 'his question is still open: owed, so never closed by itself',
  'src/core/org/thread-one-reply.ts > saysReply': 'the one-reply fold: only when every question has its result',
  'src/core/org/thread-recheck.ts > threadRecheckBody': 'the reminder quotes the held words to the node: its clock runs as before',
  'src/core/org/thread-settle.ts > beforeHisOpenWord': 'a held question belongs to a turn still running: never settled',
  'src/core/org/thread-settle.ts > waitsOnHim': 'a held question is owed: the settle rule never closes the card, so its unread words stay',
  'src/core/org/thread-view.ts > cardView': 'the held rows (`waiting`): drawn with their own key, which asks unreadReplyOf',
  'src/core/org/thread-view.ts > hasThreadNews': 'a result after his reaction (reopens a card closed by reaction, places an acknowledged one): holding words are no result; his sight of them is shownToHim\'s hasUnreadReply',
  'src/core/org/thread-view.ts > newsSince': 'a snooze ends on news: holding words never end one (a card he snoozed stays snoozed)',
  'src/core/org/thread-view.ts > threadOverdue': 'the reply clock of a held question runs as before',
  'src/core/org/thread-view.ts > unreactedAnswers': 'the count of results waiting on his reaction, read by the prompt',
  'src/core/org/threads-model.ts > checkClose': 'a close may not take a held question with it',
  'src/core/org/threads-model.ts > updateThread': 'the writer: a summary fills a held answer',
  'src/ops/org-answer-shapes.ts > messageView': 'the op\'s shape marks holding words as such',
  'web/src/components/org/OrgThreads.tsx > Exchange': 'the conversation draws holding words as holding words',
  'web/src/components/org/OrgThreads.tsx > ThreadCard': 'hands the held rows to the entries, whose key asks unreadReplyOf',
}

/** The readers that decide his sight, the count, the group and the keys: each asks the predicate. */
const SIGHT = [
  'src/core/org/thread-view.ts > shownToHim',
  'src/core/org/thread-view.ts > listedAbove',
  'src/core/org/thread-view.ts > forHimInList',
  'src/core/org/thread-groups.ts > threadGroupWhy',
  'src/core/org/thread-answer-ack.ts > ackAnswerOn',
  'src/core/org/thread-answer-ack.ts > heldCardAck',
  'web/src/components/org/thread-reply-entries.tsx > ThreadReplyEntries',
  'web/src/components/org/PoppedThreadCard.tsx > PoppedThreadCard',
]

describe('a reply for him he has not read: one predicate, every reader', () => {
  it('every reader of the holding fact asks the predicate, or says why its decision is not his sight', () => {
    const loose: string[] = []
    for (const [key, body] of ALL) {
      if (!HOLD.test(body) || UNREAD.test(body) || NOT_SIGHT[key]) continue
      loose.push(key)
    }
    expect(loose, 'ask unreadReplyOf (thread-answer-facts.ts) or hasUnreadReply (thread-view.ts), or list it in NOT_SIGHT with why').toEqual([])
  })

  it('each reader listed as not deciding sight still reads the holding fact and still exists', () => {
    for (const key of Object.keys(NOT_SIGHT)) {
      expect(ALL.has(key), `${key} is gone: take it off the list`).toBe(true)
      expect(HOLD.test(ALL.get(key)!), `${key} no longer reads the holding fact: take it off the list`).toBe(true)
    }
  })

  it('every reader of his sight, the count, the group and the keys asks it', () => {
    for (const key of SIGHT) {
      expect(ALL.has(key), `${key} not found`).toBe(true)
      expect(UNREAD.test(ALL.get(key)!), `${key} decides his sight without the predicate`).toBe(true)
    }
  })

  it('the predicate is read in one place: no other file reads `part` with `interim` to decide it', () => {
    const own: string[] = []
    for (const f of FILES) if (/\.part\b[^\n]*\.interim\b|\.interim\b[^\n]*\.part\b/.test(code(f)) && /BARE_HOLD|\.length\s*[<>]=?\s*\d{2,}/.test(code(f))) own.push(f)
    expect(own).toEqual([])
  })
})
