/**
 * Ratchet: a thread is stored once, on the task that owns it (experiment threads_pop_up,
 * src/core/org/thread-popup.ts; 2026-11-20, the user: "when we reply in parent do we give both
 * parent and child a copy?", and the lead's answer: one record, a view above it).
 *
 * Fails when threads-store.ts gains an exported function nobody classified here (a new writer must
 * say why it writes only the record where it lives), when the move stops relocating under the
 * experiment (a copy left behind), and on the pure rules: a reply still open keeps its owner from
 * closing the thread, a decision keeps its ask id while only reworded, a viewer's counts never
 * gain a Needs you for a thread below. The server flow is tests/e2e/threads-pop-up.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import * as store from '../../../src/core/org/threads-store.js'
import { emptyThreads, fileMessage, normalizeThreads, openThread, relocateThreadOut, updateThread, ThreadError, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { setThreadsPopUp, stampAskIds } from '../../../src/core/org/thread-popup-rules.js'
import { threadCounts } from '../../../src/core/org/thread-groups.js'
import { viewersOf, ownersBelow } from '../../../src/core/org/thread-popup.js'
import { orgPlaces } from '../../../src/core/org/thread-follow.js'
import { answeredText, ANSWERED_MAX } from '../../../src/core/org/thread-answered-notes.js'
import type { Task } from '../../../src/core/types.js'

const SRC = path.resolve(import.meta.dirname, '../../../src/core/org/threads-store.ts')

/** Each export of the store, and why it works on the one record where the thread lives. */
const WRITERS: Record<string, string> = {
  rewriteThreads: 'the one change of every stored thread to today\'s shape, asked for by hand, and its way back: messages put anew in place on the node that holds them (thread-one-shape-run.ts)',
  markNeedsBuzzed: 'stamps the record on the node that holds it',
  markFullTold: 'stamps the card-full tellings on the record of the node that holds it',
  setRequestReadable: 'writes a request\'s readable version on the record of the node that holds it, in place, only while its words are the ones it was made from',
  markAskRead: 'stamps the card check\'s read on the record of the node that holds it (card-owed.ts)',
  fileThreadMessage: 'files on the node holding the thread, following a move, never a copy',
  openNodeThread: 'a new record on the node that opens it',
  patchThread: 'changes the record in place',
  mergeThread: 'folds two records of one node into one',
  markMergedThere: 'marks the pointer a moved record left behind with the record it was merged into, in place',
  keepMergedIdsOn: 'writes the ids of records merged into a record onto that record, in place',
  splitThread: 'one message becomes a new record on the same node',
  splitApartOut: 'his tangent a reply line marks apart becomes a new record on the same node, its record on the card it left, in place (threads_apart_own_card)',
  moveThread: 'under threads_pop_up the record leaves the old node whole (relocateThreadOut)',
  noteClosesTold: 'marks records in place',
  noteSnoozesEnded: 'marks records in place',
  putDefaultWaits: 'puts the time of a wait nobody chose on a record of the node that holds it, in place (thread-wait-time.ts)',
  noteSentToSession: 'marks records in place (the session his relayed reply went to)',
  noteWordsTakenBack: 'marks his words in place (taken back unread) and puts back the decision they ended on that thread',
  noteThreadsRechecked: 'marks records in place',
  noteThreadsUnseenTold: 'marks records in place (the batch of unread replies a thread\'s node was asked about)',
  noteThreadsWipTold: 'marks records in place (a wip nobody works on, told to the node that holds it)',
  noteHandQuoted: 'marks a record of the node that holds it in place (a quoted hand-off, threads_hand_quoted)',
  holdHandedAnswers: 'holds replies on the record of the node that holds it, in place (a quoted hand-off settled)',
  takeHandQuoted: 'takes those marks off the same records in place, under the lock',
  setThreadAnswers: 'writes answers onto messages in place',
  writeOwnThreads: 'a task\'s own writes on its own records',
  placeTaskAsk: 'marks which of the task\'s own records holds its ask, in place',
  sweepClosedThreads: 'deletes records past their week',
  updateReplyDeliveries: 'moves a reply\'s delivery on the owner\'s record',
  writeThreadsFor: 'a letter\'s one thread, under an id of the letter, written on the node that holds it (human-inbox/letter-threads.ts follows a move first)',
}
// openNodeThreadChecks: openNodeThread's refusals alone, nothing written.
// ThreadChangedError: the refusal of a merge decided on an earlier read (mergeThread's `when`), nothing written.
// storedThreads: a node as it is stored, for that one change, nothing written.
// askReadSig: the signature of one record's own words, nothing read or written.
// askThreadsPlaced: the task's ask placed on a copy of its own file (ask_threads, ask-threads.ts), nothing written.
// _readableNoticesSettledForTesting: a test waits for the readable-version notices already sent, nothing written.
// prefetchThreadReads: a read's file checks of the nodes it is about to read, sent at once (read-scope.ts), nothing written.
const READERS = ['askReadSig', 'storedThreads', 'threadTaskIds', 'readThreads', 'threadsVersion', 'withTaskAsks', 'nodeView', 'listThreadNodes', 'threadHolder', 'hasOpenDeliveries', 'openNodeThreadChecks', 'ThreadChangedError', 'askThreadsPlaced', 'prefetchThreadReads', '_readableNoticesSettledForTesting']

describe('every export of the threads store is classified', () => {
  it('a new export fails until it says how it keeps one record', () => {
    const exported = Object.keys(store).filter((k) => typeof (store as Record<string, unknown>)[k] === 'function').sort()
    expect(exported).toEqual([...Object.keys(WRITERS), ...READERS].sort())
  })

  it('under the experiment a move relocates: the copy-and-close step runs only with it off, and never on a way back', () => {
    const src = fs.readFileSync(SRC, 'utf8')
    expect(src).toMatch(/const relocate = !!input\.back \|\| threadsPopUpNow\(\);/)
    expect(src).toMatch(/\(relocate \? relocateThreadOut : moveThreadOut\)\(step\(f\), threadId/)
  })
})

const AT = '2026-11-20T03:00:00.000Z'
const KIND = { user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money', options: [{ label: 'Go ahead' }, { label: 'Hold it' }] } as const

function needsFile(): { file: ThreadsFile; id: string } {
  const r = openThread(emptyThreads('owner-1'), { title: 'Buy the 72-cell trays?', text: 'The budget covers one size.', from: 'task', state: 'needs', ...KIND }, 'task:owner-1', AT)
  return { file: r.file, id: r.thread.id }
}

describe('the pure rules', () => {
  it('relocateThreadOut leaves a pointer and no copy, which reads back; a closed thread moves too, a moved one does not (2026-12-21)', () => {
    const { file, id } = needsFile()
    const to = { task: 'lead-2', title: 'Garden VP' }
    const out = relocateThreadOut(file, id, to, 'human', AT)
    expect(out.thread.id).toBe(id)
    expect(out.file.threads).toHaveLength(1)
    const pointer = out.file.threads[0]
    expect(pointer).toMatchObject({ id, messages: [], movedTo: { task: 'lead-2' }, closed: { how: 'dropped' } })
    expect(pointer.opener).toBeUndefined()
    expect(pointer.reply).toBeUndefined()
    expect(normalizeThreads(JSON.parse(JSON.stringify(out.file)), 'owner-1').threads).toHaveLength(1)
    const closed = updateThread(file, id, { close: 'acked' }, 'human', AT).file
    expect(relocateThreadOut(closed, id, to, 'human', AT).thread.closed?.how).toBe('acked')
    expect(() => relocateThreadOut(out.file, id, to, 'human', AT)).toThrow(ThreadError)
  })

  it('a reply still on its way keeps the owner from closing the thread or calling it answered; he still can', () => {
    setThreadsPopUp(true)
    const { file, id } = needsFile()
    const filed = fileMessage(file, { text: '72-cell', via: 'follow-up', threadId: id, at: AT, delivery: { state: 'pending', at: AT, via: 'lead-1' } }).file
    for (const patch of [{ close: 'dropped' as const, user_words: 'done', latest: 'Seed trays: 72-cell.' }, { state: 'answered' as const }]) {
      expect(() => updateThread(filed, id, patch, 'task:owner-1', AT)).toThrow(/reply_pending|not reached/)
    }
    expect(() => updateThread(filed, id, { close: 'acked' }, 'human', AT)).not.toThrow()
    const delivered = { ...filed, threads: filed.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, delivery: { state: 'delivered' as const, at: AT } })) })) }
    expect(() => updateThread(delivered, id, { state: 'answered', reply: 'Use the 72-cell trays.' }, 'task:owner-1', AT)).not.toThrow()
    // Off: today's rules, whatever a message carries.
    setThreadsPopUp(false)
    expect(() => updateThread(filed, id, { state: 'answered', reply: 'Use the 72-cell trays.' }, 'task:owner-1', AT)).not.toThrow()
  })

  it('a decision gets an ask id when it enters needs, keeps it while reworded, and a new one when it comes back', () => {
    const { file: opened, id } = needsFile()
    const file = updateThread(opened, id, { ask: 'Buy the 72-cell trays?' }, 'task:owner-1', AT).file
    const a = stampAskIds(emptyThreads('owner-1'), file)
    const askA = a.threads[0].askId
    expect(askA).toMatch(/^ak-[a-f0-9]{10}$/)
    const reworded = stampAskIds(a, updateThread(a, id, { ask: 'Should we buy the 72-cell trays?' }, 'task:owner-1', AT).file)
    expect(reworded.threads[0].askId).toBe(askA)
    // Another question in its place is another decision: his press under the old one never answers it (thread-popup-rules.ts asksAnother, 2026-12-24).
    const another = stampAskIds(reworded, updateThread(reworded, id, { ask: 'Which shelf do the trays go on?' }, 'task:owner-1', AT).file)
    expect(another.threads[0].askId).toMatch(/^ak-/)
    expect(another.threads[0].askId).not.toBe(askA)
    const out = stampAskIds(reworded, updateThread(reworded, id, { state: 'working' }, 'task:owner-1', AT).file)
    const back = stampAskIds(out, updateThread(out, id, { state: 'needs', reply: 'The budget covers one size; the 72-cell trays fit the shelf.', options: [{ label: 'Buy the 72-cell trays', recommended: true }, { label: 'Wait for the next budget' }], ...KIND }, 'task:owner-1', AT).file)
    expect(back.threads[0].askId).not.toBe(askA)
  })

  it('a viewer counts what waits below in shown and below, never in needs', () => {
    const below = needsFile().file.threads.map((t) => ({ ...t, owner: { task_id: 'owner-1', title: 'Order the seed trays' } }))
    const own = openThread(emptyThreads('lead-1'), { title: 'Its own', text: 'A finding of the lead.', from: 'node', state: 'answered' }, 'task:lead-1', AT).file.threads
    expect(threadCounts([...own, ...below])).toEqual({ shown: 2, needs: 0, below: 1, title: 'Its own', id: own[0].id })
    expect(threadCounts(below)).toMatchObject({ shown: 1, needs: 0, below: 1, title: 'Buy the 72-cell trays?' })
    // His reply on its way keeps it listed, never counted: it no longer waits on him.
    expect(threadCounts(below.map((t) => ({ ...t, state: 'working' as const })))).toEqual({ shown: 0, needs: 0 })
    // Off (no owner on any thread): the counts are today's.
    expect(threadCounts(own)).toEqual({ shown: 1, needs: 0, title: 'Its own', id: own[0].id })
  })

  it('the viewers of a task: every task above it, its lead, the lead\'s VP and Main', () => {
    const t = (id: string, extra: Partial<Task> = {}) => ({ id, title: id, phase: 'IN_PROGRESS', status: 'todo', created_at: AT, ...extra }) as Task
    const all = [
      t('main', { org_role: 'main' }), t('vp', { org_role: 'lead', project: 'Orchard' }),
      t('plan', { project: 'Orchard', parent_task_id: 'vp', threads_on: true }),
      t('trays', { project: 'Orchard', parent_task_id: 'plan', threads_on: true }),
      t('garden', { project: 'Garden', threads_on: true }),
    ]
    const p = orgPlaces(all)
    const byId = new Map(all.map((x) => [x.id, x] as const))
    expect([...viewersOf(byId.get('trays')!, byId, p)].sort()).toEqual(['main', 'plan', 'vp'])
    expect([...viewersOf(byId.get('trays')!, byId, null)].sort()).toEqual(['plan', 'vp'])
    expect(ownersBelow('plan', all, p).map((x) => x.id)).toEqual(['trays'])
    expect(ownersBelow('main', all, p).map((x) => x.id).sort()).toEqual(['garden', 'plan', 'trays', 'vp'])
  })

  it('the leaders\' riding line folds past its cap', () => {
    const lines = Array.from({ length: ANSWERED_MAX }, (_, i) => `- task ${i}`)
    const text = answeredText({ lines, folded: 6 })
    expect(text.split('\n')).toHaveLength(ANSWERED_MAX + 2)
    expect(text).toContain('- and 6 more answered earlier.')
  })
})
