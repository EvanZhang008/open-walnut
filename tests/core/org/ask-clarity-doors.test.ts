/**
 * Every door an agent's ask reaches the user through runs the same clarity check
 * (src/core/org/ask-clarity.ts; 2026-11-21, the user: "I think you write it well, but the ones below
 * do not"). The explicit ops (threads, letters, task_report_set) ran it already; the doors the
 * workers use did not: their turn-end FOR_USER_ASK lines, an AskUserQuestion prompt, a new Board
 * choice. The last block is the class guard: a new door that hands agent words to the user as an
 * ask, and runs no check, fails it; and (2026-11-30, card-whole.ts) one whose card is not read by
 * meaning for content it refers to and does not show.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { askClarityRefusal, askUserQuestionRefusal, boardChoiceRefusal, turnEndAskRefusal } from '../../../src/core/org/ask-clarity.js'
import { unclearNewChoice } from '../../../src/core/boards/choice-same-ask.js'
import { FOR_USER_PROMPT } from '../../../src/core/session-hooks/builtins.js'
import { unclearAskRetry } from '../../../src/core/sessions/unclear-ask.js'
import { __resetUnclearAsk, askCardText, judgeAskCard, setAskJudgeOverride, turnEndAskProblem, unclearUserQuestion } from '../../../src/core/sessions/unclear-ask.js'

// The worker cards the user could not read, as test data (escaped): "Put it in this position, ok?",
// "Put it here, ship", "Go ahead with this plan? I recommend it.".
const HERE_Q = '放这个位置行吗？'
const HERE_BTN = '放这里，上线'
const BARE = '要不要按这个方案做？我建议做。'
const PIC = 'Mockup: /home/user/.local/state/walnut/tasks/t1/wifi.png'
const REVIEW = 'Reviewed: sol, function 8/10, experience 8/10, interface 7/10'

describe('the turn-end ask lines', () => {
  const needs = (ask: string, ask_more = '', labels: string[] = []) => turnEndAskRefusal({ state: 'needs', ask, ask_more, ask_options: labels.map((label) => ({ label })) })

  it('refuses the cards as they were', () => {
    expect(needs(HERE_Q, '', [HERE_BTN, 'Keep it in Settings only'])).toMatch(/only you can see/)
    expect(needs(BARE)).toMatch(/names nothing/)
    expect(needs('Ship the release notes to the blog?', '', ['OK', 'Hold them'])).toMatch(/says nothing on its own/)
    expect(needs('Approve the design? See the plan page.', '', ['Build it', 'Skip it'])).toMatch(/plan or design page with no path/)
    expect(needs('Where should the export button go?')).toMatch(/carries no picture/)
  })

  it('a picture needs its review named in the text', () => {
    const ask = 'Show the Wi-Fi sign-in entry as a row under All devices?'
    expect(needs(ask, PIC, ['Show it under All devices', 'Keep it in Settings only'])).toMatch(/no review on record/)
    expect(needs(ask, `${PIC} ${REVIEW}`, ['Show it under All devices', 'Keep it in Settings only'])).toBeNull()
    expect(needs(ask, `${PIC} small: only the label text changed`, ['Show it under All devices', 'Keep it in Settings only'])).toBeNull()
  })

  it('leaves clear asks and every other state alone', () => {
    expect(needs('Buy the yearly plan for $96?', 'The free tier stops syncing past two devices; the yearly plan covers five.')).toBeNull()
    expect(needs('Approve testing on your real iPhone?', 'The simulator cannot show the camera bug; a real-phone build takes ten minutes.')).toBeNull()
    // The same asks with no background say too little to decide on (ask-clarity.ts bareCardRefusal).
    expect(needs('Buy the yearly plan for $96?')).toMatch(/says too little/)
    expect(needs('Approve testing on your real iPhone?')).toMatch(/says too little/)
    expect(turnEndAskRefusal({ state: 'working', ask: HERE_Q })).toBeNull()
    expect(turnEndAskRefusal({ state: 'needs' })).toBeNull()
  })

  it('the retry names the reason and asks every line again', () => {
    const q = unclearAskRetry('PROMPT', 'Not sent to the user: X.')
    expect(q).toMatch(/^PROMPT\n\nYour FOR_USER_ASK was not shown to the user\. Not sent to the user: X\. Answer every line again/)
  })

  it('the prompt the workers answer carries the writing rules', () => {
    const line = (label: string) => FOR_USER_PROMPT.split('\n').find((l) => l.startsWith(`${label}:`)) ?? ''
    expect(line('FOR_USER_ASK')).toMatch(/read on its own to someone who never saw this task.*what the thing is and what you recommend.*never "here", "this" or "this plan"/)
    expect(line('FOR_USER_ASK_OPTIONS')).toMatch(/naming its result.*never "OK"/)
    expect(line('FOR_USER_ASK_MORE')).toMatch(/screenshot or design page by absolute path.*Reviewed: <model>, function N\/10, experience N\/10, interface N\/10/)
  })
})

describe('an AskUserQuestion prompt', () => {
  const ask = (question: string, labels: string[], description = '') => ({ questions: [{ question, header: 'Wi-Fi', multiSelect: false, options: labels.map((label) => ({ label, description })) }] })

  it('is sent back once with the reason, and asked again unchanged it goes to the user', () => {
    __resetUnclearAsk()
    expect(askUserQuestionRefusal(ask(HERE_Q, [HERE_BTN, 'Keep it in Settings only']))).toMatch(/only you can see/)
    expect(askUserQuestionRefusal(ask('Ship the notes to the blog?', ['OK', 'Hold them']))).toMatch(/says nothing/)
    expect(askUserQuestionRefusal(ask('Which retry policy: 3 tries or 5 tries?', ['3 tries', '5 tries']))).toBeNull()
    const q = ask(HERE_Q, [HERE_BTN, 'Keep it'])
    expect(unclearUserQuestion('s-1', q)).toMatch(/only you can see.*asked again, it goes to the user as it is/)
    expect(unclearUserQuestion('s-1', q)).toBeNull()
    // Reworded but still unclear: sent back once per session in ten minutes, never in a loop.
    expect(unclearUserQuestion('s-1', ask('Put it here, ok?', ['OK', 'No']))).toBeNull()
    // Another session's same question is its own first time.
    expect(unclearUserQuestion('s-2', q)).toMatch(/only you can see/)
    expect(unclearUserQuestion('s-1', ask('Which retry policy: 3 tries or 5 tries?', ['3 tries', '5 tries']))).toBeNull()
  })

  it('reads every question and a picture in an option preview', () => {
    const two = { questions: [ask('Which retry policy: 3 or 5?', ['3 tries', '5 tries']).questions[0], ask('Ship the notes?', ['Go', 'Hold them']).questions[0]] }
    expect(askUserQuestionRefusal(two)).toMatch(/"Go"/)
    expect(askUserQuestionRefusal(ask('Title bar: A or B?', ['Ship title bar A', 'Ship title bar B'], PIC))).toMatch(/no review on record/)
    expect(askUserQuestionRefusal(ask(`Title bar: A or B? ${REVIEW}`, ['Ship title bar A', 'Ship title bar B'], PIC))).toBeNull()
    expect(askUserQuestionRefusal(null)).toBeNull()
  })
})

describe('a new Board choice', () => {
  const choice = (id: string, title: string, options: string) => `<walnut-choice id="${id}" title="${title}" options="${options}"></walnut-choice>`

  it('is refused when it points, names nothing, or offers vague options', () => {
    expect(boardChoiceRefusal('Put it here, ok?', ['Ship it under All devices', 'Keep it in Settings'])).toMatch(/only you can see/)
    expect(boardChoiceRefusal(BARE, ['Build it', 'Skip it'])).toMatch(/names nothing/)
    expect(boardChoiceRefusal('Ship the notes to the blog?', ['OK', 'Hold them'])).toMatch(/says nothing/)
    expect(boardChoiceRefusal('Keep notes in the vault or beside the code?', ['In the vault', 'Beside the code'])).toBeNull()
  })

  it('only a new choice is checked: one already on the Board is never asked again', () => {
    const old = choice('c1', 'Put it here, ok?', 'a:OK|b:No')
    expect(unclearNewChoice(undefined, old)).toMatch(/^Choice "c1": /)
    expect(unclearNewChoice(old, old)).toBeNull()
    expect(unclearNewChoice(old, old + choice('c2', 'Keep notes in the vault or beside the code?', 'v:In the vault|r:Beside the code'))).toBeNull()
  })
})

describe('the explicit doors refuse the same cards (one check for all)', () => {
  it('a bare first line and a plan page with no path', () => {
    expect(askClarityRefusal(BARE, '', ['Build it', 'Skip it'])).toMatch(/names nothing/)
    expect(askClarityRefusal('Store passkeys in the extension? See the plan page.', '', ['Build it', 'Skip it'])).toMatch(/no path/)
    expect(askClarityRefusal('Store passkeys in the extension? Plan: /home/user/plan.txt', '', ['Build it', 'Skip it'])).toBeNull()
  })
})

describe('the fast model reads the ask as a newcomer (turn-end ask)', () => {
  // With its one button: a choice asked with none is refused before the read (ask-choice.ts).
  const report = (ask: string, ask_more = '') => ({ state: 'needs' as const, at: '2026-11-21T09:00:00.000Z', ask, ask_more, ask_options: [{ label: 'I pressed Touch ID and clicked Done' }] })
  // The worker card of 2026-11-21 the words alone let through (as test data, escaped): "In the
  // Browser view click Take over, confirm with Touch ID, then click Done, ok?"
  const GOOGLE = '\u5728 Browser \u89c6\u56fe\u70b9 Take over\uff0c\u6309 Touch ID \u5b8c\u6210 Google \u9a8c\u8bc1\uff0c\u518d\u70b9 Done\uff0c\u597d\u5417\uff1f'

  it('its fixes go back to the session; PASS, an error or an answer with no fix lines pass', async () => {
    let seen = ''
    setAskJudgeOverride(async (card) => { seen = card; return '- Say what the Browser view is and attach a screenshot of the Take over button' })
    try {
      expect(await turnEndAskProblem(report(GOOGLE, 'Google keeps 293 old passwords'))).toMatch(/could not answer it from the card\. Fix: - Say what the Browser view is/)
      expect(seen).toBe(askCardText(report(GOOGLE, 'Google keeps 293 old passwords')))
      // The same ask already stored is not judged again (a quiet turn asks the same).
      expect(await turnEndAskProblem(report(GOOGLE), GOOGLE)).toBeNull()
      setAskJudgeOverride(async () => 'PASS')
      expect(await turnEndAskProblem(report('Restart the Mac now to finish the update? It takes 5 minutes.'))).toBeNull()
      setAskJudgeOverride(async () => { throw new Error('no model') })
      expect(await judgeAskCard('Question: x')).toBeNull()
      setAskJudgeOverride(async () => 'It looks fine to me.')
      expect(await judgeAskCard('Question: x')).toBeNull()
    } finally { setAskJudgeOverride(null) }
  })

  it('the words check runs first and needs no model', async () => {
    setAskJudgeOverride(async () => { throw new Error('must not be called') })
    try { expect(await turnEndAskProblem(report(HERE_Q))).toMatch(/only you can see/) } finally { setAskJudgeOverride(null) }
  })
})

describe('ordinary asks still go (review of 2026-11-21)', () => {
  it('a bank card, an interview panel, a doc still to write, "OK." before the question, his own thread title', () => {
    for (const q of [
      'Put the $96 renewal on the Visa card ending 1234?',
      'Move the interview panel with Alex to Thursday 3pm?',
      'Which credit card should I put the hotel on?',
      'Write a design doc first, or start coding the sync fix?',
      'OK. Merge PR 12 for the sync fix?',
      'OK to merge?',
      'Should we ship v2 to the beta channel?',
      'Approve the design doc https://example.com/doc?',
    ]) expect(askClarityRefusal(q, '', ['Do the first', 'Do the second']), q).toBeNull()
    // Still refused: a screen place with no picture.
    expect(askClarityRefusal('Move the export button to the toolbar?')).toMatch(/carries no picture/)
    expect(askClarityRefusal('Go ahead?', '', [], '', { ownWords: 'Ship the sync fix to the beta channel?' })).toBeNull()
  })
})

describe('class guard: every door that hands agent words to the user as an ask runs the check', () => {
  const SRC = path.resolve(__dirname, '../../../src')
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []
  })
  const all = files(SRC).map((f) => ({ f: path.relative(SRC, f), s: fs.readFileSync(f, 'utf8') }))

  it('every userKindVerdict call passes the question (subject), except the turn-end line reader', () => {
    for (const { f, s } of all) {
      for (const m of s.matchAll(/(?<!function )userKindVerdict\(/g)) {
        // The call's own arguments, to its closing parenthesis.
        let depth = 1, i = m.index! + m[0].length
        while (depth && i < s.length) { if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++ }
        const args = s.slice(m.index! + m[0].length, i - 1)
        if (f === 'core/org/user-kind.ts' && /user_kind: m\?\.\[1\]/.test(args)) continue
        expect(args, `${f}: userKindVerdict without subject`).toMatch(/\bsubject\b/)
      }
    }
  })

  it('every reader of the status lines hands what it read to the check', () => {
    for (const { f, s } of all) {
      const reads = [...s.matchAll(/=\s*(?:statusOwned \? null : )?readStatusReport\(/g)].length
      if (!reads) continue
      expect([...s.matchAll(/askAgainIfUnclear\(/g)].length, `${f}: ${reads} status read(s), each needs askAgainIfUnclear`).toBe(reads)
    }
  })

  it('every place that asks the turn-end status lines checks the ask they bring back', () => {
    const askers = all.filter(({ s }) => /requestTurnCompleteSelfReport\(/.test(s) && /FOR_USER_PROMPT/.test(s))
    expect(askers.map((a) => a.f).sort()).toEqual(['core/session-hooks/builtins.ts', 'core/sessions/status-question.ts'])
    for (const { f, s } of askers) expect(s, f).toMatch(/askAgainIfUnclear\(/)
  })

  // 2026-11-29: two cards showed their question twice and nothing else (ask-card-context.ts).
  it('every door that hands him a thread, or rewords one that waits on him, passes the card\'s parts', () => {
    const model = all.find((a) => a.f === 'core/org/threads-model.ts')!.s
    const argsOf = (m: RegExpMatchArray): string => {
      let depth = 1, i = m.index! + m[0].length
      while (depth && i < model.length) { if (model[i] === '(') depth++; else if (model[i] === ')') depth--; i++ }
      return model.slice(m.index! + m[0].length, i - 1)
    }
    const handed = [...model.matchAll(/(?<!function )checkHandedToUser\(/g)]
    expect(handed.length).toBeGreaterThanOrEqual(2)
    for (const m of handed) expect(argsOf(m), 'checkHandedToUser without the card as he reads it').toMatch(/threadCardShown\(/)
    // The one direct call: a thread already waiting on him, reworded. Its question is the card's question, never its body (questionOfCard).
    const direct = [...model.matchAll(/(?<!import \{ )\baskClarityRefusal\(/g)]
    expect(direct).toHaveLength(1)
    expect(argsOf(direct[0])).toMatch(/^questionOfCard\(shown\),[\s\S]*\bshown \}\)?$/)
    expect(model.slice(model.lastIndexOf('\n', direct[0].index! - 1) - 400, direct[0].index!)).toMatch(/const shown = threadCardShown\(/)
    expect(model).toMatch(/function checkHandedToUser\([^)]*\)[^{]*\{[^}]*subject: questionOfCard\(shown\)/)
    // The checks behind every other door read the card through the one function.
    const clarity = all.find((a) => a.f === 'core/org/ask-clarity.ts')!.s
    expect(clarity).toMatch(/showsOnlyItsQuestion\(opts\.shown\)/)
    expect(clarity).toMatch(/shown: opts\.shown \?\? shownBy\(/)
    expect(all.find((a) => a.f === 'core/org/user-kind.ts')!.s).toMatch(/input\.shown \? \{ shown: input\.shown \}/)
  })

  // 2026-11-30: a card waiting on him referred to three questions that stood only in its opener (card-whole.ts).
  it('every door that hands him a card also reads it by meaning for content it refers to and does not show', () => {
    const src = (f: string) => all.find((a) => a.f === f)!.s
    const argsAt = (s: string, at: number): string => {
      let depth = 1, i = at
      while (depth && i < s.length) { if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++ }
      return s.slice(at, i - 1)
    }
    // The explicit doors: the files that hand userKindVerdict a question. Each reads the card by meaning
    // where it runs outside a store lock (threads-model.ts is pure: its doors run in threads-store.ts).
    const READ_IN: Record<string, string> = {
      'core/org/threads-model.ts': 'core/org/threads-store.ts',
      'core/sessions/report-set.ts': 'core/sessions/report-set.ts',
      'core/human-inbox/user-kind-letter.ts': 'core/human-inbox/user-kind-letter.ts',
    }
    const doors = all.filter(({ f, s }) => f !== 'core/org/user-kind.ts'
      && [...s.matchAll(/(?<!function )userKindVerdict\(/g)].some((m) => /\bsubject\b/.test(argsAt(s, m.index! + m[0].length)))).map((a) => a.f).sort()
    expect(doors, 'a new door hands him a question: read its card with cardNotWholeRefusal (card-whole.ts) and name it here').toEqual(Object.keys(READ_IN).sort())
    for (const f of new Set(Object.values(READ_IN))) expect(src(f), f).toMatch(/\bcardNotWholeRefusal\(/)
    // Every dry run of a thread write that hands him a card, or rewords one waiting on him, is read; under the lock only a kept verdict is.
    const store = src('core/org/threads-store.ts')
    const dry = [...store.matchAll(/(?:openThread|updateThread)\(await readThreads\(/g)].length
    expect(dry).toBeGreaterThanOrEqual(3)
    // Read where it is made, or kept as `dry` (made before the model reads, so the thread's own refusals come first) and read after them.
    const inPlace = [...store.matchAll(/refuseNotWhole\(taskId, (?:openThread|updateThread)\(await readThreads\(/g)].length
    const kept = [...store.matchAll(/const dry = [^;\n]*(?:openThread|updateThread)\(await readThreads\(/g)].length
    expect([...store.matchAll(/refuseNotWhole\(taskId, dry, /g)].length).toBe(kept)
    expect(inPlace + kept).toBe(dry)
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
    expect([...new Set(lockedWrites)].sort(), 'a new locked thread write: run its dry run with refuseNotWhole outside the lock and stillWhole inside it, or drop its needs writes, and name it here').toEqual(['askThreadsPlaced', 'openNodeThread', 'patchThread', 'writeOwnThreads'])
    // askThreadsPlaced (ask_threads, ask-threads.ts): the thread Walnut opens for a task's question
    // opens pending and is never written into needs; its ask passed its own door (report-set.ts).
    expect(store.slice(store.indexOf('function openAskThreadIn('))).toMatch(/^[^\n]*\n\s*const r = openThread\(file, \{[^}]*state: 'pending'/)
    const own = store.slice(store.indexOf('export async function writeOwnThreads('), store.indexOf('export async function placeTaskAsk('))
    expect(own).toMatch(/const handsToUser = \(p: ThreadPatch\) => p\.state === 'needs'/)
    expect(own).toMatch(/if \(o\.state === 'needs'\) continue/)
    // Only a card's author is read (2026-11-30 review): each caller of the store's thread doors is the
    // author handing him a card (`author: true`), or Walnut's own write, which hands him no new card.
    const AUTHOR_CALLS: Record<string, { author: number; own: number; why: string }> = {
      'web/routes/org-threads-v1.ts': { author: 4, own: 0, why: 'thread_create and thread_update: a node or a task writes its own card (its parent, branch_of, set in the open\'s own write; a branch_of whose follow-up join was refused, written as asked: threads_followup_joins)' },
      'core/org/reply-card-decision.ts': { author: 3, own: 2, why: 'a decision line is its task\'s own card; a close on his words and the old thread answered beside a new decision hand him nothing' },
      'core/human-inbox/letter-to-thread.ts': { author: 0, own: 2, why: 'Walnut files a letter as an update of a thread: a decision letter is read at its own door (user-kind-letter.ts)' },
      'core/topics/topic-host.ts': { author: 0, own: 1, why: 'a topic\'s quiet thread, out of his sight' },
      'web/routes/org-organize-v1.ts': { author: 0, own: 1, why: 'the Outdated flag alone (organize/outdated.ts): one line of why on a card he already has, never a state, a summary or a card handed to him' },
      'core/sessions/owed-waits.ts': { author: 0, own: 1, why: 'a wait set aside (pending)' },
      'core/org/thread-handoff-run.ts': { author: 0, own: 3, why: 'a task listed on a thread (a hand-off, and the thread his quoted words are on: threads_hand_quoted)' },
      'core/org/reply-card.ts': { author: 0, own: 1, why: 'a line\'s under="..." (threads_layers): branch_of alone, a row under a parent, no card handed to him' },
      'core/org/thread-supersede.ts': { author: 0, own: 1, why: 'a superseded thread set aside (pending)' },
      'core/org/card-line-below.ts': { author: 1, own: 1, why: 'a card line for a thread another node holds, written as its thread_update would be; its close on his words hands him nothing' },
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
      'core/org/thread-report-ask.ts': 'a task\'s own ask on its thread: read at task_report_set (report-set.ts)',
      'core/org/ask-thread-open.ts': 'a Threads-off task\'s thread_create stored as its report ask (ask_threads): read at task_report_set (report-set.ts setTaskReport)',
      'core/org/held-thread-model.ts': 'a decision letter or a Board choice held by a thread: read at its own door',
      'core/org/letter-thread-model.ts': 'a decision letter held by a thread: read at user-kind-letter.ts',
      'core/org/choice-thread-model.ts': 'a Board choice held by a thread: read at board-v1.ts (notWholeNewChoice)',
      'core/task-lines.ts': 'a task\'s line for a letter or choice: no card text of its own',
      'core/user-status.ts': 'the status he reads, derived from the cards above',
      'core/user-status-sync.ts': 'the status he reads, derived from the cards above',
      'core/action-needed.ts': 'the status he reads, derived from an action item',
      'core/org/ask-alike.ts': 'reads one set aside as it asks, to compare two asks (asItAsks), writes none',
      'core/org/thread-held-ask.ts': 'a card\'s own decision set aside for his question, read at its door when it was put up',
      'core/org/thread-held-ask-release.ts': 'the same one put back when he asks for the choices',
      'core/org/threads-model.ts': 'one set aside as it goes to another card or node, its words unchanged',
      'core/org/thread-merge-way.ts': 'a merge carries a needs already read at its own door onto the card that stays',
    }
    const writers = all.filter(({ s }) => s.split('\n').some((l) => /\bstate: 'needs'(?: as const)?[,}]/.test(l) && !/^\s*(?:\/\/|\*)/.test(l))).map((a) => a.f).sort()
    expect(writers, 'a new writer of a needs state: read its card at the door its author uses, and name it here').toEqual(Object.keys(NEEDS_WRITERS).sort())
    // A new Board choice: every caller of the word check reads it by meaning too.
    for (const { f, s } of all.filter(({ s }) => /(?<!function )\bunclearNewChoice\(/.test(s) && !/export function unclearNewChoice/.test(s))) expect(s, f).toMatch(/\bnotWholeNewChoice\(/)
    expect(src('core/boards/choice-same-ask.ts')).toMatch(/export async function notWholeNewChoice[\s\S]*cardNotWholeRefusal\(/)
  })

  // 2026-12-18 (card-kind-read.ts): six cards in one day reached his Needs you with a kind of his named on them that
  // was the agent's own to decide; the word door cannot tell. Every door that names a kind hands it to the card read.
  it('every door that hands him a card with a kind of his named has it read for whether it is his', () => {
    const src = (f: string) => all.find((a) => a.f === f)!.s
    const argsAt = (s: string, at: number): string => {
      let depth = 1, i = at
      while (depth && i < s.length) { if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++ }
      return s.slice(at, i - 1)
    }
    // The kind read rides the gap read: cardNotWholeRefusal starts it, and a refusal of it comes first.
    expect(src('core/org/card-whole.ts')).toMatch(/export async function cardNotWholeRefusal\([\s\S]{0,900}kindReadNow\([\s\S]{0,400}wholeDoorRead\([\s\S]{0,400}kindAtDoor\(/)
    // Each caller of the door passes the kind its write names, or says why it has none.
    const NO_KIND: Record<string, string> = { 'core/boards/choice-same-ask.ts': 'a Board choice names no kind of his' }
    const callers: Record<string, { claim: number; none: number }> = {}
    for (const { f, s } of all.filter((a) => a.f !== 'core/org/card-whole.ts')) {
      for (const m of s.matchAll(/(?<!function )\bcardNotWholeRefusal\(/g)) {
        const c = (callers[f] ??= { claim: 0, none: 0 })
        if (/\bclaim\b/.test(argsAt(s, m.index! + m[0].length))) c.claim++; else c.none++
      }
    }
    for (const [f, c] of Object.entries(callers)) {
      if (NO_KIND[f]) expect(c.claim, f).toBe(0)
      else expect(c.none, `${f}: a new caller of cardNotWholeRefusal passes { claim } (the kind its write names), or is named in NO_KIND with why`).toBe(0)
    }
    expect(Object.keys(callers).sort()).toEqual(['core/boards/choice-same-ask.ts', 'core/human-inbox/user-kind-letter.ts', 'core/org/threads-store.ts', 'core/sessions/report-set.ts'])
    const store = src('core/org/threads-store.ts')
    // In the thread store, every write that hands him a card or rewords one waiting on him passes its input's kind.
    expect([...store.matchAll(/refuseNotWhole\(taskId, dry, (?:opts, true, input|door, false, rest, cur)\)/g)]).toHaveLength(3)
    expect([...store.matchAll(/(?<!function )\brefuseNotWhole\(/g)]).toHaveLength(3)
    // A turn end's ask lines are not read yet (the status side question cannot act on a refusal): when one is, name it here.
    expect(all.filter(({ f, s }) => f !== 'core/org/card-whole.ts' && /\bkindReadNow\(|\bkindAtDoor\(/.test(s) && f !== 'core/org/card-kind-read.ts').map((a) => a.f)).toEqual([])
  })

  it('no writer makes a card\'s summary out of its question', () => {
    // `reply: <something>.ask` or `reply: x ?? ask`: the write that showed him the question twice.
    const hits = all.flatMap(({ f, s }) => s.split('\n').filter((l) => /\breply:\s*[^,}]*\bask\b/.test(l) && !/^\s*(?:\/\/|\*)/.test(l)).map((l) => `${f}: ${l.trim().slice(0, 80)}`))
    // The one reader: a thread holding its task's ask leads with that question (thread-report-ask.ts withHeldAsk), with the ask's detail under it.
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatch(/^core\/org\/thread-report-ask\.ts: return \{ \.\.\.t, state: 'needs' as const, askId: ask\.id/)
    const held = all.find((a) => a.f === 'core/org/thread-report-ask.ts')!.s
    expect(held).toMatch(/reply: \[ask\.ask, more, reply\]\.filter\(Boolean\)/)
    // A decision line writes a summary only when it brings one.
    // With threads_reply_is_card on and no summary, the reply's own words above the line (its part), never the ask.
    const decision = all.find((a) => a.f === 'core/org/reply-card-decision.ts')!.s
    expect(decision).toMatch(/c\.summary\?\.trim\(\) \? \{ reply: c\.summary \} : part \? \{ reply: part, reply_is: 'reply' as const \} : summaryIsTheDecisions\(t\) \? \{\} : \{ reply: '' \}/)
    expect(decision).toMatch(/const part = replyIsCard && !c\.summary\?\.trim\(\) \? replyPartText\(c\.part\) : '';/)
  })

  it('every AskUserQuestion for the user reaches the check after the worker route, and every Board write does', () => {
    const session = all.find((a) => a.f === 'providers/claude-code-session.ts')!.s
    const route = session.slice(session.indexOf('private _routeQuestionOrAskUser('), session.indexOf('private _awaitUserDecision('))
    expect(route).toMatch(/if \(!routed\) \{[\s\S]*unclearUserQuestion\(sessionId, request\.input\)/)
    // The links hook stays a note: it never refuses (the leader answers a worker's question first).
    expect(all.find((a) => a.f === 'ops/link-check.ts')!.s).not.toMatch(/permissionDecision/)
    const writers = all.filter(({ s }) => /\b(?:setBoardHtml|editBoardHtml)\(/.test(s) && !/export async function (?:setBoardHtml|editBoardHtml)/.test(s)).map((a) => a.f)
    expect(writers).toEqual(['web/routes/board-v1.ts'])
    expect(all.find((a) => a.f === 'web/routes/board-v1.ts')!.s).toMatch(/unclearNewChoice\(/)
  })
})
