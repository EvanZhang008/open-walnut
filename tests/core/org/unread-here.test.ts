/**
 * One list of what he has not read on a card (src/core/org/unread-here.ts): what `covers` settles, the pile the hint counts, and
 * what thread_get {"unread": true} gives whole (2026-12-28: a summary over 19 replies lost 12 points, for its writer was named
 * five ids and never shown three of the replies). Invented garden data in a temp home, on both stores.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-unread-here'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { besideAskNote } from '../../../src/core/org/ask-beside-reply.js'
import { coversNow, keepOneIn } from '../../../src/core/org/thread-keep-one.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { unreadHere } from '../../../src/core/org/unread-here.js'
import { pileOf } from '../../../src/core/org/unread-pile.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { agentAnswer } from '../../../src/ops/answer.js'
import { getOp } from '../../../src/ops/index.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}`, ID = 'th-00000000000a', SID = '5e55104a-0000-4000-8000-0000000b0a11'
// One clock: words of one very time are so to the millisecond.
const NOW = Date.now(), ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const LONG = `The south bed. ${'Each row is weeded and tied to its cane. '.repeat(40)}The last cane is broken.`
const reply = (name: string, id: number, min: number, text: string, more: Raw = {}): Raw => ({ name, id: rp(id), n: id, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'summary', placed: true, by: BY, sid: SID, ...more })
const msg = (n: number, min: number, text: string, replies: Raw[], more: Raw = {}): Raw => ({ id: tm(n), at: ago(min), text, via: 'chat', req: n, round: 'A', n, sid: SID, replies, ...more })
const card = (more: Raw): Raw => ({ id: ID, title: 'Garden', titled: true, state: 'answered', by: BY, tno: 1, nextN: 40, createdAt: ago(200), updatedAt: ago(20), messages: [], ...more })
const post = (more: Raw = {}): Raw => ({ text: 'The well is dry since Monday.', at: ago(190), from: 'node', by: BY, id: 'rp-00000000f001', req: 9, round: 'A', ...more })

/** Each shape, and the ids he has to read on it, oldest first. */
const SHAPES: Record<string, () => [Raw, string[]]> = {
  'a first post kept as its text alone, and two replies': () => [card({ opener: post({ replies: [reply('A2', 21, 70, 'The pump is ordered.', { kind: 'update' }), reply('A3', 22, 50, 'It comes on Friday.', { kind: 'update' })] }) }), ['opener', rp(21), rp(22)]],
  'a first post that is a reply too': () => [card({ opener: post({ replies: [reply('A1', 20, 190, 'The well is dry since Monday.', { from: 'opener', kind: 'update' })] }), messages: [msg(1, 80, 'How is the bed?', [reply('A1', 21, 70, 'The bed is dug.')])] }), [rp(20), rp(21)]],
  'a new reply under an older request of his, with no answer slot': () => [card({ messages: [msg(1, 80, 'How is the bed?', [reply('A1', 21, 70, 'The bed is dug.', { acted: { at: ago(65), how: 'ack' } }), reply('A2', 23, 30, LONG)], { answer: { text: 'The bed is dug.', at: ago(70) } }), msg(2, 60, 'And the fence?', [reply('A1', 22, 50, 'The fence holds.')])] }), [rp(22), rp(23)]],
  'words that only tell, one marked and one not': () => [card({ messages: [msg(1, 80, 'How is the bed?', [reply('A1', 21, 70, 'Digging now.', { kind: 'update', told: true, acted: { at: ago(70), how: 'told' } }), reply('A2', 22, 60, 'The bed is dug.')])] }), [rp(22)]],
  'one he put aside until later': () => [card({ messages: [msg(1, 80, 'How is the bed?', [reply('A1', 21, 70, 'The bed is dug.', { snoozed: { until: ago(-300), at: ago(60), by: 'human' } }), reply('A2', 22, 50, 'The peas are in.')])] }), [rp(22)]],
  'a first post he put aside until later, that is a reply too': () => [card({ opener: post({ snoozed: { until: ago(-300), at: ago(60), by: 'human' }, replies: [reply('A1', 20, 190, 'The well is dry since Monday.', { from: 'opener', kind: 'update' })] }), messages: [msg(1, 80, 'How is the bed?', [reply('A1', 21, 70, 'The bed is dug.')])] }), [rp(21)]],
  'one he put aside until later, with older words of that very time kept on his message': () => [card({ messages: [msg(1, 80, 'How is the bed?', [reply('A1', 21, 70, 'The bed is dug.', { snoozed: { until: ago(-300), at: ago(60), by: 'human' } })], { answer: { text: 'Row 21 is raked.', at: ago(70), by: BY } }), msg(2, 60, 'And the peas?', [reply('A1', 22, 50, 'The peas are in.')])] }), [tm(1), rp(22)]],
  'an update he put aside until later, with older words of that very time kept on his message': () => [card({ messages: [msg(1, 80, 'How is the bed?', [reply('A1', 21, 70, 'The bed is dug.', { kind: 'update', snoozed: { until: ago(-300), at: ago(60), by: 'human' } })], { answer: { text: 'Row 21 is raked.', at: ago(70), by: BY } }), msg(2, 60, 'And the peas?', [reply('A1', 22, 50, 'The peas are in.')])] }), [tm(1), rp(22)]],
  'words of its own that no reply records, with no time kept for them': () => [card({ reply: 'The hedge is cut on both sides.', reply_by: BY, messages: [msg(1, 80, 'How is the bed?', [reply('A1', 21, 70, 'The bed is dug.')])] }), ['description', rp(21)]],
  'more than ten messages': () => [card({ messages: Array.from({ length: 14 }, (_v, i) => msg(i + 1, 150 - i * 10, `Question ${i + 1}?`, [reply('A1', i + 21, 145 - i * 10, `Answer ${i + 1}. ${LONG}`)])) }), Array.from({ length: 14 }, (_v, i) => rp(i + 21))],
}

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('what he has not read, on %s', (_store, onDb) => {
  const now = async (): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === ID)! as Raw
  const put = async (t: Raw): Promise<Raw> => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [t] }))
    if (onDb) _resetThreadsBackendForTesting(true)
    return now()
  }

  it.each(Object.keys(SHAPES))('is what his status says, what the pile counts and what covers settles: %s', async (name) => {
    const [made, ids] = SHAPES[name]!(), t = await put(made), { read } = unreadHere(t as never, Date.now())
    expect(read.map((x) => x.id)).toEqual(ids)
    const s5 = status5Of(t as never, Date.now()), aside = Object.entries(s5.messages).filter(([, s]) => s === 'wait').map(([id]) => id)
    expect(Object.entries(s5.messages).filter(([id, s]) => id.startsWith('rp-') && s === 'read').map(([id]) => id).filter((id) => id !== 'rp-00000000f001').sort()).toEqual(ids.filter((id) => id.startsWith('rp-')).sort())
    expect(pileOf(t as never, Date.now())?.n ?? 0).toBe(ids.length >= 3 ? ids.length : 0)
    await patchThread(N, ID, { reply: 'All of it, once.', covers: coversNow(t as never, Date.now()) } as never, BY as never, { sid: SID, host: '__local__' }, { author: true })
    // A write names the first post's copy by the post's own id: one message, one id.
    const copy = (t.opener?.replies as Raw[] | undefined)?.find((r) => r.from === 'opener')?.id, isNow = (id: string): string => (id === copy ? t.opener.id : id)
    const after = await now(), left = unreadHere(after as never, Date.now()).read
    expect(left.map((x) => x.text)).toEqual(['All of it, once.'])
    // What he put aside is still aside, and comes back at its time.
    const s5After = status5Of(after as never, Date.now()).messages as Raw
    expect(aside.map((id) => [id, s5After[isNow(id)]])).toEqual(aside.map((id) => [id, 'wait']))
    // Settled by this very summary: the ones that were unread, and no other.
    const settled = [after.opener, ...after.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[]).filter((r) => r.acted?.how === 'done' && r.acted.in === left[0]!.at)
    expect(settled.map((r) => r.id).sort()).toEqual(expect.arrayContaining(ids.filter((id) => id.startsWith('rp-')).map(isNow).sort()))
    // Words no reply recorded are filed as one by then: known here by what they say.
    expect(settled.filter((r) =>  !ids.map(isNow).includes(r.id) && !read.some((x) => x.text === r.text)).map((r) => r.text)).toEqual([])
  })

  it('a first post he put aside is so for every writer that marks replies: the sweep leaves the card, and a question beside it names other replies alone', async () => {
    const t = await put({ ...SHAPES['a first post he put aside until later, that is a reply too']!()[0], reply: 'The hedge is cut on both sides.', reply_by: BY, replyAt: ago(40) }), at = new Date().toISOString()
    const file = (x: Raw) => ({ version: 1, taskId: N, threads: [x] }) as never
    expect(keepOneIn(file(t), [{ thread: ID }], at, Date.now(), { at, text: 'one message each' }).skipped).toEqual([{ thread: ID, why: 'snoozed' }])
    const asks = { ...t, state: 'needs', messages: [], opener: { ...t.opener, replies: [...(t.opener.replies ?? []), { id: 'rp-0a5c00000001', name: 'A9', at: ago(5), filedAt: ago(5), kind: 'ask', text: 'Dig a new well?', from: 'summary' }] } }
    expect(besideAskNote(asks as never, undefined, Date.now())).toBeUndefined()
    // Its time came: it is his to read again, and named.
    expect(besideAskNote({ ...asks, opener: { ...asks.opener, snoozed: { ...t.opener.snoozed, until: ago(1) } } } as never, undefined, Date.now())).toContain('The well is dry since Monday.')
  })

  it('thread_get gives each whole with his words, and names the rest with the call that goes on', async () => {
    const [made, ids] = SHAPES['more than ten messages']!(), t = await put(made), here = { ...unreadHere(t as never, Date.now()), covers: coversNow(t as never, Date.now()) }
    const op = getOp('thread_get')!, seen: Raw[] = []
    let unread: true | string = true, next = ''
    for (let i = 0; i < 9 && seen.length < ids.length; i++) {
      const answer = agentAnswer(op, { id: ID, unread }, { task_id: N, thread: { ...t, unread_here: here } }, false, 'mcp') as Raw
      expect(answer.thread.unread_total).toBe(ids.length)
      seen.push(...answer.thread.unread); next = answer.next
      // The time that settles all of them comes with the last of them.
      expect(answer.thread.covers).toBe(seen.length < ids.length ? undefined : here.covers)
      if (seen.length < ids.length) { expect(next).toContain(`${ids.length - seen.length} more he has not read: thread_get {"id":"${ID}","unread":"${seen.at(-1)!.id}"}`); unread = seen.at(-1)!.id }
    }
    expect(seen.map((x) => [x.id, x.request, x.he_wrote, x.text])).toEqual(ids.map((id, i) => [id, `#${i + 1}`, `Question ${i + 1}?`, `Answer ${i + 1}. ${LONG}`]))
    expect(next).toContain(`"covers":"${here.covers}"`)
    const ask = (u: string, h = here) => agentAnswer(op, { id: ID, unread: u }, { task_id: N, thread: { ...t, unread_here: h } }, false, 'mcp') as Raw
    // The one it goes on after was read meanwhile: from the first again, and it says so. One too long for an answer: where it is whole.
    expect(ask('rp-00000000dead')).toMatchObject({ next: expect.stringContaining('rp-00000000dead is not among what he has not read now, so this starts at the first.'), thread: { unread: expect.arrayContaining([expect.objectContaining({ id: ids[0] })]) } })
    expect(ask('x', { ...here, read: [{ ...here.read[0]!, text: '"\\n'.repeat(16_000) }] }).next).toContain(`${ids[0]} may be cut here: thread_get {"id":"${ID}","_full":true} holds it whole.`)
  })
})
