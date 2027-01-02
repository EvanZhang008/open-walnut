/**
 * The replies a merge took from him, found and put back (src/core/org/thread-merged-lost.ts and thread-merged-back.ts
 * through the one run of thread-one-shape-run.ts, step merged_replies): what stood under the first post of a thread that was merged away, read from its record, from
 * the node's copies or from the data folder's git history, and where those words stand now. The dry run writes no thread, and no
 * word of a thread is in the answer. A temp home with a real git repository; invented words.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-merged-lost'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { BEFORE_DIR, runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const KEPT = 'th-00000000000b', ONE = 'Four of the six are tied.', TWO = 'All six are tied.'
const dir = path.join(WALNUT_HOME, 'org', 'threads'), git = (min: number, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: WALNUT_HOME, env: { ...process.env, GIT_AUTHOR_DATE: at(min), GIT_COMMITTER_DATE: at(min) } })
const reply = (k: number, text: string, more: Raw = {}): Raw => ({ name: `A${k}`, id: `rp-00000000000${k}`, n: k, at: at(k), filedAt: at(k), kind: 'answer', from: 'summary', text, ...more })
const opened = (id: string, replies: Raw[]): Raw => ({ id, title: 'Pears', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(5), messages: [], opener: { text: 'Six pear trees need ties.', at: at(0), from: 'node', by: 'agent', req: 1, round: 'A', replies: [{ ...reply(1, 'Six pear trees need ties.'), from: 'opener' }, ...replies] } })
/** The kept thread, with `ids` merged into it an hour in; its summary says the newest reply. */
const kept = (ids: string[], more: Raw = {}): Raw => ({ id: KEPT, title: 'Storm', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(60), reply: TWO, replyAt: at(4), was: ids, wasBy: Object.fromEntries(ids.map((id) => [id, { by: 'agent', at: at(60) }])), messages: [{ id: 'tm-00000000000b', at: at(1), text: 'Is it ready?', via: 'chat', n: 1, req: 2, round: 'A', replies: [] }], ...more })
const record = (id: string, more: Raw = {}): Raw => ({ id, title: 'Pears', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(60), messages: [], closed: { how: 'dropped', at: at(60), by: 'agent', told: true }, mergedInto: { id: KEPT, title: 'Storm', at: at(60), by: 'agent' }, opened: { by: 'node', at: at(0) }, ...more })
const put = async (node: string, threads: Raw[]) => { await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads })) }
const three = [reply(2, ONE), reply(3, 'Fetching the wire.', { told: true, acted: { at: at(3), how: 'told' } }), reply(4, TWO)]
const dry = (o: Raw = {}) => runOneShape({ dryRun: true, step: 'merged_replies', ...o }), look = async (o: Raw = {}) => (await dry(o)).lost!

beforeEach(async () => { _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => { _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

it('from the git history: the version just before the merge, what he read by then, and where the words stand now; nothing is written', async () => {
  const id = 'th-00000000000a'
  await put('bed-a', [opened(id, three.slice(0, 1)), kept([])]); git(1, 'init', '-q'); git(1, 'add', '-A'); git(1, 'commit', '-qm', 'x')
  await put('bed-a', [opened(id, [{ ...three[0], acted: { at: at(6), how: 'ack' } }, ...three.slice(1), reply(5, 'The gate is shut.')]), kept([])]); git(55, 'add', '-A'); git(55, 'commit', '-qm', 'x')
  await put('bed-a', [kept([id]), record(id)]); git(70, 'add', '-A'); git(70, 'commit', '-qm', 'x')
  const before = await fsp.readFile(path.join(dir, 'bed-a.json'), 'utf8'), head = String(git(70, 'rev-parse', 'HEAD')), out = await look()
  expect(out.merges).toMatchObject({ all: 1, read: { record: 0, copy: 0, git: 1 }, far: 0, no_source: { count: 0 } })
  expect(out.replies).toEqual({ 'a message': { unread: 0, read: 0, told: 0 }, 'only the summary, an older answer or a first post': { unread: 1, read: 0, told: 0 }, nowhere: { unread: 1, read: 1, told: 1 } })
  expect(out.lost.first.map((x) => [x.reply, x.unread, x.stands === 'nowhere', x.at, x.merged_at, x.version_at])).toEqual([[three[0]!.id, false, true, at(2), at(60), at(55)], [three[2]!.id, true, false, at(4), at(60), at(55)], ['rp-000000000005', true, true, at(5), at(60), at(55)]])
  expect(out.git).toEqual({ here: true, logs: 1, versions: 1, failed: 0 })
  expect([await fsp.readFile(path.join(dir, 'bed-a.json'), 'utf8'), String(git(70, 'rev-parse', 'HEAD')), (await fsp.readdir(path.join(WALNUT_HOME, 'org'))).sort()]).toEqual([before, head, ['threads', 'threads-before-wip']])
  expect(JSON.stringify(out)).not.toMatch(/tied|wire|gate|storm|ready/i)
})

it('the last version before the merge decides: where the thread is not in it, no older one is read', async () => {
  const id = 'th-0000000000a9'
  await put('bed-a', [opened(id, [reply(2, ONE)]), kept([])]); git(1, 'init', '-q'); git(1, 'add', '-A'); git(1, 'commit', '-qm', 'x')
  await put('bed-a', [kept([])]); git(40, 'add', '-A'); git(40, 'commit', '-qm', 'x')
  await put('bed-a', [kept([id]), record(id)]); git(70, 'add', '-A'); git(70, 'commit', '-qm', 'x')
  const out = await look()
  expect([out.merges.read, out.merges.no_source.why, out.lost.count]).toEqual([{ record: 0, copy: 0, git: 0 }, { 'the last version before the merge lacks it': 1 }, 0])
  // The same with that version cut short: it says nothing of what it lacks.
  await fsp.writeFile(path.join(dir, 'bed-a.json'), '{ cut'); git(50, 'add', '-A'); git(50, 'commit', '-qm', 'x')
  await put('bed-a', [kept([id]), record(id)]); git(71, 'add', '-A'); git(71, 'commit', '-qm', 'x')
  expect((await look()).merges.no_source.why).toEqual({ 'the last version before the merge cannot be read': 1 })
})

it('from its record, whole, and from the node\'s copies; one no place holds is named, one he opened lost nothing', async () => {
  const [rec, cop, none, his] = ['1', '2', '3', '4'].map((k) => `th-0000000000a${k}`) as [string, string, string, string]
  const whole = opened(rec, [reply(2, ONE)]), copied = opened(cop, [reply(6, 'The hedge is cut.')])
  await put('bed-a', [kept([rec, cop, none, his], { messages: [{ id: 'tm-00000000000b', at: at(1), text: 'Is it ready?', via: 'chat', n: 1, req: 2, round: 'A', replies: [reply(9, `${ONE} The wire is here.`)] }] }), record(rec, { mergeKept: { from: whole, into: {} } }), record(cop), record(none), record(his, { opened: { by: 'him', at: at(0) } })])
  await fsp.mkdir(path.join(WALNUT_HOME, BEFORE_DIR), { recursive: true })
  await fsp.writeFile(path.join(WALNUT_HOME, BEFORE_DIR, 'bed-a.json'), JSON.stringify({ version: 1, taskId: 'bed-a', threads: [copied] }))
  await fsp.writeFile(path.join(WALNUT_HOME, BEFORE_DIR, 'run.json'), JSON.stringify({ version: 1, nodes: { 'bed-a': { at: at(30), steps: ['told'], copies: ['bed-a.json'], made: { 'bed-a.json': { steps: ['told'], at: at(30) } } } } }))
  const out = await look()
  expect(out.merges).toMatchObject({ all: 4, opened_by_him: 1, read: { record: 1, copy: 1, git: 0 }, far: 1, no_source: { count: 1, why: { 'the last version before the merge lacks it': 1 }, by_day: { '2026-12-20': 1 }, node_opened: 1, first: [{ merged: none }] } })
  expect([out.git.here, out.replies['a message'].unread, out.replies.nowhere.unread]).toEqual([false, 1, 1])
  expect(out.lost.first.map((x) => [x.merged, x.source, x.version_at])).toEqual([[cop, 'copy', at(30)]])
})

it('merged on another task of the tree: read from the file of the task it was on', async () => {
  const id = 'th-00000000000a'
  await put('bed-b', [opened(id, [reply(2, ONE)])]); await put('bed-a', [kept([])]); git(50, 'init', '-q'); git(50, 'add', '-A'); git(50, 'commit', '-qm', 'x')
  await put('bed-b', [{ ...opened(id, [reply(2, ONE)]), closed: { how: 'dropped', at: at(60), by: 'agent', told: true }, movedTo: { task: 'bed-a', title: 'Bed', at: at(60), by: 'agent', kind: 'work' } }]); await put('bed-a', [kept([id])])
  const out = await look({ nodes: ['bed-a'] })
  expect([out.merges.read.git, out.lost.count, out.lost.first[0]!.node]).toEqual([1, 1, 'bed-a'])
})

const stored = async (node = 'bed-a'): Promise<Raw[]> => JSON.parse(await fsp.readFile(path.join(dir, `${node}.json`), 'utf8')).threads
const said = (t: Raw): Raw[] => t.messages.flatMap((m: Raw) => m.replies ?? [])
/** `was` in a version before the merge, `is` as the merge left the node; then the step's dry run and its write. */
const merged = async (was: Raw[], is: Raw[]) => {
  await put('bed-a', was); git(55, 'init', '-q'); git(55, 'add', '-A'); git(55, 'commit', '-qm', 'x'); await put('bed-a', is)
  const first = await dry()
  return { first, wrote: await runOneShape({ step: 'merged_replies', dryRunAt: first.at }) }
}
const GONE = 'th-00000000000a', msg = (more: Raw = {}): Raw => ({ id: 'tm-00000000000b', at: at(1), text: 'Is it ready?', via: 'chat', n: 1, req: 2, round: 'A', replies: [], ...more })
const FIRST = reply(7, 'Six pear trees need ties.', { id: 'rp-0000000first', from: 'summary', kind: 'update', acted: { at: at(9), how: 'ack' } })

it('put back: its own id, time and words, unread, read or told as its record says, where its first post is; a second run finds them there', async () => {
  const lost = [reply(2, ONE), reply(3, 'The hedge is cut.', { acted: { at: at(6), how: 'ack' } }), reply(4, 'Fetching the wire.', { kind: 'working' }), reply(5, 'The gate is shut.', { kind: 'update', was: { thread: 'th-0000000000ff', n: 1 } }), reply(6, 'Tar or wax?', { kind: 'ask', ask: 'Tar or wax?', options: ['Tar', 'Wax'], from: 'ask' })]
  const was = opened(GONE, lost); was.opener.id = FIRST.id
  const before = kept([GONE], { nextN: 9, reply: 'All is well.', messages: [msg({ replies: [{ ...FIRST, n: 2 }] }), msg({ id: 'tm-00000000000c', at: at(50), text: 'And the shed?', req: 3, round: 'B', n: 3, replies: [reply(51, 'Dry.', { id: 'rp-00000000shed', name: 'B1', n: 4 })] })] })
  const { first, wrote } = await merged([was, kept([])], [before, record(GONE)])
  expect([first.not_adding_up.count, wrote.not_adding_up.count, wrote.nodes.written]).toEqual([0, 0, 1])
  expect(first.back).toMatchObject({ replies: 5, threads: 1, mark: { unread: 3, read: 1, told: 1 }, by: { his: 2, unmarked: 1, act: 1, marked: 1 }, closed: { unread: 0, read: 0, told: 0 }, left: [] })
  expect(first.back!.unread_open.map((x) => x.reply)).toEqual([lost[0]!.id, lost[3]!.id, lost[4]!.id])
  expect([wrote.after.unread - wrote.before.unread, wrote.after.messages - wrote.before.messages, wrote.after.decisions]).toEqual([3, 5, 0])
  const now = (await stored())[0]!
  expect(now.messages[0].replies.map((r: Raw) => [r.name, r.id, r.at, r.text, r.kind, r.told, r.acted?.how, r.n])).toEqual([
    ['A7', FIRST.id, at(7), FIRST.text, 'update', undefined, 'ack', 2], ['A8', lost[0]!.id, at(2), ONE, 'answer', undefined, undefined, 9], ['A9', lost[1]!.id, at(3), 'The hedge is cut.', 'answer', undefined, 'ack', 10],
    ['A10', lost[2]!.id, at(4), 'Fetching the wire.', 'update', true, 'told', 11], ['A11', lost[3]!.id, at(5), 'The gate is shut.', 'update', undefined, undefined, 12], ['A12', lost[4]!.id, at(6), 'Tar or wax?', 'answer', undefined, undefined, 13]])
  expect([now.nextN, now.updatedAt, now.messages[1]]).toEqual([14, before.updatedAt, before.messages[1]])
  expect(JSON.stringify([first, wrote])).not.toMatch(/tied|hedge|wire|gate|wax|shed/i)
  const again = await dry()
  expect([again.lost!.lost.count, again.back!.replies, again.nodes.to_write]).toEqual([0, 0, 0])
})

it('words he had to read in the summary alone are his to read once, in the reply that says them now', async () => {
  const before = kept([GONE], { nextN: 2, messages: [msg({ replies: [reply(8, 'Yes.')] })] })
  const { first, wrote } = await merged([opened(GONE, [reply(4, TWO)]), kept([])], [before, record(GONE)])
  expect([first.not_adding_up.count, first.back!.replies, first.back!.left]).toEqual([0, 1, []])
  expect([wrote.before.unread, wrote.after.unread, wrote.after.messages - wrote.before.messages]).toEqual([2, 2, 1])
})

it('two of the same words and time come back as one, the one he read; one that stands there already is not put again', async () => {
  const other = 'th-0000000000a2', two = [reply(3, 'The hedge is cut.'), reply(3, 'The hedge is cut.', { id: 'rp-0000000000b3', acted: { at: at(6), how: 'ack' } }), reply(8, 'Yes.', { id: 'rp-0000000000b8' })]
  const before = kept([GONE, other], { nextN: 2, messages: [msg({ replies: [reply(8, 'Yes.')] })] })
  const { first, wrote } = await merged([opened(GONE, two.slice(0, 1)), opened(other, two.slice(1)), kept([])], [before, record(GONE), record(other)])
  expect([first.not_adding_up.count, first.back!.mark, first.back!.left.map((x) => [x.reply, x.why])]).toEqual([0, { unread: 0, read: 1, told: 0 }, [[two[0]!.id, 'twice']]])
  expect(said((await stored())[0]!).map((r) => r.id)).toEqual([reply(8, '').id, 'rp-0000000000b3'])
  expect(wrote.after.unread).toBe(wrote.before.unread)
})

it.each(['done', 'legacy', 'told'])('words marked %s by a writer or the store never stand for the same words he has still to read', async (how) => {
  const other = 'th-0000000000a2', marked = { acted: { at: at(6), how }, ...(how === 'told' ? { told: true, kind: 'update' } : {}) }, text = 'The hedge is cut.'
  const before = (replies: Raw[]) => kept([GONE, other], { nextN: 2, messages: [msg({ replies: [reply(8, 'Yes.'), ...replies] })] })
  // Both came with merges.
  const both = await merged([opened(GONE, [reply(3, text)]), opened(other, [reply(3, text, { id: 'rp-0000000000b3', ...marked })]), kept([])], [before([]), record(GONE), record(other)])
  expect([both.first.back!.mark, both.first.back!.left.map((x) => [x.reply, x.why]), both.wrote.after.unread - both.wrote.before.unread]).toEqual([{ unread: 1, read: 0, told: 0 }, [['rp-0000000000b3', 'twice']], 1])
  // The marked one stands on the thread: the rule itself, for the search takes words a message says for not lost.
  const into = before([reply(3, text, { id: 'rp-0000000000b3', name: 'A9', ...marked })]), read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'bed-a', threads: [structuredClone(t)] } as never, 'bed-a').threads[0]
  const x = inShape(into, read, Date.parse(at(90)), ['merged_replies'], { named: new Set(), there: new Set(), lost: { [KEPT]: { put: [{ gone: GONE, merged_at: at(60), source: 'git', version_at: at(55), reply: reply(3, text) }], acts: [] } } as never })
  expect([x.faults, x.back!.put.map((p) => p.mark), x.after.unread - x.before.unread]).toEqual([[], ['unread'], 1])
})

it('a reply that is a first post now, or stands on another task, is not gone; one that is nowhere is', async () => {
  const lone = opened('th-00000000000c', [reply(5, 'The gate is shut.'), reply(6, 'The hedge is cut.'), reply(7, 'The shed is dry.')])
  await merged([opened(GONE, [reply(2, ONE)]), kept([]), lone], [kept([GONE], { nextN: 2, messages: [msg({ replies: [reply(8, 'Yes.')] })] }), record(GONE), lone])
  const gone = async () => (await takeOneShapeBack('all', { dryRun: true, step: 'merged_replies' })).unlike.first.map((x) => [x.reply, x.what])
  expect(await gone()).toEqual([])
  const now = await stored(), its = now.find((t) => t.id === lone.id)!, [post, away, lost] = its.opener.replies.slice(1)
  its.opener.replies = its.opener.replies.slice(0, 1)
  const split = opened('th-00000000000d', []); split.opener.id = post.id; split.opener.text = post.text
  await put('bed-a', [...now, split]); await put('bed-b', [opened('th-00000000000e', [away])])
  expect(await gone()).toEqual([[lost.id, 'gone, and not written down']])
})

it('taken back, each still as it was put there goes and one he read since stays', async () => {
  const before = kept([GONE], { nextN: 2, messages: [msg({ replies: [reply(8, 'Yes.')] })] })
  const done = await merged([opened(GONE, [reply(2, ONE), reply(3, 'The hedge is cut.')]), kept([])], [before, record(GONE)])
  expect(done.wrote.not_adding_up).toEqual({ count: 0, first: [], more: 0 })
  const threads = await stored(); said(threads[0]!)[2]!.acted = { at: at(90), how: 'ack' }; await put('bed-a', threads)
  const back = await takeOneShapeBack('all', { dryRun: true, step: 'merged_replies' })
  expect([back.messages, back.unlike.what]).toEqual([{ back: 1, kept_as_now: 1 }, { 'written on since': 1 }])
  await takeOneShapeBack('all', { dryRunAt: back.at, step: 'merged_replies' })
  const [now] = await stored()
  expect([said(now!).map((r) => r.text), now!.nextN]).toEqual([['Yes.', 'The hedge is cut.'], 4])
})

it('what the thread waits for stays: a decision still asks, a message with no answer is still owed one, a closed thread stays closed', async () => {
  const ask = reply(20, 'Oak or ash?', { id: 'rp-0000000000aa', kind: 'ask', ask: 'Oak or ash?', askId: 'ak-0000000001', options: ['Oak', 'Ash'], from: 'ask' })
  const cases: Raw[] = [
    kept([GONE], { state: 'needs', ask: ask.ask, askId: ask.askId, options: [{ label: 'Oak' }, { label: 'Ash' }], needsAt: at(20), messages: [msg({ replies: [ask] })] }),
    kept([GONE], { state: 'working', reply: undefined, replyAt: undefined, messages: [msg({ id: 'tm-00000000000a', at: at(-9), req: 1, n: 5, replies: [reply(8, 'Yes.')] }), msg()] }),
    kept([GONE], { closed: { how: 'acked', at: at(80), by: 'human' } }),
  ]
  for (const [i, is] of cases.entries()) {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    const { wrote } = await merged([opened(GONE, [reply(2, ONE)]), kept([])], [JSON.parse(JSON.stringify(is)), record(GONE)])
    const now = (await stored())[0]!, r = said(now).find((x) => x.text === ONE)!
    expect([wrote.not_adding_up.count, wrote.after.decisions, wrote.after.unanswered, wrote.after.unread - wrote.before.unread, now.closed, r.kind, r.acted], String(i)).toEqual([0, wrote.before.decisions, wrote.before.unanswered, i === 2 ? 0 : 1, is.closed, i === 0 ? 'update' : 'answer', undefined])
  }
})

it('where the only message still waits for its answer nothing is put, and it is named', async () => {
  const { first, wrote } = await merged([opened(GONE, [reply(2, ONE)]), kept([])], [kept([GONE], { state: 'working' })])
  expect([first.back!.left, first.back!.replies, wrote.nodes.written]).toEqual([[{ node: 'bed-a', thread: KEPT, reply: 'rp-000000000002', gone: GONE, why: 'only_one_that_waits' }], 0, 0])
})

it('his act a merge left out is given back where a source shows it was his; an old mark with no such act is left and named', async () => {
  const q = (k: string, r: Raw, more: Raw = {}): Raw => msg({ id: `tm-0000000000${k}`, req: Number(k), n: Number(k), readAt: at(30), answer: { text: r.text, at: r.at, part: true }, replies: [r], ...more })
  const [pressed, card, typed] = [reply(2, 'Tied.'), reply(3, 'Cut.'), reply(4, 'Shut.')], other = reply(5, 'Dry.')
  const was = { ...opened(GONE, []), opener: undefined, messages: [q('11', { ...pressed, acted: { at: at(30), how: 'ack' } }), q('12', card)], ackedAt: at(31) }
  const { first } = await merged([was, kept([])], [kept([GONE], { messages: [msg(), q('11', pressed, { mergedFrom: GONE }), q('12', card, { mergedFrom: GONE }), q('13', typed)] }), { ...kept([]), id: 'th-00000000000d', was: undefined, messages: [q('14', other)] }])
  expect(first.lost!.old_marks).toEqual({ count: 4, given: 2, left: [{ node: 'bed-a', thread: KEPT, reply: typed.id }, { node: 'bed-a', thread: 'th-00000000000d', reply: other.id }] })
  expect((await stored()).flatMap(said).map((r) => [r.text, r.acted])).toEqual([['Tied.', { at: at(30), how: 'ack' }], ['Cut.', { at: at(31), how: 'ack' }], ['Shut.', undefined], ['Dry.', undefined]])
})

it('his own words: a message of the thread that went is looked for on every node, one that stands nowhere is named', async () => {
  const was = { ...opened(GONE, []), messages: ['21', '22', '23'].map((k) => msg({ id: `tm-0000000000${k}` })) }
  await put('bed-b', [{ ...kept([]), id: 'th-00000000000e', was: undefined, messages: [msg({ id: 'tm-000000000022' })] }])
  const { first } = await merged([was, kept([])], [kept([GONE], { messages: [msg({ id: 'tm-000000000021', mergedFrom: GONE })] })])
  expect(first.lost!.his_words).toEqual({ looked_at: 3, nowhere: { count: 1, first: [{ node: 'bed-a', thread: KEPT, merged: GONE, message: 'tm-000000000023', at: at(1) }] } })
})

it('on made-up threads: what is put back is all that changes, and taken back they are as they were', () => {
  const random = seeded(7), raw = (i: number): Raw => JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0)))
  const read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'orchard', threads: [structuredClone(t)] } as never, 'orchard').threads[0]
  let put = 0
  for (let i = 0; i < 1200; i++) {
    const into = raw(i), from = raw(i + 5000), replies = [from.opener, ...from.messages].flatMap((h: Raw | undefined) => h?.replies ?? []).filter((r: Raw) => r.from !== 'opener' && r.text?.trim())
    const lost = { [into.id]: { put: replies.map((r: Raw, k: number) => ({ gone: from.id, merged_at: into.updatedAt, source: 'git', version_at: into.updatedAt, reply: { ...r, id: `rp-made${i}x${k}` } })), acts: [] } }
    const was = JSON.stringify(into), x = inShape(into, read, MADE_UP_NOW, ['merged_replies'], { named: new Set(), lost, there: new Set() })
    expect([x.faults, JSON.stringify(into)], String(i)).toEqual([[], was])
    put += x.back?.put.length ?? 0
  }
  expect(put).toBeGreaterThan(200)
})

it('read from a repository kept aside when one is named', async () => {
  const aside = path.join(WALNUT_HOME, 'aside'), bare = path.join(WALNUT_HOME, 'aside.git')
  await put('bed-a', [opened(GONE, [reply(2, ONE)]), kept([])]); git(55, 'init', '-q', aside); await fsp.cp(path.join(WALNUT_HOME, 'org'), path.join(aside, 'org'), { recursive: true })
  git(55, '-C', aside, 'add', '-A'); git(55, '-C', aside, 'commit', '-qm', 'x'); git(55, 'clone', '-q', '--bare', aside, bare)
  await put('bed-a', [kept([GONE])])
  expect((await look()).git.here).toBe(false)
  for (const history of [aside, bare]) expect((await look({ history })).lost.count, history).toBe(1)
  // Its own config runs nothing: a signed version would be checked by the program it names.
  const ran = path.join(WALNUT_HOME, 'ran'), check = path.join(WALNUT_HOME, 'check.sh')
  await fsp.writeFile(check, `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 })
  const signed = String(git(55, '-C', bare, 'cat-file', 'commit', 'HEAD')).replace('\n\n', '\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----\n\n')
  await fsp.writeFile(path.join(WALNUT_HOME, 'signed'), signed)
  git(55, '-C', bare, 'update-ref', 'HEAD', String(git(55, '-C', bare, 'hash-object', '-t', 'commit', '-w', path.join(WALNUT_HOME, 'signed'))).trim())
  git(55, '-C', bare, 'config', 'log.showSignature', 'true'); git(55, '-C', bare, 'config', 'gpg.program', check)
  const there = () => fsp.access(ran).then(() => true, () => false)
  expect([(await look({ history: bare })).lost.count, await there()]).toEqual([1, false])
  try { git(55, '-C', bare, 'log', '-1') } catch { /* the check fails, but it ran */ }
  expect(await there(), 'the planted program does run without the guard').toBe(true)
})
