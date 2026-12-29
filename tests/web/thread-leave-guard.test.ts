/**
 * Guard: every control on a thread card that takes the card out of his sight goes through the one
 * shared path, useLeaveCard (web/src/components/org/useLeaveCard.ts), so with
 * threads_leave_at_once on it leaves in the frame of his action and comes back when the write fails
 * (2026-12-01: a Follow up waited for the server, the event and a read before its card went).
 *
 * The class, read from the source of the web (comments left out):
 *  - a patch that closes or snoozes a thread (`.update(id, { close | snooze })`): only the store
 *    itself writes one; a card writes `leave.patch(...)`;
 *  - a patch passed as a variable (`.update(id, patch)`) in a file that holds a node's thread state
 *    (OrgThreadsState, useOrgThreads): what it writes cannot be read here, so it goes through
 *    `leave.patch` too; and a direct `patchOrgThread(...)` outside the API module and the store;
 *  - his words sent on a card (`onFollowUp(t.id, ...)`, `replyBelow(...)`): each inside the
 *    `send` of a `leave.words(...)`, or of a `leave.boxWords(...)` from one box's own field;
 *  - an answer a card holds (a letter's, a Board choice's, the task's held ask): the letter and choice
 *    answers get the card's `leave`, and a held ask's AskCard settles through `leave.answer(...)`.
 * A new site outside the path fails with its file and line; LEAVE_SITES lists where the path is used,
 * so a control added or removed asks for the list to be read again.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** Where a card's controls use the shared path: how many `leave.<kind>(` calls, and which controls. */
const LEAVE_SITES: Record<string, { n: number; why: string }> = {
  'web/src/components/org/OrgThreads.tsx': { n: 8, why: 'the lighter card\'s "Acknowledge all n" (LightAckAll) and Snooze in its head\'s menu (threads_light_card), the card\'s Acknowledge (today\'s, or a boxed card\'s CardBoxFootAck after the box, or its "Acknowledge n replies", CardAckAll; with threads_ack_every_card the key that reads the unread words it draws, everyCardAckSeen), its Follow up box, and the held ask\'s answer' },
  'web/src/components/org/thread-light-reply.tsx': { n: 3, why: '"Reply to thread..." at the lighter card\'s foot: his answer to the decision that stood as he began, words on a closed card, else words that name no answer' },
  'web/src/components/org/thread-light-conversation.tsx': { n: 1, why: 'Snooze in the menu of a conversation by time' },
  'web/src/components/org/thread-card-answer.tsx': { n: 2, why: 'Snooze (ThreadTools), and on a card waiting on him its answer: its choice buttons and its own field, one send (useThreadChoice)' },
  'web/src/components/org/PoppedThreadCard.tsx': { n: 7, why: 'the lighter card\'s "Acknowledge all n" (LightAckAll) and Snooze in its head\'s menu (threads_light_card), a task-below card\'s Follow up (its answer to a decision goes by useThreadChoice), its Acknowledge (today\'s, a boxed card\'s CardBoxFootAck after the box, or its "Acknowledge n replies", CardAckAll) and its Snooze' },
  'web/src/components/org/thread-box-reply.tsx': { n: 3, why: 'his Reply on any one message of a card (replyFromBox): words naming that message (leave.boxWords); on a closed card, its Follow up (leave.words); his answer to an older question kept open, naming it (sendsFrom)' },
  'web/src/components/org/CardAckAll.tsx': { n: 1, why: 'the card\'s "Acknowledge n replies" beside an open decision (ackEachBox, threads_keys_below): each message read alone, the decision stays open' },
  'web/src/components/org/ThreadLetterAnswer.tsx': { n: 1, why: 'the answer to the decision letter a card holds' },
  'web/src/components/approvals/ThreadApprovals.tsx': { n: 1, why: 'his Approve, Deny or "Approve, and stop asking me" on an approval drawn on a card (leave.approval)' },
  'web/src/components/org/ThreadChoiceAnswer.tsx': { n: 1, why: 'the answer to the Board choice a card holds' },
  'web/src/components/org/thread-card-decision.tsx': { n: 1, why: 'a boxed card\'s held ask answered in its decision box (its AskCard\'s parts): the answer takes the card away' },
  'web/src/components/org/thread-card-boxes.tsx': { n: 3, why: 'another option as his pick on the decision he answered in this visit (ask-options.tsx); one box\'s own Acknowledge (threads_card_boxes): that answer or update read, the card stays; and the Snooze of one message in its menu (threads_keys_below): put aside or brought back, the card stays' },
  'web/src/components/org/thread-card-field.tsx': { n: 1, why: 'the card\'s one field (threads_box_input) with no box that takes its words: the card\'s own follow-up (leave.words); else it goes by replyFromBox (thread-box-reply.tsx)' },
  'web/src/components/org/RequestCard.tsx': { n: 1, why: 'one Request\'s own Acknowledge (threads_request_response): every Response on that card he had not read, in one write, the card stays' },
  'web/src/components/org/thread-light-answer.tsx': { n: 1, why: 'one answer\'s own Acknowledge on the lighter card (threads_light_card): that answer alone, by its name, the card stays' },
  'web/src/components/org/thread-light-snooze.tsx': { n: 1, why: 'the Snooze of one answer on the lighter card, in the list and in the chat (threads_light_card): that answer alone, by its name, put aside or brought back, the card stays' },
  'web/src/components/org/EachResponse.tsx': { n: 1, why: 'one message\'s own Acknowledge in a Request (threads_request_response): that message read alone, by its name, the card stays' },
  'web/src/components/org/ThreadCompactBox.tsx': { n: 1, why: 'the combined box\'s own "Acknowledge n replies" (threads_compact, leave.patch): the replies drawn in it read in one write, the card stays' },
  'web/src/components/org/thread-reply-entries.tsx': { n: 2, why: 'one entry\'s own Acknowledge (threads_reply_is_card, phase 2): that answer read, the card stays; and a held row\'s, whose words for him he has not read (unreadReplyOf): read only, the question still waits' },
}
/** The path itself and the store under it. */
// useAckStay.tsx wraps the list's own update: it passes each patch on to the store, unchanged.
// useWatchedThreads.ts writes his watch marks alone: its patch type (WatchPatch) holds no close and no snooze.
const OWNERS = new Set(['web/src/components/org/useLeaveCard.ts', 'web/src/components/org/useOrgThreads.ts', 'web/src/components/org/useAckStay.tsx', 'web/src/components/org/useWatchedThreads.ts'])

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}
const codeOf = (file: string) => fs.readFileSync(file, 'utf8').split('\n')
  .map((l) => l.replace(/^\s*(\/\/|\*|\/\*\*).*$/, '').replace(/(?<=[\s;,{}()])\/\/ .*$/, '')).join('\n')
const lineAt = (code: string, i: number) => code.slice(0, i).split('\n').length

/** Every call of `re` in `code`: where its arguments start and end. */
function calls(code: string, re: RegExp): Array<{ name: string; from: number; to: number; args: string }> {
  const out: Array<{ name: string; from: number; to: number; args: string }> = []
  for (const m of code.matchAll(re)) {
    if (/\bfunction\s+$/.test(code.slice(Math.max(0, m.index! - 12), m.index!))) continue
    let i = m.index! + m[0].length
    for (let depth = 1; i < code.length && depth > 0; i++) { if (code[i] === '(') depth++; else if (code[i] === ')') depth-- }
    out.push({ name: m[1] ?? m[0], from: m.index!, to: i, args: code.slice(m.index! + m[0].length, i - 1) })
  }
  return out
}

const FILES = walk('web/src').map((f) => f.split(path.sep).join('/')).filter((f) => !f.startsWith('web/src/api/') && !OWNERS.has(f))

/** A file that holds a node's thread state: its `.update(` is the thread store's. */
const holdsThreads = (code: string) => /\b(OrgThreadsState|useOrgThreads)\b/.test(code)
/** The second argument of a call, as written (its first top-level comma to the next). */
function secondArg(args: string): string {
  let depth = 0
  let start = -1
  for (let i = 0; i < args.length; i++) {
    const ch = args[i]
    if ('({['.includes(ch)) depth++
    else if (')}]'.includes(ch)) depth--
    else if (ch === ',' && depth === 0) { if (start < 0) start = i + 1; else return args.slice(start, i).trim() }
  }
  return start < 0 ? '' : args.slice(start).trim()
}

/** The writes of one file that pass the path: a close or snooze patch, a patch in a variable, a direct patchOrgThread. */
function writesPastPath(f: string, code: string): string[] {
  const bad: string[] = []
  for (const c of calls(code, /\.(update)\s*\(/g)) {
    if (/\b(close|snooze)\s*:/.test(c.args)) bad.push(`${f}:${lineAt(code, c.from)} a close or snooze`)
    // A literal shows what it writes; so does the one builder of a read of answers (thread-card-ack.ts ackAnswersPatch: only ack_answers, never a close).
    else if (holdsThreads(code) && !/^(\{|ackAnswersPatch\()/.test(secondArg(c.args))) bad.push(`${f}:${lineAt(code, c.from)} a patch in a variable`)
  }
  for (const c of calls(code, /\b(patchOrgThread)\s*\(/g)) bad.push(`${f}:${lineAt(code, c.from)} patchOrgThread(`)
  return bad
}

describe('every control that takes a thread card out of his sight goes through useLeaveCard', () => {
  it('no card writes a close or a snooze past the path, as a literal, a variable, or straight to the API', () => {
    const bad = FILES.flatMap((f) => writesPastPath(f, codeOf(f)))
    expect(bad, 'write leave.patch(...) from useLeaveCard').toEqual([])
  })

  it('the check catches each shape when it is added without the path', () => {
    const card = `import type { OrgThreadsState } from './useOrgThreads'
function Card({ state, t }: { state: OrgThreadsState; t: OrgThread }) {
  const ok = () => void state.update(t.id, { reopen: true })
  const watch = () => void state.update(t.id, { watch: true })
  return null
}`
    expect(writesPastPath('card.tsx', card), 'today\'s own controls (Reopen, Watch) pass').toEqual([])
    const add = (line: string) => writesPastPath('card.tsx', card.replace('  return null', `  ${line}\n  return null`))
    expect(add('const ack = () => void state.update(t.id, { close: \'acked\' })')).toEqual(['card.tsx:5 a close or snooze'])
    expect(add('const p = { close: \'acked\' as const }; const ack = () => void state.update(t.id, p)')).toEqual(['card.tsx:5 a patch in a variable'])
    expect(add('const ack = () => void patchOrgThread(task, t.id, { close: \'acked\' })')).toEqual(['card.tsx:5 patchOrgThread('])
    // Through the path it passes.
    expect(add('const ack = () => void leave.patch({ close: \'acked\' })')).toEqual([])
    // A quiet read of one answer built by the one builder passes; any other call does not.
    expect(add('const seen = () => void state.update(t.id, ackAnswersPatch([v]))')).toEqual([])
    expect(add('const p = () => void state.update(t.id, closeOf(t))')).toEqual(['card.tsx:5 a patch in a variable'])
  })

  it('every send of his words from a card is the send of a leave.words', () => {
    const bad: string[] = []
    // The senders a surface hands its cards as onFollowUp: the card's own call of it is the one checked here.
    const SENDERS = new Set(['web/src/components/org/thread-follow-up-send.ts'])
    for (const f of FILES) {
      if (SENDERS.has(f)) continue
      const code = codeOf(f)
      // A box's own field (threads_box_input) sends through leave.boxWords: the same path, its box read as its Acknowledge reads it.
      // So does a box's Reply through replyFromBox (thread-box-reply.tsx), handed the card's own `leave`.
      const inside = [...calls(code, /\bleave\.(?:words|boxWords)\s*\(/g), ...calls(code, /\b(?:replyFromBox|sendsFrom)\s*\((?=leave,)/g)]
      // His answer to a decision of a task below is handed to the one send of an answer (thread-card-answer.tsx useThreadChoice, checked here as onAnswer).
      const handed = /const answerBelow: OnAnswer = [^\n]*\n/.exec(code)
      if (handed) inside.push({ from: handed.index, to: handed.index + handed[0].length } as (typeof inside)[number])
      // The write "Reply to thread..." is handed with the card's leave: LightReply calls it inside one (checked under it).
      for (const m of code.matchAll(/<LightReply\b[^\n]*\bleave=\{leave\}[^\n]*/g)) inside.push({ from: m.index, to: m.index + m[0].length } as (typeof inside)[number])
      for (const c of calls(code, /\b(onFollowUp|onAnswer|replyOnOrgThread|replyBelow)\s*\(/g)) {
        if ((c.name === 'onFollowUp' || c.name === 'onAnswer') && !/^\s*t\.id\b/.test(c.args)) continue
        // The one write of a task-below card's words (`post`), itself called only inside the path (its decision's words, a message's Reply).
        const post = /const post = async \([\s\S]*?\n  };\n/.exec(code)
        if (post && c.from > post.index && c.from < post.index + post[0].length) {
          // `sayBelow` is that write with its refusal as a value: each call of it counts as one of `post`.
          const wrap = /const sayBelow = async \([\s\S]*?\n  };\n/.exec(code)
          const uses = calls(code, /\b(?:post|sayBelow)\s*\(/g).filter((u) => !(wrap && u.from > wrap.index && u.from < wrap.index + wrap[0].length))
          if (uses.length && uses.every((u) => inside.some((w) => u.from > w.from && u.from < w.to))) continue
        }
        if (!inside.some((w) => c.from > w.from && c.from < w.to)) bad.push(`${f}:${lineAt(code, c.from)} ${c.name}(`)
      }
    }
    const reply = codeOf('web/src/components/org/thread-light-reply.tsx'), within = calls(reply, /\bleave\.(?:words|boxWords)\s*\(/g)
    for (const c of calls(reply, /\b(post)\s*\(/g)) if (!within.some((w) => c.from > w.from && c.from < w.to)) bad.push(`thread-light-reply.tsx:${lineAt(reply, c.from)} post(`)
    expect(bad, 'wrap the send in leave.words(how, words, () => send)').toEqual([])
  })

  it('every answer a card holds settles through the card\'s leave', () => {
    const bad: string[] = []
    for (const f of FILES) {
      const code = codeOf(f)
      for (const m of code.matchAll(/<(ThreadLetterAnswer|ThreadChoiceAnswer)\b[^>]*>/g)) if (!/\bleave=\{/.test(m[0])) bad.push(`${f}:${lineAt(code, m.index!)} <${m[1]}>`)
      // A held ask drawn on its thread's card (threadId={t.id}): its answer takes the card away too.
      for (const m of code.matchAll(/<AskCard\b[^>]*threadId=\{t\.id\}[^\n]*/g)) if (!/leave\.answer\(/.test(m[0])) bad.push(`${f}:${lineAt(code, m.index!)} <AskCard threadId>`)
    }
    expect(bad, 'pass the card\'s leave (useLeaveCard) to the answer it holds').toEqual([])
  })

  it('the controls on the path are the listed ones', () => {
    const found = new Map<string, number>()
    for (const f of FILES) {
      const n = calls(codeOf(f), /\bleave\.(words|boxWords|patch|answer|approval)\s*\(/g).length + (codeOf(f).match(/\bleave\?\.answer\(/g)?.length ?? 0)
      if (n) found.set(f, n)
    }
    expect(Object.fromEntries(found), 'a control joined or left the path: update LEAVE_SITES with why').toEqual(Object.fromEntries(Object.entries(LEAVE_SITES).map(([f, { n }]) => [f, n])))
    for (const { why } of Object.values(LEAVE_SITES)) expect(why.length).toBeGreaterThan(10)
  })

  it('the path reads the experiment as the neighbouring thread experiments do', () => {
    const hook = fs.readFileSync('web/src/components/org/useLeaveCard.ts', 'utf8')
    expect(hook).toMatch(/useExperimental\('threads_leave_at_once'\)/)
    expect(fs.readFileSync('src/core/experimental.ts', 'utf8')).toMatch(/id: 'threads_leave_at_once'/)
  })
})
