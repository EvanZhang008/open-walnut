/**
 * Guard, the class "a box says No answer yet while the card already holds the answer to it"
 * (2026-12-06: a question handed to a task kept its holding words and "No answer yet" beside the
 * result of that task; src/core/org/thread-handed-result.ts, thread-answer-facts.ts handedResultIn).
 *
 *  - Over generated threads: no question of his on a hand-off's row is drawn as waiting while the
 *    thread holds a later result of the exact request that hand-off made, or one written once all its
 *    requests were settled; and nothing else replaces it (another request's result, a result before
 *    the settle, a result with no request named, a row that names no request).
 *  - Over generated filings: a result filed in a turn answers exactly the questions whose request
 *    was settled within that turn by the task it went to, and no other.
 *  - From the source: every function in the thread code that reads the holding mark itself (isInterim,
 *    called or passed by reference, `answer.interim`) either asks the one rule of "this message still
 *    waits" in the same function (waitsForAnswer, heldOpen, holdReplaced, handedResultIn, mayFillHeld,
 *    resultOfHandOff, or an exchange's `known`, which asks holdReplaced) or is listed with why it reads
 *    the words themselves; and nothing writes "no answer, or holding words" by hand.
 * Invented data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { blankComments } from '../../helpers/source-literals.js'
import { cardView, heldOpen, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { normalizeThreads, setAnswers, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { HandOffLink } from '../../../src/core/org/thread-handed-result.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))

type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string }
const TASKS = ['task-oven', 'task-flour', 'task-sieve']
const NODE = 'node-bakery'

/** A small seeded generator, so a failure names the same thread every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
}
const pick = <X>(r: () => number, xs: readonly X[]): X => xs[Math.floor(r() * xs.length)]!
const some = <X>(r: () => number, xs: readonly X[]): X[] => xs.filter(() => r() < 0.45)
const at = (min: number) => new Date(Date.parse('2026-12-06T08:00:00.000Z') + min * 60_000).toISOString()
const rq = (seed: number, i: number) => `rq-${seed.toString(16).padStart(6, '0')}${i.toString(16).padStart(6, '0')}`

/**
 * A thread of a few questions: none answered, held on a hand-off (naming its request or, as an older
 * build stored it, none), answered directly, or a result naming some requests of the thread's
 * hand-offs. Never in the answered state, so only the exact link may replace holding words.
 */
function generated(seed: number): T {
  const r = rng(seed)
  const n = 2 + Math.floor(r() * 4)
  const messages: M[] = []
  const asks: string[] = []
  let clock = 0
  for (let i = 0; i < n; i++) {
    clock += 1 + Math.floor(r() * 30)
    const m: M = { id: `tm-g${seed}x${i}`, at: at(clock), text: `question ${i} about the bread`, via: 'chat' }
    const kind = pick(r, ['none', 'held', 'held', 'direct', 'result'] as const)
    const answerAt = at(clock + 1 + Math.floor(r() * 5))
    if (kind === 'held') {
      const named = r() < 0.8 ? [rq(seed, i)] : []
      asks.push(...named)
      // Some rows know every request settled (thread-handed-settle.ts), at some time after them.
      const settled = named.length && r() < 0.4 ? { handedSettledAt: at(clock + 2 + Math.floor(r() * 40)) } : {}
      // Some rows' requests were found in the records for an older row, not recorded by the hand-off.
      const found = named.length && r() < 0.3 ? { handedAsksFound: true as const } : {}
      m.answer = { text: `Handed on, part ${i}.`, at: answerAt, part: true, interim: true, handedTo: [pick(r, TASKS)], ...(named.length ? { handedAsks: named } : {}), ...found, ...settled }
    }
    if (kind === 'direct') m.answer = { text: `A direct answer ${i}.`, at: answerAt, part: true }
    if (kind === 'result') { const of = some(r, [...asks, rq(seed, 99)]); m.answer = { text: `A result ${i}.`, at: answerAt, part: true, ...(of.length ? { resultOfAsks: of } : {}) } }
    messages.push(m)
  }
  return { id: `th-g${seed}`, state: pick(r, ['working', 'pending', 'waiting']), tasks: some(r, TASKS), lineState: at(clock + 10), messages } as T
}

/** A settle that ends the row's hold: any for requests the row recorded, one at or after the row for requests found for it. */
const settleEnds = (a: NonNullable<M['answer']>) => !!a.handedSettledAt && ((a as { handedAsksFound?: true }).handedAsksFound !== true || a.handedSettledAt >= a.at)
/** A later result there names the request this held answer's hand-off made, or was written once all of them were settled. */
function resultOfItsRequest(t: T, m: M): boolean {
  const asks = m.answer?.handedAsks ?? []
  const settled = m.answer?.handedSettledAt
  return t.messages.some((o) => !!o.answer && !o.answer.interim && !o.answer.handedTo && o.answer.at > m.answer!.at
    && ((o.answer.resultOfAsks ?? []).some((x) => asks.includes(x)) || (!!settled && settleEnds(m.answer!) && o.answer.at >= settled)))
}
const drawnWaiting = (t: T) => new Set((cardView(t, new Set(), { reply: true }).asks ?? []).flatMap((x) => x.messages.map((m) => m.id)))

describe('no box says "No answer yet" while the card holds the result of the request it went out as', () => {
  it('over generated threads', () => {
    let held = 0
    let answered = 0
    for (let seed = 1; seed <= 800; seed++) {
      const t = generated(seed)
      const waiting = drawnWaiting(t)
      for (const m of t.messages) {
        if (!m.answer?.interim) continue
        held++
        if (resultOfItsRequest(t, m)) {
          answered++
          expect(heldOpen(t, m), `${t.id} ${m.id}`).toBe(false)
          expect(waiting.has(m.id), `${t.id} ${m.id}`).toBe(false)
        } else {
          // Nothing else replaces it: no request named, another request's result, an earlier one.
          expect(heldOpen(t, m), `${t.id} ${m.id}`).toBe(true)
        }
      }
    }
    // The generator reaches both sides.
    expect(held).toBeGreaterThan(300)
    expect(answered).toBeGreaterThan(50)
    expect(held - answered).toBeGreaterThan(100)
  })

  it('over generated filings: only a request settled within the turn by the task it went to, or a hand-off all settled before, answers its question', () => {
    let filled = 0
    let kept = 0
    const SINCE = at(380)
    const UPTO = at(402)
    for (let seed = 1; seed <= 500; seed++) {
      const r = rng(seed * 7919)
      const t0 = generated(seed)
      // His newest message waits for the result this turn files.
      const last: M = { id: `tm-g${seed}last`, at: at(400), text: 'any news on the bread?', via: 'chat' }
      const thread = { ...t0, state: 'working', messages: [...t0.messages.filter((m) => !m.answer || m.answer.interim), last] }
      const file = normalizeThreads(JSON.parse(JSON.stringify({ version: 1, taskId: NODE, threads: [{ title: 'Bread', status: 'open', createdAt: at(0), updatedAt: at(0), by: `task:${NODE}`, ...thread }] })), NODE) as ThreadsFile
      // Each request: settled in the turn by its task, by another task, before or after the turn, or not at all.
      const links = new Map<string, HandOffLink>()
      const linked = new Set<string>()
      for (const m of thread.messages) {
        const id = m.answer?.handedAsks?.[0]
        if (!id) continue
        const own = m.answer!.handedTo![0]!
        const how = pick(r, ['in', 'in', 'other', 'before', 'after', 'none'] as const)
        if (how === 'in') { links.set(id, { by: own, at: at(390) }); linked.add(m.id) }
        if (how === 'other') links.set(id, { by: pick(r, TASKS.filter((x) => x !== own)), at: at(390) })
        // Before the previous turn ended: a request the row recorded links whenever; a found one does not.
        if (how === 'before') { links.set(id, { by: own, at: at(379) }); if (!(m.answer as { handedAsksFound?: true }).handedAsksFound) linked.add(m.id) }
        if (how === 'after') links.set(id, { by: own, at: at(403) })
      }
      const out = setAnswers(file, new Map([[last.id, { text: 'The bread result.', at: at(401), part: true as const }]]), { upTo: UPTO, since: SINCE, links }).file.threads[0] as unknown as T
      for (const m of out.messages) {
        const before = thread.messages.find((x) => x.id === m.id)!
        if (!before.answer?.interim) continue
        // Linked in the turn, or every request settled before the result (thread-handed-settle.ts).
        const settled = settleEnds(before.answer) && at(401) >= before.answer.handedSettledAt!
        if (linked.has(m.id) || settled) { filled++; expect(heldOpen(out, m), `${out.id} ${m.id}`).toBe(false) }
        else { kept++; expect(heldOpen(out, m), `${out.id} ${m.id}`).toBe(true) }
      }
    }
    expect(filled).toBeGreaterThan(50)
    expect(kept).toBeGreaterThan(50)
  })
})

const ROOT = path.resolve(__dirname, '../../..')
function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel, out) } else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}
/** The code that keeps, sends or draws threads and his messages. */
const SCOPE = /^(src\/core\/org\/|src\/ops\/org-|src\/core\/sessions\/status-|src\/web\/routes\/org-threads|web\/src\/components\/org\/)/
const FACTS = 'src/core/org/thread-answer-facts.ts'
const FILES = [...walk('src'), ...walk('web/src')].filter((f) => SCOPE.test(f) && f !== FACTS)
/** An import or re-export of names, blanked line for line (it names the mark but reads nothing). */
const IMPORTS = /^(?:import|export)\s[^;]*?\bfrom\s*'[^']*';?/gms
const code = (f: string) => blankComments(fs.readFileSync(path.join(ROOT, f), 'utf8')).replace(IMPORTS, (s) => s.replace(/[^\n]/g, ' '))
/** Reading the holding mark itself: calling isInterim, passing it by reference, or reading the field. */
const MARK = /\bisInterim\b|\banswer\??\.interim\b/
/** The one rule of "this message still waits", asked in the same function (an exchange's `known` asks holdReplaced; what he is told, stillWaits and toldWaits, asks waitsForAnswer). */
const RULE = /\b(?:waitsForAnswer|heldOpen|holdReplaced|handedResultIn|mayFillHeld|resultOfHandOff|stillWaits|toldWaits)\b|\.known\b/
const DECL = /^(?:export )?(?:async )?(?:function\s+(\w+)|const\s+(\w+)\s*[:=])/
const NEXT_DECL = /^(?:export )?(?:async )?(?:function\s+\w+|const\s+\w+\s*[:=]|interface\b|type\b)/

/** Splitting the card's `waiting` (cardView's own reading of the rule) by its holding words decides nothing anew. */
const OF_WAITING = /\bwaiting\.(?:filter|some|find|every)\((?:isInterim\b|\((\w+)\)\s*=>\s*isInterim\(\1\))/g
/** `file > function` of every reader of the mark, and whether it asks the rule there. */
function readers(): Map<string, boolean> {
  const out = new Map<string, boolean>()
  for (const f of FILES) {
    const lines = code(f).split('\n')
    lines.forEach((line, i) => {
      // A line that reads the mark only to split the card's `waiting` is no reader of its own.
      if (!MARK.test(line) || !MARK.test(line.replace(OF_WAITING, ''))) return
      let fn = '(top level)', start = 0
      for (let j = i; j >= 0; j--) { const m = DECL.exec(lines[j]!); if (m) { fn = m[1] ?? m[2]!; start = j; break } }
      let end = lines.length
      for (let k = i + 1; k < lines.length; k++) if (/^\}[;)]*\s*$/.test(lines[k]!)) { end = k + 1; break } else if (NEXT_DECL.test(lines[k]!)) { end = k; break }
      const key = `${f} > ${fn}`
      out.set(key, (out.get(key) ?? false) || RULE.test(lines.slice(start, end).join('\n')))
    })
  }
  return out
}

/** Readers of the holding mark that decide nothing about whether his question still waits, each with why. */
const WORDS_ONLY: Record<string, string> = {
  'src/core/org/still-waits.ts > nodeWroteSince': 'whether the node\'s summary only repeats some holding words, which is then no word of the node\'s since his message; which messages still wait is asked by its one caller (withResultSince: waitsForAnswer)',
  'src/core/org/thread-answered-readable.ts > readableOn': 'whether a card holds something for him to read: holding words are none; whether his question still waits is cardView, which asks the rule',
  'src/core/org/thread-hand-quote.ts > quoteSettleDecision': 'whether a judged whole answer stands under his quoted words: holding words are not one',
  'src/core/org/thread-answer-ack.ts > ackOwedState': 'which of the questions still owed wait on a hand-off (Waiting after his press); which are owed at all is owesHim over cardView `asks`, which asks the rule',
  'src/core/org/thread-answer-write.ts > beforeOwnReply': 'which whole reply this turn wrote itself, taken off for the turn\'s own read of its lines; holding words stay, and which messages still wait is asked of that view by turnMessages (waitsForAnswer)',
  'src/core/org/thread-handed-on.ts > heldAfterHandOff': 'the writer reshapes the reply being filed into holding words; one already holding is left as it is',
  'src/core/org/thread-handed-settle.ts > settledFillsOf': 'a cheap first look for settled holding words; which of them a result answers is handedFills, which asks resultOfHandOff',
  'src/core/org/thread-handed-settle.ts > versionOf': 'the version key of the threads with a hand-off row: which rows to read again, never whether they wait',
  'src/core/org/thread-view.ts > newsSince': 'a snooze ends on news: holding words are no news',
  'src/core/org/thread-sweep.ts > sweepRead': 'which of the words his card\'s Acknowledge names are holding words, unseen only with threads_holding_ack in force, and whether the card draws holding rows at all (cardView `waiting`, which asks the rule: whether his question still waits is never decided here)',
  'src/core/org/thread-card-boxes.ts > plainBox': 'which box an exchange is drawn as; whether it still asks is cardView `asks`, and what a result replaced is `known` (behind Earlier, with no "No answer yet")',
}

describe('every place that decides "this message still waits" asks the one rule', () => {
  it('found from the source, by function', () => {
    const all = readers()
    const raw = [...all].filter(([, asks]) => !asks).map(([k]) => k).sort()
    expect(raw.filter((k) => !WORDS_ONLY[k]), 'a new reader of the holding mark: ask waitsForAnswer (per message) there, or list it with why it reads the words themselves').toEqual([])
    expect(Object.keys(WORDS_ONLY).filter((k) => !raw.includes(k)), 'listed but no longer a plain reader: take it off').toEqual([])
    for (const why of Object.values(WORDS_ONLY)) expect(why.length).toBeGreaterThan(20)
    // The rule's own readers are found the same way.
    expect([...all].filter(([, asks]) => asks).map(([k]) => k)).toEqual(expect.arrayContaining([
      'src/core/org/thread-view.ts > cardView', 'src/core/org/thread-answer-write.ts > setAnswers', 'src/core/org/thread-handed-result.ts > handedFills',
    ]))
  })

  it('nothing writes "no answer, or holding words" by hand: that is waitsForAnswer', () => {
    const byHand = /!\s*(\w+)\.answer\s*\|\|\s*isInterim\(\1\)|isInterim\((\w+)\)\s*\|\|\s*!\s*\2\.answer\b/
    expect(FILES.filter((f) => byHand.test(code(f)))).toEqual([])
    expect(byHand.test('(!m.answer || isInterim(m))')).toBe(true)
    expect(byHand.test('isInterim(x) || !x.answer')).toBe(true)
  })

  it('the scan finds a reader however it reads the mark', () => {
    for (const s of ['if (isInterim(m)) n++', 'x.answer?.interim === true', 'm.answer.interim && go()', 't.messages.some(isInterim)', 'xs.filter(isInterim).length', 'const f = isInterim']) expect(MARK.test(s), s).toBe(true)
    for (const s of ['interim: true', 'const { interim } = a']) expect(MARK.test(s), s).toBe(false)
    // An import names it and reads nothing.
    expect(MARK.test("import { heldOpen, isInterim } from './thread-view.js'".replace(IMPORTS, ''))).toBe(false)
    // Splitting the card's waiting rows by their holding words is no reader; anything else on the line is.
    expect(MARK.test('const h = card.waiting.filter(isInterim)'.replace(OF_WAITING, ''))).toBe(false)
    expect(MARK.test('const h = now.waiting.some((x) => isInterim(x) && go(x))'.replace(OF_WAITING, ''))).toBe(false)
    expect(MARK.test('const h = card.waiting.filter(isInterim) || t.messages.some(isInterim)'.replace(OF_WAITING, ''))).toBe(true)
    expect(MARK.test("import {\n  heldOpen,\n  isInterim,\n} from './thread-view.js'".replace(IMPORTS, ''))).toBe(false)
  })
})
