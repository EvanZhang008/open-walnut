/**
 * Every door that puts an ask before him goes through the lookup of a decision he answered
 * (src/core/ask-repeat.ts, experiment asks_once_across_org), read from the SOURCE so a door added
 * later fails here until it is wired or listed with why:
 *  1. every file that calls refuseSameAsk is a listed op door (a report, a letter, a Board
 *     choice), and refuseSameAsk calls refuseRepeat after its own checks;
 *  2. every member of AskOutlet (same-ask.ts) is one of those doors;
 *  3. every writer of a task's status_report is an op door, the turn-end store (which asks the session
 *     once more before it stores a new ask he answered: askAgainIfRepeat), or listed with why it puts
 *     no new ask on him;
 *  4. the card door (a card opened in needs, moved there, or put up by a card line) is no caller of
 *     refuseSameAsk: a card is refused for one case alone, a decision he answered asked again word for word
 *     (refuseAnsweredOnCard), since a decision turned away can cost him the question and one shown twice a look;
 *  5. the lookup runs the privacy rule on its inputs before any text is built, and only the op doors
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
  'src/core/org/thread-report-ask.ts': 'takes a task\'s own ask off its report for its needs card, and brings the same ask back: checked when it was first written',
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
    expect(body).toMatch(/matterReportMessage\([\s\S]*refuseRepeat\(/)
    // Only the explicit reason, a tree hit or an unreadable tree return before it.
    expect(body.slice(body.indexOf('refuseRepeat(')).match(/\breturn\b/g) ?? []).toEqual([])
    // A return added before it would skip the lookup for some ask: the three of today (no text, the tree unreadable, the reason given) and no more.
    expect(body.slice(0, body.indexOf('refuseRepeat(')).match(/\breturn;/g)?.length, 'a new early return in refuseSameAsk: say here why that ask needs no lookup').toBe(3)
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

  it('the lookup runs the privacy rule on its inputs before any text is built', () => {
    const src = code('src/core/ask-repeat.ts')
    // The one read of the answers filters them (answersFor: privacyAllows, which tells a writer under the private mark nothing of another's).
    const lookup = src.slice(src.indexOf('async function lookup('), src.indexOf('export function meaningCandidates('))
    expect(lookup).toMatch(/answersFor\(writer, found\.filter\([^\n]*\), byId, projects, opts\.reader\)/)
    expect(src.slice(src.indexOf('export function answersFor('), src.indexOf('export function repeatLine('))).toMatch(/privacyAllows\(writer, a, byId, projects\)/)
    expect(src.slice(src.indexOf('export function privacyAllows('), src.indexOf('export function answersFor('))).toMatch(/\{\s*if \(keptFromProviders\(writer, projects\)\) return false;/)
    // The model never judges one of the writer's own.
    expect(src).toMatch(/async function repeatByMeaning\([^\n]*\n\s*const read = \{ \.\.\.all, answers: all\.answers\.filter\(\(a\) => !a\.own\) \};/)
    // Every reader of answers (the word levels, the model's list, the line) reads the filtered ones only.
    expect(src.match(/\banswersOn\(/g)?.length, 'answersOn is called by the lookup only').toBe(2)
    expect(src, 'the word levels read the filtered answers, less the open ones the writer asked first').toMatch(/const answers = read\.answers\.filter\([^\n]*\n(?:[^\n]*\n){0,3}[^\n]*repeatIn\(a, answers, /)
    expect(src).toMatch(/repeatByMeaning\(\{ \.\.\.read, answers \}/)
    expect(src).toMatch(/meaningCandidates\(asks, read\.answers/)
  })

  it('the turn-end store asks once more before it stores the answer, and only it does', () => {
    const src = code(TURN_END)
    expect(src, 'the status answer is checked before applyStatusAnswer stores it').toMatch(/askAgainIfRepeat\(\{[\s\S]*prev: task\.status_report[\s\S]*applyStatusAnswer\(/)
    // An answer given while a turn runs is told so, and one not to be stored is not stored.
    expect(src).toMatch(/askAgainIfRepeat\(\{[\s\S]*midTurn: askedMidTurn[\s\S]*if \(!again\) return false[\s\S]*applyStatusAnswer\(/)
    // A session that left the ask out hears where he answered in its conversation (a side question never enters it).
    expect(code('src/core/ask-repeat.ts')).toMatch(/const tells = !stillAsks && !opts\.inConversation && !\(await heardBefore\(opts\.taskId, found\.answer\)\);[\s\S]*await tellAnswered\(/)
    expect(src).toMatch(/afterStore = again\.after[\s\S]*applyStatusAnswer\([\s\S]*if \(stored\) await afterStore\?\.\(\)/)
    expect(filesWith(/\baskAgainIfRepeat\(/).filter((f) => f !== 'src/core/ask-repeat.ts')).toEqual([TURN_END])
    expect(filesWith(/\brepeatOf\(/)).toEqual(['src/core/ask-repeat.ts'])
  })

  it('the card door reads what he answered at each way a card is put before him, and nothing but that', () => {
    expect(filesWith(/\brefuseAnsweredOnCard\(/).filter((f) => f !== 'src/core/ask-repeat.ts')).toEqual(['src/core/org/threads-store.ts'])
    const store = code('src/core/org/threads-store.ts')
    // Right after the other refusal of a card about his answers, on the card as the write leaves it.
    expect(store.match(/refuseOverHisReply\(taskId, by, dry, (?:opts|door)\.answers\);\n[^\n]*refuseAnsweredOnCard\(taskId, dry, by(?:, input)?\);/g)).toHaveLength(2)
    // And where a card already waiting on him has its question or choices changed: that asks him another thing.
    expect(store).toMatch(/\} else if \(cur && patchRewordsAsk\(cur, rest\)\) \{\n[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*await \(await import\('\.\.\/ask-repeat\.js'\)\)\.refuseAnsweredOnCard\(taskId, dry, by, \{\}, cur\);/)
    expect(store.match(/refuseAnsweredOnCard\(/g)).toHaveLength(3)
    // Only what he answered (`standing`: never an open ask, never the model), only for certain; the user's own writes never.
    const src = code('src/core/ask-repeat.ts')
    const door = src.slice(src.indexOf('export async function refuseAnsweredOnCard('), src.indexOf('async function refuseAfterEnd('))
    expect(door).toMatch(/if \(by === 'human' \|\| sameAskReasonOf\(input\)\) return;/)
    expect(door).toMatch(/if \(waiting && sameDecisionExactly\(threadWords\(waiting\), asks\)\) return;/)
    expect(door).toMatch(/repeatOf\(taskId, \{[^\n]*certain: true \}, \{ standing: true, reader: readerId \}\)/)
    // A held reply's line is tried before its turn's end, which nobody is told of: that try spends nothing.
    expect(code('src/core/org/reply-held-decision.ts')).toMatch(/catch \(err\) \{[\s\S]*?refusalUnread\(err\);/)
  })

  it('only refuseSameAsk calls refuseRepeat', () => {
    expect(filesWith(/\brefuseRepeat\(/).filter((f) => f !== 'src/core/ask-repeat.ts')).toEqual(['src/core/same-ask-tree.ts'])
  })
})
