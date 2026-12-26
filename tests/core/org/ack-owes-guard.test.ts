/**
 * Guard, the class of 2026-12-06 (threads_reply_is_card, found by the phone port): his Acknowledge of
 * a card's last unread box closed it while a question of his there had no answer at all, because the
 * closing rule asked only about holding words. "The card still owes him an answer" is ONE rule
 * (thread-answer-ack.ts owesHim: a question of his on holding words, or with no answer yet that asks
 * one, by his messages' own times: thread-answer-facts.ts answeredUpTo), and every way a card closes as acknowledged asks it.
 *
 * Read from the source, never from a list of today's callers: every function in the thread code that
 * closes a card as acknowledged (`close = 'acked'`, `close: 'acked'`, `closed: { how: 'acked' ... }`,
 * `how: patch.close`, in any quotes) or says an Acknowledge read the card's last entry (an ack
 * result's `last:`) is found by the function it is in. Each asks the rule ITSELF: the rule's own
 * functions call owesHim; any other calls one of the functions that decide the close from it
 * (DECIDERS), on the card it closes. A path that only reaches the rule through some other call (one
 * that marks answers read, say) is not asking it, so it is listed below with why it is not his press
 * or is held by another rule, or it fails. The condition itself is written once: no other function of
 * the ack rule reads the card's `waiting`.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../../helpers/source-literals.js'

const ROOT = path.resolve(__dirname, '../../..')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}
/** The code that keeps, closes or draws threads: the store and model, the node's lines, the routes and ops, the web's cards. */
const THREAD_CODE = /^(src\/core\/org\/|src\/ops\/org-|src\/core\/sessions\/status-|src\/web\/routes\/org-threads|web\/src\/components\/org\/)/
const FILES = [...walk('src'), ...walk('web/src')].filter((f) => THREAD_CODE.test(f))
const RULE_FILE = 'src/core/org/thread-answer-ack.ts'
/** Comments blanked (tests/helpers/source-literals.ts), every line and column kept. */
const code = (f: string) => blankComments(fs.readFileSync(path.join(ROOT, f), 'utf8'))

/** A close as acknowledged, however it is written. */
const CLOSES = /\bclose\s*=\s*(['"`])acked\1|\bclose:\s*(['"`])acked\2|\bhow:\s*(['"`])acked\3|\bhow:\s*patch\.close\b/
/** An ack result that says it read the card's last entry (the rule's own file only; a type's `last: boolean` is no decision). */
const LAST = /\blast:\s*(?!boolean\b)/
const RULE = /\bowesHim\s*\(/
/** The functions that decide a close from the rule: each reads owesHim, or an ack result whose `last` and `owed` did. */
const DECIDERS = /\b(?:owesHim|ackClosesCard|ackLeavesOwed|ackPatchNow|cardCloseNow|owedCardAck|owedAckKeepsCard)\s*\(/
const DECL = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*(?::[^=]+)?=)/
const NEXT_DECL = /^(?:export )?(?:async )?(?:function\s+\w+|const\s+\w+\s*(?::[^=]+)?=|interface\b|type\b)/

/** Every top-level function of the thread code, by `file > name`, with its body. */
function functions(): Map<string, string> {
  const out = new Map<string, string>()
  for (const f of FILES) {
    const lines = code(f).split('\n')
    lines.forEach((line, i) => {
      const m = DECL.exec(line)
      if (!m) return
      let end = lines.length
      for (let k = i + 1; k < lines.length; k++) if (/^\}[;)]*\s*$/.test(lines[k]!)) { end = k + 1; break } else if (NEXT_DECL.test(lines[k]!)) { end = k; break }
      out.set(`${f} > ${m[1] ?? m[2]}`, lines.slice(i, end).join('\n'))
    })
  }
  return out
}
const ALL = functions()
/** The function asks the rule itself (see the head of this file). */
const asks = (k: string): boolean => (k.startsWith(`${RULE_FILE} > `) ? RULE : DECIDERS).test(ALL.get(k)!)

/** Every function that closes a card as acknowledged, or says an Acknowledge read its last entry. */
const CLOSERS = [...ALL].filter(([k, body]) => CLOSES.test(body) || (k.startsWith(`${RULE_FILE} > `) && LAST.test(body))).map(([k]) => k)

/** Closes that are not his press on a card, or are held by another rule, each with why. */
const NOT_HIS_PRESS: Record<string, string> = {
  'src/core/org/threads-model.ts > updateThread': "applies the close the store decided before it (threads-store.ts patchThread): his card-wide close went through owedAckKeepsCard and cardCloseNow and his answers read through ackPatchNow, a node's close through checkClose and, on a card he acknowledged, refuseOwedKnownClose (owesHim); it reads ackAnswersOn only to mark the answers read",
  'src/core/org/thread-complete-close.ts > completeClosedThread': "Walnut's close of a completed task's answered thread: its one caller, completeCloseFile, closes only what completeCloseVerdict lets through, which asks finishedCloseRefusal (owesHim on the card as he sees it, and a question on holding words) and waitsOnHim first",
  'src/core/org/organize/close.action.ts > organizeClosed': "the Organize key's close of threads he has seen (threads_organize): its one caller, closeFile, closes only what closeStay lets through, which asks unseenOn (no reply he has not seen), waitsOnHim, and owesHim on the card as he sees it",
  'src/core/org/thread-settle.ts > settledThread': "Walnut's own sweep: every close it makes asks waitsOnHim first, which holds a word of his still open (thread-ended.ts hisWordOpen, by his messages' own times, answeredUpTo) and a held question",
  'src/core/org/thread-ack.ts > ackPlace': "places an acknowledged card for the node (nodePlaced) or for Walnut (settleKnown). Walnut's settle asks owesHim before it places, tells the node or closes, and places an owed card at work with state working, out of Acknowledged, on the reply clock (settleOf, settled, dueAt: owedNow). With threads_reply_is_card in force no card that owes him is in Acknowledged: his press on such a card never takes it there (owedAckKeepsCard, ackPatchNow), and a word of his after the press takes it out (thread-known.ts isKnown). Off, the experiment keeps today's close",
  'src/core/org/thread-layers.ts > groupThread': 'a new thread that only groups others, made closed: it holds no message of his, so nothing is owed on it',
  'src/core/org/threads-model.ts > ackReaction': 'a split source closed on his reaction: never while a message of his waits for its answer (waitsForAnswer)',
  'src/core/org/held-thread-model.ts > settleHeldThread': 'an item he answered himself (a letter, an ask, a choice) closes with his own answer: no question of his is left on it',
  'src/core/org/reply-card-decision.ts > applyCloseCard': 'a close he asked for in words (user_words): his words close it, as the rule allows',
  'src/core/org/card-line-below.ts > linesForBelow': 'a card line closing a thread another node holds on his words (user_words): his words close it, as the rule allows',
  'src/core/sessions/status-thread-line.ts > linePatch': "the node's done line on a card he acknowledged with its result: a node's close, through the store's close checks (checkClose)",
  'src/core/sessions/status-thread-line.ts > planThreadWrites': "the node's own done line: a node's close, through the store's close checks (checkClose)",
  'src/core/org/thread-answer-ack.ts > ackAnswersOn': "a box's own press on words filed anew since it was drawn: taken, reading nothing and closing nothing (last false); every read goes through answersRead, which asks owesHim",
  'web/src/components/org/thread-drawn-now.ts > optimistic': 'draws the close the client sent; the card that sends it asks the rule (thread-card-ack.ts cardAckPatch, drawn by OrgThreads.tsx ThreadCard), and the server keeps an owed card open (threads-store.ts owedAckKeepsCard), whose row is then drawn (keptOpen)',
  'web/src/components/org/PoppedThreadCard.tsx > PoppedThreadCard': 'a result a task below carries for his thread: its Acknowledge sends the close, and the server keeps an owed card open (threads-store.ts owedAckKeepsCard), whose row is then drawn',
}

describe('his press never closes a card that still owes him an answer: one rule, every closing path', () => {
  it('finds the closing paths (so the check is not empty)', () => {
    for (const k of [`${RULE_FILE} > ackAnswerOn`, `${RULE_FILE} > ackAnswersOn`, 'src/core/org/threads-store.ts > ackLastIsClose', 'src/core/org/threads-store.ts > patchThread', 'web/src/components/org/thread-left.ts > answersReadOn']) {
      expect(CLOSERS, k).toContain(k)
    }
  })

  it('every closing path asks owesHim itself, or says why not', () => {
    const loose = CLOSERS.filter((k) => !asks(k) && !(k in NOT_HIS_PRESS))
    expect(loose, `these close a card as acknowledged without asking owesHim (thread-answer-ack.ts): ask it, or list them in ${path.basename(__filename)} with why`).toEqual([])
  })

  it('the card-wide Acknowledge, "Acknowledge all", a box\'s own and the web\'s prediction each ask it', () => {
    for (const k of ['src/core/org/threads-store.ts > owedAckKeepsCard', `${RULE_FILE} > owedCardAck`, `${RULE_FILE} > nodeEntriesAck`, 'web/src/components/org/thread-left.ts > answersReadOn', 'web/src/components/org/thread-card-ack.ts > cardAckPatch']) {
      expect(ALL.has(k), `${k} is gone: update this guard`).toBe(true)
      expect(asks(k), `${k} no longer asks owesHim`).toBe(true)
    }
  })

  it('each listed path still exists, still closes, and does not ask the rule itself (else it needs no listing)', () => {
    for (const k of Object.keys(NOT_HIS_PRESS)) {
      expect(ALL.has(k), `${k} is gone: take it off the list`).toBe(true)
      expect(CLOSERS, `${k} no longer closes a card: take it off the list`).toContain(k)
      expect(asks(k), `${k} asks the rule itself now: take it off the list`).toBe(false)
    }
  })

  it('the store decides his press before it writes: both rules come before updateThread in patchThread', () => {
    const body = ALL.get('src/core/org/threads-store.ts > patchThread')!
    const write = body.search(/\bupdateThread\(cur, id, acking\.patch\b/)
    expect(write, 'patchThread writes the patch ackPatchNow decided under the lock').toBeGreaterThan(0)
    expect(body.search(/\bowedAckKeepsCard\(/)).toBeGreaterThan(0)
    expect(body.search(/\bowedAckKeepsCard\(/)).toBeLessThan(write)
    expect(body.search(/\backPatchNow\(/)).toBeLessThan(write)
    // His card-wide close, decided again under the lock: a question of his filed since keeps it open.
    expect(body.search(/\bcardCloseNow\(/)).toBeGreaterThan(0)
    expect(body.search(/\bcardCloseNow\(/)).toBeLessThan(write)
  })

  it('the server reads the switch one way for the rule: replyIsCardNow, never replyCardRead (review of 2026-12-06)', () => {
    // Two reads that can differ let Walnut place a card the node may still close, or the other way round.
    const SWITCH = /\b(?:replyIsCardNow|replyCardRead)\(/
    const readers = [...ALL].filter(([k, body]) => k.startsWith('src/') && (RULE.test(body) || DECIDERS.test(body)) && SWITCH.test(body))
    expect(readers.map(([k]) => k)).toEqual(expect.arrayContaining(['src/core/org/thread-ack.ts > owedNow', 'src/core/org/threads-store.ts > patchThread']))
    for (const [k, body] of readers) {
      expect(body, `${k} reads replyCardRead beside the owes rule: read replyIsCardNow, as the rest of the rule does`).not.toMatch(/\breplyCardRead\(/)
      expect(body, k).toMatch(/\breplyIsCardNow\(/)
    }
  })

  it('the condition is written once: owesHim asks the status rule, and nothing else in the ack rule reads the card\'s waiting for it', () => {
    const readers = [...ALL].filter(([k, body]) => (k.startsWith(`${RULE_FILE} > `) || k.startsWith('web/src/components/org/thread-left.ts > ')) && /\.waiting\.(?:some|every|filter|length)\b|\.asks\b/.test(body)).map(([k]) => k)
    expect(readers).toEqual([`${RULE_FILE} > cardSeenOf`])
    expect(ALL.get(`${RULE_FILE} > owesHim`)).toMatch(/\bunansweredOf\(/)
  })
})
