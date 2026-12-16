/**
 * The turn-end judge's clear SAME is a proposal to the session, never a merge
 * (src/core/org/thread-for-now.ts judgeEach, src/core/org/thread-for-now-propose.ts), on a real
 * threads store. Invented garden data.
 *
 * 2026-12-16: his new question, filed as its own thread, was merged into another open thread 54
 * seconds later on the judge's SAME alone; the session's own title and apart then landed on the wrong
 * thread. Now: his message stays its own card, the session is told the open thread Walnut read it as
 * and the two lines that answer it; a thread waiting on his decision, or one kept apart from it, is
 * never proposed; the session's apart line answering the proposal keeps its reason.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-for-now-same'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { emptyThreads, fileMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { mergeThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { setEachQuestion } from '../../../src/core/org/thread-question.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { proposable, settleForNow } from '../../../src/core/org/thread-for-now.js'
import { proposalKey, proposalOf, proposalWords, resetProposalsForTests } from '../../../src/core/org/thread-for-now-propose.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { ASKS_HEAD, clearRiding, pendingRiding, rideLine, ridingLine } from '../../../src/core/sessions/status-riding.js'
import { log } from '../../../src/logging/index.js'

const SID = 'sess-garden-same'
const T0 = Date.parse('2026-12-16T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
let n = 0

/** A node with his answered question on the hedge, and his new message that opened a thread this turn (at minute 40). */
async function node(): Promise<{ taskId: string; hedge: string; fresh: string }> {
  n += 1
  const taskId = `garden-same-${n}`
  const one = fileMessage(emptyThreads(taskId), { text: 'When should the beech hedge be trimmed?', via: 'chat', sid: SID, at: at(0) })
  const f1: ThreadsFile = { ...one.file, threads: one.file.threads.map((t) => ({ ...t, state: 'answered' as const, title: 'Beech hedge trim', forNow: undefined })) }
  const two = fileMessage(f1, { text: 'And how short should the hedge go this time?', via: 'chat', sid: SID, at: at(40) })
  await writeThreadsFor(taskId, () => ({ file: two.file, out: undefined }))
  return { taskId, hedge: one.thread.id, fresh: two.thread.id }
}
const threadOf = async (taskId: string, id: string): Promise<OrgThread> => (await readThreads(taskId)).threads.find((t) => t.id === id)!
const rows = (taskId: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === 'one matter: placed' && (d as { taskId?: string }).taskId === taskId).map(([, d]) => d as Record<string, unknown>)
const plain = (id: string) => `Cut it back to a hand's width above last year.\n\n<walnut-card thread="${id}" state="answered" title="Hedge height"/>`
const turn = { sid: SID, after: at(30), upTo: at(50) }
/** The judge reads every candidate SAME, after `gate` opens. */
function judgeSame(gate?: Promise<void>): void {
  setAuditReadOverride('join', async (input) => { if (gate) await gate; return [...input.matchAll(/^(\d+)\. A:/gm)].map(([, i]) => `${i} SAME: the hedge trim again`).join('\n') })
}
/** The turn ends with a plain line, no Stop check: the judge reads it. */
const endPlain = (taskId: string, fresh: string) => settleForNow({ taskId, sessionId: SID, reply: plain(fresh), stopRan: false, after: at(30), turn, judge: true })
const judged = (taskId: string) => vi.waitFor(() => expect(rows(taskId)).toHaveLength(1), { timeout: 5000 })

beforeAll(async () => { closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }); setOneMatter(true); setReplyTag(true); vi.spyOn(log.task, 'info') })
afterEach(() => { vi.mocked(log.task.info).mockClear(); setAuditReadOverride('join', null); resetProposalsForTests(); clearRiding(); setEachQuestion(false) })
afterAll(async () => { setOneMatter(false); setReplyTag(false); vi.restoreAllMocks(); _resetThreadsBackendForTesting(undefined); closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('a clear SAME proposes, never merges', () => {
  it('his message stays its own card, the mark goes, and the session is told the thread and the two lines', async () => {
    const { taskId, hedge, fresh } = await node()
    judgeSame()
    await endPlain(taskId, fresh)
    await judged(taskId)
    const t = await threadOf(taskId, fresh)
    expect(t.mergedInto).toBeUndefined()
    expect(t.forNow).toBeUndefined()
    expect(t.apart).toBeUndefined()
    expect(t.messages.map((m) => m.text)).toEqual(['And how short should the hedge go this time?'])
    expect((await threadOf(taskId, hedge)).messages).toHaveLength(1)
    expect(rows(taskId)).toEqual([expect.objectContaining({ provisional: fresh, by: 'walnut', verdict: 'same', how: 'proposed', proposed: hedge, kept: fresh })])
    const line = ridingLine(SID, proposalKey(fresh))!
    expect(line).toContain(`Walnut filed his message in ${fresh} ${JSON.stringify(t.title)}`)
    expect(line).toContain(`the open thread ${hedge} "Beech hedge trim" (the hedge trim again)`)
    expect(line).toContain(`<walnut-card thread="${fresh}" merge="${hedge}"/>`)
    expect(line).toContain(`<walnut-card thread="${fresh}" state="answered" apart="<why>"/>`)
    expect(proposalOf(taskId, fresh)).toBe(hedge)
  })

  it('the candidate came to wait on his decision while the judge read: nothing proposed, his card its own', async () => {
    const { taskId, hedge, fresh } = await node()
    let open!: () => void
    judgeSame(new Promise<void>((r) => { open = r }))
    await endPlain(taskId, fresh)
    await writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === hedge ? { ...t, state: 'needs' as const, ask: 'Box or beech for the new stretch?', options: [{ label: 'Box' }, { label: 'Beech' }] } : t)) }, out: undefined }))
    open()
    await judged(taskId)
    const t = await threadOf(taskId, fresh)
    expect(t.mergedInto).toBeUndefined()
    expect(t.forNow).toBeUndefined()
    expect(rows(taskId)).toEqual([expect.objectContaining({ verdict: 'same', how: 'refused', kept: fresh })])
    expect(ridingLine(SID, proposalKey(fresh))).toBeUndefined()
    expect(proposalOf(taskId, fresh)).toBeUndefined()
  })

  it('the session\'s merge lands while the judge reads: its join stands, nothing proposed', async () => {
    const { taskId, hedge, fresh } = await node()
    let open!: () => void
    judgeSame(new Promise<void>((r) => { open = r }))
    await endPlain(taskId, fresh)
    // The reply's merge line goes through the store's merge door as the node's own writer (reply-card.ts).
    await mergeThread(taskId, fresh, hedge, `task:${taskId}`)
    open()
    await vi.waitFor(() => expect(rows(taskId).filter((r) => r.by === 'walnut')).toHaveLength(1), { timeout: 5000 })
    expect((await threadOf(taskId, fresh)).mergedInto?.id).toBe(hedge)
    expect(rows(taskId).filter((r) => r.by === 'walnut')).toEqual([expect.objectContaining({ verdict: 'same', how: 'changed', kept: fresh })])
    expect(ridingLine(SID, proposalKey(fresh))).toBeUndefined()
    expect(proposalOf(taskId, fresh)).toBeUndefined()
  })

  it('the proposal rides as a line that asks the session\'s word, after the status close, never under it', async () => {
    const { taskId, fresh } = await node()
    judgeSame()
    await endPlain(taskId, fresh)
    await judged(taskId)
    const alone = pendingRiding(SID)!.text
    expect(alone).toContain(`${ASKS_HEAD}\n- Walnut filed his message in ${fresh}`)
    expect(alone).toContain('note="a line that asks your word in your next reply"')
    expect(alone).not.toContain('nothing here asks you to act')
    // Beside a task's status line: the status close says "nothing above", and the ask comes after it.
    rideLine(SID, 'task-greenhouse', '- "Greenhouse vents" (task-greenhouse): Done.')
    const mixed = pendingRiding(SID)!.text
    expect(mixed.indexOf('nothing above asks you to act.')).toBeGreaterThan(mixed.indexOf('Greenhouse vents'))
    expect(mixed.indexOf(ASKS_HEAD)).toBeGreaterThan(mixed.indexOf('nothing above asks you to act.'))
    expect(mixed).not.toContain('nothing here asks you to act')
  })

  it('his question still waiting for its answer (threads_each_question): the words say to answer it first, then merge', async () => {
    setEachQuestion(true)
    const { taskId, hedge, fresh } = await node()
    judgeSame()
    // The turn ended with no line for it: his question there still reads waiting.
    await settleForNow({ taskId, sessionId: SID, reply: 'Cut it back to a hand\'s width above last year.', stopRan: false, after: at(30), turn, judge: true })
    await judged(taskId)
    const line = ridingLine(SID, proposalKey(fresh))!
    expect(line).toContain('His question there has no answer on record yet, so a merge is refused until it has one')
    expect(line).toContain(`answer it in your next reply with <walnut-card thread="${fresh}" state="answered"/>, then <walnut-card thread="${fresh}" merge="${hedge}"/> in a later one`)
  })

  it('the session\'s apart line in the turn end while the judge read wins: kept apart, nothing proposed', async () => {
    const { taskId, hedge, fresh } = await node()
    let open!: () => void
    judgeSame(new Promise<void>((r) => { open = r }))
    await endPlain(taskId, fresh)
    const apart = `<walnut-card thread="${fresh}" state="answered" apart="the height of the new stretch, not the trim date"/>`
    await settleForNow({ taskId, sessionId: SID, reply: apart, stopRan: true, after: at(40), turn: { sid: SID, after: at(40), upTo: at(55) }, judge: true })
    open()
    await judged(taskId)
    expect((await threadOf(taskId, fresh)).apart).toMatchObject({ reason: 'the height of the new stretch, not the trim date', from: [hedge] })
    expect(rows(taskId)).toEqual([expect.objectContaining({ by: 'session', how: 'apart' })])
    expect(ridingLine(SID, proposalKey(fresh))).toBeUndefined()
  })

  it('the session answers the proposal with its apart line on a later turn: the reason is kept, from the proposed thread, and the words are taken back', async () => {
    const { taskId, hedge, fresh } = await node()
    judgeSame()
    await endPlain(taskId, fresh)
    await judged(taskId)
    expect(ridingLine(SID, proposalKey(fresh))).toBeDefined()
    const apart = `Noted.\n\n<walnut-card thread="${fresh}" state="answered" apart="the height of the new stretch, not the trim date"/>`
    await settleForNow({ taskId, sessionId: SID, reply: apart, stopRan: true, after: at(60), turn: { sid: SID, after: at(60), upTo: at(65) }, judge: true })
    const t = await threadOf(taskId, fresh)
    expect(t.apart).toMatchObject({ reason: 'the height of the new stretch, not the trim date', by: `task:${taskId}`, from: [hedge] })
    expect(t.mergedInto).toBeUndefined()
    expect(ridingLine(SID, proposalKey(fresh))).toBeUndefined()
    expect(proposalOf(taskId, fresh)).toBeUndefined()
  })

  it('a later turn whose lines do not place it leaves the proposal standing', async () => {
    const { taskId, hedge, fresh } = await node()
    judgeSame()
    await endPlain(taskId, fresh)
    await judged(taskId)
    await settleForNow({ taskId, sessionId: SID, reply: 'The shears are sharpened.', stopRan: true, after: at(60), turn: { sid: SID, after: at(60), upTo: at(65) }, judge: true })
    expect(proposalOf(taskId, fresh)).toBe(hedge)
    expect((await threadOf(taskId, fresh)).apart).toBeUndefined()
  })
})

describe('proposable: never a decision of his, never over a kept apart', () => {
  const base = { messages: [], updatedAt: at(1), createdAt: at(1) }
  const th = (id: string, more: Partial<OrgThread> = {}) => ({ ...base, id, title: id, state: 'answered', ...more }) as unknown as OrgThread
  it('answers the candidate only while the join is one the node could make', () => {
    const into = th('th-hedge')
    const t = th('th-height')
    expect(proposable({ threads: [into, t] }, t, 'th-hedge')?.id).toBe('th-hedge')
    expect(proposable({ threads: [th('th-hedge', { state: 'needs' }), t] }, t, 'th-hedge')).toBeUndefined()
    expect(proposable({ threads: [into, th('th-height', { state: 'needs' })] }, th('th-height', { state: 'needs' }), 'th-hedge')).toBeUndefined()
    const kept = th('th-height', { apart: { reason: 'another stretch of hedge', at: at(2), by: 'task:x', from: ['th-hedge'] } })
    expect(proposable({ threads: [into, kept] }, kept, 'th-hedge')).toBeUndefined()
    const keptOther = th('th-hedge', { apart: { reason: 'the trim date only', at: at(2), by: 'task:x', from: ['th-height'] } })
    expect(proposable({ threads: [keptOther, t] }, t, 'th-hedge')).toBeUndefined()
    expect(proposable({ threads: [th('th-hedge', { mergedInto: { id: 'th-x', at: at(2), by: 'agent' } } as Partial<OrgThread>), t] }, t, 'th-hedge')).toBeUndefined()
  })
})

describe('the proposal\'s words', () => {
  it('name both threads, the reason, and the two lines; a decision state is never offered', () => {
    const words = proposalWords({ id: 'th-0a1b2c3d', title: 'Hedge height', state: 'answered' }, { id: 'th-4e5f6a7b', title: 'Beech hedge trim' }, 'the hedge trim again')
    expect(words).toBe('- Walnut filed his message in th-0a1b2c3d "Hedge height"; its check reads it as the subject of the open thread th-4e5f6a7b "Beech hedge trim" (the hedge trim again). '
      + 'It stays its own card until you say. In your next reply, the same subject: <walnut-card thread="th-0a1b2c3d" merge="th-4e5f6a7b"/>; another subject: <walnut-card thread="th-0a1b2c3d" state="answered" apart="<why>"/>.')
    expect(proposalWords({ id: 'th-1', title: 'A', state: 'working' }, { id: 'th-2', title: 'B' })).toContain('<walnut-card thread="th-1" state="working" apart="<why>"/>')
    expect(proposalWords({ id: 'th-1', title: 'A', state: 'needs' }, { id: 'th-2', title: 'B' })).toContain('state="answered" apart=')
    const long = proposalWords({ id: 'th-1', title: 'A', state: 'answered' }, { id: 'th-2', title: 'B' }, 'x'.repeat(400))
    expect(long).toContain(`(${'x'.repeat(160)})`)
    expect(long).not.toContain('x'.repeat(161))
  })
})
