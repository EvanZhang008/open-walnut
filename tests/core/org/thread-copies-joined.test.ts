/**
 * A message kept in two copies that differ is stored as the one text its readers are given (src/core/org/thread-copies-joined.ts, the
 * step `copies_joined` of thread-one-shape-run.ts): the served card stays the same to the letter, no line is lost, nothing he sees
 * changes, now or at the next write, and the two copies come back whole. On both stores. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-copies-joined'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { saidNewest } from '../../../src/core/org/report-said.js'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { newestWords } from '../../../src/core/org/thread-one-wording.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, step = 'copies_joined' as const
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString(), NOW = Date.parse(at(600))
const id = (n: number) => `th-${String(n).padStart(12, '0')}`, dir = path.join(WALNUT_HOME, 'org', 'threads')
const READ = { acted: { at: at(90), how: 'ack', by: 'human' } }
const LONG = 'The larch boards come on Monday at noon, on the cart from the mill.', MORE = `${LONG}\n\nThe bed stands.`, OTHER = 'They come on Tuesday.\nThe mill was shut.'
const reply = (n: number, text: string, more: Raw = {}): Raw => ({ name: 'B1', id: `rp-${String(n).padStart(12, '0')}`, n, from: 'answer', at: at(20), filedAt: at(20), text, kind: 'answer', placed: true, ...more })
const card = (n: number, more: Raw): Raw => ({ id: id(n), title: 'Raised bed', titled: true, state: 'answered', by: BY, tno: n, nextN: 90, createdAt: at(0), updatedAt: at(200), messages: [], ...more })
/** His question with the answer kept on it as `copy`, and as the message `now`. */
const two = (n: number, copy: string, now: string, more: Raw = {}, on: Raw = {}): Raw => { const slot = { text: copy, at: at(20) }; return card(n, { messages: [{ id: `tm-${String(n).padStart(12, '0')}`, at: at(10), text: 'When do they come?', via: 'chat', req: n + 1, round: 'B', n: n + 40, answer: slot, answerFiled: answerMark(slot as never), replies: [reply(n, now, more)] }], ...on }) }
const KINDS: Array<[string, string, string]> = [['reworded', LONG, OTHER], ['reworded', `${LONG.slice(0, 50)}\u2026`, LONG], ['reply_has_more', LONG, MORE], ['copy_has_more', MORE, LONG], ['reworded', LONG, `${LONG.slice(0, 50)}\u2026`]]
const cards = () => [...KINDS.map(([, copy, now], i) => two(i + 1, copy, now, i % 2 ? READ : {})),
  // The first post's own text beside its message, and the summary that is the message too.
  card(6, { opener: { id: 'rp-0000000000f6', text: LONG, at: at(1), from: 'node', by: BY, req: 1, round: 'A', n: 1, replies: [reply(16, MORE, { id: undefined, n: undefined, name: 'A1', at: at(1), filedAt: at(1), from: 'opener', kind: 'update' })] } }),
  two(7, MORE, LONG, {}, { reply: LONG, replyAt: at(20), reply_by: BY }),
  two(8, LONG, OTHER, READ, { closed: { how: 'acked', at: new Date(Date.now() - 3600_000).toISOString(), by: BY, why: 'Done.' } }), two(9, LONG, LONG),
  // A decision kept on the card alone, no message asking it; and older words kept beside the summary.
  two(10, LONG, OTHER, READ, { state: 'needs', needsAt: at(40), askId: 'wood', ask: 'Larch or oak?', options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }], reply: 'Both are in stock.', replyAt: at(40), reply_by: BY }),
  two(11, LONG, MORE, {}, { reply: LONG, replyAt: at(20), reply_by: BY, replyEarlier: 'The posts are in the ground.', replyKey: replyKeyOf(LONG) })]

const all = async (): Promise<Raw[]> => (withoutWhichMessage((await storedThreads(N)).stored) as Raw).threads
/** Each card as the page and the phone are given it, with its statuses. */
const served = async () => { const { read } = await storedThreads(N); return Object.fromEntries((await all()).map((t) => { const s = newestWords(saidNewest(read(t)!)); return [t.id, { ...withoutWhichMessage(s), status5: status5Of(s as unknown as Status5Thread, NOW) }] })) }
const linesOf = (t: Raw) => [t.opener, ...t.messages].filter(Boolean).flatMap((h: Raw) => [h.text, h.answer?.text, ...(h.replies ?? []).map((r: Raw) => r.text)]).concat(t.reply, t.replyWhole, t.replyEarlier).flatMap((x) => String(x ?? '').split('\n')).map((x) => x.replace('**Earlier on this card:**', '').trim()).filter(Boolean)

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    await flushThreadsExports()
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs()
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: cards() })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) }
  })

  it('every kind: both places say the text that was served, the served card is the same to the letter, no line is lost, and it goes back whole', async () => {
    const was = structuredClone(await all()), before = await served(), dry = await runOneShape({ dryRun: true, step })
    expect(await all()).toEqual(was)
    expect(dry.not_adding_up).toMatchObject({ count: 0, first: [] })
    expect(dry.copies).toMatchObject({ count: 10, threads: 10, lost: 0, left: { count: 0 }, kinds: { reworded: 5, reply_has_more: 3, copy_has_more: 2 } })
    expect(JSON.stringify(dry)).not.toMatch(/larch|mill|bed stands/i)
    const wrote = await runOneShape({ dryRun: false, dryRunAt: dry.at, step }), is = await all()
    expect(wrote.copies).toEqual(dry.copies)
    expect(await served()).toEqual(before)
    for (const [i, t] of was.entries()) {
      const now = is.find((x) => x.id === t.id)!, said = new Set(linesOf(now))
      expect(linesOf(t).filter((l) => !said.has(l)), t.id).toEqual([])
      expect([now.ask, now.options, now.askId, now.state], t.id).toEqual([t.ask, t.options, t.askId, t.state])
      for (const m of now.messages) expect(m.answer.text, t.id).toBe(m.replies[0].text)
      expect(now.messages.map((m: Raw) => m.replies[0].acted), t.id).toEqual(was[i]!.messages.map((m: Raw) => m.replies[0].acted))
    }
    expect((await runOneShape({ dryRun: true, step })).copies).toMatchObject({ count: 0, left: { count: 0 } })
    const back = await takeOneShapeBack('all', { step, dryRun: true }); await takeOneShapeBack('all', { step, dryRun: false, dryRunAt: back.at })
    expect(await all()).toEqual(was)
  })

  it('the next ordinary write after it opens no card and moves no status', async () => {
    const dry = await runOneShape({ dryRun: true, step }), before = await served(); await runOneShape({ dryRun: false, dryRunAt: dry.at, step })
    await patchThread(N, id(9), { title: 'The path' } as never, BY)
    // One that says its reply holds what the unread ones say, on the card whose decision only the card keeps.
    await patchThread(N, id(10), { reply: 'Both are in stock till Friday.', covers: at(20) } as never, BY)
    const after = await served(), of = (x: Raw) => Object.fromEntries(Object.entries(x).map(([k, t]: [string, any]) => [k, [t.closed?.at, t.openedAgain, t.status5.thread, t.status5.messages, t.messages.map((m: Raw) => (m.replies ?? []).map((r: Raw) => r.text))]]))
    const { [id(10)]: asked, ...others } = of(after), { [id(10)]: _was, ...were } = of(before)
    expect(others).toEqual(were)
    expect([asked![0], asked![2]]).toEqual([undefined, 'decide'])
  })
})
