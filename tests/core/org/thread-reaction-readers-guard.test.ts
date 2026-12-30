/**
 * Guard, the class (threads_reply_is_card, phase 2b): "he reacted" means two things on one thread,
 * and each reader of his messages there picks one on purpose (2026-12-03: with several follow-ups,
 * the answer to each one has to be read, and reading the latest does not cover the others):
 *
 *   - he read what came before it (thread-view.ts readsWhatCameBefore): a receipt for the answers,
 *     the first post and the summary before his message. A follow-up filed as reading nothing
 *     (`readsNothing`, threads-model.ts readsNothingNow) is none.
 *   - he wrote again on it (thread-view.ts readsAsReaction): his word there, a follow-up too, as
 *     after his Acknowledge (a line's words since it are news again, it is no longer quiet).
 *
 * Read from the source: every use of either predicate under src/ and web/src/ (a call, or the
 * predicate passed by name: `.some(readsAsReaction)`), and of threadReactionAt (the newest receipt,
 * built on readsWhatCameBefore), is listed here by file and the function it is in, with its meaning;
 * a new use fails until it is placed on one side, and a use listed here that is gone fails too. The
 * node-wide readers (any thread of the node: lastUserAt, reactedSince) are listed the same way
 * (review round 2, S3): a receipt reader skips a message filed as reading nothing.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')

function walkTree(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walkTree(rel, out) } else if (/\.tsx?$/.test(e.name)) out.push(rel)
  }
  return out
}

// The tree and each file's code are read once for this file's tests (2026-12-11: every caller list
// walked and re-read all of src/ and web/src/, about 2,000 files, 30 to 47 s in one synchronous stretch).
const walked = new Map<string, string[]>()
const walk = (dir: string): string[] => {
  if (!walked.has(dir)) walked.set(dir, walkTree(dir))
  return [...walked.get(dir)!]
}

/** Comments, imports and re-exports out, line breaks kept, so a line number still names its function. */
const codeOf = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ''))
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/^(?:import|export)\b[^;]*?\bfrom\s*'[^']*';?/gms, (c) => c.replace(/[^\n]/g, ''))
const codes = new Map<string, string>()
const code = (f: string): string => {
  let c = codes.get(f)
  if (c === undefined) codes.set(f, (c = codeOf(f)))
  return c
}

/** `file > function` of every use of `name` (a call, or passed by name) outside its own definition. */
function callers(name: string): string[] {
  const out: string[] = []
  const use = new RegExp(String.raw`\b${name}\b`)
  for (const f of [...walk('src'), ...walk('web/src')]) {
    const lines = code(f).split('\n')
    lines.forEach((line, i) => {
      if (!use.test(line) || new RegExp(String.raw`function ${name}\b`).test(line)) return
      let fn = '(top level)'
      for (let j = i; j >= 0; j--) {
        const m = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*=)/.exec(lines[j]!)
        if (m) { fn = m[1] ?? m[2]!; break }
      }
      out.push(`${f} > ${fn}`)
    })
  }
  return [...new Set(out)].sort()
}

/** He read what came before his message: a receipt. */
const READ_BEFORE: Record<string, string> = {
    'src/core/org/thread-read-by-time.ts > readerOf': 'which of his messages after an answer may be the one that read it, for the time of its mark (a step run by hand); exchangesOf says which did',
  'src/core/org/thread-view.ts > exchangesOfNow': 'the first post is known once he wrote after he could read it (opener), and an answer once a later message of his came after he could read it (later)',
  'src/core/org/thread-view.ts > threadReactionAt': 'the newest receipt on the thread: what summaryUnread, the settled rule and the related pairs read as his reading',
  'src/core/org/threads-model.ts > preserveReaction': 'the receipt written down before a merge, split or move takes his messages elsewhere',
}

/** He wrote again on the thread: his word, a receipt or not. */
const WROTE_AGAIN: Record<string, string> = {
  'src/core/org/thread-view.ts > readsWhatCameBefore': 'the receipt is his word first, and not a message that reads nothing on its thread',
  'src/core/org/thread-view.ts > lineWordsSinceAck': 'a line\'s words since his Acknowledge are no news only while he wrote nothing on it since',
  'src/core/org/thread-known.ts > quietSinceAck': 'his Acknowledge holds the card in Acknowledged only while he wrote nothing on it since',
}

/** Readers of the newest receipt (threadReactionAt), each a "he read it" by construction. */
const RECEIPT_READERS: Record<string, string> = {
  'src/core/org/thread-view.ts > joinedNoteUnread': 'a result a merge put under the summary is read when his receipt came after the merge and he could read it',
  'src/core/org/thread-view.ts > summaryUnreadNow': 'the summary is read when his receipt came after he could read it',
  'src/core/org/threads-model.ts > recordReaction': 'a new receipt never moves the stored one back',
  'src/core/org/thread-view.ts > supersededBySummary': 'a summary older than his receipt never covers an answer that came after it',
  'src/core/org/thread-settle.ts > settleVerdict': 'the settled rule: a summary he has not read is seen only in a turn he saw and wrote after',
  'src/core/org/thread-subject-pairs.ts > seenThereAt': 'the related pairs: when he last showed he read the thread',
  'src/core/org/thread-agent-files.ts > reactionHomeClear': 'an answer he has not reacted to on its card since (nor node-wide, reactedSince), so his bare "ok" may be about it',
}

/** Node-wide: his newest message to the node, any thread. A receipt reader goes through reactedSince or lastReactionAt. */
const NODE_WIDE: Record<string, Record<string, string>> = {
  lastUserAt: {
    'src/core/org/thread-capture.ts > threadsTidyOf': 'whether the node looked at a thread since his last message: any message, a follow-up too',
    'src/core/sessions/status-thread-line.ts > wroteSinceQuestion': 'he wrote anything since the question the line answers: its known mark waits',
    'src/core/sessions/status-thread-question.ts > listForQuestion': 'the time of his newest message, the fence of the question the status line answers',
  },
  reactedSince: {
    'src/core/sessions/status-threads.ts > answersHeWroteAfter': 'answers he could have read: a receipt',
    'src/core/org/threads-model.ts > knownThrough': 'a node marks known what he reacted to since: a receipt',
    'src/core/org/threads-model.ts > updateThread': 'a node acknowledges an answer he reacted to since: a receipt',
    'src/core/org/threads-store.ts > barredFor': 'a session acknowledges a reply to him he reacted to since it stood on his card: a receipt',
    'src/core/org/thread-capture.ts > threadsTidyOf': 'a thread to tidy because he reacted to its answer: a receipt',
    'src/core/org/thread-agent-files.ts > reactionHomeClear': 'an answer he read by a later message anywhere on the node is no unreacted answer: a receipt',
  },
  lastReactionAt: {
    'src/core/org/thread-reacted.ts > reactedSince': 'the receipt time reactedSince reads',
    'src/core/org/threads-model.ts > knownThrough': 'an answer said just before his last word is no receipt, and no earlier one is marked for it',
    'src/core/org/threads-model.ts > updateThread': 'the read time a node\'s known mark writes: a receipt',
  },
}

describe('each reader of his messages on a thread says which "he reacted" it means', () => {
  for (const [name, list] of Object.entries(NODE_WIDE)) {
    it(`every node-wide reader ${name} is listed, with why`, () => {
      expect(callers(name)).toEqual(Object.keys(list).sort())
      for (const why of Object.values(list)) expect(why.length).toBeGreaterThan(20)
    })
  }

  it('the node-wide receipt skips a message filed as reading nothing', () => {
    const model = code('src/core/org/thread-reacted.ts')
    expect(/export function reactedSince\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(model)![1]).toMatch(/lastReactionAt\(file\)/)
    expect(/export function lastReactionAt\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(model)![1]).toMatch(/!readsNothing\(m\)/)
  })

  /**
   * The mark is read only while threads_reply_is_card is in force (review round 3, S3): every read of
   * it goes through reads-nothing.ts readsNothing, found from the source (a property read of
   * `.readsNothing` that is not its write), so data written with the switch on reads as today once
   * it is off. Only the helper itself and the store's shape check read the field raw.
   */
  const RAW_MARK: Record<string, string> = {
    'src/core/org/reads-nothing.ts > readsNothing': 'the helper: the mark, and the switch in force',
    'src/core/org/threads-model.ts > normalizeMessage': 'the stored shape: anything but `true` is dropped, whatever the switch (the mark is kept for when it is on again)',
  }
  it('every read of the reading-nothing mark asks the switch-gated helper', () => {
    const raw: string[] = []
    for (const f of [...walk('src'), ...walk('web/src')]) {
      const lines = code(f).split('\n')
      lines.forEach((line, i) => {
        for (const m of line.matchAll(/\.readsNothing\b(?!\s*=(?!=))/g)) {
          if (m.index === undefined) continue
          let fn = '(top level)'
          for (let j = i; j >= 0; j--) {
            const d = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*=)/.exec(lines[j]!)
            if (d) { fn = d[1] ?? d[2]!; break }
          }
          raw.push(`${f} > ${fn}`)
        }
      })
    }
    expect([...new Set(raw)].sort()).toEqual(Object.keys(RAW_MARK).sort())
    // An act on one box (readsOneBox: typed in one, or his choice on the decision): no receipt whatever the switch (thread-box-lost-guard.test.ts, one-box-acts-guard.test.ts).
    expect(code('src/core/org/reads-nothing.ts')).toMatch(/return readsOneBox\(m\) \|\| \(m\.readsNothing === true && inForce\(\)\);/)
    // The server asks whether Threads are on; the page hands in its own flags.
    expect(code('src/core/org/reads-nothing.ts')).toMatch(/let inForce: \(\) => boolean = threadsOnNow;/)
  })

  /**
   * Two questions, one place (reads-nothing.ts, 2026-12-04): on its own thread a Follow up he typed on
   * that thread's card is his receipt, its stored mark too (readsNothingOnItsThread); on the node's other
   * threads the mark holds (readsNothing). Every call of each, found from the source, is listed here
   * with its side, so a new reader that asks the raw switch-gated mark on one thread fails.
   */
  const calls = (name: string): string[] => {
    const out: string[] = []
    for (const f of [...walk('src'), ...walk('web/src')]) {
      const lines = code(f).split('\n')
      lines.forEach((line, i) => {
        if (!new RegExp(String.raw`(?<![.\w])${name}\(|\(${name}\)`).test(line) || new RegExp(String.raw`function ${name}\b`).test(line)) return
        let fn = '(top level)'
        for (let j = i; j >= 0; j--) {
          const m = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*=)/.exec(lines[j]!)
          if (m) { fn = m[1] ?? m[2]!; break }
        }
        out.push(`${f} > ${fn}`)
      })
    }
    return [...new Set(out)].sort()
  }
  const ON_ITS_THREAD: Record<string, string> = {
    'src/core/org/thread-view.ts > readsWhatCameBefore': 'the one per-thread receipt every view reader asks (exchangesOf, threadReactionAt, preserveReaction)',
    'src/core/org/threads-model.ts > fileMessage': 'the write: a message that reads nothing on its thread writes no receipt there; a Follow up on its card does',
  }
  const ELSEWHERE: Record<string, string> = {
    'src/core/org/reads-nothing.ts > readsNothingOnItsThread': 'the per-thread rule is the mark less a Follow up typed on its own card',
    'src/core/org/thread-reacted.ts > lastReactionAt': 'node-wide: a Follow up on one card is no receipt for another thread\'s words',
  }
  it('every call of the per-thread rule and of the node-wide mark is listed, with its side', () => {
    expect(calls('readsNothingOnItsThread')).toEqual(Object.keys(ON_ITS_THREAD).sort())
    expect(calls('readsNothing')).toEqual(Object.keys(ELSEWHERE).sort())
    expect(calls('typedOnItsCard')).toEqual(['src/core/org/reads-nothing.ts > readsNothingOnItsThread'])
    // A Follow up not sent live (ThreadMessage.notLive) is no receipt on its card either: one predicate beside typedOnItsCard.
    expect(calls('sentLive')).toEqual(['src/core/org/reads-nothing.ts > readsNothingOnItsThread'])
    for (const why of [...Object.values(ON_ITS_THREAD), ...Object.values(ELSEWHERE)]) expect(why.length).toBeGreaterThan(20)
    expect(code('src/core/org/reads-nothing.ts')).toMatch(/return readsOneBox\(m\) \|\| \(readsNothing\(m\) && !\(typedOnItsCard\(m\) && sentLive\(m\)\)\);/)
    expect(code('src/core/org/thread-view.ts')).toMatch(/return readsAsReaction\(m\) && !readsNothingOnItsThread\(m\);/)
  })

  /**
   * The Follow up's own mark (`via: 'follow-up'`) is the receipt, so only a send that names its thread
   * from a card may write it (2026-12-04): every place under src/ and web/src/ that writes it is listed
   * here with how it knows; a chat message Walnut files into a thread (its card answer, a letter's
   * thread, its join) keeps `via: 'chat'`, and a new writer fails until it is placed.
   */
  const FOLLOW_UP_WRITERS: Record<string, string> = {
    'src/core/org/follow-up-answer.ts > answersItsRequest': 'only asks which Request his words would reply to (repliedTo): the send named the thread and a box of it, and nothing is filed',
    'src/core/org/thread-capture.ts > askThreadCapture': 'an ask thread\'s reply: follow-up only when the send named the thread (input.threadId)',
    'src/core/org/thread-capture.ts > prepareThreadCapture': 'a node\'s send: follow-up only when the send named the thread (input.threadId); a card below it named the same way',
    'src/core/org/thread-follow.ts > deliverMovedFollowUp': 'his Follow up on a moved thread, filed where it lives now (reached only from a named send)',
    'src/core/org/thread-reply.ts > replyOnThread': 'his reply on a card of a task below (an agent sending in his place carries delivery.by)',
    'src/core/org/thread-status5.ts > letterWordsWait': 'only asks whether his typed answer to a letter waits for an answer in words, as a Follow up does: the copy is read there and dropped, and nothing is filed',
    'web/src/components/org/PoppedThreadCard.tsx > PoppedThreadCard': 'his words on their way from a card of a task below, drawn as sent until the server answers with the stored message: that send names the card\'s own thread (replyBelow threadId), and the copy is never put on the thread',
    'web/src/components/org/sent-in-place.ts > asSaid': 'the words he sent from a Request\'s Reply, drawn as a message of his in it from his press on: that send names the card\'s own thread (useBoxReply), and the copy is only drawn, never put in the thread',
    'web/src/components/org/thread-drawn-now.ts > repliedOn': 'only asks what the words he just sent from a Reply read, until the server holds them: that send names the card\'s own thread and a message of it, and no message is added',
    'web/src/components/org/thread-drawn-now.ts > heardOn': 'the web\'s own copy of the Follow up he just sent from a card, until the server answers',
    'web/src/components/sessions/chat-card-reply.tsx > useCardReply': 'the words of the Reply on its way from a chat card, handed to the key that goes to them in the chat (chat-card-to-said.tsx): only looked up there, never put on the thread',
    'web/src/components/sessions/chat-card-reply.tsx > SentReplies': 'the bubble of his Reply on its way from a chat card, drawn under that card until the stored thread holds it: the card\'s field sends it on the card\'s own thread, and the copy is never put on the thread',
  }
  it('every writer of the Follow up mark is listed, and each knows the send named its thread', () => {
    const out: string[] = []
    for (const f of [...walk('src'), ...walk('web/src')]) {
      const lines = code(f).split('\n')
      lines.forEach((line, i) => {
        if (!/via: (?:[^,]*\? )?'follow-up'/.test(line)) return
        let fn = '(top level)'
        for (let j = i; j >= 0; j--) {
          const m = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*=)/.exec(lines[j]!)
          if (m) { fn = m[1] ?? m[2]!; break }
        }
        out.push(`${f} > ${fn}`)
      })
    }
    expect([...new Set(out)].sort()).toEqual(Object.keys(FOLLOW_UP_WRITERS).sort())
    // The capture's choice keys on the send's own thread, never on the thread Walnut picked for a chat message.
    const capture = code('src/core/org/thread-capture.ts')
    for (const m of capture.matchAll(/via: ([^,]*)\? 'follow-up'/g)) expect(m[1]!.trim()).toBe('input.threadId')
    // The moved thread's filing runs only when the send was not filed already, which only a named send reaches.
    expect(code('src/core/org/thread-follow.ts')).toMatch(/if \(input\.filed\) return;[\s\S]*?via: 'follow-up'/)
  })

  /**
   * Which clock decides (2026-12-05 review, S1): every write of answers on the leader stamps its own
   * time (ThreadAnswer.filedAt), which the time rule reads (thread-view.ts readAfter). Every call of
   * setAnswers under src/ is listed here; each passes `filedAt`.
   */
  it('every writer of answers stamps the leader\'s time, and the time rule reads it', () => {
    const SET_ANSWERS = ['src/core/org/threads-store.ts > setThreadAnswers']
    expect(calls('setAnswers').filter((c) => c.startsWith('src/'))).toEqual(SET_ANSWERS)
    for (const f of ['src/core/org/threads-store.ts']) {
      for (const m of code(f).matchAll(/setAnswers\(([^\n]*)/g)) expect(m[1]).toMatch(/filedAt/)
    }
    // Each write stamps this leader's time; only the check's verdict on the same reply keeps its first stamp.
    expect(code('src/core/org/thread-answer-write.ts')).toMatch(/const filedAt = verdict \? was!\.filedAt : opts\.filedAt;\n\s*const put = filedAt \? \{ \.\.\.a, filedAt \} : a;/)
    expect(/export function readAfter\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(code('src/core/org/thread-view.ts'))![1]).toMatch(/word\.filedAt/)
  })

  it('every caller of readsWhatCameBefore is a receipt reader, listed with why', () => {
    expect(callers('readsWhatCameBefore')).toEqual(Object.keys(READ_BEFORE).sort())
  })

  it('every caller of readsAsReaction counts his word, listed with why', () => {
    expect(callers('readsAsReaction')).toEqual(Object.keys(WROTE_AGAIN).sort())
  })

  it('every reader of the newest receipt is listed, with why', () => {
    expect(callers('threadReactionAt')).toEqual(Object.keys(RECEIPT_READERS).sort())
  })

  it('the receipt is built on readsWhatCameBefore, never on readsAsReaction alone', () => {
    const view = code('src/core/org/thread-view.ts')
    const body = /export function threadReactionAt\([^)]*\)[^{]*\{([\s\S]*?)\n\}/.exec(view)![1]!
    expect(body).toMatch(/readsWhatCameBefore\(m\)/)
    expect(body).not.toMatch(/readsAsReaction\(/)
  })

  it('each meaning is written down', () => {
    for (const why of [...Object.values(READ_BEFORE), ...Object.values(WROTE_AGAIN), ...Object.values(RECEIPT_READERS)]) expect(why.length).toBeGreaterThan(20)
  })
})
