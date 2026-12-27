/**
 * Whether a note Walnut writes may tell a task the words of a card is asked in one place
 * (src/core/sessions/card-end.ts mayBeTold, mayBeToldIn), read from the SOURCE.
 *
 * 2026-12-25: each note asked the rule of the private mark itself (ask-repeat.ts privacyAllows). That mark
 * says a task is not sent to the service its project syncs to, never that the tasks beside it may not
 * read it, so a lead's own team was told of its cards by ids alone. The team's half of the rule is in the
 * one helper: a note that asks privacyAllows itself lacks it, and fails here until it calls the helper
 * or is listed with why it is no note about a card.
 *
 * 2026-12-26: several more texts had asked nothing at all. So every file that writes one through a known
 * writer (WRITES: a call by name, or thread_get written out with a task) is in WRITERS with how it asks, and a
 * new one fails until it is listed. That is all this sees: a file that puts another task's title or words into
 * a note by itself, with buildWalnutMessage or sendMessageToSession and none of those names, passes here.
 * About forty files under src/core/sessions and src/core/org build a note, most about the reader's own task,
 * and nobody has listed them yet.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
function srcFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? srcFiles(rel) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [rel] : []
  })
}
/** Code without comments, so a mention in a doc line is no call. */
const bare = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
const code = (rel: string) => bare(fs.readFileSync(path.join(ROOT, rel), 'utf8'))
const callsIn = (rel: string) => code(rel).match(/\bprivacyAllows\(/g)?.length ?? 0
const FILES = [...srcFiles('src/core/sessions'), 'src/core/decision-owner.ts', 'src/core/ask-standing.ts']

/** The files that call privacyAllows, how often, and why each call is no note about a card. */
const CALLS: Record<string, { calls: number; why: string }> = {
  'src/core/sessions/card-end.ts': { calls: 1, why: 'the one rule itself (mayBeToldIn)' },
  'src/core/sessions/letter-pointer.ts': { calls: 1, why: 'a letter, which no task holds: whether a task may leave its decision to it' },
}

/**
 * The known writers of a text about another task's card or ask: a send into the session of a task that waits
 * there, the card's name, the call that reads it, or the sentence of a refusal or note about one.
 */
const WRITES = /(?<!function )\b(sendPointerNote|noteToLiveSession|cardName|cardFor|readCard|sameAskMessage|repeatLine|endedMarkLine|withdrawnNoteBody|matterNewsBody|matterReportMessage|answeredAskMessage|ownAskMessage)\(|thread_get \{"id":"\$\{[^}]*\}","task":"\$\{/
const writes = (text: string) => WRITES.test(text)

/** Every file that calls one. `asks`: the rule; asked before, and the answer kept; a stricter one; none, since nothing of another team is in it; or nothing yet, which no new file may be. */
const WRITERS: Record<string, { asks: 'the rule' | 'asked before' | 'a stricter one' | 'none needed' | 'nothing yet'; why: string }> = {
  'src/core/sessions/card-end.ts': { asks: 'the rule', why: 'the rule itself; where a card went (placeFor) and why an own ask is back (pointerEndLine) ask it there' },
  'src/core/sessions/card-answered.ts': { asks: 'the rule', why: 'once a note, as it is written (newsFor)' },
  'src/core/sessions/pick-follow.ts': { asks: 'the rule', why: 'once a note (tellPick)' },
  'src/core/sessions/decision-twins.ts': { asks: 'the rule', why: 'before the title or a word of the card he answered on is told to the other card\'s task, on its card too (mayBeTold); and before a report is left to a card above or below' },
  'src/core/sessions/owner-reask.ts': { asks: 'the rule', why: 'of the owner and of each ask it quotes or names (tellApart); ownerEndLine is given it by pointerEndLine' },
  'src/core/sessions/ask-answer.ts': { asks: 'the rule', why: 'of the ask a fold was made under (owner-reask.ts foldMayBeTold): a fold is made by one team or one matter, which span projects' },
  'src/core/sessions/standing-asks.ts': { asks: 'the rule', why: 'as a place ends; the note that two places ask one decision goes only to a pair ask-standing.ts let through' },
  'src/core/sessions/standing-ended-mark.ts': { asks: 'asked before', why: 'as the place ended, by standing-asks.ts, which keeps it on the mark (`quiet`)' },
  'src/core/decision-owner.ts': { asks: 'the rule', why: 'of the title of the task a refused same_as names; the card it was merged into is named by its id and the call alone' },
  'src/core/sessions/letter-answered.ts': { asks: 'a stricter one', why: 'a letter, which no task holds (letter-pointer.ts mayPointAt)' },
  'src/core/ask-repeat.ts': { asks: 'a stricter one', why: 'an answer or an open ask elsewhere is looked up only where privacyAllows (answersFor); one on the writer\'s own Threads is told to the writer. Another task that reads the refusal (a choice on its Board, a report or card it writes for the writer) is asked for itself, by the rule (same-ask-tree.ts toldTo), and told ids alone where it may not' },
  'src/core/sessions/owed-note-lines.ts': { asks: 'none needed', why: 'a lead is told of the note of a task under it' },
  'src/core/same-ask.ts': { asks: 'asked before', why: 'by same-ask-tree.ts refuseSameAsk, which hands a refusal the ask by its ids alone (askByIds) where the reader may not be told it; else it names the writer\'s own ask and the card of its own task he answered it on (ownAskMessage)' },
  'src/core/same-ask-tree.ts': { asks: 'the rule', why: 'of each place around a task (toldIn), but of one below the reader, which is told whatever the mark, as a lead is told of the note of a task under it: a refusal names one it may not tell by ids and the call that reads it, the question at a turn\'s end (sameAskQuestionFor) leaves it out, and a fold there gives its task\'s id alone' },
  'src/core/sessions/ask-withdraw.ts': { asks: 'the rule', why: 'of the ask whose answer was taken back, for a task folded under it (owner-reask.ts foldMayBeTold), as the note is written (noteOf)' },
  'src/core/sessions/matter-news.ts': { asks: 'the rule', why: 'of the task that reported, once a note, before it is recorded and sent' },
}

describe('whether a note may tell a task a card is asked in one place', () => {
  it('nothing else in the notes asks the rule of the private mark itself', () => {
    const found = Object.fromEntries(FILES.map((f) => [f, callsIn(f)] as const).filter(([, n]) => n))
    expect(found, 'a new call of privacyAllows: a note asks card-end.ts mayBeTold (or mayBeToldIn) instead; anything else is listed in CALLS with why')
      .toEqual(Object.fromEntries(Object.entries(CALLS).map(([f, c]) => [f, c.calls])))
  })

  it('nor takes it under another name', () => {
    expect(FILES.filter((f) => /\bprivacyAllows\s*(as\b|:)/.test(code(f)))).toEqual([])
  })

  it('every file that calls a known writer of such a text is listed with how it asks', () => {
    const found = srcFiles('src').filter((f) => writes(code(f))).sort()
    expect(found, 'a text for a task about another task\'s card or ask: ask card-end.ts mayBeTold and list it in WRITERS').toEqual(Object.keys(WRITERS).sort())
  })

  it('and one listed as asking does ask', () => {
    const silent = Object.entries(WRITERS).filter(([f, w]) => w.asks === 'the rule' && !/\b(mayBeTold(In)?|foldMayBeTold)\(/.test(code(f))).map(([f]) => f)
    expect(silent).toEqual([])
  })

  it('none of them goes unasked', () => {
    expect(Object.entries(WRITERS).filter(([, w]) => w.asks === 'nothing yet').map(([f]) => f)).toEqual([])
  })

  it('the standing pass pairs two asks by the rule, both ways, and the title of the place a task gave way to is judged by it', () => {
    expect(code('src/core/ask-standing.ts').match(/\bmayBeToldIn\(/g)).toHaveLength(3)
    expect(code('src/core/sessions/standing-pointer.ts')).toMatch(/\bmayBeTold\(/)
  })

  it('every text of same-ask-tree.ts about a place around a task goes through its one helper', () => {
    const tree = code('src/core/same-ask-tree.ts')
    const refuse = tree.slice(tree.indexOf('export async function refuseSameAsk('), tree.indexOf('export function ownShownAsk('))
    // Each refusal of it that names an ask or a report: asked of that one first.
    expect(refuse.match(/new SameAskError\(/g)).toHaveLength(4)
    expect(refuse.match(/await told\(/g)).toHaveLength(4)
    expect(refuse).toMatch(/const told = toldTo\(readerId, everything\)/)
    // The two it leaves to another file are asked there, for the task that reads them.
    expect(refuse).toMatch(/refuseHandedAsk\([^\n]*, told\)/)
    expect(refuse).toMatch(/refuseRepeat\([^\n]*, readerId\)/)
    expect(code('src/core/ask-repeat.ts')).toMatch(/const told = readerId === taskId \|\| await [^\n]*toldTo\(readerId, everything\)\([^\n]*\n[^\n]*\n\s*throw new SameAskError\([^\n]*repeatLine\(found, found\.nodeTitle, told\)[^\n]*told \? place : askByIds\(place\)/)
    const question = tree.slice(tree.indexOf('export async function sameAskQuestionFor('))
    expect(question.indexOf('asks.filter(may)')).toBeGreaterThan(0)
    expect(question.indexOf('asks.filter(may)')).toBeLessThan(question.indexOf('asks.slice(0, QUESTION_ASKS_MAX)'))
    // The cards above it, read at every door, by the same helper.
    expect(code('src/core/same-ask-meaning.ts')).toMatch(/await toldIn\(self, everything\)/)
  })

  it('each door where one task writes for another says who reads the refusal', () => {
    expect(code('src/core/boards/choice-same-ask.ts'), 'a choice about another task: the Board\'s own').toMatch(/refuseSameAsk\(c\.taskId, [^\n]*, boardTaskId\)/)
    expect(code('src/core/sessions/report-set.ts'), 'a report: its writer').toMatch(/refuseSameAsk\(task\.id, [^\n]*, known\?\.taskId\)[\s\S]*refuseBesideOwnCard\(task\.id, [^\n]*, known\?\.taskId\)/)
    expect(code('src/core/ask-repeat.ts'), 'a card: its writer').toMatch(/export async function refuseAnsweredOnCard\([\s\S]*?const readerId = writerTask\(by\) \?\? taskId;\s*await refuseFound\(taskId, [^\n]*, readerId\)/)
  })

  it('a new caller is seen by the send, by the name it takes, or by the call it writes out; a text written by hand is not', () => {
    for (const text of ["await sendPointerNote(task, sid, note, {})", 'say(`The ${cardName(card, node, all)} was closed`)', 'say(`Read it (thread_get {"id":"${id}","task":"${owner.id}"})`)', 'throw new Error(ownAskMessage(ask, what))', 'say(answeredAskMessage(answer, what))', 'say(matterReportMessage(report, what))']) expect(writes(bare(text)), text).toBe(true)
    for (const text of ['/** sendPointerNote(task) */', 'say(`thread_get {"id":"${id}"} reads your own`)', 'export function cardName(card) {}', 'await sendMessageToSession(sid, buildWalnutMessage({ body: `"${other.title}" asks him` }))']) expect(writes(bare(text)), text).toBe(false)
  })
})
