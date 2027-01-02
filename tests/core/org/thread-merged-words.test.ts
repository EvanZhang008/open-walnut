/**
 * What a merge dropped of the node's words comes back on the card that stayed (src/core/org/thread-merged-words.ts, through the one run of
 * thread-one-shape-run.ts, step merged_words_back): each at its own time, in its place among the others, read, asking nothing, and from which
 * card. Nothing that stands is said twice, and it is taken back whole. On the files and on the database, a real git repository; garden words.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merged-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _forgetThreadsSyncForTesting } from '../../../src/core/org/threads-sync.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { showsReopened } from '../../../src/core/org/thread-put-back.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import * as store from '../../../src/core/org/threads-store.js'

const DAY = 86_400_000, now = Date.now(), ago = (days: number) => new Date(now - days * DAY).toISOString()
type Any = Record<string, unknown>
const NODE = 'bed-a', INTO = 'th-0000000000a1', GONE = 'th-0000000000a2', HIS = 'tm-0000000000b1', OWN = 'tm-0000000000b2', rp = (n: number) => `rp-0000000000c${n}`
const reply = (n: number, days: number, text: string, more: Any = {}): Any => ({ id: rp(n), name: `A${n}`, n: n + 1, in: HIS, at: ago(days), filedAt: ago(days), kind: 'answer', from: 'answer', text, ...more })
const ACK = { acted: { at: ago(20), how: 'ack' } }
/** His message as a card keeps it: the newest answer stands on it too. */
const kept = (m: Any): Any => { const last = (m.replies as Any[]).at(-1)!; return { ...m, answer: { text: last.text, at: last.at }, answerFiled: `${last.at as string}#x` } }
const his = (replies: Any[], more: Any = {}): Any => kept({ id: HIS, at: ago(40), text: 'Which hose fits the tap?', via: 'chat', req: 1, n: 1, in: HIS, round: 'A', readAt: ago(20), replies, ...more })

describe.each([['the threads files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  const commit = (days: number) => { for (const args of [['add', '-A', 'org/threads'], ['commit', '-qm', 'x']]) execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: WALNUT_HOME, env: { ...process.env, GIT_COMMITTER_DATE: ago(days), GIT_AUTHOR_DATE: ago(days) } }) }
  const put = (threads: Any[]) => fsp.writeFile(path.join(dir, `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads }))
  const card = async () => (await store.readThreads(NODE)).threads.find((t) => t.id === INTO)!
  const stored = async () => JSON.stringify((await store.storedThreads(NODE)).stored)

  beforeEach(async () => {
    closeThreadsDb()
    _forgetThreadsSyncForTesting()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(dir, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    execFileSync('git', ['init', '-q'], { cwd: WALNUT_HOME })
    const into = { id: INTO, title: 'The garden tap', titled: true, state: 'answered', createdAt: ago(45), updatedAt: ago(20), by: 'human', tno: 1, nextN: 9, messages: [kept({ id: OWN, at: ago(44), text: 'Is the tap tight?', via: 'chat', req: 2, n: 2, in: OWN, round: 'A', readAt: ago(20), replies: [{ id: rp(8), name: 'A1', n: 3, in: OWN, at: ago(43), filedAt: ago(43), kind: 'answer', from: 'answer', text: 'It is tight.', ...ACK }] })] }
    const gone = { id: GONE, title: 'A hose', titled: true, state: 'answered', createdAt: ago(41), updatedAt: ago(30), by: `task:${NODE}`, reply: 'An older summary nobody needs.', description: 'An older description.',
      opener: { text: 'The old hose has a hole.', at: ago(41), from: 'node', by: `task:${NODE}` },
      messages: [his([reply(1, 39, 'The half inch one.', ACK), reply(2, 38, 'The three quarter one leaks there.'), reply(3, 37, 'Shall I cut it to length?', { kind: 'ask', from: 'ask', options: ['Yes', 'No'] }), reply(4, 31, 'It is cut and fitted.')])] }
    // A merge into a card that is gone too: nothing can be put back there.
    const lone = { ...gone, id: 'th-0000000000a4', opener: undefined, messages: [], reply: undefined, closed: { how: 'dropped', at: ago(39), by: 'human' }, mergedInto: { id: 'th-0000000000a5', title: 'A tap', at: ago(39), by: 'human' } }
    await put([into, lone]); commit(38)
    await put([into, { ...gone, messages: [his([reply(1, 39, 'The half inch one.')])] }]); commit(36)
    await put([into, gone]); commit(30)
    // The merge took his message along, with two of its four replies, and left the rest.
    await put([{ ...into, updatedAt: ago(20), was: [GONE], wasBy: { [GONE]: { by: 'human', at: ago(29) } }, messages: [...into.messages, his([reply(1, 39, 'The half inch one.', ACK), reply(4, 31, 'It is cut and fitted.', ACK)], { mergedFrom: GONE, mergedAt: ago(29) })] },
      { ...gone, opener: undefined, messages: [], reply: undefined, closed: { how: 'dropped', at: ago(29), by: 'human' }, mergedInto: { id: INTO, title: 'The garden tap', at: ago(29), by: 'human' } }]); commit(28.9)
    expect(await useThreadsDb()).toBe(onDb)
  })
  afterAll(async () => {
    _resetThreadsBackendForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('the numbers first, with no word of a card and nothing written', async () => {
    const before = await stored(), r = await runOneShape({ dryRun: true, step: 'merged_words_back' })
    expect(r.merged_words).toMatchObject({ merges: { all: 1, no_source: [], with_loss: 1, into_gone: [{ gone: 'th-0000000000a4', into: 'th-0000000000a5' }] }, cards: 1, words: { replies: 1, questions: 1, answers: 0, first_posts: 1 }, his_nowhere: [], same_words: [], not_in_it: [], not_reached: [], unreadable: [] })
    expect([r.back!.replies, r.back!.mark, r.back!.left, r.nodes.to_write, r.refused_nodes]).toEqual([3, { unread: 0, read: 3, told: 0 }, [], 1, []])
    expect([r.after.unread, r.after.decisions, r.after.unanswered, r.after.threads, r.after.messages - r.before.messages]).toEqual([r.before.unread, r.before.decisions, r.before.unanswered, r.before.threads, 3])
    expect(JSON.stringify(r)).not.toMatch(/hose|cut it|leaks/)
    expect(await stored()).toBe(before)
  })

  it('a word said twice is named where it is not put; what stands elsewhere or is kept as older words is not put again; words of his that stand nowhere are named', async () => {
    const into = (await store.storedThreads(NODE)).stored as { threads: Any[] }, was = structuredClone(into.threads), old = 'th-0000000000a6', at = (n: number) => `tm-0000000000d${n}`
    const gone = { id: old, title: 'The gate', titled: true, state: 'answered', createdAt: ago(27), updatedAt: ago(26), by: 'human', opener: { text: 'The gate sticks.', at: ago(27), from: 'chat', by: 'human' },
      messages: [{ id: at(1), at: ago(26.9), text: 'Oil it?', via: 'chat', replies: [reply(5, 26.8, 'It is cut and fitted.'), reply(6, 26.7, 'Sanded.'), reply(7, 26.6, 'Sanded.'), { ...reply(8, 26.5, 'Kept under older words.'), id: 'rp-0000000000e8' }, { ...reply(9, 26.4, 'Moved on with no id.'), id: undefined }, { ...reply(9, 26.3, 'The latch too.', { unread: { at: ago(26.2), by: 'human' } }), id: 'rp-0000000000ea' }] }] }
    await put([...was, gone]); commit(26)
    const now2 = was.map((t) => (t.id === INTO ? { ...t, was: [GONE, old], wasBy: { ...(t.wasBy as Any), [old]: { by: 'human', at: ago(25) } }, messages: (t.messages as Any[]).map((m) => (m.id === OWN ? { ...m, wordings: [{ at: ago(26.5), text: 'Kept under older words.' }] } : m)) } : t))
    const other = { id: 'th-0000000000a7', title: 'Another gate', titled: true, state: 'answered', createdAt: ago(25), updatedAt: ago(25), by: 'human', messages: [{ id: at(2), at: ago(25), text: 'And this one?', via: 'chat', replies: [{ ...reply(9, 26.4, 'Moved on with no id.'), id: 'rp-0000000000e9', in: at(2) }] }] }
    await put([...now2, other]); commit(24.9)
    _forgetThreadsSyncForTesting()
    const m = (await runOneShape({ dryRun: true, step: 'merged_words_back' })).merged_words!
    expect(m.same_words.filter((x) => x.gone === old)).toEqual([{ gone: old, kind: 'replies', at: ago(26.8) }, { gone: old, kind: 'replies', at: ago(26.6) }, { gone: old, kind: 'replies', at: ago(26.5) }])
    expect(m.lost.filter((x) => x.gone === old).map((x) => [x.kind, x.at])).toEqual([['replies', ago(26.7)]])
    // One he marked unread again himself can neither ask him now nor be over by no act of his: it is named.
    expect(m.his_marks).toEqual([{ gone: old, kind: 'replies', at: ago(26.3) }])
    expect(m.his_nowhere).toEqual([{ gone: old, message: `at ${ago(27)}` }, { gone: old, message: at(1) }])
  })

  it('a card that came and went between two looks is read from the version just before its merge; one found nowhere says why, and a group is no merge', async () => {
    const was = ((await store.storedThreads(NODE)).stored as { threads: Any[] }).threads, [quick, never, undated, recorded] = [0xb1, 0xb2, 0xb3, 0xb4].map((n) => `th-0000000000${n.toString(16)}`) as [string, string, string, string]
    const short = (id: string, n: number, text: string): Any => ({ id, title: 'A bucket', titled: true, state: 'answered', createdAt: ago(25.02), updatedAt: ago(25.01), by: 'human', messages: [{ id: `tm-0000000000f${n}`, at: ago(25.02), text: 'Where is the bucket?', via: 'chat', replies: [{ ...reply(9, 25.01, text), id: `rp-0000000000f${n}` }] }] })
    await put([...was, short(quick, 1, 'By the shed.')]); commit(25.005)
    const went = (at: number) => ({ by: 'human', at: ago(at) }), record = { ...short(recorded, 2, 'n'), messages: [], closed: { how: 'dropped', at: ago(24.97), by: 'human' }, mergedInto: { id: INTO, title: 'The garden tap', at: ago(24.97), by: 'human' }, mergeKept: { from: { ...short(recorded, 2, 'n'), messages: undefined, opener: { text: 'It is under the bench.', at: ago(25.01), from: 'node', by: `task:${NODE}` } }, into: {} } }
    await put([...was.map((t) => (t.id === INTO ? { ...t, was: [GONE, quick, never, undated, recorded, 'tp-0000000000c1'], wasBy: { ...(t.wasBy as Any), [quick]: went(25), [never]: went(25.001), [recorded]: went(24.97) },
      messages: [...t.messages as Any[], ...[quick, recorded].map((x, i) => ({ id: `tm-0000000000f${i + 1}`, at: ago(25.02), text: 'Where is the bucket?', via: 'chat', mergedFrom: x, mergedAt: ago(25) }))] } : t)), record]); commit(24.9)
    _forgetThreadsSyncForTesting()
    const r = await runOneShape({ dryRun: true, step: 'merged_words_back' }), m = r.merged_words!
    expect(m.merges).toMatchObject({ all: 5, groups: 1, by_its_time: 1, no_source: [never, undated, recorded].sort(), why: { 'never saved': 1, 'no time of the merge': 1, 'only the record of the merge, which has its first post alone': 1 }, with_loss: 3 })
    expect(m.lost.filter((x) => x.gone !== GONE).map((x) => [x.gone, x.kind, x.at]).sort()).toEqual([[quick, 'replies', ago(25.01)], [recorded, 'first_posts', ago(25.01)]].sort())
    expect([m.his_nowhere, r.back!.left, r.after.unread, r.after.unanswered]).toEqual([[], [], r.before.unread, r.before.unanswered])
    await runOneShape({ step: 'merged_words_back', dryRunAt: r.at })
    expect((await card()).messages.flatMap((x) => x.replies ?? []).map((x) => x.text)).toEqual(expect.arrayContaining(['By the shed.', 'It is under the bench.']))
  })

  it('the last version before a merge decides: where the card cannot be read, had moved or is not there, no older text of it is put', async () => {
    const was = ((await store.storedThreads(NODE)).stored as { threads: Any[] }).threads, [unread, moved, absent] = [0xb5, 0xb6, 0xb7].map((n) => `th-0000000000${n.toString(16)}`) as [string, string, string]
    const pail = (id: string): Any => ({ id, title: 'A pail', titled: true, state: 'answered', createdAt: ago(25.3), updatedAt: ago(25.2), by: 'human', messages: [{ id: `tm-${id.slice(3)}`, at: ago(25.3), text: 'Where is the pail?', via: 'chat', replies: [{ ...reply(9, 25.25, `An old word of ${id}.`), id: `rp-${id.slice(3)}` }] }] })
    await put([...was, pail(unread), pail(moved), pail(absent)]); commit(25.2)
    await put([...was, pail(unread), { ...pail(moved), messages: [], closed: { how: 'dropped', at: ago(25.15), by: 'human' }, movedTo: { task: 'bed-z', title: 'Another bed', at: ago(25.15), by: 'human' } }]); commit(25.1)
    await fsp.writeFile(path.join(dir, `${NODE}.json`), '{ cut'); commit(25.05)
    const went = (at: number) => ({ by: 'human', at: ago(at) })
    await put(was.map((t) => (t.id === INTO ? { ...t, was: [GONE, unread, moved, absent], wasBy: { ...(t.wasBy as Any), [unread]: went(25.02), [moved]: went(25.08), [absent]: went(25.09) }, messages: [...t.messages as Any[], ...[unread, moved, absent].map((x) => ({ id: `tm-${x.slice(3)}`, at: ago(25.3), text: 'Where is the pail?', via: 'chat', mergedFrom: x, mergedAt: ago(25) }))] } : t))); commit(24.9)
    _forgetThreadsSyncForTesting()
    const m = (await runOneShape({ dryRun: true, step: 'merged_words_back' })).merged_words!
    expect([m.merges.no_source, m.merges.why]).toEqual([[unread, moved, absent], { 'the last version before the merge cannot be read': 1, 'it had moved to another task': 1, 'the last version before the merge lacks it': 1 }])
    expect(m.lost.filter((x) => x.gone !== GONE)).toEqual([])
  })

  it('a message put from an older text of a card that went is counted, and no other', async () => {
    const was = ((await store.storedThreads(NODE)).stored as { threads: Any[] }).threads, from = (n: number, days: number, text: string) => ({ ...reply(n, days, text, { acted: { at: ago(20), how: 'done' } }), id: `rp-0000000000d${n}`, was: { thread: GONE, n } })
    await put(was.map((t) => (t.id === INTO ? { ...t, messages: (t.messages as Any[]).map((m) => (m.id === HIS ? { ...m, replies: [...m.replies as Any[], from(5, 38.5, 'A word it had taken out.'), from(6, 38, 'The three quarter one leaks there.'), from(7, 29.5, 'Written after that version.')] } : m)) } : t))); commit(24.9)
    _forgetThreadsSyncForTesting()
    expect((await runOneShape({ dryRun: true, step: 'merged_words_back' })).merged_words!.not_its_last).toEqual({ of: 3, messages: [{ thread: INTO, gone: GONE, reply: 'rp-0000000000d5', at: ago(38.5) }] })
  })

  it('each comes back in its place by its own time, read, asking nothing, and is taken back whole', async () => {
    const before = await stored(), dry = await runOneShape({ dryRun: true, step: 'merged_words_back' }), w = await runOneShape({ dryRunAt: dry.at, step: 'merged_words_back' })
    expect([w.nodes.written, w.refused_nodes, w.unlike_nodes]).toEqual([1, [], []])
    const t = await card(), his1 = t.messages.find((m) => m.id === HIS)!, by = [...his1.replies!].sort((a, b) => a.at.localeCompare(b.at))
    expect(by.map((r) => [r.text, r.at])).toEqual([['The old hose has a hole.', ago(41)], ['The half inch one.', ago(39)], ['The three quarter one leaks there.', ago(38)], ['Shall I cut it to length?', ago(37)], ['It is cut and fitted.', ago(31)]])
    expect(by.filter((r) => r.acted?.at === w.at).map((r) => [r.text, r.acted!.how])).toEqual([['The old hose has a hole.', 'done'], ['The three quarter one leaks there.', 'done'], ['Shall I cut it to length?', 'legacy']])
    const says = status5Of(t as never, Date.now())
    expect([says.thread, Object.values(says.messages).filter((s) => s === 'read' || s === 'decide')]).toEqual(['done', []])
    // The question says it is asked no longer, never that he acknowledged it.
    expect(says.ended).toEqual({ [rp(3)]: 'history' })
    // Nor does an answer: it says it was put back. One he read himself then keeps his mark.
    expect([t.putBack, Object.keys(says.putBack ?? {}).filter((k) => k.startsWith('rp-')).length]).toEqual([{ at: [w.at] }, 2])
    // Found once: a second look has nothing left.
    expect((await runOneShape({ dryRun: true, step: 'merged_words_back' })).merged_words!.cards).toBe(0)
    // Only messages of the card were put back: a question he closes it on is taken back with that close, as on any card.
    const asks = { ...structuredClone(t), closed: { how: 'dropped', at: ago(3), by: 'human' }, putBack: { at: [ago(1)] }, messages: [{ id: 'tm-0000000000f1', at: ago(5), text: 'And the other tap?', via: 'chat', req: 7, n: 1, in: 'tm-0000000000f1', round: 'A', readAt: ago(4), replies: [{ ...reply(7, 4, 'Brass or steel?', { kind: 'ask', from: 'ask', ask: 'Brass or steel?', askId: 'ask-0c1d2e', options: ['Brass', 'Steel'], acted: { at: ago(3), how: 'close' } }), in: 'tm-0000000000f1' }] }] } as never as OrgThread
    const again = (c: OrgThread) => showsReopened(c, now).then.messages[0]!.replies!.map((r) => [r.askId, r.acted?.how]), whole = { ...asks, putBack: { at: [ago(1)], closed: ago(3) } } as OrgThread
    expect([again(asks), again(whole)]).toEqual([[['ask-0c1d2e', undefined]], [['ask-0c1d2e', 'close']]])
    const look = await takeOneShapeBack('all', { dryRun: true, step: 'merged_words_back', written: w.at })
    await takeOneShapeBack('all', { dryRunAt: look.at, step: 'merged_words_back', written: w.at })
    // Every write names the messages a card's words are, and gives its next number: no word.
    const strip = (x: string) => JSON.parse(x, (k, v: unknown) => (k === 'nextN' || k === 'whichMessage' ? undefined : v)).threads
    expect(strip(await stored())).toEqual(strip(before))
  })
})
