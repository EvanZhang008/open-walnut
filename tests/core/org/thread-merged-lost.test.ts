/**
 * The replies a merge took from him, counted (src/core/org/thread-merged-lost.ts through the one run of
 * thread-one-shape-run.ts): what stood under the first post of a thread that was merged away, read from its record, from
 * the node's copies or from the data folder's git history, and where those words stand now. Nothing is written, and no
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
import { BEFORE_DIR, findMergedReplies } from '../../../src/core/org/thread-one-shape-run.js'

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

beforeEach(async () => { _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => { _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

it('from the git history: the version just before the merge, what he read by then, and where the words stand now; nothing is written', async () => {
  const id = 'th-00000000000a'
  await put('bed-a', [opened(id, three.slice(0, 1)), kept([])]); git(1, 'init', '-q'); git(1, 'add', '-A'); git(1, 'commit', '-qm', 'x')
  await put('bed-a', [opened(id, [{ ...three[0], acted: { at: at(6), how: 'ack' } }, ...three.slice(1), reply(5, 'The gate is shut.')]), kept([])]); git(55, 'add', '-A'); git(55, 'commit', '-qm', 'x')
  await put('bed-a', [kept([id]), record(id)]); git(70, 'add', '-A'); git(70, 'commit', '-qm', 'x')
  const before = await fsp.readFile(path.join(dir, 'bed-a.json'), 'utf8'), head = String(git(70, 'rev-parse', 'HEAD')), out = await findMergedReplies()
  expect(out.merges).toMatchObject({ all: 1, read: { record: 0, copy: 0, git: 1 }, far: 0, no_source: { count: 0 } })
  expect(out.replies).toEqual({ 'a message': { unread: 0, read: 0, told: 0 }, 'only the summary, an older answer or a first post': { unread: 1, read: 0, told: 0 }, nowhere: { unread: 1, read: 1, told: 1 } })
  expect(out.lost.first.map((x) => [x.reply, x.unread, x.stands === 'nowhere', x.at, x.merged_at, x.version_at])).toEqual([[three[0]!.id, false, true, at(2), at(60), at(55)], [three[2]!.id, true, false, at(4), at(60), at(55)], ['rp-000000000005', true, true, at(5), at(60), at(55)]])
  expect(out.git).toEqual({ here: true, logs: 1, versions: 1, failed: 0 })
  expect([await fsp.readFile(path.join(dir, 'bed-a.json'), 'utf8'), String(git(70, 'rev-parse', 'HEAD')), await fsp.readdir(path.join(WALNUT_HOME, 'org'))]).toEqual([before, head, ['threads']])
  expect(JSON.stringify(out)).not.toMatch(/tied|wire|gate|storm|ready/i)
})

it('from its record, whole, and from the node\'s copies; one no place holds is named, one he opened lost nothing', async () => {
  const [rec, cop, none, his] = ['1', '2', '3', '4'].map((k) => `th-0000000000a${k}`) as [string, string, string, string]
  const whole = opened(rec, [reply(2, ONE)]), copied = opened(cop, [reply(6, 'The hedge is cut.')])
  await put('bed-a', [kept([rec, cop, none, his], { messages: [{ id: 'tm-00000000000b', at: at(1), text: 'Is it ready?', via: 'chat', n: 1, req: 2, round: 'A', replies: [reply(9, `${ONE} The wire is here.`)] }] }), record(rec, { mergeKept: { from: whole, into: {} } }), record(cop), record(none), record(his, { opened: { by: 'him', at: at(0) } })])
  await fsp.mkdir(path.join(WALNUT_HOME, BEFORE_DIR), { recursive: true })
  await fsp.writeFile(path.join(WALNUT_HOME, BEFORE_DIR, 'bed-a.json'), JSON.stringify({ version: 1, taskId: 'bed-a', threads: [copied] }))
  await fsp.writeFile(path.join(WALNUT_HOME, BEFORE_DIR, 'run.json'), JSON.stringify({ version: 1, nodes: { 'bed-a': { at: at(30), steps: ['told'], copies: ['bed-a.json'], made: { 'bed-a.json': { steps: ['told'], at: at(30) } } } } }))
  const out = await findMergedReplies()
  expect(out.merges).toMatchObject({ all: 4, opened_by_him: 1, read: { record: 1, copy: 1, git: 0 }, far: 1, no_source: { count: 1, why: { 'the node opened it': 1 }, first: [{ merged: none }] } })
  expect([out.git.here, out.replies['a message'].unread, out.replies.nowhere.unread]).toEqual([false, 1, 1])
  expect(out.lost.first.map((x) => [x.merged, x.source, x.version_at])).toEqual([[cop, 'copy', at(30)]])
})

it('merged on another task of the tree: read from the file of the task it was on', async () => {
  const id = 'th-00000000000a'
  await put('bed-b', [opened(id, [reply(2, ONE)])]); await put('bed-a', [kept([])]); git(50, 'init', '-q'); git(50, 'add', '-A'); git(50, 'commit', '-qm', 'x')
  await put('bed-b', [{ ...opened(id, [reply(2, ONE)]), closed: { how: 'dropped', at: at(60), by: 'agent', told: true }, movedTo: { task: 'bed-a', title: 'Bed', at: at(60), by: 'agent', kind: 'work' } }]); await put('bed-a', [kept([id])])
  const out = await findMergedReplies({ nodes: ['bed-a'] })
  expect([out.merges.read.git, out.lost.count, out.lost.first[0]!.node]).toEqual([1, 1, 'bed-a'])
})
