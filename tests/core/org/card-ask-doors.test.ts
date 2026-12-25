/**
 * Class guard (experiment threads_ask_is_needs, src/core/org/card-full.ts readAnswered; 2026-12-06): every door through
 * which a session's words reach him on a card in a state other than needs passes the ask rule (a card that asks him,
 * written as a result, is told to its writer). Enumerated from the source, three ways:
 *   1. every write of the thread store that can put a session's summary in his sight (tests/helpers/card-doors-scan.ts,
 *      the walk card-full-doors.test.ts binds each to its read): classed here as asked, or why no session's ask reaches
 *      him through it;
 *   2. every read those doors call reaches readAnswered, the one function that makes the ask read (card-ask.ts),
 *      beside a gap read that is the same with the switch on or off, whenever the switch is on (proved by taking each
 *      piece out of a copy of the source);
 *   3. every thread state but needs (threads-model.ts THREAD_STATES): answered is read; each other state says why not.
 * A new door, read entry or state fails here until it is classed.
 */
import { describe, expect, it } from 'vitest'
import { THREAD_STATES } from '../../../src/core/org/threads-model.js'
import { all, showingWrites, src, unreadWrites } from '../../helpers/card-doors-scan.js'

const ASKED = 'asked: its read is readAnswered, which makes the ask read while the switch is on'
const NEEDS = 'a decision line (state needs): his Needs you already, never told'
/** Each write that can put a session's summary in his sight, and how the ask rule meets it. Keys as card-doors-scan.ts writes them. */
const DOORS: Array<[string, string]> = [
  ['core/human-inbox/letter-to-thread.ts: openNodeThread({ title: subject, text: str(input.markdown) || str(input.tex)', ASKED],
  ['core/human-inbox/letter-to-thread.ts: patchThread({ reply, ...(hit.state === \'needs\' ? { decision: \'same\' as c)', ASKED],
  ['core/org/card-line-below.ts: patchThread(patch)', 'a line on a thread another node holds, never while it waits on him and never a decision line (card-line-below.ts belowPatch drops needs); no ask read, which goes with threads_card_full like its card-full read (card-full-doors.test.ts)'],
  ['core/org/organize/merge.action.ts: writeThreadsFor((cur): { file: ThreadsFile; out: SplitBack; changed?: { kind)', 'his Split back of an Organize merge: each thread gets back the summary it held before the merge, words read when they were written; no session writes one here'],
  ['core/org/request-words-write.ts: writeThreadsFor((cur) => ...)', 'what a line says of his own message (the question in one line, the earlier question it repeats or goes on from): written on his message alone (withRequestWords), never a summary or a state; the scan reads the word in its comment, "reply-card.ts"'],
  ['core/org/reply-card-decision.ts: openNodeThread(input)', NEEDS],
  ['core/org/reply-card-decision.ts: openNodeThreadChecks(input)', NEEDS],
  ['core/org/reply-card-decision.ts: patchThread(patch)', NEEDS],
  ['core/org/reply-card-decision.ts: patchThread({ state: \'answered\', reply: card.since ?? \'\' })', ASKED],
  ['core/org/thread-answers.ts: setThreadAnswers(found)', 'files the chat reply he already read in the chat: he saw its ask there, and its session is told by the chat turn itself'],
  ['core/org/thread-handed-settle.ts: setThreadAnswers(fills)', 'the answer already on the card, filed again under the handed question it answers: words he already has there, no new ask'],
  ['core/org/thread-snooze-wake.ts: patchThread({ state: \'answered\', reply: before.trim() ? withEarlierCut(w)', 'Walnut\'s own fixed words when a snooze ended with no session to wake, over what the card said already: no session\'s words, and no ask'],
  ['core/org/thread-merge-left.ts: patchThread(write.patch)', 'what a merge leaves open, said by the session that merged: never moves a card to needs, and on a decision that stands it goes under that decision\'s own words, asked before'],
  ['core/org/thread-snooze-wake.ts: patchThread({ state: \'answered\', reply: before.trim() ? withEarlierCut(w)', 'Walnut\'s own fixed words when a snooze ended with no session to wake, over what the card said before; an ask read is told to the card\'s session, and there is none to tell'],
  ['core/org/thread-supersede.ts: patchThread({ state: \'pending\', reply: line })', 'Walnut\'s own line on a held card, set pending: no session\'s words'],
  ['core/sessions/status-threads.ts: writeOwnThreads((cur) => ...)', ASKED],
  ['web/routes/org-threads-v1.ts: openNodeThread(input)', ASKED],
  ['web/routes/org-threads-v1.ts: patchThread(patch)', ASKED],
  ['web/routes/org-threads-v1.ts: patchThread(patch)', ASKED],
]

/** Every state but needs, and whether the ask rule reads a card written in it. */
const STATES: Record<string, string> = {
  answered: 'read: putsInSight, then readAnswered',
  new: 'not read: out of his sight at the write (thread-view.ts shownToHim: new and working only once overdue). Reading it would add a first read per such write',
  working: 'not read: out of his sight at the write (thread-view.ts shownToHim: new and working only once overdue). Reading it would add a first read per such write',
  pending: 'not read: out of his sight unless a reply to his words is unread; a task\'s own report ask mirrored as a pending thread is its Needs you already',
}

/** The pieces that make readAnswered make the ask read under the switch and tell it: each one, taken out, must fail askRuleRuns. */
const PIECES = [
  'const askRead = (await askIsNeedsOn()) ? readAsk({ card: cardFaceText(face), taskId, ref: after.id }) : null;',
  'const ask = asked ? askTelling(asked, key, sig, after.id, reply, now) : null;',
  'if (askRead && !asked) askLater(askRead, ',
  '...(ask ? { ask } : {})',
]
/** Where each read entry tells the ask it was handed, in a record of its own (2026-12-06 review): [function, piece]. */
const TOLD_PIECES: Array<[string, string]> = [
  ['export async function opCardRead(', 'if (quick.ask) noteAskTold(input.taskId, after.id, quick.ask);'],
  ['export async function opCardRead(', "...(r.ask ? [{ kind: 'ask' as const, thread: after.id, ...r.ask, stored: after.fullTold }] : []),"],
  ['export function readLinesLater(', "if (r.ask) notes.push({ kind: 'ask', thread: id, ...r.ask, stored: t.fullTold });"],
  ['async function tellNotes(', "if (n.kind === 'ask') noteAskTold(taskId, n.thread, n, Date.now(), replaced);"],
]
/** What is wrong with how the read meets the ask rule, in `full` (card-full.ts) and `ask` (card-ask.ts); [] when right. */
function askRuleRuns(full: string, ask: string): string[] {
  const out: string[] = []
  const body = full.slice(full.indexOf('export async function readAnswered('), full.indexOf('\n}\n', full.indexOf('export async function readAnswered(')))
  for (const p of PIECES) if (!body.includes(p)) out.push(`readAnswered lacks: ${p}`)
  // The gap read is the one it is with the switch off: its rules, never an ask option or other rules.
  if (!/judgeCardWhole\(face, taskId, now, \{ rules: FULL_ANSWERED_RULES, maxTokens: FULL_MAX_TOKENS, confirm: true, votes: ANSWERED_VOTES, awaited: input\.awaited \?\? \(\(\) => false\), ref: after\.id \}\)/.test(body)) out.push('readAnswered: the gap read is not the one it is with the switch off')
  // Every read entry of the doors goes through readAnswered.
  for (const entry of ['export async function opCardRead(', 'export function readLinesLater(']) {
    const at = full.indexOf(entry)
    const fn = at < 0 ? '' : full.slice(at, full.indexOf('\n}\n', at))
    if (!/\breadAnswered\(/.test(fn)) out.push(`${entry} does not call readAnswered`)
  }
  const later = full.slice(full.indexOf('export function readThreadLater('), full.indexOf('\n}\n', full.indexOf('export function readThreadLater(')))
  if (!/\breadLinesLater\(/.test(later)) out.push('readThreadLater does not go through readLinesLater')
  for (const [fn, piece] of TOLD_PIECES) {
    const at = full.indexOf(fn)
    if (at < 0 || !full.slice(at, full.indexOf('\n}\n', at)).includes(piece)) out.push(`${fn} lacks: ${piece}`)
  }
  // A late ask is told the way a gap is (tellNotes), and the ask read reads the card on its own cap.
  const askLater = full.slice(full.indexOf('function askLater('), full.indexOf('\n}\n', full.indexOf('function askLater(')))
  if (!/\btellNotes\(/.test(askLater)) out.push('askLater does not tell the session')
  if (!/auditRead\('ask', \{ system: ASK_SYSTEM, input: askInput\(input\.card\)[^\n]*capMs: ASK_CAP_MS \}\)/.test(ask)) out.push('readAsk does not read the card on its own cap')
  return out
}

describe('every door through which a session\'s words reach him outside needs passes the ask rule', () => {
  it('each write that can put a session\'s summary in his sight is classed, and each asked one is bound to a read', () => {
    const found = showingWrites(all).map((w) => w.key).sort()
    expect(found, 'a new write that can put a session\'s summary in his sight: class it here for the ask rule (and in card-full-doors.test.ts)').toEqual(DOORS.map(([k]) => k).sort())
    const asked = new Set(DOORS.filter(([, how]) => how === ASKED).map(([k]) => k))
    expect(unreadWrites(all, asked), 'an asked door with no read bound to it').toEqual([])
  })

  it('the read every door calls is readAnswered, and it makes the ask read beside an unchanged gap read whenever the switch is on', () => {
    const full = src('core/org/card-full.ts')
    const ask = src('core/org/card-ask.ts')
    expect(askRuleRuns(full, ask)).toEqual([])
    // Proof the check sees each piece: taken out of a copy, one at a time, it is named.
    for (const p of [...PIECES, ...TOLD_PIECES.map(([, x]) => x)]) expect(askRuleRuns(full.replace(p, '/* removed */'), ask).length, p).toBeGreaterThan(0)
    expect(askRuleRuns(full.replace('readAnswered({ taskId: input.taskId, ...(input.sessionId ? { sessionId: input.sessionId } : {}), before: input.before?.threads', 'removedRead({ taskId: input.taskId, before: input.before?.threads'), ask)).toEqual(['export function readLinesLater( does not call readAnswered'])
    expect(askRuleRuns(full.replace('ref: after.id });\n', 'ref: after.id, ask: true });\n'), ask)).toEqual(['readAnswered: the gap read is not the one it is with the switch off'])
    expect(askRuleRuns(full, ask.replace('capMs: ASK_CAP_MS })', '})'))).toEqual(['readAsk does not read the card on its own cap'])
    // The answered read is made in readAnswered alone: no second answered read beside it.
    const answeredReads = all.filter(({ s }) => /rules: FULL_ANSWERED_RULES/.test(s)).map(({ f }) => f)
    expect(answeredReads).toEqual(['core/org/card-full.ts'])
  })

  it('every thread state but needs is classed: answered is read, each other state says why not', () => {
    expect(THREAD_STATES.filter((s) => s !== 'needs').sort(), 'a new thread state: class it here for the ask rule').toEqual(Object.keys(STATES).sort())
    // The read's own gate: only answered and open puts a summary in his sight.
    expect(src('core/org/card-full.ts')).toMatch(/if \(after\.state !== 'answered' \|\| after\.closed\) return false;/)
  })
})
