/**
 * A decision he has not made leaves him in three ways only: he answered it, the agent said it is void and why, or it asked
 * another in its place. His chat words are an answer only through the one judge (src/core/org/asked-answer.ts, 2026-12-27: two
 * reviews each found doors that did not ask it). So every place in src/core that ends a question is listed here with what
 * lets it, read from the source: a new one fails until it has a row, and one whose row says his words must ask the judge.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../../../src/core')
/** What marks a question over: its answer (settledBy, choseOn, pickAdded; at another place: endedBy), or that it asks no more (wasAsked, endedReportAsk). */
const ENDS = /\b(?:settledBy|choseOn|pickAdded|wasAsked|endedReportAsk|endedBy)\(/
/** What asks the judge, or reads what it left on his message. */
const JUDGE = /\b(?:judged|mayAnswer|answerOf|repliedSinceAsk|decisionNamedIn|answersStanding)\(|\bm\.answers\b|\bbeside\b/

/** `words`: his words end it, so the function asks the judge. `press`: by the id or the box he pressed. `agent`: the agent's own word. `item`: its own item ended. `carries`: moves an end that was made elsewhere. */
type How = 'words' | 'press' | 'agent' | 'item' | 'carries' | 'defines'
const ENDERS: Readonly<Record<string, How>> = {
  'org/asked-answer.ts#answeredWith': 'agent',
  'org/answered-there.ts#endedBy': 'defines',
  'org/held-thread-model.ts#settleHeldThread': 'item',
  'org/one-decision-answered.ts#withWhy': 'carries',
  'org/answered-twins.ts#endPlace': 'carries',
  'org/answered-twins.ts#endedThere': 'carries',
  'org/answered-twins.ts#follow': 'carries',
  'org/thread-picked.ts#choseOn': 'defines',
  'org/thread-picked.ts#pickAdded': 'defines',
  'org/thread-picked.ts#settledBy': 'defines',
  'org/thread-picked.ts#itemPicked': 'item',
  'org/thread-picked.ts#pickBefore': 'carries',
  'org/thread-message-numbers.ts#carryFirstPosts': 'carries',
  'org/thread-questions-back.ts#asking': 'carries',
  'org/thread-questions-back.ts#pickPut': 'carries',
  'org/thread-requests-replies.ts#askedHere': 'agent',
  'org/thread-requests-replies.ts#fileOne': 'agent',
  'org/thread-requests-replies.ts#wasAsked': 'defines',
  'org/thread-requests-write.ts#keepDecisions': 'words',
  'org/thread-requests-write.ts#keepWords': 'carries',
  'org/thread-requests-write.ts#fileAskOver': 'agent',
  'org/thread-requests-write.ts#actOnAsk': 'press',
  'org/thread-requests-write.ts#actOnAskReply': 'press',
  'org/thread-return.ts#endedReportAsk': 'defines',
  'org/thread-supersede.ts#askElsewhere': 'agent',
  'org/threads-model.ts#fileMessage': 'words',
  'org/undecided-write.ts#askSameOnce': 'agent',
  'org/undecided-write.ts#endDecided': 'carries',
  'org/undecided-write.ts#endReplaced': 'agent',
  'org/undecided-write.ts#keepUndecided': 'words',
  'org/undecided-write.ts#withoutHeld': 'agent',
}

/** The code of a file with no comments, by its top-level function. */
function functionsOf(source: string): Map<string, string> {
  const out = new Map<string, string>()
  let name = ''
  for (const line of source.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).split('\n')) {
    const starts = /^(?:export )?(?:async )?(?:function\*?|const|let) (\w+)/.exec(line)
    if (starts) name = starts[1]!
    if (/^import\b/.test(line)) name = ''
    if (name) out.set(name, `${out.get(name) ?? ''}${line.replace(/(^|\s)\/\/.*$/, '')}\n`)
  }
  return out
}
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
const all = files(ROOT).map((f) => ({ file: path.relative(ROOT, f), code: functionsOf(fs.readFileSync(f, 'utf8')) }))
// sessions/decision-twins.ts has a reader of its own by the name endedBy, which ends nothing.
const found = new Map(all.filter(({ file }) => file !== 'sessions/decision-twins.ts').flatMap(({ file, code }) => [...code].filter(([, body]) => ENDS.test(body)).map(([name, body]) => [`${file}#${name}`, body] as const)))

describe('every place that ends a question he was asked', () => {
  it('is listed with what lets it end one', () => {
    expect([...found.keys()].filter((k) => !ENDERS[k]), 'a new one: his words end a question only through asked-answer.ts').toEqual([])
    expect(Object.keys(ENDERS).filter((k) => !found.has(k)), 'gone: take its row off').toEqual([])
  })

  it('asks the one judge where his words end it', () => {
    const words = Object.entries(ENDERS).filter(([, how]) => how === 'words').map(([k]) => k)
    expect(words.length).toBeGreaterThan(2)
    expect(words.filter((k) => !JUDGE.test(found.get(k) ?? ''))).toEqual([])
  })

  it('and the readers that take his later words for an answer read the judge\'s mark', () => {
    const body = (key: string): string => { const [file, name] = key.split('#') as [string, string]; return all.find((x) => x.file === file)?.code.get(name) ?? '' }
    for (const key of ['org/thread-requests-write.ts#answerOf', 'org/thread-requests-write.ts#numberRequests', 'org/ask-threads.ts#repliedSinceAsk']) expect(body(key), key).toMatch(/\bmayAnswer\(/)
  })

  it('and only the judge marks his words or takes the mark off', () => {
    // pods/manager.ts has a field of its own by that name: a lost pod's copy goes beside its snapshot. It marks no words.
    const writers =  all.filter(({ file }) => file !== 'pods/manager.ts').filter(({ code }) => [...code.values()].some((b) => /\bbeside: (?:true|_\w+)/.test(b))).map((x) => x.file)
      // Its `beside` is another thing: the older question kept beside a report's new one, which ends none.
      .filter((f) => f !== 'open-ask-kept.ts' && f !== 'org/ask-taken-report.ts')
    expect(writers.sort()).toEqual(['org/asked-answer.ts'])
  })
})
