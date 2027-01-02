/**
 * The class guard of a decision whose card leaves needs without his answer (src/core/org/ask-taken.ts;
 * 2026-12-15 review: a card of the task's own session took the task's question off its report, then
 * an agent set the card pending while the session was idle, and the decision was asked by nothing).
 *
 * The rule reads the card as it is, never who wrote it, so every writer is covered by construction
 * as long as each way a card can be out of needs has a case. Both are read from the source:
 *  - the ways: every state of THREAD_STATES, every field of ThreadClosed, and every field of a thread
 *    that asksHim or needsThreadOf reads (the predicates that say a card still asks) is listed in
 *    EXITS with its case: asked again, or held (his word, or the decision carried elsewhere). Each
 *    case runs through takenAskHeld here. A new state, close field or predicate read fails.
 *  - the writers: every file under src/core that writes a card out of needs (a state other than
 *    needs, a close, a snooze, a move, a pointer to another task's ask) is listed in WRITERS with the
 *    exits it makes. A new writer fails until it names its exits, each of which has its case.
 *
 * Invented garden data.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-taken-guard'))

import { takenAskHeld, type TakenHeld } from '../../../src/core/org/ask-taken.js'
import { askTakenOf, takenOff, withTakenAskBack, withoutOwnAsk } from '../../../src/core/org/thread-report-ask.js'
import { THREAD_STATES } from '../../../src/core/org/threads-model-facts.js'
import { closeReplaced } from '../../../src/core/org/thread-supersede.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import type { StatusReport } from '../../../src/core/user-status.js'

const ROOT = path.join(__dirname, '..', '..', '..')
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8')
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

const TASK = 'task-garden-1'
const AT = '2026-12-15T10:00:00.000Z'
const LATER = '2026-12-15T10:05:00.000Z'
const ASK = 'Which bed do the leeks go in: the south bed or the east bed?'
const asked: StatusReport = { state: 'needs', at: AT, ask: ASK, ask_id: 'ask-1eek5', ask_more: 'The south bed gets the most sun.', ask_options: [{ label: 'South bed' }, { label: 'East bed' }] } as StatusReport
const report = takenOff(withoutOwnAsk(asked), asked, 'th-c0ffee01', LATER)
const task = { id: TASK, phase: 'IN_PROGRESS', status: 'todo', status_report: report } as never

/** The card that took the question, as a node's thread_create put it up. */
const card = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-c0ffee01', title: 'Leek bed', titled: true, state: 'needs', askId: 'ask-1eek5', askIdByWords: 'ask-1eek5',
  reply: `${ASK} I recommend the south bed.`, reply_by: `task:${TASK}`, by: `task:${TASK}`,
  options: [{ id: 'o1', label: 'South bed' }, { id: 'o2', label: 'East bed' }],
  createdAt: AT, updatedAt: LATER, needsAt: LATER, messages: [], ...over,
} as OrgThread)
const closed = (c: Record<string, unknown>) => card({ closed: { how: 'dropped', at: LATER, by: 'agent', ...c } as never })
const future = '2099-01-01T00:00:00.000Z'
/** The task's own new card that replaced the card (supersedes), and the old card as the supersede left it. */
const NEW_CARD = { id: 'th-c0ffee03', title: 'Leek bed or cold frame' }
const newCard = (over: Partial<OrgThread> = {}) => card({ ...NEW_CARD, askId: 'ask-c01dfr4m', askIdByWords: undefined, reply: 'Shall the leeks wait in the cold frame for a fortnight first?', options: [{ id: 'o3', label: 'Yes' }, { id: 'o4', label: 'No' }], ...over })
/** The old card as the supersede leaves it, written by the store's own rule: closed, or open with an answer he has not read. */
const replacedCard = (unread = false) => {
  const at = { at: AT, filedAt: AT }
  const old = card({ opener: { text: ASK, at: AT, from: 'node', by: `task:${TASK}`, req: 1, round: 'A', replies: [
    ...(unread ? [{ name: 'A1', text: 'The leeks are ready to go out.', kind: 'answer', from: 'answer', ...at }] : []),
    { name: 'A2', text: `${ASK} I recommend the south bed.`, kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-1eek5', ...at }] } as never })
  return closeReplaced({ version: 1, taskId: TASK, threads: [old] }, old.id, NEW_CARD.id, `task:${TASK}`, LATER).file.threads[0]!
}

/** `t`, asked something else after it was replaced; that question ended without his answer. */
const askedSince = (t: OrgThread): OrgThread => {
  const o = t.opener as unknown as { replies: object[] }
  const at = '2026-12-15T10:20:00.000Z'
  return { ...t, opener: { ...o, replies: [...o.replies, { name: 'A3', text: ASK, kind: 'ask', from: 'ask', ask: ASK, askId: 'ask-1eek5', at, filedAt: at, acted: { at, how: 'legacy' } }] } } as never
}

/** Each way a card is out of needs, from the source, with the threads that show it and its case (null: asked again). */
const EXITS: Record<string, { threads: () => OrgThread[]; held: TakenHeld | null }> = {
  'state:new': { threads: () => [card({ state: 'new' })], held: null },
  'state:working': { threads: () => [card({ state: 'working' })], held: null },
  'state:answered': { threads: () => [card({ state: 'answered' })], held: null },
  'state:pending': { threads: () => [card({ state: 'pending' })], held: null },
  'closed.how:acked': { threads: () => [card({ closed: { how: 'acked', at: LATER, by: `task:${TASK}` } as never })], held: null },
  'closed.how:dropped': { threads: () => [closed({})], held: null },
  'closed.by:human': { threads: () => [closed({ by: 'human' })], held: 'his_close' },
  'closed.by:agent': { threads: () => [closed({ by: 'agent' })], held: null },
  'closed.reacted': { threads: () => [closed({ reacted: true })], held: 'his_close' },
  'closed.settled:chat': { threads: () => [closed({ settled: 'chat' })], held: 'his_close' },
  'closed.settled:organize': { threads: () => [closed({ how: 'acked', settled: 'organize', why: 'You have seen every reply.', pressedBy: 'human' })], held: null },
  'closed.onHisWord': { threads: () => [closed({ onHisWord: { quote: 'drop it' } })], held: 'his_close' },
  'closed.told': { threads: () => [closed({ told: true })], held: null },
  'closed.at': { threads: () => [closed({})], held: null },
  'closed.why': { threads: () => [closed({ why: 'The seedlings need another week inside.' })], held: null },
  // The task's own session closed it and said why: its word that the question is over. With no reason he would only see it gone.
  'closed.why, by its own task': { threads: () => [closed({ by: `task:${TASK}`, why: 'The seedlings need another week inside.' })], held: 'its_close' },
  'closed.why, by another task': { threads: () => [closed({ by: 'task:task-other', why: 'The seedlings need another week inside.' })], held: null },
  // A merge closes the card under the one it went into: that one carries the decision.
  'closed.merged': { threads: () => [closed({ how: 'dropped' }), card({ id: 'th-c0ffee02', reply_by: 'human', by: 'human' })], held: 'carried' },
  'movedTo:carried there': { threads: () => [card({ closed: { how: 'dropped', at: LATER, by: 'agent', told: true } as never, movedTo: { task: 'task-lead', title: 'Garden lead', at: LATER, by: 'agent' } as never })], held: 'moved' },
  'snoozed.by:human': { threads: () => [card({ snoozed: { until: future, at: LATER, by: 'human' } })], held: 'carried' },
  // An agent's snooze puts no question of his aside: the card asks him all the while, so nothing asks it again.
  'snoozed.by:agent': { threads: () => [card({ snoozed: { until: future, at: LATER, by: `task:${TASK}` } })], held: 'carried' },
  // Replaced by the task's own new card (supersedes): that card asks him in its place.
  'replaced by its new card': { threads: () => [replacedCard(), newCard()], held: 'replaced' },
  'replaced, stepped aside open': { threads: () => [replacedCard(true), newCard()], held: 'replaced' },
  // Replaced for an earlier question, open since with an answer he had not read: this one it took and let go, unanswered.
  'replaced once, then asked this and let it go': { threads: () => [askedSince(replacedCard(true)), newCard()], held: null },
  'replaced, the new card closed by him': { threads: () => [replacedCard(), newCard({ closed: { how: 'dropped', at: LATER, by: 'human' } as never })], held: 'replaced' },
  'replaced, the new card set aside by an agent': { threads: () => [replacedCard(), newCard({ state: 'pending' })], held: null },
  'askOwner': { threads: () => [card({ askOwner: { task: 'task-other', at: LATER } as never })], held: 'carried' },
  'his message after the ask': { threads: () => [card({ state: 'working', messages: [{ id: 'tm-c0ffee01', at: LATER, text: 'South bed', via: 'follow-up' } as never] })], held: 'his_word' },
}

/** Fields of ThreadClosed the cases above name (a new one fails: how does it read for the ask?). */
const CLOSE_FIELDS = ['reacted', 'how', 'at', 'by', 'told', 'settled', 'onHisWord', 'quoted', 'why', 'unread', 'pressedBy']
/** Fields of a thread the predicates read that say a card still asks: each has an exit case. */
const PREDICATE_READS: Record<string, string> = {
  closed: 'closed.*', movedTo: 'movedTo:carried there', state: 'state:*', askOwner: 'askOwner', snoozed: 'snoozed.by:*',
}

/**
 * Every file under src/core that writes a card out of needs, and the exits its writes make (each an
 * EXITS case). `his`: the writer files his own answer or acts on his own press only.
 */
const WRITERS: Record<string, string[]> = {
  'src/core/human-inbox/letter-to-thread.ts': ['state:answered'],
  // The sign-in card once nothing is owed: Walnut's own card, no question of a task's.
  'src/core/human-inbox/sign-in-card.ts': ['state:answered', 'closed.by:agent'],
  // The card that showed the task's question he answered on another card: his word (takenAskHeld reads it, wasAnsweredThere).
  'src/core/org/answered-twins.ts': ['state:working'],
  'src/core/org/ask-threads.ts': ['closed.by:agent'],
  // The agent said that words he wrote in the chat after the question answer it: that message stands on the card.
  'src/core/org/answer-said.ts': ['his message after the ask'],
  'src/core/org/asked-answer.ts': ['his message after the ask'],
  // A card at work goes back to what it was before messages that ask for nothing (asItStood): never one out of needs, for those are not kept (ThreadMessage.cardWas).
  'src/core/org/message-reactions.ts': ['state:answered', 'state:working'],
  'src/core/org/held-thread-model.ts': ['state:answered', 'closed.reacted', 'closed.by:human'],
  // Opened for a message filed on it: the question it was closed on is over, asked again as after that close.
  'src/core/org/news-opens-card.ts': ['state:answered'],
  'src/core/org/one-decision-answered.ts': ['his message after the ask'],
  // It counts the group a copy with nothing left for him would be in, and stores no thread: no exit.
  'src/core/org/reply-card-decision.ts': ['state:answered'],
  // A card closed long ago that a repair puts back, its question over: nothing of a task's work waits on it.
  'src/core/org/thread-put-back.ts': ['state:answered'],
  'src/core/org/thread-ack-undo.ts': ['state:answered'],
  'src/core/org/thread-back-to-him.ts': ['state:working'],
  'src/core/org/thread-ack.ts': ['state:answered', 'state:pending', 'state:working', 'closed.reacted'],
  'src/core/org/thread-answer-ack.ts': ['state:working'],
  'src/core/org/thread-box-follow-up.ts': ['his message after the ask'],
  // An explicit reopen of a thread Walnut closed that says no state and no words: it is open again as pending (settledUpdate).
  'src/core/org/thread-closed-by.ts': ['state:pending'],
  'src/core/org/thread-complete-close.ts': ['closed.by:agent'],
  'src/core/org/thread-explicit-open.ts': ['state:working'],
  // An answered thread an Undo brings back with nothing left for him, closed by his Acknowledge on the kept one: never a card in needs, no exit.
  'src/core/org/thread-acked-since.ts': [],
  // It asks how the summary of a card would read at work, and stores no thread: no exit.
  'src/core/org/thread-merge-carry.ts': [],
  // It runs the next ordinary write on a card in memory, beside a made-up one, and stores no thread: no exit.
  'src/core/org/thread-step-check.ts': [],
  // A new thread that only groups others, made closed: no card that waited on him, no exit.
  'src/core/org/thread-layers.ts': [],
  // It asks, on a copy at work, whether an unread reply alone keeps the card in his sight (leftReplyStands), and stores no thread: no exit.
  'src/core/org/thread-merge-carry.ts': [],
  // What a merge leaves open: a card in needs gets the words with no state (leftWrite), so it stays in needs; these are for a card in no needs.
  'src/core/org/thread-merge-left.ts': ['state:answered', 'state:pending', 'state:working'],
  'src/core/org/thread-merge-way.ts': ['state:working', 'askOwner'],
  'src/core/org/thread-merged-record.ts': ['closed.merged'],
  'src/core/org/thread-question.ts': ['state:answered', 'state:working'],
  'src/core/org/thread-reply-rows.ts': ['state:pending'],
  'src/core/org/thread-reply.ts': ['state:pending'],
  'src/core/org/thread-report-ask.ts': ['state:pending'],
  'src/core/org/thread-settle.ts': ['closed.settled:chat'],
  // Its snooze ended, no session can go on with it and it is not in his sight: it comes back as an update that says so.
  'src/core/org/thread-snooze-wake.ts': ['state:answered'],
  'src/core/org/thread-supersede.ts': ['state:answered', 'closed.how:dropped', 'replaced by its new card', 'replaced, stepped aside open'],
  'src/core/org/thread-task-ask.ts': ['state:pending'],
  // A merge split back with no record of the merged thread left: the thread made again from its messages, as a new one.
  'src/core/org/thread-unmerge.ts': ['state:new'],
  'src/core/org/threads-model.ts': ['state:new', 'state:working', 'closed.how:acked', 'closed.by:agent', 'closed.by:human', 'closed.onHisWord', 'closed.merged', 'movedTo:carried there', 'snoozed.by:agent', 'snoozed.by:human'],
  'src/core/org/threads-store.ts': ['state:answered', 'state:pending', 'state:working', 'askOwner'],
  // His answer to the same decision on another card, or in the task it points at: the card waits on him no more.
  'src/core/org/undecided-write.ts': ['state:working'],
  'src/core/org/turn-words.ts': ['state:answered'], // a card line of a turn that gave him news first, written by the state lines' own rule
  // It asks which of his questions would wait once the thread is handed back (asItWaits), and stores no state: no exit.
  'src/core/org/unnamed-answer.ts': ['state:answered'],
  'src/core/sessions/status-thread-line.ts': ['state:answered', 'state:working'],
  'src/core/sessions/status-threads.ts': ['state:working'],
}
/** A write of a card out of needs, as the files above write one. */
const WRITE = /state: '(?:new|working|answered|pending)'|closed: \{ how|const closed: ThreadClosed|\.snoozed = \{|const movedTo: ThreadMove|\baskOwner: (?!_)\w/
/** Files under src/core whose matching writes are another store's states, never a thread's (ask-id-words.ts: askOwner named in a registry string; thread-view.ts: the shared view, which asks what the card would show in another state and writes nothing; node-view-compute.ts: asks the pointer rule of a question left open, and writes nothing; reply-card-earlier.ts: what a line of the reply says, before any line is written). */
const NOT_THREADS = new Set([
  'src/core/org/thread-view.ts',
  'src/core/org/node-view-compute.ts',
  'src/core/org/ask-id-words.ts',
  'src/core/org/reply-card-earlier.ts',
  'src/core/cloud-chat-outbox.ts', 'src/core/hosts/exec-grants.ts', 'src/core/hosts/host-exec-grant.ts', 'src/core/human-inbox/replica-state.ts',
  'src/core/leader/switch/home-sessions.ts', 'src/core/offline-handover.ts', 'src/core/peers/envelope-kit.ts', 'src/core/plugin-jobs/manager.ts',
  'src/core/session-auto-recover.ts', 'src/core/sessions/engine-switch-watch.ts', 'src/core/sessions/engine-switch.ts', 'src/core/sessions/owed-waits.ts',
  'src/core/sessions/session-stop.ts', 'src/core/sessions/status-thread-types.ts', 'src/core/task-lines.ts', 'src/core/types.ts', 'src/core/usage-watch/route.ts',
  'src/core/user-status.ts', 'src/core/worker-status.ts',
])

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
  })
}


describe('every way a card is out of needs has a case', () => {
  it('every state of THREAD_STATES but needs', () => {
    const named = Object.keys(EXITS).filter((k) => k.startsWith('state:')).map((k) => k.slice(6)).sort()
    expect(named).toEqual(THREAD_STATES.filter((s) => s !== 'needs').slice().sort())
  })

  it('every field of ThreadClosed', () => {
    const src = code(read('src/core/org/thread-types.ts'))
    const body = /export interface ThreadClosed \{([\s\S]*?)\n\}/.exec(src)![1]
    const fields = [...body.matchAll(/^\s*(\w+)\??:/gm)].map((m) => m[1]).sort()
    expect(fields).toEqual([...CLOSE_FIELDS].sort())
  })

  it('every field the predicates that say a card still asks read', () => {
    // inNeeds and asksHim live in ask-alike.ts, asideNotByHim and needsThreadOf (decisionOn) in card-decision.ts.
    const src = code(read('src/core/org/ask-alike.ts')) + code(read('src/core/org/card-decision.ts'))
    const reads = new Set<string>()
    for (const fn of [/export const inNeeds = [^\n]*/, /export const asksHim = [^\n]*/, /export const asideNotByHim = [^\n]*/, /export function decisionOn\([\s\S]*?\n\}/]) {
      for (const m of (fn.exec(src)?.[0] ?? '').matchAll(/\bt\.(\w+)/g)) reads.add(m[1])
    }
    expect([...reads].sort()).toEqual(Object.keys(PREDICATE_READS).sort())
  })

  for (const [exit, c] of Object.entries(EXITS)) {
    it(`${exit}: ${c.held ?? 'asked again'}`, () => {
      expect(takenAskHeld(task, c.threads())).toBe(c.held)
    })
  }

  it('the card still waiting keeps it, and asked again it is the ask as it was', () => {
    expect(takenAskHeld(task, [card()])).toBe('carried')
    expect(askTakenOf(report)?.ask.ask).toBe(ASK)
    expect(withTakenAskBack(report)).toEqual(asked)
  })
})

describe('every writer of a card out of needs names its exits', () => {
  it('the writers under src/core, read from the source', () => {
    const files = walk(path.join(ROOT, 'src', 'core')).map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
    const writers = files.filter((rel) => !NOT_THREADS.has(rel) && WRITE.test(code(read(rel)))).sort()
    expect(writers).toEqual(Object.keys(WRITERS).sort())
    // A file that makes no exit reaches no door of the thread store.
    for (const [rel, exits] of Object.entries(WRITERS)) if (!exits.length) expect(code(read(rel)), rel).not.toMatch(/threads-store|\b(?:mutateThreads|writeThreadsFor|patchThread|updateThread)\(/)
    for (const [rel, exits] of Object.entries(WRITERS)) for (const e of exits) expect(Object.keys(EXITS), `${rel}: ${e}`).toContain(e)
  })
})
