/**
 * Guard: only a control that answers a thread names one. Until 2026-11-20 a plain message typed in
 * the main chat was always shown as a reply to some thread.
 *
 * A send that names a thread is his answer on it: the server files it there, it may answer the
 * decision that thread holds, and his message shows the thread line under it
 * (src/core/org/reply-thread.ts). Words he types in a chat box, the Threads only bottom box
 * included, name no thread and read as a plain message. Likewise the `Answer to "<ask>": ...` text
 * is written only by an ask's own answer controls.
 *
 * Read from the source of the web and the phone: every call that sends words with a thread (a
 * `*send*(` call whose arguments name `threadId`, or a call of a thread reply function), and every
 * builder of the answer text, is listed below per file with why it is explicit. A new call site fails
 * here with its file and line; a removed one asks for the list to be updated.
 * The server half (which hints read as sent on a thread) is tests/core/org/thread-hint-explicit-guard.test.ts.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/** Files that send words naming a thread: count of call sites, and the control that makes it explicit. */
const THREAD_SENDS: Record<string, { n: number; why: string }> = {
  'web/src/components/org/OrgInlineAnswer.tsx': { n: 1, why: 'an ask\'s own answer box or option, sent on the thread that holds the ask' },
  'web/src/components/org/OrgNodeDetail.tsx': { n: 1, why: 'a thread card\'s Follow up box on a node\'s page' },
  'web/src/components/org/TopThread.tsx': { n: 1, why: 'the Follow up box of the thread card above the chat' },
  'web/src/components/org/ThreadAskCard.tsx': { n: 1, why: 'the answer box of a task\'s ask card' },
  'web/src/components/org/PoppedThreadCard.tsx': { n: 1, why: 'his reply in the card of a task below' },
  'web/src/components/sessions/SessionThreadsPane.tsx': { n: 1, why: 'a card\'s Follow up box in the Threads pane beside the chat' },
  'web/src/components/sessions/chat-card-reply-row.tsx': { n: 1, why: 'the field a chat thread card\'s Reply key opens, on the thread that card is of now' },
  'web/src/components/sessions/ThreadsOnlyView.tsx': { n: 1, why: 'a card\'s own Follow up box in Threads only (never the bottom box)' },
  'web/src/components/org/ThreadRefCard.tsx': { n: 1, why: 'the Follow up box and the choices of a reference card (threads_ref_cards)' },
  'web/src/components/org/thread-follow-up-send.ts': { n: 3, why: 'replyBelow, the one sender of a card of a task below (its call of the route, and leaderFollowUp\'s of it for a reference card), and threadFollowUp: the one sender every thread card Follow up box goes through (the card\'s field and each box\'s), on the thread of that card' },
  'web/src/hooks/useSessionSend.ts': { n: 2, why: 'a send its caller gave a thread carries its pictures with it, and Retry of a failed send names the thread its first try named' },
  'ios-native/Walnut/Views/Org/OrgThreadsView.swift': { n: 1, why: 'a thread card\'s Follow up box' },
  'ios-native/Walnut/Views/Org/OrgThreadsStore+Card.swift': { n: 1, why: 'the one sender of a thread\'s card: its box and its option buttons, on the Threads page, on the lighter one and on the card in the chat' },
  'ios-native/Walnut/Views/Org/OrgThreadsLight.swift': { n: 1, why: 'a choice pressed on a card of the lighter Threads page, held for its seconds (OrgHeldSend), then sent by that one sender' },
  'ios-native/Walnut/Views/Sessions/ChatCardHold.swift': { n: 1, why: 'the same of a choice pressed on a card in the chat' },
  'ios-native/Walnut/Views/Org/OrgThreadsStore.swift': { n: 3, why: 'the store behind those two: it keeps the words on disk (sendWords, for the thread of the card he pressed on), announces the Follow up, then sends it' },
}

/** Files that build the `Answer to "<ask>": ...` text, and the control it answers. */
const ANSWER_TEXT: Record<string, { n: number; why: string }> = {
  'src/core/user-status.ts': { n: 1, why: 'the one writer (askAnswerText)' },
  'src/core/card-answer.ts': { n: 1, why: 'its reader\'s head (cardAnswerReadings); it writes none' },
  'web/src/components/org/org-ask-form.ts': { n: 1, why: 'answerMessage: an ask\'s answer, its form\'s wording' },
  'web/src/components/org/ThreadAskCard.tsx': { n: 1, why: 'words from the card he still writes on for a question of the task asked no more: his own press, and the text says which question' },
  'web/src/components/actions/ask-words.tsx': { n: 1, why: 'words he began for a question of the task asked no more: his own press, and the text says which question' },
  'web/src/components/org/OrgInlineAnswer.tsx': { n: 4, why: 'an ask\'s own controls: its box, an option, a multi-choice Send, its Acknowledge' },
  'ios-native/Walnut/Views/Tasks/ActionNeededView.swift': { n: 6, why: 'the phone\'s ask row: the writer, its wrapper, its box, its option buttons, its Acknowledge' },
  'ios-native/Walnut/Views/Org/OrgDecisionAck.swift': { n: 2, why: 'reads that text back, to know his Acknowledge of an ask; it writes none' },
}

const ROOTS: Array<[string, RegExp]> = [['src', /\.ts$/], ['web/src', /\.tsx?$/], ['ios-native/Walnut', /\.swift$/]]
/** The transport under the controls: what it sends is named by its callers, which are listed. */
const TRANSPORT = [/^web\/src\/api\//, /^ios-native\/Walnut\/API\//, /\/Demo\//]

function walk(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, ext, out)
    else if (ext.test(e.name) && !/\.test\./.test(e.name)) out.push(p)
  }
  return out
}
/** The code without its comments, line for line. */
const codeOf = (file: string) => fs.readFileSync(file, 'utf8').split('\n')
  .map((l) => l.replace(/^\s*(\/\/|\*|\/\*\*|\/\/\/).*$/, '').replace(/(?<=[\s;,{}()])\/\/ .*$/, '')).join('\n')

/** Every call of `re` in `code`, with its arguments (to the matching paren) and its line. */
function calls(code: string, re: RegExp): Array<{ name: string; args: string; line: number }> {
  const out: Array<{ name: string; args: string; line: number }> = []
  for (const m of code.matchAll(re)) {
    // A definition is not a call.
    if (/\b(function|func)\s+$/.test(code.slice(Math.max(0, m.index! - 12), m.index!))) continue
    let i = m.index! + m[0].length
    for (let depth = 1; i < code.length && depth > 0; i++) { if (code[i] === '(') depth++; else if (code[i] === ')') depth-- }
    out.push({ name: m[1]!, args: code.slice(m.index! + m[0].length, i - 1), line: code.slice(0, m.index!).split('\n').length })
  }
  return out
}

const SEND = /\b(\w*[sS]end\w*)\s*\(/g
/** Functions whose whole job is a reply on a thread, whatever their arguments are called. */
const THREAD_REPLY = /\b(replyOnOrgThread|replyBelow|sendThreadFollowUp|announceThreadFollowUp|followUp|threadFollowUp)\s*\(/g
const ANSWER_HEAD = /(Answer to \\")|(Answer to ")|\b(answerMessage|askAnswerText|sessionMessage)\s*\(/g

function scan(): { sends: Map<string, string[]>; answers: Map<string, string[]> } {
  const sends = new Map<string, string[]>()
  const answers = new Map<string, string[]>()
  // One call is one site, however many patterns find it.
  const add = (m: Map<string, string[]>, f: string, site: string) => { if (!m.get(f)?.includes(site)) m.set(f, [...(m.get(f) ?? []), site]) }
  for (const [root, ext] of ROOTS) for (const file of walk(root, ext)) {
    const rel = file.split(path.sep).join('/')
    if (TRANSPORT.some((t) => t.test(rel))) continue
    const code = codeOf(file)
    if (rel.startsWith('web/') || rel.startsWith('ios-native/')) {
      for (const c of calls(code, SEND)) if (/\bthreadId\b/.test(c.args)) add(sends, rel, `${rel}:${c.line} ${c.name}(`)
      for (const c of calls(code, THREAD_REPLY)) add(sends, rel, `${rel}:${c.line} ${c.name}(`)
    }
    for (const m of code.matchAll(ANSWER_HEAD)) {
      if (m[3] && /\b(function|func)\s+$/.test(code.slice(Math.max(0, m.index! - 12), m.index!))) continue
      add(answers, rel, `${rel}:${code.slice(0, m.index!).split('\n').length} ${m[0]}`)
    }
  }
  return { sends, answers }
}

function check(found: Map<string, string[]>, listed: Record<string, { n: number; why: string }>, what: string): void {
  const extra = [...found].filter(([f, sites]) => sites.length > (listed[f]?.n ?? 0)).flatMap(([, sites]) => sites)
  expect(extra, `${what}: a new call site. Plain words never name a thread; if this is an explicit answer control, list it with why`).toEqual([])
  const stale = Object.entries(listed).filter(([f, { n }]) => (found.get(f)?.length ?? 0) < n).map(([f, { n }]) => `${f}: listed ${n}, found ${found.get(f)?.length ?? 0}`)
  expect(stale, `${what}: fewer sites than listed: update the list`).toEqual([])
}

describe('only a control that answers a thread names one', () => {
  const { sends, answers } = scan()

  it('every send that names a thread is an explicit answer control', () => {
    check(sends, THREAD_SENDS, 'thread send')
    for (const { why } of Object.values(THREAD_SENDS)) expect(why.length).toBeGreaterThan(10)
  })

  it('every writer of the "Answer to" text is an ask\'s own answer control', () => {
    check(answers, ANSWER_TEXT, 'answer text')
  })

  it('the chat boxes send plain words: the panel and the Threads only box name no thread', () => {
    for (const f of ['web/src/components/sessions/SessionPanel.tsx', 'web/src/components/sessions/threads-only-sends.ts', 'web/src/components/chat/ChatInput.tsx']) {
      if (!fs.existsSync(f)) continue
      expect(sends.get(f) ?? [], f).toEqual([])
      expect(answers.get(f) ?? [], f).toEqual([])
    }
    // The Threads only box's send record holds no thread to send to (threads-only-sends.ts).
    expect(fs.readFileSync('web/src/components/sessions/threads-only-sends.ts', 'utf8')).not.toMatch(/\bthreadId\b/)
  })
})
