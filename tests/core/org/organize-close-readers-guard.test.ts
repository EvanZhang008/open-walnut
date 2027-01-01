/**
 * Guard: a thread the Organize key closed is never read as acknowledged by him.
 *
 * Many readers take `closed.by === 'human'` as "he acknowledged it": every answer on the card then
 * reads known, each reply box in the chat says Acknowledged, the task's own thread reads as seen,
 * and a session may no longer write on the card. Organize's close is a close by RULE (every reply
 * seen, nothing waiting on anyone), whoever pressed the key: it is written `by: 'agent'` with
 * `settled: 'organize'`, and who pressed is kept apart in `pressedBy`. No version writes one since
 * 2026-12-28 (the agent closes its own card); the ones stored are read as before. A release that never heard of Organize reads that shape
 * as a close Walnut made by itself, so his message opens the card again.
 *
 * The readers are enumerated from the source: every file under src/ and web/src/ that reads the
 * close's writer. A NEW reader (a new file, or one more read in a file) fails this test until it is
 * looked at and counted here, so nobody adds a "by human means he acknowledged" beside these
 * without meeting Organize's close. Invented garden data.
 *
 * What counts as a read (closedByReads, each with a probe below): `closed.by` written out, with `?`
 * or `!` between; `c.by` in a file that names `const c = ...closed`; and the writer taken out of the
 * close by destructuring, on one line (`const { by } = t.closed`, with other fields, a new name, a
 * `!` or a default after it, and `{ closed: { by } } = t`). Not seen: a destructuring spread over
 * several lines, and a function that takes the close as its argument and names `by` in its
 * parameter list; write those the plain way.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-close-readers'))

import { exchangesOf, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, sharedAnswers } from '../../../src/core/org/thread-view.js'
import { closedBy, closedByHim, opensForNews, reopened, settledByWalnut } from '../../../src/core/org/thread-closed-by.js'
import { closedOnHisWord } from '../../../src/core/org/thread-report-ask.js'
import { closedAsFinished } from '../../../src/core/org/thread-groups.js'
import { closedKept, normalizeThreads, type OrgThread, type ThreadWriter } from '../../../src/core/org/threads-model.js'
import { sweepUnseen } from '../../../src/core/org/thread-sweep.js'
import { closeClass } from '../../../src/core/org/thread-benchmark-rules.js'
import { CLOSE_WHY, organizeClosedReason } from '../../../src/core/org/organize/closed-words.js'

const ROOT = path.resolve(__dirname, '../../..')
const NODE = 'node-garden'
const MOMENT = '2026-12-01T00:00:00.000Z'
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

/**
 * How a file reads the close's writer, and why Organize's close (`by: 'agent'`) reads right there:
 *   his      `by === 'human'` means his own act (an Acknowledge, his close): false for Organize's close;
 *   not-his  `by !== 'human'` means a close Walnut or a node made: true for Organize's close;
 *   agent    `by === 'agent'` with another fact of the close (settled, dropped);
 *   copy     the writer is copied or reported, no decision rests on it.
 * `n`: how many lines of the file read it.
 */
const READERS: Record<string, { n: number; how: Array<'his' | 'not-his' | 'agent' | 'copy'>; note: string }> = {
  'src/core/human-inbox/sign-in-card.ts': { n: 1, how: ['his'], note: 'a sign-in card he closed himself closes its letters; Organize leaves a card that names a letter alone (organize/guards.ts), and a close of its would not count as his' },
  'src/core/org/thread-view.ts': { n: 1, how: ['his'], note: 'exchangesOf ackedByHim: every answer on a card he closed reads known' },
  'src/core/org/thread-subject-pairs.ts': { n: 1, how: ['his'], note: 'seenThereAt: his close of a task\'s thread is when he read its result' },
  'src/core/org/threads-model.ts': { n: 3, how: ['not-his', 'copy'], note: 'closedKept (a finished close kept while unread), normalizeThread twice (a missing writer reads human); his reply reopens a closed card whoever closed it, so fileMessage reads no writer' },
  'src/core/org/thread-closed-by.ts': { n: 2, how: ['agent', 'his'], note: 'closedBy: agent with settled is a close by rule (walnut); human is his' },
  'src/core/org/thread-closed-unread.ts': { n: 1, how: ['not-his'], note: 'closedByItsQuestion: a count of the cards Walnut closed over an unread answer; Organize\'s close is settled, so none of its cards is in it' },
  'src/core/org/thread-report-ask.ts': { n: 2, how: ['his', 'his'], note: 'endedByClose: a close by himself ends a question whenever it was asked, a session\'s only on words of his newer than it. (thread-requests-write.ts keepShut, questionShut). closedOnHisWord: his close keeps a standing ask\'s place, and opened again gives its questions back (openShut); Organize\'s close rests on no word of his and ends none' },
  'src/core/org/his-answers.ts': { n: 1, how: ['his'], note: 'shutAfterWords: a question he wrote to is over by his own close of its card after it, so the same again is refused; a close by another is none of his and leaves his words as they are read.' },
  'src/core/org/held-on-card.ts': { n: 1, how: ['his', 'copy'], note: 'heldOnCards: a held question ends with his own close of its card, and is his again once he opens it; a close with no settled and a why is recorded with its writer, so Organize\'s ends none' },
  'src/core/org/request-records.ts': { n: 1, how: ['not-his'], note: 'withRecords: a close of an agent\'s, Organize\'s too, is done with every Request of the card' },
  'src/core/org/thread-groups.ts': { n: 1, how: ['not-his'], note: 'closedAsFinished: a close with its why, not by him, is drawn as finished' },
  'src/core/org/ask-taken.ts': { n: 1, how: ['not-his'], note: 'closedWithReason: a close by the task\'s own session with its why ends its question; Organize\'s, by agent, is none' },
  'src/core/org/ask-threads.ts': { n: 1, how: ['agent'], note: 'an ask thread Walnut dropped (how dropped): never an acked close' },
  'src/core/org/thread-merged-record.ts': { n: 1, how: ['copy'], note: 'the merged record keeps the writer it had' },
  'src/core/org/threads-held.ts': { n: 1, how: ['copy'], note: 'the inventory says who ended a thread' },
  'src/core/sessions/settled-asks.ts': { n: 1, how: ['his'], note: 'putAwayByHim: only his own close makes his words on it over by itself; under Organize\'s, by agent, they are over only by his Acknowledge there' },
  'src/core/org/thread-capture.ts': { n: 1, how: ['copy'], note: 'a capture lists who closed it' },
  'web/src/components/org/ack-stay.ts': { n: 1, how: ['his', 'not-his'], note: 'takenBy: a card that left by his own close elsewhere is no news of a task\'s; Organize\'s is one he did not write' },
  'web/src/components/org/OneCardView.tsx': { n: 1, how: ['not-his'], note: 'the card he is on stands, and the foot says his last one changed since, when somebody else closed it; a close by Organize, by the agent, is one of those' },
  'web/src/components/org/closed-reason.ts': { n: 4, how: ['his', 'not-his'], note: 'the Closed row: Organize\'s close is answered first, by its own words (organizeClosedReason)' },
  'web/src/components/org/thread-fold-default.ts': { n: 1, how: ['not-his'], note: 'a close he did not make counts as news for the fold' },
  'web/src/components/org/thread-moves.ts': { n: 2, how: ['his', 'not-his'], note: 'his Acknowledge is a move he made; a finished close is one Walnut made' },
  'src/core/org/card-seen.ts': { n: 1, how: ['his'], note: 'boxReadByHim: his own close of the card after a box was filed reads that box seen (a reply box in the chat says Acknowledged after his close); a close by Organize is by the agent, so it reads no box seen' },
  'src/core/org/thread-benchmark-rules.ts': { n: 2, how: ['his', 'agent'], note: 'closeClass: human is himself; agent with settled is walnut, which is where an Organize close counts' },
  'src/core/org/reply-card-decision.ts': { n: 1, how: ['copy'], note: 'closedWhy: a line on a thread another task closed names that task, never a reading of his Acknowledge' },
  'src/core/org/thread-text-said.ts': { n: 1, how: ['his'], note: 'the step old_texts: an old text on a card he closed himself was read by that close; under Organize\'s, by agent, it is read only by a mark of his' },
}

const DIRECT = /\bclosed[?!]?\.by\b/
const ALIAS = /\bconst c = [\w.?!]*\bclosed\b/
const ALIAS_READ = /\bc\.by\b/
/** `{ ..., by, ... } = <something>.closed`: the writer taken out of the close, alone or renamed, the close with `!`, a cast or a default after it. */
const DESTRUCTURED = /\{[^{}=]*\bby\b[^{}=]*\}\s*=\s*[^;=]*\bclosed\b/
/** `{ closed: { ..., by, ... } } = <thread>`: the same through the thread. An object that WRITES a close has no `=` after its brace. */
const DESTRUCTURED_THROUGH = /\bclosed\s*:\s*\{[^{}]*\bby\b[^{}]*\}[^;=]*\}\s*=(?![=>])/

/** How many code lines of `text` read the writer of a close. */
function closedByReads(text: string): number {
  if (!/\bby\b/.test(text)) return 0
  const aliased = ALIAS.test(text)
  return text.split('\n').filter((line) => {
    const code = line.trim()
    if (code.startsWith('*') || code.startsWith('//') || code.startsWith('/*')) return false
    return DIRECT.test(line) || (aliased && ALIAS_READ.test(line)) || DESTRUCTURED.test(line) || DESTRUCTURED_THROUGH.test(line)
  }).length
}

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'node_modules' ? [] : sources(path.join(dir, e.name))) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : [])
}

/** Every file that reads the writer of a thread's close, with how many of its code lines do. */
function readersOfClosedBy(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const file of [...sources('src'), ...sources('web/src')]) {
    const n = closedByReads(fs.readFileSync(path.join(ROOT, file), 'utf8'))
    if (n) out[file.split(path.sep).join('/')] = n
  }
  return out
}

/** The close an older version's Organize key stored (none is made since 2026-12-28; the ones there still read so). */
const organizeClosed = (t: OrgThread, pressedBy: ThreadWriter, at: string): OrgThread => ({ ...t, closed: { how: 'acked', at, by: 'agent', settled: 'organize', why: CLOSE_WHY, pressedBy } } as OrgThread)
let seq = 0
const q = (min: number, asked: string, said: string, seen: boolean) => ({
  id: `tm-${(++seq).toString(16).padStart(8, '0')}`, at: ago(min), text: asked, via: 'chat', readsNothing: true,
  answer: { text: said, at: ago(min - 1), part: true }, ...(seen ? { readAt: ago(min - 2) } : {}),
})
const thread = (messages: unknown[], extra: Record<string, unknown> = {}): OrgThread => ({
  id: `th-${(++seq).toString(16).padStart(8, '0')}`, title: 'Compost bins turned', titled: true, state: 'answered', createdAt: ago(900), updatedAt: ago(60), by: `task:${NODE}`, messages, ...extra,
}) as unknown as OrgThread
const PRESSERS: ThreadWriter[] = ['human', 'agent', `task:${NODE}`]

describe('the scan sees every way a file reads the writer of a close (probe)', () => {
  it.each([
    ['written out', 'if (t.closed.by === \'human\') return true', 1],
    ['with ? or ! between', 'const his = t.closed?.by === \'human\' || u.closed!.by === \'human\'', 1],
    ['through the alias c', 'const c = thread.closed\nreturn c.by === \'human\'', 1],
    ['destructured', 'const { by } = t.closed', 1],
    ['destructured with other fields and a new name', 'const { at, by: who, why } = thread.closed!', 1],
    ['destructured with a default after the close', 'const { by } = t.closed ?? {}', 1],
    ['destructured with let, and with a cast', 'let { by } = (t.closed as ThreadClosed)', 1],
    ['destructured through the thread', 'const { closed: { by } } = t', 1],
    ['destructured through the thread, beside other fields', 'const { id, closed: { at, by: who }, title } = thread', 1],
    ['two reads on two lines', 'const { by } = a.closed\nconst late = b.closed.by !== \'human\'', 2],
  ])('%s', (_what, code, n) => {
    expect(closedByReads(code)).toBe(n)
  })

  it.each([
    ['a comment', '// const { by } = t.closed\n * reads closed.by here'],
    ['a write of a close', 'return { ...rest, closed: { how: \'acked\', at, by: \'agent\', settled: \'organize\', why, pressedBy } }'],
    ['a write of a close kept in a constant', 'const next = { ...t, closed: { how: \'acked\', at, by } }'],
    ['the writer of something else', 'const { by } = input\nconst { at } = t.closed\nif (t.by === \'human\') return'],
    ['another field of the close', 'const { at, why } = t.closed'],
    ['c.by with no alias of a close', 'const c = card\nreturn c.by'],
  ])('not a read: %s', (_what, code) => {
    expect(closedByReads(code)).toBe(0)
  })
})

describe('who reads the writer of a close', () => {
  it('every reader is in the table, with as many reads as it has', () => {
    const found = readersOfClosedBy()
    expect(Object.keys(found).length).toBeGreaterThanOrEqual(10)
    expect(found, 'a reader of closed.by that is not counted here: check that Organize\'s close (by agent, settled organize, pressedBy) reads right there, then count it in READERS').toEqual(Object.fromEntries(Object.entries(READERS).map(([file, r]) => [file, r.n])))
  })

  it('no file writes Organize\'s close any more: the agent closes its own card, in its own name', () => {
    for (const file of sources('src')) expect(fs.readFileSync(path.join(ROOT, file), 'utf8'), file).not.toMatch(/closed: \{[^}]*settled: 'organize'/)
  })
})

describe.each(PRESSERS)('a thread Organize closed when %s pressed the key', (presser) => {
  it('is a close by rule: by agent, settled organize, the presser kept apart', () => {
    const closed = organizeClosed(thread([q(90, 'Turned?', 'Turned.', true)]), presser, ago(0)).closed!
    expect(closed).toEqual({ how: 'acked', at: ago(0), by: 'agent', settled: 'organize', why: CLOSE_WHY, pressedBy: presser })
  })

  it('gains no known mark: an answer he has not read is still unread on it', () => {
    // The pure close on a card with an unread reply (the action itself never closes one: rule 2).
    const open = thread([q(90, 'Turned?', 'Turned.', true), q(40, 'And the lid?', 'The lid is cracked.', false)])
    const closed = organizeClosed(open, presser, ago(0))
    expect(exchangesOf(closed).map((x) => x.known)).toEqual(exchangesOf(open).map((x) => x.known))
    expect(exchangesOf(closed).some((x) => !x.known)).toBe(true)
    // Opened again, the card names the same unread words as before the close.
    const again = reopened(closed, open.updatedAt)
    expect(sweepUnseen(again, NOW, sharedAnswers([again]))).toEqual(sweepUnseen(open, NOW, sharedAnswers([open])))
  })

  it('reads to every rule as a close Walnut made by rule, never as his own', () => {
    const t = organizeClosed(thread([q(90, 'Turned?', 'Turned.', true)]), presser, ago(5))
    expect([closedBy(t), closedByHim(t), settledByWalnut(t), opensForNews(t)]).toEqual(['walnut', false, true, true])
    expect(closedOnHisWord(t)).toBe(false)
    expect(closedAsFinished(t)).toBe(true)
    // The Threads benchmark counts it among the closes Walnut made, whoever pressed the key.
    expect(closeClass(t)).toBe('walnut')
    // Nothing unread on it, so it goes as any closed thread does.
    expect(closedKept(t)).toBe(false)
    expect(reopened(t, ago(0)).closed).toBeUndefined()
  })

  it('reads the same after the store wrote and read it, and to a release that never heard of Organize', () => {
    const t = organizeClosed(thread([q(90, 'Turned?', 'Turned.', true)]), presser, ago(5))
    const read = normalizeThreads(JSON.parse(JSON.stringify({ version: 1, taskId: NODE, threads: [t] })), NODE, 'en').threads[0]!
    expect(read.closed).toEqual(t.closed)
    // The previous release's own rules, word for word: a close by rule is `by` agent with `settled`
    // (so his message opens it again), and the Closed row says "Closed by Walnut: <why>".
    const c = read.closed!
    expect(c.by === 'agent' && !!c.settled).toBe(true)
    expect(!!c.why && c.by !== 'human').toBe(true)
    expect(c.by === 'human').toBe(false)
  })

  it('says on its Closed row that Organize closed it, why, and who ran it', () => {
    const c = organizeClosed(thread([q(90, 'Turned?', 'Turned.', true)]), presser, ago(5)).closed
    expect(organizeClosedReason(c)).toBe(`Closed by Organize: ${CLOSE_WHY} (${presser === 'human' ? 'you ran it' : 'an agent ran it'})`)
  })
})
