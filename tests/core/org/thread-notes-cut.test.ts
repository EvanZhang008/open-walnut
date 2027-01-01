/**
 * The copy of an older reply at the end of a newer one ("Earlier on this card"), cut from the stored reply by the step
 * `earlier_notes` (src/core/org/thread-notes-cut.ts through the one run of thread-one-shape-run.ts): only where that very
 * text stands on the thread as a message of its own, with a dry run first, his unread ones staying unread, and the way
 * back. On both stores. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-notes-cut'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { notesCut } from '../../../src/core/org/thread-notes-cut.js'
import { EARLIER_LABEL } from '../../../src/core/org/thread-reply-view.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads'), T = 'th-00000000000a', id = (n: number) => `rp-${String(n).padStart(12, '0')}`
const OLD = 'The posts stand along the north side.\n\n| Side | Posts |\n| --- | --- |\n| North | 12 |', MID = 'The wire is up on the north side.', NEW = 'The gate is in, and it closes by itself.'
const reply = (n: number, text: string, more: Raw = {}): Raw => ({ name: `A${n}`, id: id(n), n, from: 'answer', at: at(n), filedAt: at(n), text, kind: 'answer', ...more })
const thread = (replies: Raw[], more: Raw = {}): Raw => ({ id: T, title: 'Fence', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(60), reply: replies.at(-1)!.text, replyAt: replies.at(-1)!.at, messages: [{ id: 'tm-00000000000a', at: at(0), text: 'How is the fence?', via: 'chat', req: 1, round: 'A', n: 1, replies }], ...more })
const texts = (t: Raw): string[] => t.messages.flatMap((m: Raw) => (m.replies ?? []).map((r: Raw) => r.text))
const note = (head: string, ...older: string[]) => [head, ...older.map((x) => `${EARLIER_LABEL.en} ${x}`)].join('\n\n')

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
  })
  const put = async (threads: Raw[]) => { await fsp.writeFile(path.join(dir, 'bed-a.json'), JSON.stringify({ version: 1, taskId: 'bed-a', threads })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads('bed-a') } }
  const stored = async (): Promise<Raw> => ((withoutWhichMessage((await storedThreads('bed-a')).stored) as Raw).threads as Raw[])[0]!

  it('a dry run counts, the write cuts the copies alone, what he has not read stays so, and it goes back', async () => {
    await put([thread([reply(2, OLD, { acted: { at: at(5), how: 'ack', by: 'human' } }), reply(3, note(MID, OLD)), reply(4, note(NEW, MID, OLD)), reply(5, note('All done.', 'Words that stand nowhere else on it.'))])])
    const was = await stored(), plan = await runOneShape({ dryRun: true, step: 'earlier_notes' })
    expect([plan.steps, plan.not_adding_up.count, plan.nodes.to_write]).toEqual([['earlier_notes'], 0, 1])
    expect(plan.notes).toEqual({ cut: { count: 2, first: [3, 4].map((n) => ({ node: 'bed-a', thread: T, reply: id(n) })), more: 0 }, unread: 2, threads: 1, left: { count: 1, first: [{ node: 'bed-a', thread: T, reply: id(5) }], more: 0 }, left_unread: { count: 0, first: [], more: 0 } })
    expect(JSON.stringify(plan)).not.toMatch(/fence|gate|wire|nowhere else on it/i)
    expect(await stored()).toEqual(was)
    const wrote = await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'earlier_notes' }), is = await stored()
    expect(texts(is)).toEqual([OLD, MID, NEW, note('All done.', 'Words that stand nowhere else on it.')])
    expect({ ...wrote.after, characters: 0 }).toEqual({ ...wrote.before, characters: 0 })
    // Nothing but those texts changed.
    expect({ ...is, messages: is.messages.map((m: Raw) => ({ ...m, replies: m.replies.map((r: Raw) => ({ ...r, text: '' })) })) }).toEqual({ ...was, messages: was.messages.map((m: Raw) => ({ ...m, replies: m.replies.map((r: Raw) => ({ ...r, text: '' })) })) })
    expect((await runOneShape({ dryRun: true, step: 'earlier_notes' })).notes!.cut.count).toBe(0)
    const back = await takeOneShapeBack('all', { step: 'earlier_notes', dryRun: true })
    await takeOneShapeBack('all', { step: 'earlier_notes', dryRun: false, dryRunAt: back.at })
    expect(texts(await stored())).toEqual(texts(was))
  })

  it('new words written after the cut file no second copy of anything', async () => {
    await put([thread([reply(2, OLD), reply(3, note(MID, OLD))])])
    const plan = await runOneShape({ dryRun: true, step: 'earlier_notes' })
    await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'earlier_notes' })
    await patchThread('bed-a', T, { state: 'answered', reply: NEW }, 'task:bed-a')
    expect(texts(await stored())).toEqual([OLD, MID, NEW])
  })
})

describe('what is a copy', () => {
  const cut = (replies: Raw[], more: Raw = {}) => { const n = notesCut(thread(replies, more)); return [texts(n.made).at(-1), n.cut.length, n.left.length] }

  it.each([
    ['a note written as one line', [reply(2, OLD), reply(3, note(MID, OLD.replace(/\s+/g, ' ')))], [MID, 1, 0]],
    ['a note of two messages, one after the other', [reply(2, MID), reply(3, NEW), reply(4, note('Done.', `${MID}\n\n${NEW}`))], ['Done.', 1, 0]],
    ['the first post', [reply(3, note(MID, 'The fence is old.'))], [MID, 1, 0], { opener: { id: id(1), by: 'human', from: 'node', at: at(0), text: 'The fence is old.', replies: [] } }],
    ['two notes, one of them nowhere else', [reply(2, MID), reply(3, note(NEW, MID, 'The hinge is rusty.'))], [note(NEW, 'The hinge is rusty.'), 1, 1]],
  ] as const)('%s', (_what, replies, want, more = {}) => { expect(cut(replies as never, more)).toEqual(want) })

  // A write marked the older one done as the newer took its place: nobody read it, and the newer one is his to read.
  it.each([
    ['the older one went as the newer took its place, and he has not read the newer one', { how: 'done', in: at(3) }, undefined, 0],
    ['the same, and he has read the newer one', { how: 'done', in: at(3) }, { how: 'ack' }, 1],
    ['he acknowledged the older one himself', { how: 'ack', by: 'human' }, undefined, 1],
    ['an agent may have acknowledged the older one', { how: 'ack' }, undefined, 0],
    ['he wrote after the older one', { how: 'reply' }, undefined, 1],
    ['the older one was marked read by an old rule', { how: 'legacy' }, undefined, 0],
  ] as const)('%s', (_what, older, newer, goes) => {
    const n = notesCut(thread([reply(2, OLD, { acted: { at: at(3), ...older } }), reply(3, note(MID, OLD), newer ? { acted: { at: at(9), ...newer } } : {})]))
    expect([n.cut.length, n.unread, n.left, texts(n.made)]).toEqual([goes, goes ? [] : [id(3)], [], [OLD, goes ? MID : note(MID, OLD)]])
  })
  it('the first post of the agent, which has no message of its own to say he read it: a newer one he has not read keeps it', () => {
    const on = (more: Raw) => notesCut(thread([reply(3, note(MID, 'The fence is old.'), more)], { opener: { id: id(1), from: 'node', at: at(0), text: 'The fence is old.', replies: [] } }))
    expect([on({}).unread, on({}).cut.length, on({ acted: { at: at(9), how: 'ack' } }).cut.length]).toEqual([[id(3)], 0, 1])
  })

  it.each([
    ['a note cut to its first words by the room it had', [reply(2, OLD), reply(3, note(MID, `${OLD.slice(0, 60)}\u2026`))]],
    ['words another reply has only in a note of its own', [reply(2, note(MID, OLD)), reply(3, note(NEW, OLD))]],
    ['words that are otherwise there', [reply(2, 'The posts stand along the south side.'), reply(3, note(NEW, 'The posts stand along the north side.'))]],
    ['words that are only a sentence of another reply', [reply(2, 'The long part. All done. The rest is tomorrow.'), reply(3, note(NEW, 'All done.'))]],
    ['a reply that is a note alone', [reply(2, OLD), reply(3, `\n\n${EARLIER_LABEL.en} ${OLD}`)]],
  ] as const)('not %s: it stays', (_what, replies) => { const t = thread(replies as never); expect(notesCut(t).made).toBe(t) })
})
