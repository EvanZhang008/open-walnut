/**
 * A task never settles another task's ask in the user's place without having seen what he wrote in
 * that task: an answer given without reading his words can contradict them.
 *
 *  1. The rule itself (user-spoke.ts): when the ask appeared, what counts as written since, and what
 *     counts as passing his words back.
 *  2. Where his words are read: a task's chat, and an Org node's Threads.
 *  3. Every path that settles an ask for the user, enumerated from the source: a NEW file that records
 *     an answer for him, or writes a task's report, fails here until it is listed with how it keeps the rule.
 *  4. What the caller reads back (the ops' outcomes).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-user-spoke-guard'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  askSinceOf, needsSinceOf, quoteWords, userSaidIn, userSaidLine, userSaidOf, userWordsIn, wordsNotPassedBack, LAST_WORDS_SHOWN,
  passesBack, quotesWord, wordsAfterQuote, UNPLACED_QUOTE_MS,
} from '../../../src/core/sessions/user-spoke.js'
import { fileThreadMessage } from '../../../src/core/org/threads-store.js'
import { getOp } from '../../../src/ops/registry.js'
import '../../../src/ops/work.js'
import '../../../src/ops/tasks.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
function srcFiles(dir = 'src'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...srcFiles(rel))
    else if (/\.(ts|tsx|mjs|cjs)$/.test(e.name)) out.push(rel)
  }
  return out
}
/** Code without comments, so a mention in a doc line is no path. */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const T0 = '2026-11-07T10:00:00.000Z'
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString()

beforeAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('when the ask appeared', () => {
  it('is the start of its run of asks, kept while each report asks, reset by any other state', () => {
    expect(needsSinceOf({ state: 'needs', at: at(5) }, null)).toBe(at(5))
    expect(needsSinceOf({ state: 'needs', at: at(5) }, { state: 'working', at: at(1) })).toBe(at(5))
    // Asked again, in the same or other words: still the first time it asked.
    expect(needsSinceOf({ state: 'needs', at: at(9) }, { state: 'needs', at: at(5), needs_since: at(2) })).toBe(at(2))
    // A new ask counts from its turn's end when its report was read later (the status question).
    expect(needsSinceOf({ state: 'needs', at: at(5), turn_ended_at: at(4) }, { state: 'working', at: at(1) })).toBe(at(4))
    // A report an older Walnut stored has no needs_since: the earlier of its times.
    expect(needsSinceOf({ state: 'needs', at: at(9) }, { state: 'needs', at: at(5), turn_ended_at: at(4) })).toBe(at(4))
    expect(needsSinceOf({ state: 'working', at: at(9) }, { state: 'needs', at: at(5), needs_since: at(2) })).toBeUndefined()
    expect(askSinceOf({ at: at(5), turn_ended_at: at(6) })).toBe(at(5))
    expect(askSinceOf(null)).toBeNull()
  })
})

describe('what he wrote since', () => {
  const words = [
    { at: at(1), text: 'first thought' }, { at: at(2), text: 'second' }, { at: at(3), text: 'third' }, { at: at(4), text: 'fourth' },
  ]
  it('since the ask: refused until passed back; before it: his last few, shown, never refused', () => {
    const since = userSaidOf(words, at(2))
    expect(since).toMatchObject({ spokeSince: true, words: [{ text: 'third' }, { text: 'fourth' }] })
    const before = userSaidOf(words, at(10))
    expect(before.spokeSince).toBe(false)
    expect(before.words).toHaveLength(LAST_WORDS_SHOWN)
    expect(wordsNotPassedBack(before, undefined)).toEqual([])
    // Unknown ask time: nothing counts as since (shown only).
    expect(userSaidOf(words, null).spokeSince).toBe(false)
  })

  it('passing back means quoting each message, case and punctuation aside', () => {
    const said = userSaidOf([{ at: at(3), text: 'Sail the Boats, count the lanterns!' }, { at: at(4), text: 'and ping Bob' }], at(2))
    expect(wordsNotPassedBack(said, undefined)).toHaveLength(2)
    expect(wordsNotPassedBack(said, 'The card reads sail the boats, count the lanterns.')).toEqual([{ at: at(4), text: 'and ping Bob' }])
    expect(wordsNotPassedBack(said, '"sail the Boats count the lanterns" then "And ping Bob"')).toEqual([])
    expect(wordsNotPassedBack(said, 'He agreed with us.')).toHaveLength(2)
    // A short message stands as whole words: "ok" is not passed back by "took".
    const ok = userSaidOf([{ at: at(3), text: 'ok' }], at(2))
    expect(wordsNotPassedBack(ok, 'It took a while')).toHaveLength(1)
    expect(wordsNotPassedBack(ok, 'He said "ok".')).toEqual([])
    // Spacing and width aside: "\u6253\u5f00LED" passed back as "\u6253\u5f00 \uff2c\uff25\uff24".
    const cjk = userSaidOf([{ at: at(3), text: '\u6253\u5f00LED\uff0c\u7ed9\u82b1\u6d47\u6c34' }], at(2))
    expect(wordsNotPassedBack(cjk, '\u4ed6\u8bf4\uff1a\u6253\u5f00 \uff2c\uff25\uff24\uff0c\u7ed9\u82b1\u6d47\u6c34')).toEqual([])
    expect(wordsNotPassedBack(cjk, '\u4ed6\u540c\u610f\u4e86')).toHaveLength(1)
    // A picture with no words asks nothing to quote.
    expect(wordsNotPassedBack(userSaidOf([{ at: at(3), text: '' }], at(2)), undefined)).toEqual([])
  })

  it('reads as one line each, with the time', () => {
    expect(quoteWords([{ at: at(3), text: 'water  the\nbeds' }])).toBe('2026-11-07 10:03 UTC: "water the beds"')
    expect(userSaidLine(userSaidOf([{ at: at(3), text: 'go' }], at(2)))).toContain('since it asked')
    expect(userSaidLine(userSaidOf([{ at: at(1), text: 'go' }], at(2)))).toContain('before it asked')
    expect(userSaidLine(userSaidOf([], at(2)))).toBe('')
  })
})

describe('his words newer than the ones a caller quotes', () => {
  const inTask = [
    { at: at(1), text: 'blue sails, only' },
    { at: at(30), text: 'The lighthouse model has a green lamp above the second paper step' },
    { at: at(31), text: 'one tray, then seven paper boats' },
  ]
  it('a quote placed in the task: every later message of his counts, quoted ones aside', () => {
    const r = wordsAfterQuote(inTask, [], 'The card reads "blue sails, only".', Date.parse(at(40)))!
    expect(r.quotedAt).toBe(at(1))
    expect(r.after.map((w) => w.text)).toEqual([inTask[1].text, inTask[2].text])
    // Quoting the newest instead: nothing after it.
    expect(wordsAfterQuote(inTask, [], '"one tray, then seven paper boats"', Date.parse(at(40)))!.after).toEqual([])
  })
  it('a fragment that is most of a message places it too, in the caller\'s own record as well (a VP\'s thread)', () => {
    const vp = [{ at: at(20), text: '\u84dd\u8272lighthouse\u6a21\u578b' }]
    const r = wordsAfterQuote(inTask, vp, 'the card: "\u84dd\u8272 lighthouse"', Date.parse(at(40)))!
    expect(r.quotedAt).toBe(at(20))
    expect(r.after).toHaveLength(2)
    expect(quotesWord(inTask[1], 'no')).toBe(false)
  })

  it('a newer message that only mentions the old words is no source of them, and must be passed back', () => {
    const words = [
      { at: at(1), text: 'blue sails, only' },
      { at: at(30), text: 'The model card has a line, blue sails, only: fold the green paper boat now' },
    ]
    expect(quotesWord(words[1], '"blue sails, only"')).toBe(false)
    const r = wordsAfterQuote(words, [], '"blue sails, only"', Date.parse(at(40)))!
    expect(r.quotedAt).toBe(at(1))
    expect(r.after.map((w) => w.text)).toEqual([words[1].text])
    expect(passesBack(words[1], '"blue sails, only"')).toBe(false)
  })

  it('words he repeated later never hide what he wrote between: the earliest source places it', () => {
    const words = [
      { at: at(1), text: 'keep the snapshots' }, { at: at(10), text: 'delete them all after all' }, { at: at(20), text: 'keep the snapshots' },
    ]
    const r = wordsAfterQuote(words, [], 'keep the snapshots', Date.parse(at(40)))!
    expect(r.quotedAt).toBe(at(1))
    expect(r.after.filter((w) => !passesBack(w, 'keep the snapshots')).map((w) => w.text)).toEqual(['delete them all after all'])
  })
  it('a quote placed nowhere: his recent messages in the task may be newer; old ones are not asked for', () => {
    const r = wordsAfterQuote(inTask, [], 'words from a call we had', Date.parse(at(40)))!
    expect(r.quotedAt).toBeNull()
    expect(r.after).toHaveLength(LAST_WORDS_SHOWN)
    const later = Date.parse(at(40)) + UNPLACED_QUOTE_MS + 60_000
    expect(wordsAfterQuote(inTask, [], 'words from a call we had', later)!.after).toEqual([])
  })
  it('no quote: no such rule', () => {
    expect(wordsAfterQuote(inTask, [], undefined)).toBeNull()
    expect(wordsAfterQuote(inTask, [], '  ')).toBeNull()
  })
})

describe('where his words are read', () => {
  it('an Org node: its Threads', async () => {
    await fileThreadMessage('mlead-0001', { text: 'discuss before doing', images: [], via: 'chat', newThreadId: 'th-aaaaaa000001', messageId: 'tm-aaaaaa000001', at: at(3), lang: 'en' } as never)
    expect(await userWordsIn({ id: 'mlead-0001', org_role: 'lead' })).toEqual([{ at: at(3), text: 'discuss before doing' }])
  })
  it('a task whose same ask is folded under it: its words count too', async () => {
    await fsp.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true })
    await fsp.writeFile(path.join(WALNUT_HOME, 'user-asks', 'mtask-0003.json'), JSON.stringify({
      version: 1, taskId: 'mtask-0003', asks: [{ id: 'ua-00000003', at: at(6), text: 'do it after the freeze', via: 'chat', state: 'open' }],
    }))
    const holder = { id: 'mtask-0002', status_report: { state: 'needs', ask: 'Merge it?', at: at(5) } } as never
    const folded = { id: 'mtask-0003', status_report: { state: 'needs', ask: 'Merge it?', at: at(5) }, user_status: { state: 'waiting', sameAsk: { id: 'mtask-0002' } } } as never
    expect(await userSaidIn(holder)).toMatchObject({ spokeSince: false })
    expect(await userSaidIn(holder, [holder, folded])).toMatchObject({ spokeSince: true, words: [{ text: 'do it after the freeze' }] })
  })
  it('any other task: its chat (user-asks.ts); a plugin\'s own task has none', async () => {
    await fsp.mkdir(path.join(WALNUT_HOME, 'user-asks'), { recursive: true })
    await fsp.writeFile(path.join(WALNUT_HOME, 'user-asks', 'mtask-0001.json'), JSON.stringify({
      version: 1, taskId: 'mtask-0001', asks: [{ id: 'ua-00000001', at: at(3), text: 'water the beds', via: 'chat', state: 'open' }],
    }))
    expect(await userWordsIn({ id: 'mtask-0001' })).toEqual([{ at: at(3), text: 'water the beds' }])
    expect(await userWordsIn({ id: 'mtask-0001', plugin_only: 'x' } as never)).toEqual([])
  })
})

describe('every path that settles an ask for the user reads his words first', () => {
  // A file that records an answer in his place, or writes a task's report (which can take an ask off
  // Needs you), and how it keeps the rule. A new one fails until it is listed here.
  const SETTLES = /(?:^|[^.\w])(?:ask_answered|asks_answered|status_report)\s*[:,}]/m
  const PATHS: Record<string, (c: string) => void> = {
    // answers_ask: his words are read and checked before the answer is shaped or recorded.
    'src/core/sessions/ask-answer.ts': (c) => {
      expect(c).toMatch(/export async function prepareAskAnswer[\s\S]*?settleCheck\([\s\S]*?if \(check\?\.refusal\) throw new AskAnswerError\('user_spoke_since'[\s\S]*?askAnswerLine\([\s\S]*?ask_answered:/)
    },
    // A lead's line over the task's: checked when it takes the ask away, and stamped with when it asked.
    'src/core/sessions/report-set.ts': (c) => {
      expect(c).toMatch(/needsSinceOf\([\s\S]*?by\.startsWith\('task:'\)[\s\S]*?settleCheck\([\s\S]*?if \(check\?\.refusal\) throw new ReportChangeError\(check\.refusal, 'user_spoke_since'[\s\S]*?status_report: withoutAnswered\(withoutTaken\(withTakenCarried\(stored, cur\.status_report, task\.status_report\), /)
    },
    // Taking an answer back settles nothing for him: it only removes the recorded answer, so his ask returns, on the report too where the answer took it off.
    'src/core/sessions/ask-withdraw.ts': (c) => {
      expect(c.match(/status_report\s*:[^\n]*/g)).toEqual([expect.stringMatching(/^status_report: takenAgain\(cur\.status_report, waited\) \}/)])
      expect(c).toMatch(/asks_answered: kept\.length \? kept : null/)
      expect(c).not.toMatch(/answers_ask|ask_answered: answer\b/)
    },
    // A task's own ask taken off its report only for the thread of its own that asks the same
    // decision in needs (threads_reply_tag): nothing is settled for him, the decision still waits on
    // him there, so none of his words can go unread. Judged in the write against the report as it
    // is then, and stamped (the decision kept as last_ask), so the same ask asked again keeps its id.
    // The report taken off is that very report, at most given the id the card holds for the question (asCard).
    'src/core/org/thread-report-ask.ts': (c) => {
      expect(c).toMatch(/export async function askNowOnThread[\s\S]*?const on = decisionOn\([\s\S]*?held = on\?\.card;[\s\S]*?if \(!on \|\| !held\) return false[\s\S]*?updateTaskRaw\(taskId, \(cur\) => \{[\s\S]*?cur\.status_report\?\.ask !== was\.ask\) return null[\s\S]*?const asked = asCard\(cur\.status_report\);[\s\S]*?status_report: takenOff\(stampSaidDecision\(withoutOwnAsk\(asked\), asked\), asked, held\.id, /)
      // Only a thread that waits on him for a decision of the task's own (never closed, moved or a pointer);
      // which decision a card carries is read in card-decision.ts (split from this file, 2026-12-15).
      expect(c).toMatch(/import \{[^}]*\bdecisionOn\b[^}]*\} from '\.\/card-decision\.js'/)
      const cards = read('src/core/org/card-decision.ts')
      // asksHim lives in ask-alike.ts beside the brake that reads it (review round 2, N1); card-decision.ts takes it from there.
      expect(read('src/core/org/ask-alike.ts')).toMatch(/const asksHim = \(t: OrgThread\): boolean => !t\.closed && !t\.movedTo && !t\.askOwner && asksDecision\(t\)/)
      expect(cards).toMatch(/import \{[^}]*\basksHim\b[^}]*\} from '\.\/ask-alike\.js'/)
      // The same decision only by the id the thread holds for certain, or the same words exactly (since 2026-12-15: never by likeness of words).
      expect(cards).toMatch(/export function decisionOn[\s\S]*?threads\.filter\(\(t\) => asksHim\(t\) && !asideNotByHim\(t, now\)\)[\s\S]*?asked\.find\(\(\{ card, as \}\) => holdsDecisionId\(as, ask\.id\) && [^\n]*\?\? asked\.find\(\(\{ as \}\) => sameDecisionExactly\(threadWords\(as\), ask\)\)/)
      expect(c + cards).not.toMatch(/const sameAsThread =/)
      // One rule for a card and another place (ask-id-words.ts): the id read through shownAskId (a mark of the older form still holds there; the merge reads certainAskId).
      expect(read('src/core/org/ask-id-words.ts')).toMatch(/export function holdsDecisionId[\s\S]*?const own = shownAskId\(t\);/)
      // The ask a card took, brought back (askTakenBack) only on the report it was taken from, asking
      // nothing; and only when no word of his came (his message on a card of the task, his input to its
      // session, his close), read before the write (ask-taken.ts).
      // A word of his that names another decision is that one's answer, never this one's (sessions/person-inputs.ts).
      // With several taken, his word is judged per decision (ask-taken.ts hisWordOn, inputAnswers), and
      // one his word settled leaves the chain in the same write, also while the report asks another question.
      expect(c).toMatch(/export async function askTakenBack[\s\S]*?now\.at !== was\.at \|\| !askTakenOf\(now\) \|\| \(back && \(asksOwnAsk\(now\) \|\| !stillTaken\(now, back\)\)\)\) return null[\s\S]*?status_report: takenAskedBack\(now, back, settled, /)
      const taken = code('src/core/org/ask-taken.ts')
      expect(taken).toMatch(/export function takenAskHeld[\s\S]*?const since = Date\.parse\(taken\.asked_at \?\? r\.at\)[\s\S]*?closedOnHisWord\(card\)[\s\S]*?const alone = !asks && all\.length === 1 && !taken\.next_at[\s\S]*?hisOwnMessage\(m\) && Date\.parse\(m\.at\) >= since && \(mine\.has\(t\.id\) \|\| speaksTo\(t, m, reportQuestionIds\(taken\.ask\)\)\)\)\)\s*: hisWordOn\(taken, all, threads, card, since, asks \? r\.ask_id : undefined\)\) return 'his_word'/)
      expect(taken).toMatch(/export async function askAgainIfCardLeft[\s\S]*?takenAskHeld\(task, list, taken\)[\s\S]*?heSpokeSince\(task\.id, taken, was\.at, list\)[\s\S]*?if \(held === 'his_word' \|\| held === 'his_close' \|\| held === 'its_close'\) settled\.push\(taken\)[\s\S]*?else if \(held === null\) back \?\?= taken[\s\S]*?askTakenBack\(task\.id, was, back, settled, unnamed\)/)
      expect(read('src/core/ask-decision.ts')).toMatch(/export const sameDecision = [\s\S]*?isDecisionId\(a\.id\) && isDecisionId\(b\.id\) \? a\.id\.toLowerCase\(\) === b\.id\.toLowerCase\(\) : askedInWords\(a\.ask, b\.ask\)/)
    },
    // A question the report asked before is what it asks again, by its id. Nothing is settled for him: the one it asked goes beside, unless
    // he ended it (askFactsOf), and what he did about either is kept under the id that stays.
    'src/core/org/ask-named-again.ts': (c) => {
      expect(c).toMatch(/await askFactsOf\(task, own[\s\S]*?const beside = same \|\| !over \? own : undefined;[\s\S]*?cur\.status_report\?\.at !== r\.at/)
      expect(c).toMatch(/asks_answered: cur\.asks_answered\.map\(its\)/)
    },
    // A refused close: a question the report asks beside its own moves to the hold in the same write, and leaves the report only
    // once the hold asks it. Nothing is settled for him.
    'src/core/sessions/owed-to-user.ts': (c) => {
      expect(c.match(/status_report\s*:[^\n]*/g)).toEqual([expect.stringMatching(/^status_report: withoutTaken\(out\.status_report \?\? r!, q\.ask_id\) \} : out;/)])
      expect(c).toMatch(/function leftToHold\([\s\S]*?stillAsked\(out\.result_report, [\s\S]*?return next\.result_report \? \{/)
      expect(c).not.toMatch(/ask_answered\s*:|asks_answered\s*:/)
    },
    // The task's own report: stamped with when it began asking, so a reworded ask keeps the time.
    'src/core/sessions/status-question.ts': (c) => {
      expect(c).toMatch(/needsSinceOf\(report, prev\)[\s\S]*?needs_since: needsSince[\s\S]*?status_report: withoutAnswered\(withoutTaken\(withTakenCarried\(stored, cur\.status_report, prev\), /)
    },
  }

  it('the list is complete', () => {
    const found = srcFiles().filter((f) => SETTLES.test(code(f)))
    expect(found.sort()).toEqual(Object.keys(PATHS).sort())
  })
  for (const [file, check] of Object.entries(PATHS)) it(file, () => check(code(file)))

  it('both gates refuse with the same code and the words quoted', () => {
    expect(code('src/core/sessions/session-send-core.ts')).toContain("'user_spoke_since'")
    expect(code('src/core/sessions/user-spoke.ts')).toMatch(/export function userSpokeMessage[\s\S]*?quoteWords\(said\.words\)/)
    // The one check: his words read (folds too), and a refusal unless each is passed back.
    expect(code('src/core/sessions/user-spoke.ts')).toMatch(/export async function settleCheck[\s\S]*?openAskOf\([\s\S]*?userSaidIn\(target, everything, opts\.picked\?\.since\)[\s\S]*?if \(wordsNotPassedBack\(said, userWords\)\.length\) return \{ said, refusal: userSpokeMessage\(/)
    // ...and his words newer than the ones it quotes, placed against the caller's own record too.
    expect(code('src/core/sessions/user-spoke.ts')).toMatch(/export async function settleCheck[\s\S]*?wordsAfterQuoteIn\(target, callerTaskId, userWords, everything\)[\s\S]*?refusal: userSpokeAfterQuoteMessage\(/)
    expect(code('src/core/sessions/user-spoke.ts')).toMatch(/async function wordsAfterQuoteIn[\s\S]*?for \(const t of \[target, \.\.\.folded\]\) inTask\.push/)
  })

  it('every task PATCH route checks a phase write by another task', () => {
    const ROUTE = /(?:\.patch\('\/tasks\/:id',|tasksRouter\.patch\('\/:id',)/
    const routes = srcFiles('src/web/routes').filter((f) => ROUTE.test(code(f)))
    expect(routes.sort()).toEqual(['src/web/routes/api-v1.ts', 'src/web/routes/tasks.ts'])
    for (const f of routes) {
      const body = code(f).split(ROUTE)[1].split(/\n\}\)\n/)[0]
      expect(body, f).toMatch(/admitPhaseByOther\([\s\S]*?'user_spoke_since'[\s\S]*?updateTask\(/)
    }
    expect(code('src/core/sessions/user-spoke.ts')).toMatch(/export async function admitPhaseByOther[\s\S]*?settleCheck\(/)
  })

  it('every close goes through the hold, which names his words and holds again after he wrote', () => {
    expect(code('src/core/sessions/owed-to-user.ts')).toMatch(/export async function admitSessionClose[\s\S]*?userSaidIn\([\s\S]*?wroteSinceHold[\s\S]*?userSaidLine\(said\)/)
  })

  it('a plain message to a task that still asks shows his words with the ask', () => {
    expect(code('src/core/sessions/session-send-core.ts')).toMatch(/async function openAskBelow[\s\S]*?userSaidIn\(/)
  })

  it('the daemon\'s offline host never settles one: answers_ask needs the server', () => {
    expect(code('src/providers/offline-host-core.ts')).toMatch(/args\.answers_ask === true\) return needsServer\(/)
  })
})

describe('what the caller reads back', () => {
  const said = { askSince: at(2), spokeSince: true, words: [{ at: at(3), text: 'water the beds' }] }
  it('task_send answers_ask: delivered or recorded, his words are in the outcome', () => {
    const op = getOp('task_send')!
    for (const delivery of ['queued', 'recorded']) {
      const out = op.mapResult!({ body: { delivery, notWoken: 'stopped', targetTaskId: 'mtask-0001', userSaid: said }, args: { to: 'mtask-0001', answers_ask: true } } as never) as Record<string, unknown>
      expect(String(out.outcome), delivery).toContain('"water the beds"')
    }
  })
  it('task_report_set: his words are in the outcome', async () => {
    const op = getOp('task_report_set')!
    const call = (async () => ({ task: { id: 'mtask-0001', title: 'Shelf labels' }, phase: null, userSaid: said })) as never
    const out = await op.handler!({ id: 'mtask-0001', report: { state: 'working' } }, call) as Record<string, unknown>
    expect(String(out.outcome)).toContain('"water the beds"')
  })
  it('both ops name the refusal and how to pass his words back', () => {
    expect(code('src/ops/work.ts')).toContain('409 user_spoke_since')
    expect(code('src/ops/tasks.ts')).toContain('user_words: z.string()')
  })
})

describe('an ask only the user approves stands on his words in Walnut\'s record', () => {
  it('every user_words gate in ask-answer.ts checks the record, never the length of the words', () => {
    const c = code('src/core/sessions/ask-answer.ts')
    // A length rule would refuse a short real message and pass a long made-up line.
    expect(c).not.toMatch(/words\.length\s*<\s*\d+/)
    const gates = c.match(/new AskAnswerError\('user_words'/g) ?? []
    const checked = c.match(/verifyUsersWords\(/g) ?? []
    expect(gates.length).toBeGreaterThan(0)
    expect(checked.length).toBe(gates.length)
    // Found, his words go to the task with the answer.
    expect(c).toMatch(/usersWordsLine\(usersWords\)/)
  })
  it('only the close rule reads one whole sentence of his as his words: every other caller keeps the whole-message rule', () => {
    // A sentence of his is enough to settle "close this task?", never a decision of his kinds (spending, a send).
    const files: string[] = []
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name)) files.push(p) } }
    walk(path.join(__dirname, '../../../src'))
    const argsOf = (src: string, at: number): string[] => {
      const out: string[] = []; let depth = 0, cur = ''
      for (let i = at; i < src.length; i++) {
        const ch = src[i]
        if ('([{'.includes(ch)) { depth++; if (depth === 1 && ch === '(') continue }
        if (')]}'.includes(ch)) { depth--; if (depth === 0) { if (cur.trim()) out.push(cur.trim()); return out } }
        if (ch === ',' && depth === 1) { out.push(cur.trim()); cur = ''; continue }
        cur += ch
      }
      return out
    }
    const named: string[] = []
    let calls = 0
    for (const f of files) {
      const c = fs.readFileSync(f, 'utf8')
      for (const m of c.matchAll(/(?<!function )\bverifyUsersWords\(/g)) {
        calls++
        const args = argsOf(c, m.index! + 'verifyUsersWords'.length)
        if (args.length >= 8 && args[7] !== "'most'") named.push(`${path.relative(path.join(__dirname, '../../..'), f)}: ${args[7]}`)
      }
    }
    expect(calls).toBeGreaterThanOrEqual(4)
    // What cannot be undone, a private task let out, takes the whole message and no less.
    expect(named.sort()).toEqual([
      "src/core/org/cited-words.ts: 'sentence'", "src/core/private-tasks/release-consent.ts: 'whole'", "src/core/transfer/private-consent.ts: 'whole'",
    ])
  })
  it('the check reads his words after the ask, from the task, the caller and threads linked to the task', () => {
    const c = code('src/core/sessions/user-spoke.ts')
    expect(c).toMatch(/async function hisWordsAbout[\s\S]*?userOwnWordsIn\(t\)[\s\S]*?linkedThreadWords\(n\.id, target\.id\)/)
    expect(c).toMatch(/export async function verifyUsersWords[\s\S]*?hisWordsAbout\([\s\S]*?QUOTES\[match\]\(w, given\)[\s\S]*?Date\.parse\(f\.w\.at\) > sinceMs/)
    // Only threads about the task, and never a message an agent filed there.
    expect(c).toMatch(/async function linkedThreadWords[\s\S]*?\(t\.tasks \?\? \[\]\)\.includes\(taskId\)[\s\S]*?m\.via !== 'import'/)
    // The time is the decision's own (ask_since), stamped by both report writers.
    expect(code('src/core/sessions/ask-answer.ts')).toMatch(/async function askPutAt[\s\S]*?decisionSinceOf\(asked\)/)
    for (const f of ['src/core/sessions/status-question.ts', 'src/core/sessions/report-set.ts']) expect(code(f), f).toMatch(/askStamped\([\s\S]*?askSinceStamp\(/)
  })
})

describe('quoting his message for an ask only he approves', () => {
  it('is his whole message, or most of it, never his short word inside a longer line', async () => {
    const { quotesHisMessage, askSinceStamp } = await import('../../../src/core/sessions/user-spoke.js')
    const w = (text: string) => ({ at: T0, text })
    expect(quotesHisMessage(w('labesl'), 'labesl')).toBe(true)
    expect(quotesHisMessage(w('labesl'), 'He wrote "labesl" in the thread')).toBe(true)
    expect(quotesHisMessage(w('no'), 'no lantern sits on the second boat')).toBe(false)
    expect(quotesHisMessage(w('ok'), 'ok')).toBe(true)
    expect(quotesHisMessage(w('yes repair the bench and the old bed too'), 'yes repair the bench and the old bed')).toBe(true)
    expect(quotesHisMessage(w('yes repair the bench and the old bed too, and then tell everyone about the change tonight'), 'yes repair')).toBe(false)
    // The decision's start: kept while the same decision (ask_id) is asked, reset by a new one.
    const prev = { state: 'needs' as const, ask: 'A or B?', ask_id: 'ask-1', at: at(5), ask_since: at(1) }
    expect(askSinceStamp({ state: 'needs', ask: 'A or B, again?', ask_id: 'ask-1', at: at(9) }, prev)).toBe(at(1))
    expect(askSinceStamp({ state: 'needs', ask: 'Paint it?', ask_id: 'ask-2', at: at(9) }, prev)).toBe(at(9))
  })
})
