/**
 * A user's words that stand only as a card's text must never be lost: the agent's next words on the card replace that text, and a card
 * written before replies were kept has no message that holds them. The write that replaces them first files them as a message of the user, and
 * the step `old_texts` gives such a card its message. It is never filed as the agent's, never unread, and moves no status. Made-up garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-his-own-words'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { unnumbered } from '../../helpers/numbered-threads.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString(), NOW = Date.parse(at(600))
const dir = path.join(WALNUT_HOME, 'org', 'threads'), ID = 'th-000000000001'
const HIS = 'You wrote back: \u201cNeither, we sow in the bed.\u201d', NEXT = 'The bed is raked and ready for the seed.'
const card = (more: Raw = {}): Raw => ({
  id: ID, title: 'Seed trays', titled: true, state: 'answered', by: BY, tno: 1, nextN: 90, createdAt: at(0), updatedAt: at(50), reply: HIS, reply_by: 'human', replyAt: at(50),
  messages: [{ id: 'tm-000000000001', at: at(10), text: 'Which trays did you look at?', via: 'chat', req: 1, round: 'A', n: 1, replies: [{ name: 'A1', id: 'rp-000000000001', n: 2, from: 'answer', at: at(20), filedAt: at(20), kind: 'answer', text: 'The ones with 72 and with 128 cells.' }] }], ...more,
})
const stored = async (): Promise<Raw> => (((await storedThreads(N)).stored as Raw).threads as Raw[])[0]!
const said = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((h: Raw | undefined) => h?.replies ?? [])
const seen = async () => { const { read } = await storedThreads(N), s = status5Of(read(await stored()) as unknown as Status5Thread, NOW); return { thread: s.thread, unanswered: s.unanswered, messages: s.messages } }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    await flushThreadsExports()
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs()
  })
  const put = async (t: Raw) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [t] })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }
  const mine = { text: HIS, by: 'human', from: 'summary', kind: 'update', noAnswer: true, at: at(50), acted: { at: at(50), how: 'reply' } }

  it.each<[string, Raw]>([['answered', {}], ['at work', { state: 'working' }]])('the next words of the agent on a card %s leave his as a message of his', async (_what, more) => {
    await put(card(more))
    await patchThread(N, ID, { reply: NEXT, state: 'answered' }, BY)
    const is = await stored(), its = said(is).filter((r) => r.text === HIS)
    expect(its).toEqual([expect.objectContaining(mine)])
    expect((await seen()).messages[its[0]!.id]).not.toBe('read')
    expect(said(is).some((r) => r.text === NEXT && r.by !== 'human')).toBe(true)
    // Once, whatever is written after.
    await patchThread(N, ID, { reply: `${NEXT} The seed is in.` }, BY)
    expect(said(await stored()).filter((r) => r.text === HIS)).toHaveLength(1)
  })

  it('a summary of what he has not read leaves his as a message of his, and is the text of the card', async () => {
    const t = card(), late = 'The trays came, one is cracked.'
    t.messages[0].replies.push({ name: 'A2', id: 'rp-000000000002', n: 3, from: 'summary', at: at(40), filedAt: at(40), kind: 'update', text: late })
    await put(t)
    await patchThread(N, ID, { reply: NEXT, covers: at(40) }, BY)
    const is = await stored()
    expect(said(is).filter((r) => r.text === HIS)).toEqual([expect.objectContaining(mine)])
    expect([is.reply, is.reply_by === 'human']).toEqual([NEXT, false])
    expect(said(is).filter((r) => !r.acted).map((r) => r.text)).toEqual([NEXT])
  })

  const ASK = { state: 'needs' as const, ask: 'Shall I order the seed?', options: ['Order it', 'Wait a week'], user_kind: 'user_own', user_kind_why: 'It is his own garden' }
  it.each<[string, Raw, Raw]>([
    ['a write that clears them', {}, { reply: '' }], ['a question with the text cleared', {}, { ...ASK, reply: '' }], ['a question that sends no text', {}, ASK], ['a question with words of its own', {}, { ...ASK, reply: NEXT }],
    ['a new text on a card whose question its message says in other words', { state: 'needs', ask: 'Which trays?', askId: 'ask-trays', needsAt: at(40), asked: true }, { reply: NEXT, state: 'answered' }],
  ])('%s leaves his as a message of his, and never makes them the question of the agent', async (_what, { asked, ...more }, patch) => {
    const t = card(more)
    if (asked) t.messages[0].replies.push({ name: 'A2', id: 'rp-000000000002', n: 3, from: 'ask', at: at(40), filedAt: at(40), kind: 'ask', text: 'The budget covers one.', ask: 'Which trays?', askId: 'ask-trays' })
    await put(t)
    await patchThread(N, ID, patch as never, BY)
    const is = await stored(), its = said(is).filter((r) => r.text === HIS)
    expect(its).toEqual([expect.objectContaining(mine)])
    expect((await seen()).messages[its[0]!.id]).not.toBe('read')
    if (patch.ask) expect(said(is).filter((r) => r.kind === 'ask')).toEqual([expect.objectContaining({ ask: ASK.ask, text: patch.reply || ASK.ask })])
  })

  const UNDER = 'The old trays are in the shed.', noted = { replyEarlier: UNDER, replyKey: replyKeyOf(HIS) }
  it.each<[string, Raw[]]>([
    ['a write that clears the card', [{ reply: '' }]], ['a question with the text cleared', [{ ...ASK, reply: '' }]], ['other words', [{ reply: NEXT, state: 'answered' }]],
    ['a state alone, then other words', [{ state: 'working' }, { reply: NEXT }]],
  ])('%s: a note of the agent under his words is a message of its own, once, also when he has read it', async (_what, patches) => {
    // Read: by an Acknowledge of that text alone, or of the card by an older version, which left only its `known` mark: every answer up to that user message counts as read at that time.
    const reads: Array<[Raw, boolean]> = [[{}, true], [{ entriesRead: { description: at(50) } }, false], [{ known: { through: 'tm-000000000001', by: 'human', at: at(55) } }, false]]
    for (const [mark, unread] of reads) {
      await put(card({ ...noted, ...mark }))
      for (const p of patches) await patchThread(N, ID, p as never, BY)
      const notes = said(await stored()).filter((r) => r.text.includes(UNDER))
      expect(notes.map((r) => [r.text, r.by === 'human', JSON.stringify(mark), !r.acted])).toEqual([[UNDER, false, JSON.stringify(mark), unread]])
      expect(said(await stored()).filter((r) => r.text === HIS)).toEqual([expect.objectContaining(mine)])
      await fsp.rm(path.join(dir, `${N}.json`), { force: true }); closeThreadsDb(); _resetThreadsBackendForTesting(false)
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true }); await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never)
    }
  })

  it('a card whose words have a time that is none is written all the same', async () => {
    await put(card({ ...noted, replyAt: 'soon' }))
    await patchThread(N, ID, { reply: NEXT, state: 'answered' }, BY)
    expect((await stored()).reply).toContain(NEXT)
  })

  it('a note of the agent under his words stays his to read when a question comes with no text', async () => {
    await put(card({ replyEarlier: 'The trays are in the shed.', replyKey: replyKeyOf(HIS) }))
    await patchThread(N, ID, ASK as never, BY)
    const is = await stored(), note = said(is).find((r) => r.text === 'The trays are in the shed.')!
    expect([note.by, (await seen()).messages[note.id]]).toEqual([BY, 'read'])
    expect(said(is).filter((r) => r.text === HIS)).toEqual([expect.objectContaining(mine)])
  })

  it('over a decision that waits they are its words: its message says them, and the step names the card and leaves it', async () => {
    await put(card({ state: 'needs', ask: 'Which trays?', askId: 'ask-trays', needsAt: at(40) }))
    expect((await runOneShape({ dryRun: true, step: 'old_texts' })).texts).toMatchObject({ his_words: { count: 0 }, his_words_left: { count: 1, first: [{ thread: ID, why: 'decision' }] } })
    expect((await runOneShape({ dryRun: true, step: 'asks_filed' })).asks).toMatchObject({ put: { count: 0 }, left: { count: 1, why: { his_words: 1 } } })
    await patchThread(N, ID, { reply: NEXT, state: 'answered' }, BY)
    expect(said(await stored()).filter((r) => r.text === HIS)).toEqual([expect.objectContaining({ kind: 'ask', ask: 'Which trays?' })])
  })

  it('a message of his that says them is them: nothing is filed beside it', async () => {
    const t = card()
    t.messages.push({ id: 'tm-000000000002', at: at(50), text: 'Neither, we sow in the bed.', via: 'reply', req: 2, round: 'B', n: 3 })
    await put(t)
    expect((await runOneShape({ dryRun: true, step: 'old_texts' })).texts).toMatchObject({ his_words: { count: 0 }, his_words_left: { count: 0 } })
    await patchThread(N, ID, { reply: NEXT }, BY)
    expect(said(await stored()).some((r) => r.text === HIS)).toBe(false)
  })

  it.each<[string, (t: Raw) => Raw]>([['numbered', (t) => t], ['with no number yet', (t) => unnumbered(t as never) as Raw], ['closed by him', (t) => ({ ...t, closed: { how: 'acked', at: at(55), by: 'human' } })]])('the step gives a card %s his words as his, named by id alone, and takes them back', async (_what, make) => {
    await put(make(card()))
    const was = await stored(), before = await seen(), dry = await runOneShape({ dryRun: true, step: 'old_texts' })
    expect(dry.not_adding_up.count).toBe(0)
    expect(dry.texts).toMatchObject({ his_words: { count: 1, first: [{ node: N, thread: ID, characters: HIS.length }] }, his_words_left: { count: 0 }, unread: 0, unread_closed: 0 })
    expect(JSON.stringify(dry)).not.toMatch(/sow|trays|cells/i)
    const wrote = await runOneShape({ dryRun: false, dryRunAt: dry.at, step: 'old_texts' }), is = await stored(), after = await seen()
    const its = said(is).filter((r) => r.text === HIS)
    expect(its).toEqual([expect.objectContaining(mine)])
    expect([is.reply, is.reply_by, is.state, is.closed]).toEqual([was.reply, was.reply_by, was.state, was.closed])
    expect([after.thread, after.unanswered]).toEqual([before.thread, before.unanswered])
    expect(after.messages).toMatchObject(before.messages)
    expect(Object.values(after.messages).filter((w) => w === 'read')).toEqual(Object.values(before.messages).filter((w) => w === 'read'))
    // The card's next words are the agent's; the user's words stay, once.
    if (!is.closed) { await patchThread(N, ID, { reply: NEXT }, BY); expect(said(await stored()).filter((r) => r.text === HIS)).toHaveLength(1); return }
    const o = { step: 'old_texts' as const, written: wrote.at }, back = await takeOneShapeBack('all', { ...o, dryRun: true })
    await takeOneShapeBack('all', { ...o, dryRun: false, dryRunAt: (back as Raw).at })
    expect(said(await stored()).some((r) => r.text === HIS)).toBe(false)
  })
})
