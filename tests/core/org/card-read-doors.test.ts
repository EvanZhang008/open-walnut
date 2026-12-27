/**
 * Every door that hands agent words to the user as an ask reads the card it hands him
 * (src/core/org/card-whole.ts readCardAtDoor: by meaning, and it only tells), and hands the checks of
 * fields (user_kind, options) the card's parts. Class guards, read from the source: a new door that hands
 * him a card and reads nothing fails here until it does, or says why.
 * No door reads the words of a card for a phrase (2026-12-23, the user: no checks that look for words).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const SRC = path.resolve(__dirname, '../../../src')
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name)
  return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
})
const all = files(SRC).map((f) => ({ f: path.relative(SRC, f), s: fs.readFileSync(f, 'utf8') }))
const src = (f: string) => all.find((a) => a.f === f)!.s
/** A call's own arguments, from just after its opening parenthesis to its closing one. */
const argsAt = (s: string, at: number): string => {
  let depth = 1, i = at
  while (depth && i < s.length) { if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++ }
  return s.slice(at, i - 1)
}
const callsOf = (s: string, name: string) => [...s.matchAll(new RegExp(`(?<!function )\\b${name}\\(`, 'g'))].map((m) => argsAt(s, m.index! + m[0].length))

describe('every door that hands him a card reads it', () => {
  it('a thread handed to him is checked for its kind, with the words of its ask', () => {
    const handed = callsOf(src('core/org/threads-model.ts'), 'checkHandedToUser')
    expect(handed).toHaveLength(2)
    for (const args of handed) expect(args).toContain('.ask')
  })

  // 2026-11-30: a card waiting on him referred to three questions that stood only in its opener (card-whole.ts).
  it('every file that checks a kind of his also reads the card by meaning, outside a store lock', () => {
    // threads-model.ts is pure: its doors run in threads-store.ts.
    const READ_IN: Record<string, string> = {
      'core/org/threads-model.ts': 'core/org/threads-store.ts',
      'core/sessions/report-set.ts': 'core/sessions/report-set.ts',
      'core/human-inbox/user-kind-letter.ts': 'core/human-inbox/user-kind-letter.ts',
    }
    const doors = all.filter(({ f, s }) => f !== 'core/org/user-kind.ts' && callsOf(s, 'userKindVerdict').length).map((a) => a.f).sort()
    expect(doors, 'a new door hands him a question: read its card with readCardAtDoor (card-whole.ts) and name it here').toEqual(Object.keys(READ_IN).sort())
    for (const f of new Set(Object.values(READ_IN))) expect(src(f), f).toMatch(/\breadCardAtDoor\(/)
    // Every dry run of a thread write that hands him a card, or rewords one waiting on him, is read; under the lock only a kept read is.
    const store = src('core/org/threads-store.ts')
    const dry = [...store.matchAll(/(?:openThread|updateThread)\(await readThreads\(/g)].length
    expect(dry).toBeGreaterThanOrEqual(3)
    expect([...store.matchAll(/readHandedCard\(taskId, dry, (?:opts, true, input|door, false, rest)\)/g)]).toHaveLength(dry)
    for (const head of ['export async function openNodeThread(', 'export async function patchThread(']) {
      const at = store.indexOf(head)
      expect(at, head).toBeGreaterThan(-1)
      const body = store.slice(at, store.indexOf('\nexport ', at + head.length))
      expect(body, head).toMatch(/mutateThreads\([\s\S]*stillWhole\(/)
    }
    expect(store).toMatch(/function stillWhole\([\s\S]{0,300}wholeUnderLock\(/)
    // Under the store lock, every write that can put a thread in needs is one of these: the two
    // doors above (dry run outside the lock, stillWhole inside it) or one that drops a needs write.
    // writeOwnThreads may still reword the summary of a card already waiting on him (a status line):
    // its plan reads the file under the lock, so no dry run can see that write first; the thread
    // check reads that card later (thread-audit-whole.ts), as docs/reference/threads.md says.
    const fnOf = (at: number) => { const head = store.lastIndexOf('\nexport ', at); return /\nexport (?:async )?function (\w+)/.exec(store.slice(head, head + 200))?.[1] ?? '?' }
    const lockedWrites = [...store.matchAll(/\b(?:openThread|updateThread)\((?!await readThreads\()/g)].map((m) => fnOf(m.index!))
    expect([...new Set(lockedWrites)].sort(), 'a new locked thread write: run its dry run with readHandedCard outside the lock and stillWhole inside it, or drop its needs writes, and name it here').toEqual(['askThreadsPlaced', 'openNodeThread', 'patchThread', 'writeOwnThreads'])
    // askThreadsPlaced (ask_threads, ask-threads.ts): the thread Walnut opens for a task's question
    // opens pending and is never written into needs; its ask passed its own door (report-set.ts).
    expect(store.slice(store.indexOf('function openAskThreadIn('))).toMatch(/^[^\n]*\n\s*const r = openThread\(file, \{[^}]*state: 'pending'/)
    const own = store.slice(store.indexOf('export async function writeOwnThreads('), store.indexOf('export async function placeTaskAsk('))
    expect(own).toMatch(/const handsToUser = \(p: ThreadPatch\) => p\.state === 'needs'/)
    expect(own).toMatch(/if \(o\.state === 'needs'\) continue/)
  })

  it('every caller of the thread doors, and every writer of a needs state, is named with how its card is read', () => {
    // Only a card's author is read (2026-11-30 review): each caller of the store's thread doors is the
    // author handing him a card (`author: true`), or Walnut's own write, which hands him no new card.
    const AUTHOR_CALLS: Record<string, { author: number; own: number; why: string }> = {
      'web/routes/org-threads-v1.ts': { author: 4, own: 0, why: 'thread_create and thread_update: a node or a task writes its own card (its parent, branch_of, set in the open\'s own write; a branch_of whose follow-up join was refused, written as asked: threads_followup_joins)' },
      'core/org/reply-card-decision.ts': { author: 3, own: 2, why: 'a decision line is its task\'s own card; a close on his words and the old thread answered beside a new decision hand him nothing' },
      'core/org/ask-on-reply.ts': { author: 1, own: 0, why: 'the question a turn\'s report asks, put on the card of the turn\'s reply: its task\'s own card, read as its thread_update would be' },
      'core/org/reply-card-op.ts': { author: 0, own: 1, why: 'the latest line alone of a card whose decision stays up: no ask, no state, no card handed to him' },
      'core/human-inbox/letter-to-thread.ts': { author: 0, own: 2, why: 'Walnut files a letter as an update of a thread: a decision letter is read at its own door (user-kind-letter.ts)' },
      'core/topics/topic-host.ts': { author: 0, own: 1, why: 'a topic\'s quiet thread, out of his sight' },
      'web/routes/org-organize-v1.ts': { author: 0, own: 1, why: 'the Outdated flag alone (organize/outdated.ts): one line of why on a card he already has, never a state, a summary or a card handed to him' },
      'core/sessions/owed-waits.ts': { author: 0, own: 1, why: 'a wait set aside (pending)' },
      'core/org/thread-handoff-run.ts': { author: 0, own: 3, why: 'a task listed on a thread (a hand-off, and the thread his quoted words are on: threads_hand_quoted)' },
      'core/org/reply-card.ts': { author: 0, own: 1, why: 'a line\'s under="..." (threads_layers): branch_of alone, a row under a parent, no card handed to him' },
      'core/org/thread-snooze-wake.ts': { author: 0, own: 1, why: 'Walnut\'s own fixed line on a card whose snooze ended with no session to go on (answered): no ask, no agent words' },
      'core/org/thread-back-to-him.ts': { author: 0, own: 2, why: 'a reply marked unread again, or his own message the node\'s to answer, when his snooze is over: no ask, no agent words' },
      'core/org/reply-card-until.ts': { author: 0, own: 1, why: 'the time a snoozed line waits until, set alone on its thread: it hands him nothing' },
      'core/org/card-line-below.ts': { author: 1, own: 1, why: 'a card line for a thread another node holds, written as its thread_update would be; its close on his words hands him nothing' },
      'core/org/thread-merge-left.ts': { author: 0, own: 1, why: 'what a merge leaves open, on the kept card (left_open): never a needs state; on a card in needs its own question, read at its own door, stays first with these words under it' },
      'core/org/thread-one-object-join.ts': { author: 1, own: 0, why: 'an agent\'s open written on the open thread about its object (threads_one_matter_open): its own update, read as its thread_update would be; a decision is refused before any write' },
    }
    const calls: Record<string, { author: number; own: number }> = {}
    for (const { f, s } of all.filter((a) => a.f !== 'core/org/threads-store.ts')) {
      for (const m of s.matchAll(/(?<!function )\b(?:patchThread|openNodeThread|openNodeThreadChecks)\(/g)) {
        if (/import\s*\{[^}]*$/.test(s.slice(Math.max(0, m.index! - 200), m.index!))) continue
        const c = (calls[f] ??= { author: 0, own: 0 })
        if (/\bauthor: true\b/.test(argsAt(s, m.index! + m[0].length))) c.author++; else c.own++
      }
    }
    expect(calls, 'a new caller of the store\'s thread doors: pass { author: true } when it hands him its own card, else name why here').toEqual(Object.fromEntries(Object.entries(AUTHOR_CALLS).map(([f, { author, own }]) => [f, { author, own }])))
    // Every file that writes a needs state, enumerated: a thread's card is read at the door its author used.
    const NEEDS_WRITERS: Record<string, string> = {
      'core/org/reply-card-decision.ts': 'a decision line: the store\'s doors with author: true',
      'core/org/ask-on-reply.ts': 'the question a turn\'s report asks, on the card of that turn\'s reply: read at task_report_set (report-set.ts), and the store\'s door with author: true',
      'core/org/held-ask-view.ts': 'draws a task\'s own ask on its thread, stores nothing: read at task_report_set (report-set.ts)',
      'core/org/node-view-compute.ts': 'puts a question left open on a card to the pointer rule (thread-task-ask.ts) as the ask it is, stores nothing: read when it was asked',
      'core/org/kept-served.ts': 'serves a card as asking the question left open on it, stores nothing: read when it was asked',
      'core/org/ask-thread-open.ts': 'a Threads-off task\'s thread_create stored as its report ask (ask_threads): read at task_report_set (report-set.ts setTaskReport)',
      'core/human-inbox/sign-in-card.ts': 'Walnut\'s own card for the sign-ins he owes: fixed words of Walnut\'s, no card text of a session',
      'core/org/held-thread-model.ts': 'a decision letter or a Board choice held by a thread: read at its own door',
      'core/org/letter-thread-model.ts': 'a decision letter held by a thread: read at user-kind-letter.ts',
      'core/org/choice-thread-model.ts': 'a Board choice held by a thread: read at board-v1.ts (readNewChoices)',
      'core/task-lines.ts': 'a task\'s line for a letter or choice: no card text of its own',
      'core/user-status.ts': 'the status he reads, derived from the cards above',
      'core/user-status-sync.ts': 'the status he reads, derived from the cards above',
      'core/turn-said.ts': 'the question his report asked already, kept as it was read then beside a report that asks nothing',
      'core/action-needed.ts': 'the status he reads, derived from an action item',
      'core/org/thread-message-numbers.ts': 'only read: the task\'s question on the card a merge keeps, while the other\'s first post is filed there',
      'core/org/answered-twins.ts': 'only read: the task\'s question a card shows, compared with what he answered elsewhere',
      'core/sessions/decision-twins.ts': 'only read: a report compared with what he answered; and a report\'s question asked again as it was, once he took his answer back: read when it was first written',
      'core/org/thread-merge-way.ts': 'a merge carries a needs already read at its own door onto the card that stays',
    }
    const writers = all.filter(({ s }) => s.split('\n').some((l) => /\bstate: 'needs'(?: as const)?[,}]/.test(l) && !/^\s*(?:\/\/|\*)/.test(l))).map((a) => a.f).sort()
    expect(writers, 'a new writer of a needs state: read its card at the door its author uses, and name it here').toEqual(Object.keys(NEEDS_WRITERS).sort())
    // A new Board choice is read where the Board is written, and nowhere else is a Board written.
    const writers2 = all.filter(({ s }) => /\b(?:setBoardHtml|editBoardHtml)\(/.test(s) && !/export async function (?:setBoardHtml|editBoardHtml)/.test(s)).map((a) => a.f)
    expect(writers2).toEqual(['web/routes/board-v1.ts'])
    expect(src('web/routes/board-v1.ts')).toMatch(/\breadNewChoices\(/)
    expect(src('core/boards/choice-same-ask.ts')).toMatch(/export async function readNewChoices[\s\S]*readCardAtDoor\(/)
  })

  // 2026-12-18 (card-kind-read.ts): a step in his name carries its exact words, read at every door that names a kind.
  it('every door hands the card read the kind its write names, for the words read', () => {
    expect(src('core/org/card-whole.ts')).toMatch(/export async function readCardAtDoor\([\s\S]{0,900}wordsReadNow\([\s\S]{0,400}gapAtDoor\([\s\S]{0,400}wordsAtDoor\(/)
    // Each caller of the door passes the kind its write names, or says why it has none.
    const NO_KIND: Record<string, string> = { 'core/boards/choice-same-ask.ts': 'a Board choice names no kind of his' }
    const callers = all.filter(({ f, s }) => f !== 'core/org/card-whole.ts' && callsOf(s, 'readCardAtDoor').length)
    expect(callers.map((c) => c.f).sort()).toEqual(['core/boards/choice-same-ask.ts', 'core/human-inbox/user-kind-letter.ts', 'core/org/threads-store.ts', 'core/sessions/report-set.ts'])
    for (const { f, s } of callers) for (const args of callsOf(s, 'readCardAtDoor')) expect(/\bclaim\b/.test(args), `${f}: a caller of readCardAtDoor passes { claim }, or is named in NO_KIND with why`).toBe(!NO_KIND[f])
    expect(all.filter(({ f, s }) => !['core/org/card-whole.ts', 'core/org/card-kind-read.ts'].includes(f) && /\bwordsReadNow\(|\bwordsAtDoor\(/.test(s)).map((a) => a.f)).toEqual([])
  })

  it('no writer makes a card\'s summary out of its question', () => {
    // `reply: <something>.ask` or `reply: x ?? ask`: the write that showed him the question twice.
    const hits = all.flatMap(({ f, s }) => s.split('\n').filter((l) => /\breply:\s*[^,}]*\bask\b/.test(l) && !/^\s*(?:\/\/|\*)/.test(l)).map((l) => `${f}: ${l.trim().slice(0, 80)}`))
    // The one reader: a thread holding its task's ask leads with that question (held-ask-view.ts heldOn), with the ask's detail under it.
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatch(/^core\/org\/held-ask-view\.ts: return \{ \.\.\.t, state: 'needs' as const, askId: ask\.id/)
    const held = all.find((a) => a.f === 'core/org/held-ask-view.ts')!.s
    expect(held).toMatch(/reply: \[ask\.ask, more, reply\]\.filter\(Boolean\)/)
    // A decision line writes a summary only when it brings one.
    // With no summary, the reply's own words above the line (its part), never the ask.
    const decision = all.find((a) => a.f === 'core/org/reply-card-decision.ts')!.s
    expect(decision).toMatch(/c\.summary\?\.trim\(\) \? \{ reply: c\.summary \} : part \? \{ reply: part, reply_is: 'reply' as const \} : !\(another && asksUnheard\(t, line\)\) && !answeredAnother\(t, c\) && summaryIsTheDecisions\(t\) \? \{\} : \{ reply: '' \}/)
    expect(decision).toMatch(/const part = !c\.summary\?\.trim\(\) \? replyPartText\(c\.part\) : '';/)
  })

  it('an AskUserQuestion of a worker goes to its lead first, else to the user as written', () => {
    const session = src('providers/claude-code-session.ts')
    const route = session.slice(session.indexOf('private _routeQuestionOrAskUser('), session.indexOf('private _awaitUserDecision('))
    expect(route).toMatch(/if \(!routed\) \{/)
    expect(route).not.toMatch(/unclear/i)
    // The links check never refuses (the leader answers a worker's question first).
    expect(src('ops/link-check.ts')).not.toMatch(/permissionDecision/)
  })
})
