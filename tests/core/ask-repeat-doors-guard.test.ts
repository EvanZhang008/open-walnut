/**
 * Every door that puts an ask before him goes through the lookup of a decision he answered
 * (src/core/ask-repeat.ts, experiment asks_once_across_org), read from the SOURCE so a door added
 * later fails here until it is wired or listed with why:
 *  1. every file that calls refuseSameAsk is a listed op door (a report, a letter, a Board
 *     choice), and refuseSameAsk calls refuseRepeat after its own checks;
 *  2. every member of AskOutlet (same-ask.ts) is one of those doors;
 *  3. every writer of a task's status_report is an op door, the turn-end store (which asks the session
 *     once more before it stores an ask that names a decision he answered: askAgainIfRepeat), or listed with why it puts
 *     no new ask on him;
 *  4. the card door (a card opened in needs, moved there, or put up by a card line) reads none of it: a
 *     card names no decision of another card, and its words are never compared, since a decision turned away can
 *     cost him the question and one shown twice a look;
 *  5. the lookup decides who is told on its inputs before any text is built, and only the op doors
 *     and the turn-end store call it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
function srcFiles(dir = 'src'): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...srcFiles(rel))
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}
/** Code without comments, so a mention in a doc line is no call. */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const FILES = srcFiles()
const filesWith = (re: RegExp) => FILES.filter((f) => re.test(code(f))).sort()

/** The op doors: each calls refuseSameAsk with its outlet. */
const OP_DOORS: Record<string, string> = {
  'src/core/sessions/report-set.ts': 'report',
  'src/core/human-inbox/letter-ops.ts': 'letter',
  'src/core/boards/choice-same-ask.ts': 'choice',
}

/** Writers of status_report that are no op door, and how each is covered. */
const TURN_END = 'src/core/sessions/status-question.ts'
const NO_NEW_ASK: Record<string, string> = {
  'src/core/org/ask-named-again.ts': 'brings back, under its id, a question the task asked before that waits on him still; the report that names it is checked as any',
  'src/core/org/thread-report-ask.ts': 'takes a task\'s own ask off its report for its needs card, and brings the same ask back: checked when it was first written',
  'src/core/sessions/ask-answer.ts': 'takes the answered question that waits beside the report\'s own off it: asks nothing',
  'src/core/sessions/owed-to-user.ts': 'a refused close takes over the question that waits beside the report\'s own, off it: asks nothing new',
  'src/core/sessions/ask-withdraw.ts': 'puts that same question back when the answer given for him is taken back: checked when it was first written',
}

describe('every door that asks him a decision reads what he answered', () => {
  it('the op doors are exactly the callers of refuseSameAsk', () => {
    const callers = filesWith(/\brefuseSameAsk\(/).filter((f) => f !== 'src/core/same-ask-tree.ts')
    expect(callers, 'a new caller of refuseSameAsk: list it in OP_DOORS with its outlet').toEqual(Object.keys(OP_DOORS).sort())
  })

  it.each(Object.entries(OP_DOORS))('%s calls refuseSameAsk as the %s door', (file, outlet) => {
    expect(code(file)).toMatch(new RegExp(`refuseSameAsk\\([^)]*'${outlet}'`))
  })

  it('refuseSameAsk ends with refuseRepeat, after its other checks', () => {
    const src = code('src/core/same-ask-tree.ts')
    const body = src.slice(src.indexOf('export async function refuseSameAsk('), src.indexOf('export function ownShownAsk('))
    expect(body).toMatch(/answeredAskMessage\([\s\S]*refuseRepeat\(/)
    // Only the explicit reason or an unreadable store returns before it.
    expect(body.slice(body.indexOf('refuseRepeat(')).match(/\breturn\b/g) ?? []).toEqual([])
    expect(body.slice(0, body.indexOf('refuseRepeat(')).match(/\breturn\b/g)?.length, 'the three below, and the one that calls it').toBe(4)
    // A return added before it would skip the lookup for some ask: the three of today (no text, the tree unreadable, the reason given) and no more.
    expect(body.slice(0, body.indexOf('refuseRepeat(')).match(/\breturn false;|\breturn;|\breturn \(await import\('\.\/ask-repeat\.js'\)\)\.askedOnPurpose\(/g)?.length, 'a new early return in refuseSameAsk: say here why that ask needs no lookup').toBe(3)
  })

  it('every outlet of an ask is one of the op doors', () => {
    const m = /export type AskOutlet = ([^;]+);/.exec(code('src/core/same-ask.ts'))
    const outlets = [...(m?.[1] ?? '').matchAll(/'([a-z]+)'/g)].map((x) => x[1]).sort()
    expect(outlets.length).toBeGreaterThan(2)
    expect(outlets, 'a new AskOutlet: give it a door in OP_DOORS').toEqual(Object.values(OP_DOORS).sort())
  })

  it('every writer of a task\'s report is an op door, the turn-end store, or puts no new ask', () => {
    const writers = filesWith(/[{,]\s*status_report\s*:/)
    const known = [...Object.keys(OP_DOORS).filter((f) => writers.includes(f)), TURN_END, ...Object.keys(NO_NEW_ASK)].sort()
    expect(writers, 'a new writer of status_report: wire it to ask-repeat.ts or list it in NO_NEW_ASK with why').toEqual(known)
  })

  it('the lookup decides who is told on its inputs before any text is built', () => {
    const src = code('src/core/ask-repeat.ts')
    // The one read of the answers filters them (answersFor: areaAllows, by areas alone: tests/core/local-task-told-guard.test.ts).
    const lookup = src.slice(src.indexOf('async function lookup('), src.indexOf('export async function refuseRepeat('))
    expect(lookup).toMatch(/return \{ answers: answersFor\(writer, await hisAnswersNow\(everything, opts\), byId, opts\.reader\), byId \};/)
    expect(src.slice(src.indexOf('export function answersFor('), src.indexOf('export function repeatLine('))).toMatch(/areaAllows\(writer, a\.tasks, byId\)/)
    // Every reader of answers (the id, the line) reads the filtered ones only.
    // Beside it, a card of the asking task's own that its report names (answeredOnNamed): read on that task's cards alone.
    expect(src.match(/\banswersOn\(/g)?.length, 'answersOn is called by the lookup and for a card the report names').toBe(3)
    expect(src).toMatch(/export async function answeredOnNamed\(taskId: string[\s\S]*await readThreads\(taskId\)[\s\S]*answersOn\(taskId, file\.threads\)/)
    // Whoever reads a refusal is told his words only where it may be: both refusals are built in one place that asks.
    expect(src.match(/\bnew SameAskError\(/g)?.length, 'one place builds the refusal').toBe(1)
    expect(src).toMatch(/function repeatRefusal\([\s\S]*const may = told \|\| await \(await import\('\.\/same-ask-tree\.js'\)\)\.toldTo\(readerId, everything\)[\s\S]*repeatLine\(answer, nodeTitle, may, /)
    expect(src, 'the id is read against the filtered answers').toMatch(/answerNamed\(named, read\.answers, /)
  })

  it('the turn-end store asks once more before it stores the answer, and only it does', () => {
    const src = code(TURN_END)
    expect(src, 'the status answer is checked before applyStatusAnswer stores it').toMatch(/askAgainIfRepeat\(\{[\s\S]*prev: task\.status_report[\s\S]*applyStatusAnswer\(/)
    // An answer given while a turn runs is told so, and one not to be stored is not stored.
    expect(src).toMatch(/askAgainIfRepeat\(\{[\s\S]*midTurn: askedMidTurn[\s\S]*if \(!again\) return false[\s\S]*applyStatusAnswer\(/)
    // A session that left the ask out hears where he answered in its conversation (a side question never enters it).
    expect(code('src/core/ask-repeat.ts')).toMatch(/const tells = !opts\.inConversation && !named\?\.unread && !\(await heardBefore\(opts\.taskId, answer\)\);[\s\S]*await tellAnswered\(/)
    expect(src).toMatch(/afterStore = again\.after[\s\S]*applyStatusAnswer\([\s\S]*if \(stored\) await afterStore\?\.\(\)/)
    expect(filesWith(/\baskAgainIfRepeat\(/).filter((f) => f !== 'src/core/ask-repeat.ts')).toEqual([TURN_END])
    // ask-named-again.ts refuses nothing: his answer to a question ends the older one its task says is the same, and the door tells it.
    expect(filesWith(/\bansweredAlready\(/)).toEqual(['src/core/ask-repeat.ts', 'src/core/org/ask-named-again.ts'])
  })

  it('the card door turns no card away for what he answered or is asked', () => {
    const store = code('src/core/org/threads-store.ts')
    expect(store).not.toMatch(/ask-repeat|refuseSameAsk|SameAskError/)
  })

  it('only refuseSameAsk calls refuseRepeat', () => {
    expect(filesWith(/\brefuseRepeat\(/).filter((f) => f !== 'src/core/ask-repeat.ts')).toEqual(['src/core/same-ask-tree.ts'])
  })
})
