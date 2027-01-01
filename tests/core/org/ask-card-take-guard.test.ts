/**
 * The class guard of one decision asked in two places when a card of the task's own session asks the
 * task's own question (src/core/org/thread-report-ask.ts keepAskOnThread, ownCardAsks; 2026-12-16, a QA
 * trial with a real session, 5 rounds of 27): the take was judged by the words the task's status
 * showed, and a status that reads the question as a standing ask (its report from before the phase's
 * last move) shows it with no choices and under its words' hash, so even a card asking the same
 * question with the same choices word for word read as a decision of its own: the card kept an `ak-`
 * id, the report kept asking, and his request card kept the Needs you row. The e2e is
 * tests/e2e/task-ask-card-takes-standing-ask.test.ts.
 *
 * The rule (card-decision.ts needsThreadOf, the one-decision rule): a card is the report's decision
 * only when it holds the decision's id for certain, or asks the report's own question with its
 * choices word for word, whatever the status shows; a card whose words are only alike joins nothing.
 * The take runs at every door:
 *  - Every way a card that asks is written goes through the one write of a threads file
 *    (threads-store.ts mutateThreads; no other writer: tests/core/org/thread-needs-push-guard.test.ts),
 *    which emits the change event the status sync re-derives the task on; that derive's
 *    keepAskOnThread runs the take before any check of the status's own shape.
 *  - Every comparison of a decision with a card (needsThreadOf) under src/ is listed in COMPARES with the
 *    words it compares by; a new one fails until it names them, and each names words that carry the
 *    decision whole (the report's, the taken ask's, or a task ask holding `asked`).
 *
 * Invented garden data.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-card-take-guard'))

import { askNotHisNow, ownCardAsks, placeAsk, reportAskOf, taskAskWords, type TaskAsk } from '../../../src/core/org/thread-report-ask.js'
import { needsThreadOf, putUpByTask, reportWords } from '../../../src/core/org/card-decision.js'
import { emptyThreads, enteredNeeds, fileMessage, openThread, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { StatusReport } from '../../../src/core/user-status.js'

const ROOT = path.resolve(__dirname, '../../..')
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const TASK = 'task-garden-1'
const OWN = `task:${TASK}` as const
const T = (min: number) => new Date(Date.parse('2026-12-16T08:00:00Z') + min * 60_000).toISOString()
const KIND = { user_kind: 'user_own', user_kind_why: 'It is his own garden' } as const
const ASK = 'Which bed do the squash of row 4 go in: the south bed or the east bed?'
const REWORDED = 'Pick a bed for the row 4 squash: south or east? I recommend the south bed.'
const BEDS = ['South bed', 'East bed']
const report: StatusReport = {
  state: 'needs', ask: ASK, ask_id: 'ask-sq4bed', ask_kind: 'single', ask_options: BEDS.map((label, i) => ({ id: `o${i + 1}`, label })), at: T(0),
}
/** The card the task's own session put in needs for the same decision, word for word. */
const card = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-sq4card1', title: 'Squash bed', state: 'needs', createdAt: T(5), updatedAt: T(5), by: OWN, reply: ASK, askId: 'ak-0a1b2c3d4e',
  options: BEDS.map((label) => ({ label })), messages: [], ...over,
})
/** His request card, holding the place of the task's question. */
const request = (): OrgThread => ({
  id: 'th-sq4req01', title: 'Plant out the squash', state: 'working', createdAt: T(-60), updatedAt: T(-59), by: 'human',
  messages: [{ id: 'tm-sq4req01', at: T(-60), text: 'Please plant out the squash this week.', via: 'chat' }], reportAsk: { id: 'ask-sq4bed', at: T(1) },
})


describe('a card is judged against the decision as the report asks it', () => {
  it("the task's own card asking the report's question and choices word for word is its decision; another session's card never takes it", () => {
    expect(ownCardAsks(TASK, [request(), card()], report)).toBe(true)
    // Case and spaces aside.
    expect(ownCardAsks(TASK, [request(), card({ reply: `  ${ASK.toUpperCase()} ` })], report)).toBe(true)
    expect(ownCardAsks(TASK, [request(), card({ by: 'task:lead-1' })], report)).toBe(false)
    expect(ownCardAsks(TASK, [request(), card({ by: 'human' })], report)).toBe(false)
    // A card holding the report's id for certain is its decision whatever its words.
    expect(ownCardAsks(TASK, [card({ reply: REWORDED, askId: 'ask-sq4bed' })], report)).toBe(true)
    // A report that asks nothing, or folded its ask under another task's, takes nothing.
    expect(ownCardAsks(TASK, [card()], { state: 'working', at: T(0) })).toBe(false)
    expect(ownCardAsks(TASK, [card()], { ...report, same_as: 'task-garden-2' })).toBe(false)
  })

  it('a standing ask (no choices, its words hash as its id) is compared by the report it stands for', () => {
    // The status's item of QA's bad rounds: its words, no choices (action-needed.ts ownItemOf).
    const standing: TaskAsk = { id: 'ask:1sq4bed', ask: ASK }
    // As main compared it: the card read as another decision.
    expect(needsThreadOf([card()], taskAskWords(standing))).toBeNull()
    // As keepAskOnThread builds it now: the report's decision id and the decision whole.
    const reported = reportAskOf(report)!
    expect(reported.asked).toEqual({ id: 'ask-sq4bed', ask: ASK, options: BEDS })
    expect(needsThreadOf([card()], taskAskWords({ ...standing, id: reported.id, asked: reported.asked }))?.id).toBe('th-sq4card1')
    // A summary cut short (user-status.ts ASK_SUMMARY_MAX) is compared whole too.
    expect(needsThreadOf([card()], taskAskWords({ id: reported.id, ask: 'Which bed do the squash…', asked: reported.asked }))?.id).toBe('th-sq4card1')
  })

  it('words only alike join nothing: in other words, other buttons, another subject, another crop', () => {
    const words = (r: StatusReport) => taskAskWords({ id: 'ask:1hash', ask: r.ask!, asked: reportAskOf(r)!.asked })
    // The same decision in other words with the same choices: alike, never joined.
    const reworded = card({ reply: REWORDED })
    expect(ownCardAsks(TASK, [reworded], report)).toBe(false)
    expect(needsThreadOf([reworded], words(report))).toBeNull()
    // The same buttons Yes and No on an unrelated question: another decision, both ways.
    const yesNo = [{ label: 'Yes' }, { label: 'No' }]
    const compost: StatusReport = { state: 'needs', ask: 'Shall I order more compost for the beds?', ask_id: 'ask-compost1', ask_kind: 'single', ask_options: [{ id: 'o1', label: 'Yes' }, { id: 'o2', label: 'No' }], at: T(0) }
    const nets = card({ reply: 'Shall I net the strawberries this week?', options: yesNo })
    expect(ownCardAsks(TASK, [nets], compost)).toBe(false)
    expect(needsThreadOf([nets], words(compost))).toBeNull()
    // The same ones in another order: the same decision (2026-12-27).
    const turned = card({ options: [...BEDS].reverse().map((label) => ({ label })) })
    expect(ownCardAsks(TASK, [turned], report)).toBe(true)
    expect(needsThreadOf([turned], words(report))?.id).toBe(turned.id)
    // One button more, or one fewer: not word for word.
    for (const options of [[...BEDS, 'North bed'], ['South bed']]) {
      const other = card({ options: options.map((label) => ({ label })) })
      expect(ownCardAsks(TASK, [other], report), options.join()).toBe(false)
      expect(needsThreadOf([other], words(report)), options.join()).toBeNull()
    }
    // The same buttons on the same question about another crop, reworded or not: another decision.
    for (const reply of ['Which bed do the beans of row 4 go in: the south bed or the east bed?', 'Pick a bed for the row 4 beans: south or east? I recommend the south bed.']) {
      expect(ownCardAsks(TASK, [card({ reply })], report), reply).toBe(false)
      expect(needsThreadOf([card({ reply })], words(report)), reply).toBeNull()
    }
    // So the place stays on his request card: the decision is never asked nowhere.
    for (const other of [reworded, nets, card({ reply: 'Which bed do the beans of row 4 go in: the south bed or the east bed?' })]) {
      const placed = placeAsk({ version: 1, taskId: TASK, threads: [request(), other] }, reportAskOf(other === nets ? compost : report)!, T(6))
      expect(placed.threads.find((t) => t.id === 'th-sq4req01')?.reportAsk?.id, other.reply).toBe(other === nets ? 'ask-compost1' : 'ask-sq4bed')
    }
  })

  it("the place rule keeps no place beside a card that carries the report's decision word for word", () => {
    const placed = placeAsk({ version: 1, taskId: TASK, threads: [request(), card({ by: 'task:lead-1' })] }, reportAskOf(report)!, T(6))
    expect(placed.threads.find((t) => t.id === 'th-sq4req01')?.reportAsk).toBeUndefined()
  })
})

/** Each way the model writes a card that asks, made through the model itself, by the task's own session. */
const WAYS: Record<string, () => { before: ThreadsFile; after: ThreadsFile; id: string }> = {
  'thread_create into needs (openThread)': () => {
    const before = emptyThreads(TASK)
    const r = openThread(before, { title: 'Squash bed', text: 'The squash of row 4 are ready to go out.', from: 'node', state: 'needs', reply: ASK, options: BEDS.map((label) => ({ label, detail: `I plant them in the ${label.toLowerCase()} today` })), ...KIND }, OWN, T(5))
    return { before, after: r.file, id: r.thread.id }
  },
  'thread_update into needs (updateThread)': () => {
    const before = fileMessage(emptyThreads(TASK), { text: 'How are the squash doing?', via: 'chat', at: T(1) }).file
    const id = before.threads[0].id
    return { before, after: updateThread(before, id, { state: 'needs', reply: ASK, options: BEDS.map((label) => ({ label, detail: `I plant them in the ${label.toLowerCase()} today` })), ...KIND }, OWN, T(5)).file, id }
  },
  'a reopen into needs (updateThread reopen)': () => {
    const asked = fileMessage(emptyThreads(TASK), { text: 'How are the squash doing?', via: 'chat', at: T(1) }).file
    const id = asked.threads[0].id
    const before = { ...asked, threads: asked.threads.map((t) => ({ ...t, closed: { how: 'dropped' as const, at: T(2), by: OWN } })) }
    return { before, after: updateThread(before, id, { reopen: true, state: 'needs', reply: ASK, options: BEDS.map((label) => ({ label, detail: `I plant them in the ${label.toLowerCase()} today` })), ...KIND }, OWN, T(5)).file, id }
  },
}

describe('every way a card that asks is written reaches the take', () => {
  for (const [way, make] of Object.entries(WAYS)) {
    it(`${way}: the card enters needs, put up by the task's own session, and the take is due`, () => {
      const { before, after, id } = make()
      const entered = enteredNeeds(before, after)
      expect(entered.map((t) => t.id), way).toEqual([id])
      expect(putUpByTask(entered[0], TASK), way).toBe(true)
      expect(ownCardAsks(TASK, after.threads, report), way).toBe(true)
    })
  }

  it('the one write of a threads file emits the change the status sync re-derives the task on', () => {
    const store = code(readFileSync(path.join(ROOT, 'src/core/org/threads-store.ts'), 'utf8'))
    const body = store.slice(store.indexOf('async function mutateThreads'), store.indexOf('export async function writeThreadsFor'))
    expect(body).toContain('if (identity && !told) emit({ taskId, ...identity })')
    expect(store).toMatch(/bus\.emit\(EventNames\.ORG_THREADS_CHANGED/)
    const sync = code(readFileSync(path.join(ROOT, 'src/core/user-status-sync.ts'), 'utf8'))
    const onChange = sync.slice(sync.indexOf('case EventNames.ORG_THREADS_CHANGED:'))
    expect(onChange.slice(0, 600)).toContain('markNow(d.taskId)')
  })

  it('the derive runs the take before every gate on the status\'s own shape', () => {
    const src = code(readFileSync(path.join(ROOT, 'src/core/org/thread-report-ask.ts'), 'utf8'))
    const keep = src.slice(src.indexOf('export async function keepAskOnThread'), src.indexOf('export async function askTakenBack'))
    const take = keep.indexOf('ownCardAsks(task.id, await read(), task.status_report) && await askNowOnThread(task.id, (t) => putUpByTask(t, task.id))')
    expect(take).toBeGreaterThan(0)
    expect(take).toBeLessThan(keep.indexOf("'status_behind'"))
  })
})

/** Every comparison of a decision with the cards under src/, per file, with the words it compares by. */
const COMPARES: Record<string, Array<{ what: string; re: RegExp }>> = {
  'src/core/org/thread-report-ask.ts': [
    { what: 'hisWordsTo: a card that asks the question now has read his words, by the words the caller asks it in', re: /since === null && decisionOn\(threads, \{ \.\.\.q, heard: true \}\)/ },
    { what: 'placeAsk: no place beside a card that carries the task ask', re: /if \(ask && needsThreadOf\(file\.threads, taskAskWords\(ask\)\)\) ask = null;/ },
    { what: 'placeOnThreads: the same, on the threads the ask may hold', re: /needsThreadOf\(pool\.threads, taskAskWords\(ask\)\)/ },
    { what: 'withHeldAsk: no card reads as holding what a card keeps open itself, by the task ask holding the report\'s words', re: /decisionOn\(threads, taskAskWords\(\{ \.\.\.ask, id: placedId, \.\.\.asked \}\)\)/ },
    { what: 'askAgainIfTakenBack: the card that asks it as its own again, by the words the report asked it in', re: /needsThreadOf\(\[asks!\.t\], reportWords\(was!\.last_ask!\.over\.asked as StatusReport, id\)\)/ },
    { what: 'keepAskOnThread: the carried card, by the task ask holding the report\'s words', re: /needsThreadOf\(await read\(\), taskAskWords\(ask\)\)/ },
    { what: 'askOnNeedsThread: the status answer on its way, by its own words', re: /const words = reportWords\(report, declared\.id\);\s*const on = card \? \{ card, as: card \} : decisionOn\(threads, words\)/ },
    { what: 'askNowOnThread: the take, by the stored report\'s words', re: /decisionOn\(only \? threads\.filter\(only\) : threads, reportWords\(task\.status_report, task\.status_report\.ask_id\)\)/ },
    { what: 'ownCardAsks: whether the take is due, by the stored report\'s words', re: /needsThreadOf\(threads\.filter\(\(t\) => putUpByTask\(t, taskId\)\), reportWords\(report, report\.ask_id\)\)/ },
  ],
  'src/core/org/card-decision.ts': [
    { what: 'needsThreadOf: the card alone, of the one rule', re: /needsThreadOf = \(threads[^\n]*=> decisionOn\(threads, ask\)/ },
  ],
  'src/core/org/ask-on-reply.ts': [
    { what: 'askOnTurnReply: a card that asks the report\'s question already keeps it, by the report\'s own words (reportAskOf holds them)', re: /needsThreadOf\(file\.threads, taskAskWords\(ask\)\)/ },
  ],
  'src/core/org/ask-explained.ts': [
    { what: 'withTakenExplained: the card that took the ask still asks it, by the taken ask\'s own words', re: /decisionOn\(\[t\], takenWords\(taken\)\)/ },
  ],
  'src/core/org/ask-taken.ts': [
    { what: 'carrierOf: a taken ask still carried by a card, here or where the card went, never one under another decision id, unless the card\'s own earlier asking of the taken one stands for it', re: /const words = takenWords\(taken\);\s*for \(let rest = threads; ;\) \{\s*const on = decisionOn\(rest, words\);\s*if \(!on \|\| !holdsOther\(on\.as, taken\.ask\.ask_id\) \|\| stoodFor\(on, taken\.ask\.ask_id\)\) return on;/ },
  ],
}

function srcFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? srcFiles(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}
function unlisted(extra: Record<string, string> = {}): string[] {
  const files = Object.fromEntries(srcFiles(path.join(ROOT, 'src')).map((f) => [path.relative(ROOT, f).split(path.sep).join('/'), readFileSync(f, 'utf8')]))
  const out: string[] = []
  const found = new Set<string>()
  for (const [rel, text] of Object.entries({ ...files, ...extra })) {
    const c = code(text)
    // Its own definition is no comparison.
    const n = [...c.matchAll(/(?<!function )\b(?:needsThreadOf|decisionOn)\s*\(/g)].length
    if (!n) continue
    found.add(rel)
    const listed = COMPARES[rel]
    if (!listed || listed.length !== n) { out.push(`${rel}: ${n} comparison(s) of a decision with the cards, ${listed?.length ?? 0} listed: name the words each compares by (reportWords, takenWords, or taskAskWords of an ask holding \`asked\`)`); continue }
    for (const w of listed) if (!w.re.test(c)) out.push(`${rel}: ${w.what}: not in the source as listed`)
  }
  for (const rel of Object.keys(COMPARES)) if (!found.has(rel)) out.push(`${rel}: listed, but compares no decision with the cards any more`)
  return out
}

describe('every comparison of a decision with the cards names its words', () => {
  it('the comparisons read from the source are the ones listed', () => {
    expect(unlisted()).toEqual([])
  })

  it('a new comparison fails until it is listed', () => {
    const planted = { 'src/core/org/garden-take.ts': 'export const x = (threads, ask) => needsThreadOf(threads, { ask: ask.summary })' }
    expect(unlisted(planted)).toEqual([expect.stringContaining('src/core/org/garden-take.ts: 1 comparison(s) of a decision with the cards, 0 listed')])
  })
})

describe('no card takes a decision that is not his to answer now (review 2026-12-16)', () => {
  const SRC = path.join(ROOT, 'src')
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []))
  const rel = (f: string) => path.relative(ROOT, f)
  const TAKE_FILE = 'src/core/org/thread-report-ask.ts'
  const answer = { key: 'k', ask: ASK, text: 'The south bed.', by: 'lead-1', byTitle: 'Garden lead', at: new Date().toISOString() }

  it('answered in his place (while the answer holds), or folded under another task: not his now; a snooze, another ask or no answer is', () => {
    expect(askNotHisNow({ user_status: { state: 'waiting' }, ask_answered: answer } as never, report)).toBe(true)
    expect(askNotHisNow({ user_status: { state: 'needs' }, asks_answered: [answer] } as never, report)).toBe(true)
    expect(askNotHisNow({ user_status: { state: 'waiting', sameAsk: { id: 'task-2', title: 'Beds' } } } as never, report)).toBe(true)
    expect(askNotHisNow({ user_status: { state: 'needs' } } as never, report)).toBe(false)
    expect(askNotHisNow({ user_status: { state: 'waiting', snoozed: { ask: ASK } } } as never, report)).toBe(false)
    // An answer to another decision, an answer withdrawn by its age, or a report that asks nothing.
    expect(askNotHisNow({ user_status: { state: 'needs' }, ask_answered: { ...answer, key: 'x', ask: 'Order more seed potatoes for the north plot this week?' } } as never, report)).toBe(false)
    expect(askNotHisNow({ user_status: { state: 'needs' }, ask_answered: { ...answer, at: '2026-01-01T00:00:00.000Z' } } as never, report)).toBe(false)
    expect(askNotHisNow({ user_status: { state: 'waiting' }, ask_answered: answer } as never, { state: 'working', at: T(0) } as StatusReport)).toBe(false)
  })

  // The take is the one call that moves a report's ask off it (ask-taken-report.ts takenOff). Read
  // from the SOURCE: a new function that takes fails here until it holds the rule before its take.
  const takers = files(SRC).filter((f) => /\btakenOff\(/.test(code(readFileSync(f, 'utf8'))) && rel(f) !== 'src/core/org/ask-taken-report.ts').map(rel)

  it('the takes all live in one file, but for the ones that keep a question beside the one asked now', () => {
    // Each runs only for a question found neither answered nor over (open-ask-kept.ts askFactsOf).
    expect([...takers].sort()).toEqual(['src/core/org/ask-beside-ask.ts', 'src/core/org/ask-named-again.ts', TAKE_FILE, 'src/core/sessions/pointer-follows.ts'])
    // The card its question was left to came to the task: its fold is under that very card, so only an answer in his place is asked for.
    expect(code(readFileSync(path.join(ROOT, 'src/core/sessions/pointer-follows.ts'), 'utf8'))).toMatch(/askNotHisNow\(\{ \.\.\.task, user_status: undefined \}, task\.status_report\)\) return false;[\s\S]*?takenOff\(/)
    expect(code(readFileSync(path.join(ROOT, 'src/core/org/ask-named-again.ts'), 'utf8'))).toMatch(/await askFactsOf\(task, own[\s\S]*?const beside = same \|\| !over \? own : undefined;[\s\S]*?reportNow\(cur, \{ \.\.\.one, on: kept, twin \}, beside, /)
  })

  const src = code(readFileSync(path.join(ROOT, TAKE_FILE), 'utf8'))
  const fns = src.split(/\n(?=export (?:async )?function |(?:async )?function )/).filter((f) => /\btakenOff\(/.test(f))
  const name = (f: string) => /function (\w+)/.exec(f)?.[1] ?? '?'

  it('the functions that take are the ones known', () => {
    expect(fns.map(name).sort()).toEqual(['askNowOnThread', 'askOnNeedsThread'])
  })

  it.each(fns.map((f) => [name(f), f] as const))('%s holds the rule before every take', (_n, body) => {
    for (const part of body.split(/\btakenOff\(/).slice(0, -1)) expect(part).toMatch(/\baskNotHisNow\(/)
  })

  it('askNowOnThread holds it on the task as it is at the write, not only as it was read', () => {
    const body = fns.find((f) => name(f) === 'askNowOnThread')!
    const write = body.slice(body.indexOf('updateTaskRaw(taskId, (cur)'))
    expect(write.slice(0, write.indexOf('takenOff('))).toMatch(/askNotHisNow\(cur, cur\.status_report\)/)
  })
})
