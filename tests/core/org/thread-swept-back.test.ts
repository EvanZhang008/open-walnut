/**
 * Closed cards an older release deleted come back from the git history of the data folder (src/core/org/thread-swept-back.ts): whole, closed, at
 * their own times and in no list; none is written twice, none that he may have unread, and no other card changes. On the files
 * and on the database, in a temp home with a real git repository; invented garden words.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-swept-back'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb, threadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _forgetThreadsSyncForTesting, _setThreadsExportEveryForTesting, flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { _forgetNumberMarks, readNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { findThreadHolder } from '../../../src/core/org/thread-holder-find.js'
import { namingThreads } from '../../../src/core/org/threads-named.js'
import { _beforeSweptWriteForTesting, sweptBack, sweptWrites, takeSweptBack } from '../../../src/core/org/thread-swept-back.js'
import { snoozeDueAt } from '../../../src/core/org/thread-snooze-due.js'
import { questionsOn } from '../../../src/core/org/undecided.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { mergeThreads, splitThreadMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'

const DAY = 86_400_000, now = Date.now(), ago = (days: number) => new Date(now - days * DAY).toISOString()
const id = (n: number) => `th-0000000000${n.toString(16).padStart(2, '0')}`, tm = (n: number) => `tm-0000000000${n.toString(16).padStart(2, '0')}`, rp = (n: number) => `rp-0000000000${n.toString(16).padStart(2, '0')}`
type Any = Record<string, unknown>
/** A card with one question of his and its answer, read by him; closed `closed` days ago. */
const card = (n: number, closed?: number, more: Any = {}, reply: Any = {}): Any => ({
  id: id(n), title: `Bed ${n}`, titled: true, state: 'answered', createdAt: ago(60), updatedAt: ago(closed ?? 20), by: 'human', tno: n, nextN: 3,
  messages: [{ id: tm(n), at: ago(50), text: `Which mulch for bed ${n}?`, via: 'chat', req: n, n: 1, in: tm(n), round: 'A', answer: { text: `Straw for bed ${n}.`, at: ago(49) }, readAt: ago(48), answerFiled: `${ago(49)}#x`,
    replies: [{ id: rp(n), name: 'A1', n: 2, in: tm(n), at: ago(49), filedAt: ago(49), kind: 'answer', from: 'answer', text: `Straw for bed ${n}.`, acted: { at: ago(48), how: 'ack' }, ...reply }] }],
  ...(closed === undefined ? {} : { closed: { how: 'acked', at: ago(closed), by: 'human' } }), ...more,
})
const [OPEN, INTO, SWEPT, LAST, UNREAD, RECORD, MERGED, LOST, SHARED, EMPTY, CHILD, ELSE, SHOWS] = Array.from({ length: 13 }, (_, i) => i + 1) as [number, number, number, number, number, number, number, number, number, number, number, number, number]

it('a message taken to a card of its own, or along into another card, still says it was put back', () => {
  const at = ago(1), back = (n: number, more: Any = {}) => ({ ...card(n, undefined, more, { acted: { at, how: 'done' } }), putBack: { at: [at] } }), says = (t: OrgThread, n: number) => status5Of(t as never, now).putBack?.[rp(n)]
  const two = back(1), file = { version: 1, taskId: 'bed-a', threads: [{ ...two, messages: [...two.messages as Any[], ...back(2).messages as Any[]] }, card(3)] } as unknown as ThreadsFile
  const split = splitThreadMessage(file, id(1), tm(2), 'human', ago(0))
  expect([says(split.thread, 2), says(split.from, 1)]).toEqual([true, true])
  const into = mergeThreads(split.file, split.thread.id, id(3), 'human', ago(0)).file.threads.find((t) => t.id === id(3))!
  expect([says(into, 2), says(into, 3)]).toEqual([true, undefined])
})

describe.each([['the threads files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  // No maintenance: a commit leaves it running on its own, and it writes in `.git` while a test takes that folder away.
  const git = (days: number, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'maintenance.auto=false', ...args], { cwd: WALNUT_HOME, encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: ago(days), GIT_AUTHOR_DATE: ago(days) } })
  const put = async (node: string, threads: Any[]) => { await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads })) }
  const commit = (days: number) => { git(days, 'add', '-A', 'org/threads'); git(days, 'commit', '-qm', 'x') }
  const stored = async (node: string) => ((await store.storedThreads(node)).stored as ThreadsFile | null)?.threads as unknown as Any[] ?? []
  const seen = async (node: string) => (await store.readThreads(node)).threads.map((t) => t.id)
  const ids = (...ns: number[]) => ns.map(id)
  /** The stored cards of a node changed with no write's own bookkeeping. */
  const put2 = (node: string, f: (t: Any) => Any) => store.rewriteThreads(node, (cur) => { const threads = (cur as { threads: Any[] }).threads; return { file: { ...(cur as object), threads: threads.map(f) }, ids: new Set(threads.map((t) => String(t.id))) } })

  beforeEach(async () => {
    closeThreadsDb()
    _forgetThreadsSyncForTesting()
    _forgetNumberMarks()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(dir, { recursive: true })
    _setThreadsExportEveryForTesting(0)
    _resetThreadsBackendForTesting(onDb)
    git(40, 'init', '-q')
    const here = [card(OPEN, undefined, { branchOf: { id: id(SHOWS), title: 'Bed', by: 'human', at: ago(45), via: 'move' } }), card(INTO, undefined, { was: [id(MERGED)] })], record = { ...card(RECORD, 30), messages: [], mergedInto: { id: id(INTO), title: 'Bed 2', at: ago(30), by: 'human' } }
    const shared = card(SHARED, 30), shows = card(SHOWS, 30, { closed: { how: 'dropped', at: ago(30), by: 'task:bed-a', why: 'Done' } }, { acted: undefined })
    delete (shows.messages as Any[])[0]!.readAt
    await put('bed-a', [...here, card(SWEPT, 30), card(LAST, 30), card(UNREAD, 30, {}, { acted: undefined }), shows, record, card(MERGED, 30), { ...shared, messages: [...shared.messages as Any[], ...card(ELSE).messages as Any[]] }, { ...card(EMPTY, 30), messages: card(ELSE).messages }, card(CHILD, 30, { branchOf: { id: id(0xee), title: 'The long border', by: 'human', at: ago(40), via: 'move' } })])
    await put('bed-gone', [card(LOST, 30)])
    commit(29)
    // The newest version they stand in, hours after the look before: one word more.
    const more = { ...(card(LAST, 30).messages as Any[])[0]!, id: tm(0x40), at: ago(31), text: 'And for the path?', answer: undefined, answerFiled: undefined, replies: undefined, readAt: undefined, req: LAST + 0x40 }
    await put('bed-a', [...here, card(SWEPT, 30), { ...card(LAST, 30), messages: [...card(LAST, 30).messages as Any[], { ...more, quiet: true, reactedAt: ago(31) }] }, card(UNREAD, 30, {}, { acted: undefined }), shows, record, { ...shared, messages: [...shared.messages as Any[], ...card(ELSE).messages as Any[]] }, { ...card(EMPTY, 30), messages: card(ELSE).messages }, card(CHILD, 30, { branchOf: { id: id(0xee), title: 'The long border', by: 'human', at: ago(40), via: 'move' } })])
    commit(22.9)
    await put('bed-a', here)
    await fsp.rm(path.join(dir, 'bed-gone.json'))
    await put('bed-b', [card(ELSE)])
    commit(22.8)
    expect(await useThreadsDb()).toBe(onDb)
  })
  afterAll(async () => {
    _resetThreadsBackendForTesting(undefined)
    _setThreadsExportEveryForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('the numbers first: what comes back, what does not and why; no card is written', async () => {
    const before = JSON.stringify([await stored('bed-a'), await stored('bed-b')]), r = await sweptBack({ dryRun: true })
    expect([r.cards.back, [...r.cards.first].sort(), r.cards.nodes, r.cards.most_on_one, r.cards.nodes_new]).toEqual([6, ids(SWEPT, LAST, UNREAD, LOST, SHARED, CHILD), 2, 5, 1])
    expect(r.unread).toMatchObject({ count: 1, first: [{ thread: id(UNREAD), node: 'bed-a', replies: 1, questions: 0 }] })
    expect([r.others.merge_record.first, r.others.merged_into_another.first, r.left.nothing_left.first, r.left.would_show.first.map((x) => x.thread)]).toEqual([ids(RECORD), ids(MERGED), ids(EMPTY), ids(SHOWS)])
    // A card in sight hangs under it.
    expect([r.unread.replies, r.left.would_show.replies, r.left.would_show.first[0]!.why]).toEqual([1, 1, 'card_under_it'])
    expect([r.on_them.elsewhere, r.on_them.parent_gone, r.on_them.number_taken, r.messages_missing.first, r.failed, r.not_reached]).toEqual([2, ids(CHILD), [], [], [], []])
    expect([r.after.threads - r.before.threads, r.after.unread, r.after.decisions, r.after.unanswered, r.in_sight.after]).toEqual([6, r.before.unread, r.before.decisions, r.before.unanswered, r.in_sight.before])
    const last = { thread: id(LAST), node: 'bed-a', messages: 1, asked: ago(31), closed: ago(30), by: 'human', how: 'acked' }
    expect(r.unanswered).toEqual({ cards: [last], closed_by: { human: 1 }, newest: ago(31) })
    expect(JSON.stringify([await stored('bed-a'), await stored('bed-b')])).toBe(before)
    expect(JSON.stringify(r)).not.toMatch(/mulch|Straw|border|Bed \d/)
  })

  it('one by its id, then the rest: each as its last version has it, closed, found by its id, in no list', async () => {
    const list = [await seen('bed-a'), await seen('bed-b')], others = JSON.stringify(await stored('bed-a'))
    const dry = await sweptBack({ dryRun: true }), one = await sweptBack({ dryRunAt: dry.at, threads: ids(LAST) })
    expect([one.cards.first, one.failed, one.after.threads - one.before.threads]).toEqual([ids(LAST), [], 1])
    const back = (await stored('bed-a')).find((t) => t.id === id(LAST))!
    expect([(back.messages as Any[]).map((m) => m.text), (back.closed as Any).at, back.updatedAt, back.tno]).toEqual([[`Which mulch for bed ${LAST}?`, 'And for the path?'], ago(30), ago(30), LAST])
    const rest = await sweptBack({ dryRunAt: dry.at })
    expect([[...rest.cards.first].sort(), rest.failed]).toEqual([ids(SWEPT, UNREAD, LOST, SHARED, CHILD), []])
    expect([await seen('bed-a'), await seen('bed-b'), await seen('bed-gone')]).toEqual([...list, []])
    expect(JSON.stringify((await stored('bed-a')).slice(0, 2))).toBe(others)
    // A message that stands on another card now is there once.
    expect(((await stored('bed-a')).find((t) => t.id === id(SHARED))!.messages as Any[]).map((m) => m.id)).toEqual([tm(SHARED)])
    expect((await findThreadHolder(id(LOST)))?.node).toBe('bed-gone')
    const named = await namingThreads(ids(SWEPT), () => store.readThreads('bed-a')), t = named.threads.find((x) => x.id === id(SWEPT)) as OrgThread
    expect([t.closed?.by, t.messages[0]!.text, t.messages[0]!.replies![0]!.text]).toEqual(['human', `Which mulch for bed ${SWEPT}?`, `Straw for bed ${SWEPT}.`])
    expect((await readNumberMarks('bed-a')).thread).toBeGreaterThan(CHILD)
    // Made once: nothing is left to do.
    expect((await sweptBack({ dryRun: true })).cards.back).toBe(0)
    if (onDb) { await flushThreadsExports(); expect((JSON.parse(await fsp.readFile(path.join(dir, 'bed-a.json'), 'utf8')) as ThreadsFile).threads).toHaveLength(7) }
  })

  /** A card as it is read, closed or open: the marks of its replies, what it says of each message, and which of them it says were put back. */
  const reads = async (node: string, n: number) => {
    const t = (await namingThreads(ids(n), () => store.readThreads(node))).threads.find((x) => x.id === id(n))! as OrgThread, s = status5Of(t as never, Date.now())
    return { t, closed: !!t.closed, acted: [t.opener, ...t.messages].flatMap((m) => m?.replies ?? []).map((r) => r.acted), says: s, asks: [...Object.values(s.messages), ...Object.values(s.boxes), s.thread].filter((x) => x === 'read' || x === 'decide' || x === 'needs_you') }
  }

  it('one with an answer he never read comes back with that over by the put-back, and it stays so when he reopens it', async () => {
    const dry = await sweptBack({ dryRun: true }), w = await sweptBack({ dryRunAt: dry.at, threads: ids(UNREAD) }), is = await reads('bed-a', UNREAD)
    expect([w.put_back, w.unread.count]).toEqual([{ replies: 1, questions: 0, posts: 0 }, 1])
    expect([is.closed, is.acted, is.says.messages[rp(UNREAD)], is.says.putBack]).toEqual([true, [{ at: w.at, how: 'done' }], 'acknowledged', { [rp(UNREAD)]: true, [tm(UNREAD)]: true }])
    // One he had read himself says nothing of it.
    await sweptBack({ dryRunAt: dry.at, threads: ids(SWEPT) })
    expect((await reads('bed-a', SWEPT)).says.putBack).toBeUndefined()
    await namingThreads(ids(UNREAD), () => store.patchThread('bed-a', id(UNREAD), { reopen: true }, 'human'))
    const open = await reads('bed-a', UNREAD)
    expect([open.closed, open.asks, open.says.putBack, open.t.messages[0]!.replies![0]!.at, await seen('bed-a')]).toEqual([false, [], is.says.putBack, ago(49), ids(OPEN, INTO, UNREAD)])
  })

  it('so does all else that would ask him: a question, a card an agent closed over it, and a first post and a summary that are no replies yet', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], none = { acted: undefined }, agent = (why: string, more: Any = {}) => ({ closed: { how: 'dropped', at: ago(30), by: 'task:bed-b', why, ...more } })
    const bare = (c: Any) => ({ ...c, messages: (c.messages as Any[]).map(({ readAt: _r, ...m }) => m) }), [asks, over, named, posts, old, ASKED, shut, held] = [0x50, 0x51, 0x52, 0x53, 0x54, 0x55, 0x59, 0x5a]
    const cards = [
      bare(card(asks, 30, { state: 'needs', ask: 'Bark or straw?', options: ['Bark', 'Straw'], needsAt: ago(45) }, { ...none, kind: 'ask', text: 'Bark or straw?', options: ['Bark', 'Straw'] })),
      bare(card(over, 30, agent('Done'), none)),
      bare(card(named, 30, agent('Done', { unread: [rp(named)] }), { acted: { at: ago(30), how: 'done' } })),
      { id: id(posts), title: 'Bed news', titled: true, state: 'answered', createdAt: ago(60), updatedAt: ago(35), by: `task:bed-b`, tno: posts, opener: { id: tm(0x63), text: 'The far bed is dug.', at: ago(60), from: 'node', by: 'task:bed-b' }, messages: [], reply: 'All beds are dug now.', replyAt: ago(35), ...agent('Done') },
      // The question he closed the card on, kept as closed by him; and one only the card holds, in an older form.
      card(shut, 30, { state: 'needs', ask: 'Bark or straw?', options: ['Bark', 'Straw'], needsAt: ago(45) }, { acted: { at: ago(30), how: 'close' }, kind: 'ask', askId: 'ask-0bed59', text: 'Bark or straw?', ask: 'Bark or straw?', options: ['Bark', 'Straw'] }),
      { ...card(held, 30, { state: 'needs', ask: 'Peat or sand?', options: ['Peat', 'Sand'], needsAt: ago(45) }), messages: [{ id: tm(held), at: ago(50), text: 'What goes in?', via: 'chat', readAt: ago(40) }] },
      { ...card(ASKED, 30, agent('Done')), messages: [{ id: tm(ASKED), at: ago(44), text: 'And the near end?', via: 'chat', req: ASKED, n: 1, in: tm(ASKED), round: 'A' }] },
      { ...card(old, 30, {}), messages: [{ id: tm(old), at: ago(50), text: 'How deep?', via: 'chat', answer: { text: 'Two spades.', at: ago(49) } }] },
    ]
    await put('bed-b', [...a, ...cards]); commit(22.5); await put('bed-b', a); commit(22)
    const ns = [asks, over, named, posts, old, shut, held], dry = await sweptBack({ dryRun: true }), before = await seen('bed-b'), w = await sweptBack({ dryRunAt: dry.at, threads: ids(...ns) })
    expect(dry.unanswered).toEqual({ cards: [expect.objectContaining({ thread: id(LAST) }), { thread: id(ASKED), node: 'bed-b', messages: 1, asked: ago(44), closed: ago(30), by: 'task:bed-b', how: 'dropped' }], closed_by: { human: 1, task: 1 }, newest: ago(31) })
    expect([w.cards.back, w.failed, w.left.would_show.count, w.put_back, w.shows_at_reopen, await seen('bed-b')]).toEqual([7, [], 0, { replies: 5, questions: 3, posts: 2 }, [], before])
    for (const n of ns) {
      const is = await reads('bed-b', n)
      await namingThreads(ids(n), () => store.patchThread('bed-b', id(n), { reopen: true }, 'human'))
      const open = await reads('bed-b', n), put = Object.keys(open.says.putBack ?? {}).length + Object.keys(open.says.ended ?? {}).length
      expect([n, is.asks, open.closed, open.asks, questionsOn(open.t).length, n === shut || put > 0], `card ${n}`).toEqual([n, [], false, [], 0, true])
    }
    // The question and its words stand, and say they are asked no longer.
    const q = await reads('bed-b', asks)
    expect([q.says.ended, JSON.stringify(q.t)]).toEqual([expect.objectContaining({ [rp(asks)]: 'history' }), expect.stringContaining('Bark or straw?')])
    // A question only the card held is kept as the message it was, and says the same; its numbers are no other card's.
    const kept = await reads('bed-b', held), ask = kept.t.messages[0]!.replies!.find((r) => r.kind === 'ask')!
    expect([ask.text, ask.acted, kept.says.ended?.[ask.id!]]).toEqual([expect.stringContaining('Peat or sand?'), { at: w.at, how: 'legacy' }, 'history'])
    const numbers = (await stored('bed-b')).flatMap((t) => (t.messages as Any[]).map((m) => m.req)).filter((x) => x !== undefined)
    expect(new Set(numbers).size).toBe(numbers.length)
    // His close of the card stays what ended that question, and its reopen does not ask it again.
    expect((await reads('bed-b', shut)).t.messages[0]!.replies!.filter((r) => r.kind === 'ask').map((r) => r.acted)).toEqual([{ at: ago(30), how: 'close' }])
    // The summary that was put back says so once a newer one has made it a message; the newer one is his to read.
    await store.patchThread('bed-b', id(posts), { state: 'answered', reply: 'The near bed is dug too.' }, 'task:bed-b', {}, { author: true })
    const news = await reads('bed-b', posts), said = [...news.t.messages, news.t.opener!].flatMap((m) => m.replies ?? []), on = (text: string) => said.find((r) => r.text === text)!
    expect([news.says.putBack?.[on('All beds are dug now.').id!], news.says.messages[on('The near bed is dug too.').id!], news.says.putBack?.[on('The near bed is dug too.').id!], news.says.putBack?.[on('The far bed is dug.').id!]]).toEqual([true, 'read', undefined, true])
  })

  it('what he marked unread again or put aside himself stays as he left it, and the card is named; when he had read an older answer is kept', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], [again, aside, old] = [0x56, 0x57, 0x58], until = ago(-9)
    const unread = { at: ago(32), by: 'human', was: { acted: { at: ago(40), how: 'ack' } } }, snoozed = { at: ago(32), by: 'human', until }
    const bare = (c: Any) => ({ ...c, messages: (c.messages as Any[]).map(({ readAt: _r, ...m }) => m) })
    await put('bed-b', [...a, bare(card(again, 30, {}, { acted: undefined, unread })), bare(card(aside, 30, {}, { acted: undefined, snoozed })),
      { ...card(old, 30), messages: [{ id: tm(old), at: ago(50), text: 'How deep?', via: 'chat', answer: { text: 'Two spades.', at: ago(41) }, readAt: ago(45) }] }]); commit(22.5)
    await put('bed-b', a); commit(22)
    const dry = await sweptBack({ dryRun: true }), before = await seen('bed-b'), w = await sweptBack({ dryRunAt: dry.at, threads: ids(again, aside, old) })
    expect([dry.his_marks, w.cards.back, w.his_marks, await seen('bed-b')]).toEqual([ids(again, aside), 3, ids(again, aside), before])
    expect(w.put_back).toEqual({ replies: 1, questions: 0, posts: 0 })
    const of = async (n: number) => (await reads('bed-b', n)).t.messages[0]!
    expect([(await of(again)).replies![0], (await of(aside)).replies![0]]).toEqual([expect.objectContaining({ unread }), expect.objectContaining({ snoozed })])
    expect([(await of(again)).replies![0]!.acted, (await of(aside)).replies![0]!.acted]).toEqual([undefined, undefined])
    // A snooze of his on a closed card wakes nobody, and the card stays out of sight.
    expect(snoozeDueAt((await reads('bed-b', aside)).t)).toBeNull()
    const was = (await reads('bed-b', old)).t
    expect([was.putBack, was.messages[0]!.readAt]).toEqual([{ at: [w.at], boxes: [tm(old)], closed: ago(30), read: { [tm(old)]: ago(45) } }, w.at])
  })

  it('one a card in sight hangs under is written when asked for by its id: it is in sight with it, closed, and taken back too', async () => {
    const dry = await sweptBack({ dryRun: true }), list = await seen('bed-a'), all = await sweptBack({ dryRunAt: dry.at })
    expect([all.left.would_show.first.map((x) => x.thread), all.failed, await seen('bed-a')]).toEqual([ids(SHOWS), [], list])
    const w = await sweptBack({ dryRunAt: dry.at, threads: ids(SHOWS) }), { threads: _t, messages: _m, characters: _c, ...rest } = w.before
    expect([w.cards.first, w.put_in_sight, w.failed, w.in_sight.after - w.in_sight.before, w.shows_at_reopen, w.after]).toEqual([ids(SHOWS), ids(SHOWS), [], 1, [], expect.objectContaining(rest)])
    // Read from the store, in the database too.
    closeThreadsDb(); _forgetThreadsSyncForTesting()
    const t = (await store.readThreads('bed-a')).threads.find((x) => x.id === id(SHOWS))!
    expect([t.closed?.at, (await reads('bed-a', SHOWS)).asks]).toEqual([ago(30), []])
    // It hung there before, so its card does not keep it: the numbers are those of before, its messages gone with it.
    for (const at of [w.at, all.at]) {
      const look = await takeSweptBack(at, { dryRun: true }), r = await takeSweptBack(at)
      expect([look.stay.count, r.stay.count, look.taken_back, look.after]).toEqual([0, 0, r.taken_back, r.after])
      expect(r.after).toEqual(at === w.at ? w.before : all.before)
    }
    expect(await seen('bed-a')).toEqual(list)
    if (onDb) expect(threadsDb().prepare('SELECT count(*) FROM thread_messages WHERE thread_id NOT IN (SELECT id FROM threads)').pluck().get()).toBe(0)
  })

  it('cards over cards, the lowest over one in sight: all are named, and written at once or from the lowest up they are in sight', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], [top, mid, low] = [0x5f, 0x60, 0x61]
    const on = (n: number) => ({ branchOf: { id: id(n), title: 'Bed', by: 'human', at: ago(45), via: 'move' } }), open = { ...a[0]!, ...on(low) }
    await put('bed-b', [open, card(top, 30), card(mid, 30, on(top)), card(low, 30, on(mid))]); commit(22.5); await put('bed-b', [open]); commit(22)
    const dry = await sweptBack({ dryRun: true }), list = await seen('bed-b'), mine = (r: Awaited<ReturnType<typeof sweptBack>>) => r.left.would_show.first.filter((x) => x.node === 'bed-b').map((x) => [x.thread, x.why])
    expect(mine(dry)).toEqual(ids(top, mid, low).map((x) => [x, 'card_under_it']))
    const fresh = async () => { closeThreadsDb(); _forgetThreadsSyncForTesting(); return (await store.readThreads('bed-b')).threads.map((t) => t.id).sort() }
    const now = async (...ns: number[]) => expect(await fresh()).toEqual([...ids(...ns), open.id].sort())
    const all = await sweptBack({ dryRunAt: dry.at, threads: ids(top, mid, low) })
    expect([all.failed, all.put_in_sight.sort(), all.in_sight.after - all.in_sight.before]).toEqual([[], ids(top, mid, low), 3]); await now(top, mid, low)
    expect((await takeSweptBack(all.at)).taken_back).toBe(3); await now()
    for (const n of [low, mid, top]) expect((await sweptBack({ dryRunAt: dry.at, threads: ids(n) })).put_in_sight).toEqual(ids(n))
    await now(top, mid, low)
    for (const w of (await sweptWrites()).reverse()) await takeSweptBack(w.at)
    expect(await seen('bed-b')).toEqual(list)
    // The highest first: nothing in sight hangs under it yet. The lower ones would have it in sight with them, and are left out.
    const one = await sweptBack({ dryRunAt: dry.at, threads: ids(top) }), rest = await sweptBack({ dryRunAt: dry.at, threads: ids(mid, low) })
    expect([one.put_in_sight, rest.cards.back, rest.failed, mine(rest)]).toEqual([[], 0, [], ids(mid, low).map((x) => [x, 'card_above_it'])]); await now()
  })

  it('one he marked unread again before an agent closed it comes back too, out of sight, as he left it', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], n = 0x59, unread = { at: ago(32), by: 'human', was: { acted: { at: ago(40), how: 'ack' } } }
    const c = card(n, 30, { closed: { how: 'dropped', at: ago(30), by: 'task:bed-b', why: 'Done' } }, { acted: undefined, unread }); delete (c.messages as Any[])[0]!.readAt
    await put('bed-b', [...a, c]); commit(22.5); await put('bed-b', a); commit(22)
    const dry = await sweptBack({ dryRun: true }), before = await seen('bed-b'), w = await sweptBack({ dryRunAt: dry.at, threads: ids(n) })
    expect([dry.his_marks, w.cards.back, w.his_marks, w.after.unread - w.before.unread, await seen('bed-b')]).toEqual([ids(n), 1, ids(n), 0, before])
    expect((await reads('bed-b', n)).t.messages[0]!.replies![0]).toEqual(expect.objectContaining({ unread }))
  })

  it('an answer that came after he had read the one before it is over by the put-back too, and when he had read is kept', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], n = 0x62
    await put('bed-b', [...a, { ...card(n, 30, { closed: { how: 'dropped', at: ago(30), by: 'task:bed-b', why: 'Done' } }), messages: [{ id: tm(n), at: ago(50), text: 'How deep?', via: 'chat', req: n, n: 1, in: tm(n), round: 'A', answer: { text: 'Two spades.', at: ago(41) }, readAt: ago(45),
      replies: [{ id: rp(n), name: 'A1', n: 2, in: tm(n), at: ago(41), filedAt: ago(41), kind: 'answer', from: 'answer', text: 'Two spades.', acted: { at: ago(40), how: 'done' } }] }] }]); commit(22.5); await put('bed-b', a); commit(22)
    const dry = await sweptBack({ dryRun: true }), before = await seen('bed-b'), w = await sweptBack({ dryRunAt: dry.at })
    expect([dry.left.would_show.first.map((x) => x.why), w.cards.first.includes(id(n)), w.shows_at_reopen, await seen('bed-b')]).toEqual([['card_under_it'], true, [], before])
    const t = (await reads('bed-b', n)).t
    expect([t.messages[0]!.readAt, t.putBack?.read, t.messages[0]!.replies![0]!.acted]).toEqual([w.at, { [tm(n)]: ago(45) }, { at: ago(40), how: 'done' }])
    await namingThreads(ids(n), () => store.patchThread('bed-b', id(n), { reopen: true }, 'human'))
    expect((await reads('bed-b', n)).asks).toEqual([])
  })

  it('a card of the first days, its summary with no time of its own, comes back with that over, and stays so when he reopens it', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], [told, asked] = [0x63, 0x64]
    const old = (n: number, by: string): Any => ({ id: id(n), title: 'Hedge', state: 'answered', createdAt: ago(40), updatedAt: ago(30), by, reply: 'The hedge is cut.', messages: [{ id: tm(n), at: ago(40), text: 'When is the hedge cut?', via: 'chat', sid: 's-1', answer: { text: 'Next week.', at: ago(39.9) } }], closed: { how: 'dropped', at: ago(30), by: 'task:bed-b', told: true } })
    await put('bed-b', [...a, old(told, 'task:bed-b'), old(asked, 'human')]); commit(22.5); await put('bed-b', a); commit(22)
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads-old-reads.json'), JSON.stringify({ since: ago(1), left: [] }))
    const dry = await sweptBack({ dryRun: true }), before = await seen('bed-b'), w = await sweptBack({ dryRunAt: dry.at, threads: ids(told, asked) })
    expect([dry.left.would_show.first.map((x) => x.why), w.cards.back, w.shows_at_reopen, await seen('bed-b')]).toEqual([['card_under_it'], 2, [], before])
    for (const n of [told, asked]) {
      await namingThreads(ids(n), () => store.patchThread('bed-b', id(n), { reopen: true }, 'human'))
      const is = await reads('bed-b', n)
      expect([is.closed, is.asks, is.t.reply, is.t.messages[0]!.answer?.text], `card ${n}`).toEqual([false, [], 'The hedge is cut.', 'Next week.'])
    }
  })

  it('such a summary he had read himself is not said to be put back; one he never read is', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], [mine, never] = [0x65, 0x66]
    const old = (n: number, more: Any): Any => ({ id: id(n), title: 'Hedge', state: 'answered', createdAt: ago(40), updatedAt: ago(30), by: 'human', reply: 'The hedge is cut.', opener: { text: 'The hedge is high.', at: ago(40), from: 'node', by: 'task:bed-b' }, messages: [], closed: { how: 'dropped', at: ago(30), by: 'task:bed-b' }, ...more })
    await put('bed-b', [...a, old(mine, { entriesRead: { opener: ago(40), description: ago(30) } }), old(never, { entriesRead: { opener: ago(40) } })]); commit(22.5); await put('bed-b', a); commit(22)
    const dry = await sweptBack({ dryRun: true }), w = await sweptBack({ dryRunAt: dry.at, threads: ids(mine, never) })
    expect([w.cards.back, w.put_back, w.shows_at_reopen]).toEqual([2, { replies: 0, questions: 0, posts: 1 }, []])
    for (const n of [mine, never]) await namingThreads(ids(n), () => store.patchThread('bed-b', id(n), { reopen: true }, 'human'))
    const [his, other] = [await reads('bed-b', mine), await reads('bed-b', never)]
    expect([his.asks, other.asks, Object.keys(his.says.putBack ?? {}), Object.keys(other.says.putBack ?? {}).length > 0]).toEqual([[], [], [], true])
  })

  it('no old words go to a task: what had not reached it says so, whole, and nothing is on its way after a reopen', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], [his, answered, agents, untold, queued] = [0x5a, 0x5b, 0x5c, 0x5d, 0x5e]
    const says = (n: number, delivery: Any, more: Any = {}) => { const c = card(n, 30); return { ...c, messages: [...c.messages as Any[], { id: tm(n + 0x80), at: ago(31), text: `And the far end of bed ${n}?`, via: 'follow-up', req: n, n: 3, in: tm(n), round: 'B', delivery: { at: ago(31), ...delivery }, ...more }] } }
    const cards = [says(his, { state: 'pending', whole: 'And the far end, all of it?' }, { clipped: true }), says(answered, { state: 'claimed', queued: 'qm-1' }, { answer: { text: 'Straw there too.', at: ago(30.5) }, readAt: ago(30.2) }),
      says(agents, { state: 'pending', by: 'task:bed-a' }), says(untold, { state: 'delivered' }), says(queued, { state: 'claimed', queued: 'qm-2' })]
    await put('bed-b', [...a, ...cards]); commit(22.5); await put('bed-b', a); commit(22)
    const dry = await sweptBack({ dryRun: true }), before = await seen('bed-b'), ns = [his, answered, agents, untold, queued], w = await sweptBack({ dryRunAt: dry.at, threads: ids(...ns) })
    const way = { not_sent: [{ thread: id(his), node: 'bed-b', messages: 1 }], queued: [{ thread: id(queued), node: 'bed-b', messages: 1 }], of_agents: 1 }
    expect([dry.on_their_way, w.on_their_way, w.cards.back, w.failed, await seen('bed-b'), await store.hasOpenDeliveries('bed-b')]).toEqual([way, way, 5, [], before, false])
    for (const n of ns) await namingThreads(ids(n), () => store.patchThread('bed-b', id(n), { reopen: true }, 'human'))
    const on = async (n: number) => (await reads('bed-b', n)).t.messages.find((m) => m.id === tm(n + 0x80))!, now = async (n: number) => (await on(n)).delivery
    expect(await Promise.all(ns.map(now))).toEqual([{ state: 'dropped', at: w.at }, { state: 'delivered', at: w.at, queued: 'qm-1', told: true }, { state: 'dropped', at: w.at, by: 'task:bed-a' }, { state: 'delivered', at: ago(31), told: true }, { state: 'sent', at: w.at, queued: 'qm-2' }])
    // Kept whole only for the way, where the card had them cut: whole on the card now.
    expect([(await on(his)).text, (await on(his)).clipped]).toEqual(['And the far end, all of it?', undefined])
    expect(await store.hasOpenDeliveries('bed-b')).toBe(false)
  })

  it('what every older card got by itself at a start, one that comes back later gets too: the mark of an answer his later words read', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], n = 0x3d, [first] = card(n, 30, {}, { acted: undefined }).messages as Any[]
    delete first!.readAt
    await put('bed-b', [...a, { ...card(n, 30), messages: [first, { id: tm(0x62), at: ago(40), text: 'Good, and the path?', via: 'chat', answer: { text: 'Gravel.', at: ago(39) }, readAt: ago(38) }] }]); commit(22.5)
    await put('bed-b', a); commit(22)
    const back = async () => { const dry = await sweptBack({ dryRun: true }), w = await sweptBack({ dryRunAt: dry.at, threads: ids(n) }), t = (await stored('bed-b')).find((x) => x.id === id(n))!; await takeSweptBack(w.at); return (t.messages as Any[])[0]!.readAt }
    // The step is still to come on this install: it will take the card along.
    expect(await back()).toBeUndefined()
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads-old-reads.json'), JSON.stringify({ since: ago(1), left: [] }))
    expect(await back()).toBe(ago(40))
  })

  it('taken back: every card it put back and nothing else; one he wrote on since stays', async () => {
    const was = [await stored('bed-a'), await stored('bed-b')], dry = await sweptBack({ dryRun: true }), w = await sweptBack({ dryRunAt: dry.at })
    await namingThreads(ids(SWEPT), () => store.patchThread('bed-a', id(SWEPT), { reopen: true }, 'human'))
    const look = await takeSweptBack(w.at, { dryRun: true })
    expect([look.taken_back, look.stay.first]).toEqual([5, ids(SWEPT)])
    const r = await takeSweptBack(w.at)
    expect([r.taken_back, r.stay.first, r.gone_since]).toEqual([5, ids(SWEPT), 0])
    expect((await stored('bed-a')).map((t) => t.id)).toEqual([...was[0]!.map((t) => t.id), id(SWEPT)])
    expect(await stored('bed-gone')).toEqual([])
    await expect(takeSweptBack(w.at)).rejects.toMatchObject({ code: 'unknown_write' })
  })

  it('his press on a card that came back, and a write on any other, while it writes: none is lost and nothing is taken out', async () => {
    const dry = await sweptBack({ dryRun: true })
    // The files can hold a card with no time of its last write; the database does not.
    if (!onDb) await put2('bed-a', (t) => (t.id === id(OPEN) ? { ...t, updatedAt: undefined } : t))
    let once = false
    _beforeSweptWriteForTesting(async (node) => { if (node === 'bed-a' && !once) { once = true; await store.patchThread('bed-a', id(INTO), { title: 'Bed by the gate' }, 'human') } })
    const w = await sweptBack({ dryRunAt: dry.at }).finally(() => _beforeSweptWriteForTesting(null))
    expect([w.failed, w.cards.back]).toEqual([[], 6])
    // A press of his leaves the card's own time as it was.
    await put2('bed-a', (t) => (t.id === id(UNREAD) ? { ...t, messages: (t.messages as Any[]).map((m) => ({ ...m, replies: (m.replies as Any[]).map((r) => ({ ...r, acted: { at: ago(0), how: 'ack' } })) })) } : t))
    const r = await takeSweptBack(w.at)
    expect([r.stay.first, r.taken_back]).toEqual([ids(UNREAD), 5])
    expect((await stored('bed-a')).map((t) => t.id)).toEqual(ids(OPEN, INTO, UNREAD))
    expect((await stored('bed-a')).find((t) => t.id === id(INTO))!.title).toBe('Bed by the gate')
  })

  it('a card that came back on another task while it writes is not written a second time', async () => {
    const dry = await sweptBack({ dryRun: true })
    _beforeSweptWriteForTesting(async (node) => { if (node === 'bed-a') await store.writeThreadsFor('bed-b', (cur) => ({ file: { ...cur, threads: [...cur.threads.filter((t) => t.id !== id(SWEPT)), card(SWEPT) as unknown as OrgThread] }, out: null })) })
    const w = await sweptBack({ dryRunAt: dry.at }).finally(() => _beforeSweptWriteForTesting(null))
    expect([w.failed, w.cards.first.includes(id(SWEPT)), w.cards.back]).toEqual([[], false, 5])
    expect((await stored('bed-a')).some((t) => t.id === id(SWEPT))).toBe(false)
  })

  it.runIf(!onDb)('a run that stops on the way still says its time, and what it wrote is taken back by it', async () => {
    const dry = await sweptBack({ dryRun: true }), file = path.join(dir, 'bed-b.json'), text = await fsp.readFile(file, 'utf8'), order: string[] = []
    _beforeSweptWriteForTesting(async (node) => { order.push(node); if (order.length === 2) await fsp.writeFile(file, '{ cut short') })
    const w = await sweptBack({ dryRunAt: dry.at }).finally(() => _beforeSweptWriteForTesting(null))
    await fsp.writeFile(file, text)
    expect([w.failed, w.cards.back > 0]).toEqual([[order[1]], true])
    expect(await sweptWrites()).toMatchObject([{ at: w.at }])
    expect((await takeSweptBack(w.at)).taken_back).toBe(w.cards.back)
    expect(await sweptWrites()).toEqual([])
  })

  it.runIf(onDb)('a write the store does not hold as written is not made: the task is as it was, and the run stops there', async () => {
    const dry = await sweptBack({ dryRun: true }), was = JSON.stringify(await stored('bed-a'))
    threadsDb().exec(`CREATE TRIGGER mangle AFTER INSERT ON threads WHEN NEW.id = '${id(LAST)}' BEGIN UPDATE threads SET body = replace(body, 'Bed 4', 'Bed x') WHERE node = NEW.node AND id = NEW.id; END`)
    try { expect((await sweptBack({ dryRunAt: dry.at })).failed).toEqual(['bed-a']) } finally { threadsDb().exec('DROP TRIGGER mangle') }
    expect(JSON.stringify(await stored('bed-a'))).toBe(was)
  })

  it('two machines wrote the task, and the later version is the older text: the card is named with what it lacks, and not written', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], two = 0x34, both = 0x35, q = { id: tm(0x50), at: ago(22.3), text: 'And for the path?', via: 'chat', answer: { text: 'Gravel.', at: ago(22.2) }, readAt: ago(22.1) }
    const before = [card(two, 30), card(both, 30)], more = { ...card(two, 30), messages: [...card(two, 30).messages as Any[], q] }
    await put('bed-b', [...a, ...before]); commit(22.5)
    const main = git(22, 'branch', '--show-current').trim()
    git(22, 'switch', '-qc', 'side')
    await put('bed-b', [...a, ...before.map((t) => ({ ...t, updatedAt: ago(29) }))]); commit(21)
    git(22, 'switch', '-q', main)
    await put('bed-b', [...a, more, card(both, 30)]); commit(22.05)
    await put('bed-b', a); commit(22)
    git(20.9, 'merge', '-q', '-s', 'ours', '-m', 'both', 'side')
    const dry = await sweptBack({ dryRun: true })
    expect([dry.unsure.first, dry.messages_missing.first]).toEqual([ids(two), [{ thread: id(two), message: q.id, kind: 'his', beside: true, words_here: false }, { thread: id(two), message: `${q.id} answer`, kind: 'answer', beside: true, words_here: false }]])
    expect(dry.missing_by_kind).toEqual({ his: { all: 1, lost: 1 }, answer: { all: 1, lost: 1 } })
    expect((await sweptBack({ dryRunAt: dry.at })).cards.first).toEqual(dry.cards.first)
    expect((await stored('bed-b')).map((t) => t.id)).toEqual([...a.map((t) => t.id), id(both)])
  })

  it('each way the fuller text may be hidden names the card: a side that cannot be read, the same words of another question, words with no id, a side put after the other with its old times', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], n = 0x3b, yes = (t: number, at: number) => ({ id: tm(t), at: ago(at), text: 'Yes', via: 'chat', quiet: true, reactedAt: ago(at) })
    const less = { ...card(n, 30), messages: [...card(n, 30).messages as Any[], yes(0x60, 40)] }, main = git(22, 'branch', '--show-current').trim()
    /** `fuller` on the main line for an hour, `less` on a side written later; then both made one. What the numbers say of the card. */
    const two = async (k: number, fuller: () => Promise<void>) => {
      const from = git(22, 'rev-parse', 'HEAD').trim()
      await put('bed-b', [...a, less]); commit(22.5)
      git(22, 'switch', '-qc', `side-${k}`)
      await put('bed-b', [...a, { ...less, updatedAt: ago(29) }]); commit(21)
      git(22, 'switch', '-q', main)
      await fuller(); commit(22.05)
      await put('bed-b', a); commit(22)
      git(20.9, 'merge', '-q', '-s', 'ours', '-m', 'both', `side-${k}`)
      const r = await sweptBack({ dryRun: true })
      git(20, 'reset', '-q', '--hard', from)
      return [r.unsure.first.includes(id(n)), r.messages_missing.first.filter((m) => m.thread === id(n)).map((m) => m.message.replace(/^at .*/, 'at'))]
    }
    expect(await two(1, () => fsp.writeFile(path.join(dir, 'bed-b.json'), '{ "threads": [ cut short'))).toEqual([true, []])
    expect(await two(2, () => put('bed-b', [...a, { ...less, messages: [...less.messages, yes(0x61, 39)] }]))).toEqual([true, [tm(0x61)]])
    expect(await two(3, () => put('bed-b', [...a, { ...less, reply: 'Gravel for the path.', replyAt: ago(35) }]))).toEqual([true, ['last_word']])
    expect(await two(4, () => put('bed-b', [...a, { ...less, messages: [...less.messages, { at: ago(38), text: 'And the gate?', via: 'chat' }] }]))).toEqual([true, ['at']])
    const picked = (acted?: Any) => ({ ...less, messages: [...card(n, 30, {}, { kind: 'ask', text: 'Bark or straw?', options: ['Bark', 'Straw'], acted }).messages as Any[], yes(0x60, 40)] })
    const bark = { at: ago(37), how: 'choice', pick: { label: 'Bark' } }, straw = { at: ago(36), how: 'choice', pick: { label: 'Straw' } }, two2 = (k: number, full: Any, side: Any) => { less.messages = side.messages as Any[]; return two(k, () => put('bed-b', [...a, full])) }
    expect(await two2(6, picked(bark), picked())).toEqual([true, [`${rp(n)} choice`]])
    // The other machine marked the question done later, or has another choice of his.
    expect(await two2(7, picked(bark), picked({ at: ago(36), how: 'done' }))).toEqual([true, [`${rp(n)} choice`]])
    expect(await two2(8, picked(bark), picked(straw))).toEqual([true, [`${rp(n)} choice`]])
    // A last word of a card that kept no time for it, and a message with other words on the other side.
    expect(await two2(9, { ...picked(bark), reply: 'Gravel for the path.', updatedAt: ago(28) }, picked(bark))).toEqual([true, ['last_word']])
    expect(await two2(10, { ...picked(bark), messages: picked(bark).messages.map((m) => (m.id === tm(0x60) ? { ...m, text: 'Yes, by the wall' } : m)) }, picked(bark))).toEqual([true, [tm(0x60)]])
    // No difference but a time: nothing is missing.
    expect(await two(5, () => put('bed-b', [...a, { ...less, updatedAt: ago(28) }]))).toEqual([false, []])
    // One line: the fuller text comes after the other, with the earlier time it was written at.
    await put('bed-b', [...a, less]); commit(21.5)
    await put('bed-b', [...a, { ...less, messages: [...less.messages, yes(0x61, 39)] }]); commit(21.7)
    await put('bed-b', a); commit(21)
    const r = await sweptBack({ dryRun: true })
    expect([r.unsure.first, r.messages_missing.first]).toEqual([ids(n), [{ thread: id(n), message: tm(0x61), kind: 'his', beside: true, words_here: true }]])
  })

  it('a read mark the other side has comes along and holds no card back; one taken off on the way, and what the store took off itself, is told from a loss', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], side = 0x3e, undone = 0x3f, folded = 0x41, main = git(22, 'branch', '--show-current').trim(), left = 0x42
    const ack = { acted: { at: ago(36), how: 'ack' } }, later = { acted: { at: ago(34), how: 'done' } }, his = 0x43, [read, back] = [0x44, 0x45], again = { acted: undefined, unread: { at: ago(33), by: 'human' } }, after = { acted: { at: ago(32), how: 'ack' } }, none = { acted: undefined }, twice = (c: Any) => ({ ...c, messages: (c.messages as Any[]).map((m) => ({ ...m, replies: [...m.replies as Any[], { ...(m.replies as Any[])[0]!, id: rp(0x70), name: 'A2', n: 3, at: ago(47), filedAt: ago(47) }] })) })
    await put('bed-b', [...a, card(side, 30, {}, none), card(undone, 30, {}, ack), twice(card(folded, 30)), card(left)]); commit(22.6)
    const then = [card(side, 30, {}, none), card(undone, 30, {}, none), card(folded, 30), card(his, 30, {}, ack), card(read, 30, {}, again), card(back, 30, {}, again)]
    await put('bed-b', [...a, ...then]); commit(22.5)
    git(22, 'switch', '-qc', 'side')
    await put('bed-b', [...a, ...then.map((t) => ({ ...t, updatedAt: ago(29) }))]); commit(21)
    git(22, 'switch', '-q', main)
    await put('bed-b', [...a, card(side, 30, {}, ack), ...then.slice(1, 3), card(his, 30, {}, later), card(read, 30, {}, after), card(back, 30, {}, ack)]); commit(22.05)
    await put('bed-b', a); commit(22)
    git(20.9, 'merge', '-q', '-s', 'ours', '-m', 'both', 'side')
    const dry = await sweptBack({ dryRun: true })
    // Folded into the same words said at another time: not on another side, so no loss, and still named.
    expect([dry.unsure.first, dry.messages_missing.first, dry.missing_by_kind]).toEqual([ids(folded), [{ thread: id(folded), message: rp(0x70), kind: 'reply', beside: false, words_here: true }], { reply: { all: 1, lost: 0 } }])
    expect(dry.open_gone).toEqual([{ thread: id(left), node: 'bed-b', last_seen: expect.any(String), gone: expect.any(String), messages: 3, nowhere: 3 }])
    const w = await sweptBack({ dryRunAt: dry.at }), acted = async (n: number) => (((await stored('bed-b')).find((t) => t.id === id(n))!.messages as Any[])[0]!.replies as Any[])[0]!.acted
    expect([await acted(side), await acted(undone), await acted(his)]).toEqual([ack.acted, { at: w.at, how: 'done' }, ack.acted])
    // He read it after he had marked it unread: read. The other way round it is unread still, as he left it.
    const first = async (n: number) => (((await stored('bed-b')).find((t) => t.id === id(n))!.messages as Any[])[0]!.replies as Any[])[0]!
    expect([await first(read), (await first(read)).unread, (await first(back)).acted, (await first(back)).unread, w.his_marks]).toEqual([expect.objectContaining(after), undefined, undefined, again.unread, ids(back)])
  })

  it('a card in an older form is taken in as any file is: with no times of its own, and one folded under another card', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], untimed = { ...card(0x3c, 30), opener: { text: 'The far bed is dug.', from: 'node' } }, bare = 0x36, folded = 0x37, { createdAt: _c, updatedAt: _u, ...timeless } = card(bare, 30)
    await put('bed-b', [...a, untimed, timeless, { ...card(folded, 30), state: 'pending', foldedUnder: id(OPEN) }]); commit(22.5)
    await put('bed-b', a); commit(22)
    const dry = await sweptBack({ dryRun: true }), w = await sweptBack({ dryRunAt: dry.at })
    // A first post with no time is not taken in by any reader: the card is named, not written without it.
    expect([dry.left.unreadable.first, w.left.unreadable.first]).toEqual([ids(0x3c), ids(0x3c)])
    expect([w.failed, w.cards.back, [...w.cards.first].sort()]).toEqual([[], dry.cards.back, [...dry.cards.first].sort()])
    const at = new Map((await stored('bed-b')).map((t) => [t.id, t]))
    expect([at.get(id(bare))!.createdAt, at.get(id(bare))!.updatedAt]).toEqual([ago(50), ago(50)])
    expect([at.get(id(folded))!.state, 'foldedUnder' in at.get(id(folded))!]).toEqual(['answered', false])
    expect((await takeSweptBack(w.at)).stay.count).toBe(0)
  })

  it('one that moved to another task and was deleted there comes back there, though the sign of its move was seen as late', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], moved = 0x38, sign = { ...card(moved, 30), messages: [], movedTo: { task: 'bed-c', title: 'Beds', at: ago(40), by: 'human', kind: 'hand' } }
    await put('bed-b', [...a, sign]); await put('bed-c', [card(moved, 30)]); commit(22.5)
    await put('bed-c', []); commit(22)
    await put('bed-b', a); commit(21)
    const dry = await sweptBack({ dryRun: true })
    expect([dry.cards.first.includes(id(moved)), dry.others.sign_of_a_move.first]).toEqual([true, []])
    await sweptBack({ dryRunAt: dry.at, threads: ids(moved) })
    expect((await stored('bed-c')).map((t) => t.id)).toEqual(ids(moved))
  })

  it('the same words on two deleted cards of two tasks come back once, and the numbers say so first', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], one = 0x39, two = 0x3a
    await put('bed-b', [...a, card(one, 30)]); await put('bed-c', [{ ...card(two, 30), messages: card(one, 30).messages }]); commit(22.5)
    await put('bed-b', a); await put('bed-c', []); commit(22)
    const dry = await sweptBack({ dryRun: true }), w = await sweptBack({ dryRunAt: dry.at })
    expect([w.cards.back, w.left.nothing_left.first]).toEqual([dry.cards.back, dry.left.nothing_left.first])
    expect(dry.left.nothing_left.first).toContain(id(two))
  })

  it('a card whose next version cannot be read is named, and written only when asked for by its id', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], torn = 0x30
    await put('bed-b', [...a, card(torn, 30)]); commit(21)
    await fsp.writeFile(path.join(dir, 'bed-b.json'), '{ "threads": [ cut short'); commit(19.9)
    await put('bed-b', a); commit(19.8)
    const dry = await sweptBack({ dryRun: true })
    expect([dry.unsure.first, dry.cards.first.includes(id(torn)), dry.cards.back]).toEqual([ids(torn), false, 6])
    expect((await sweptBack({ dryRunAt: dry.at })).cards.first).not.toContain(id(torn))
    expect((await sweptBack({ dryRunAt: dry.at, threads: ids(torn) })).cards.first).toEqual(ids(torn))
  })

  it('his message that stands on another card without the answer this one kept stays with it, and the card is named', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], old = 0x31, m = (card(ELSE).messages as Any[])[0]!
    const bare = { id: m.id, at: m.at, text: m.text, via: 'chat', answer: { text: 'Cocoa shells, a thin layer.', at: ago(49) }, readAt: ago(48) }
    await put('bed-b', [...a, { ...card(old, 30), messages: [bare] }]); commit(21)
    await put('bed-b', a); commit(19.8)
    const dry = await sweptBack({ dryRun: true })
    expect([dry.on_them.kept_for_its_answer, dry.cards.first.includes(id(old))]).toEqual([ids(old), true])
  })

  it('on a task that lost closed cards before their week was over every version is read: one that was there for an hour is found', async () => {
    const a = JSON.parse(await fsp.readFile(path.join(dir, 'bed-b.json'), 'utf8')).threads as Any[], early = card(0x32, 21), brief = card(0x33, 20.5)
    await put('bed-b', [...a, early]); commit(20.9)
    await put('bed-b', [...a, early, brief]); commit(20.45)
    await put('bed-b', [...a, early]); commit(20.43)
    await put('bed-b', a); commit(19.9)
    expect((await sweptBack({ dryRun: true })).cards.first).toEqual(expect.arrayContaining(ids(0x32, 0x33)))
  })

  it('a card another one has taken the T number of comes back without one, and no other card is renumbered', async () => {
    await store.writeThreadsFor('bed-a', (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id(OPEN) ? { ...t, tno: SWEPT } as OrgThread : t)) }, out: null }))
    const dry = await sweptBack({ dryRun: true })
    expect(dry.on_them.number_taken).toEqual(ids(SWEPT))
    await sweptBack({ dryRunAt: dry.at })
    const at = new Map((await stored('bed-a')).map((t) => [t.id, t.tno]))
    expect([at.get(id(OPEN)), at.get(id(SWEPT)), at.get(id(LAST))]).toEqual([SWEPT, undefined, LAST])
  })

  it('no write without its numbers, none of a card they do not name, and nothing where no history is', async () => {
    await expect(sweptBack({})).rejects.toMatchObject({ code: 'dry_run_first' })
    await expect(sweptBack({ dryRunAt: ago(1) })).rejects.toMatchObject({ code: 'dry_run_first' })
    const dry = await sweptBack({ dryRun: true })
    await expect(sweptBack({ dryRunAt: dry.at, threads: ids(SHOWS, 0xdd) })).rejects.toMatchObject({ code: 'unknown_thread' })
    // A card of a task that cannot be read would look gone: nothing is looked for then.
    if (!onDb) {
      const file = path.join(dir, 'bed-b.json'), text = await fsp.readFile(file, 'utf8')
      await fsp.writeFile(file, '{ "threads": [')
      await expect(sweptBack({ dryRun: true })).rejects.toMatchObject({ code: 'unreadable_tasks' })
      await fsp.writeFile(file, text)
    }
    await fsp.rm(path.join(WALNUT_HOME, '.git'), { recursive: true })
    expect(await sweptBack({ dryRun: true })).toMatchObject({ cards: { back: 0 }, git: { here: false } })
  })
})
