/**
 * A summary (a reply with `covers`) is one new message and the marks on those it holds. Nothing else on the card changes for
 * it, on a card of any age (src/core/org/thread-covered.ts takeSummary; 2026-12-28, a trial on a copy of real cards: it took
 * a waiting decision's words, made an old note a message anew, and gave a pending card a snooze). Each way a card is stored,
 * on both backends, written by its own task and by another. Invented garden data in a temp home.
 */
import { withoutRequests } from '../../helpers/without-requests.js'
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-covers-only'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { coversNow } from '../../../src/core/org/thread-keep-one.js'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}`, ID = 'th-00000000000a', SID = '5e55104a-0000-4000-8000-0000000b0a01'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const A = ['Both beds are dug, and the peas can go in on Monday.', 'The fence holds, but two posts are rotten at the foot.', 'The seeds cost 14 euros, and the shop is closed until January 4.']
const SUM = 'You asked: How are the beds? Dug, peas on Monday. The fence: it holds, two posts are rotten. The seeds: 14 euros, the shop is closed until January 4.'
const Q = 'Oak or pine for the two posts? Oak lasts longer, and pine is half the price.', NOTE = 'The old gate was sold for 20 euros, and the money is in the tin.'
/** How a card keeps an earlier note under its words (src/core/org/thread-reply-view.ts). */
const UNDER = '\n\n**Earlier on this card:** '
const OPT = [{ id: 'o1', label: 'Oak' }, { id: 'o2', label: 'Pine' }]

const reply = (name: string, id: number, min: number, text: string, more: Raw = {}): Raw => ({ name, id: rp(id), n: id, at: ago(min), filedAt: ago(min), kind: 'answer', text, from: 'summary', placed: true, by: BY, sid: SID, ...more })
const msg = (i: number, more: Raw[] = []): Raw => ({ id: tm(i + 1), at: ago(80 - i * 10), text: ['How are the beds?', 'Does the fence hold?', 'What did the seeds cost?'][i], via: 'chat', req: i + 1, round: 'A', n: i + 10, sid: SID, replies: [reply('A1', i + 1, 75 - i * 10, A[i]!), ...more] })
const base = (more: Raw = {}, last: Raw[] = []): Raw => ({ id: ID, title: 'Garden', titled: true, state: 'answered', by: BY, tno: 1, nextN: 20, createdAt: ago(90), updatedAt: ago(20), reply: A[2], replyAt: ago(55), reply_by: BY, reply_sid: SID, messages: [msg(0), msg(1), msg(2, last)], ...more })
const waits = (more: Raw = {}): Raw => ({ state: 'needs', ask: 'Oak or pine?', options: OPT, reply: Q, replyAt: ago(30), needsAt: ago(30), askId: 'ask-aaaaa1', ...more })
const asks = (text = Q): Raw => reply('A2', 9, 30, text, { kind: 'ask', from: 'ask', ask: 'Oak or pine?', options: ['Oak', 'Pine'], choices: OPT, askId: 'ask-aaaaa1' })
/** A question with the words a report put under it (src/core/org/report-said.ts withReport). */
const WITH_REPORT = `${Q}\n\n${NOTE}`
const WITH_NOTE = `${Q}${UNDER}${NOTE}`

const SHAPES: Record<string, () => Raw> = {
  'three answers': () => base(),
  'three updates of work that goes on': () => { const t = base({ state: 'working' }); for (const m of t.messages) m.replies[0].kind = 'update'; return t },
  'a decision that is a message': () => base(waits(), [asks()]),
  'a decision with an earlier note in its words': () => base(waits({ reply: WITH_NOTE }), [asks(WITH_NOTE)]),
  'a decision with its note kept apart': () => base(waits({ reply: WITH_NOTE, replyEarlier: NOTE }), [asks()]),
  'a decision only the card shows': () => base(waits()),
  'a decision only the card shows, with no id': () => base(waits({ askId: undefined })),
  'a decision whose words are an update': () => base(waits(), [reply('A2', 9, 30, Q, { kind: 'update' })]),
  'a decision left open beside a finished card': () => base({ askId: 'ask-aaaaa1', needsAt: ago(30) }, [{ ...asks(), undecided: true, keptOpen: ago(25) }]),
  'an earlier note under its words': () => base({ reply: `${A[2]}${UNDER}${NOTE}`, replyEarlier: NOTE }),
  'an earlier note kept apart alone': () => base({ replyEarlier: NOTE }),
  'words that no message says': () => base({ reply: NOTE, replyAt: ago(50) }),
  'words older than all he wrote there': () => base({ reply: NOTE, replyAt: ago(200), state: 'pending' }),
  'words his task\'s report added to, the question over': () => base({ reply: `${A[2]}\n\n${NOTE}`, reportSaid: { text: NOTE, at: ago(50), own: A[2], key: replyKeyOf(`${A[2]}\n\n${NOTE}`) } }),
  'words his task\'s report added to, its question still open': () => base({ reply: WITH_REPORT, askId: 'ask-aaaaa1', needsAt: ago(30), reportSaid: { text: NOTE, at: ago(20), own: Q, key: replyKeyOf(WITH_REPORT) } }, [{ ...asks(WITH_REPORT), undecided: true, keptOpen: ago(25) }]),
  'pending with no time': () => base({ state: 'pending' }),
  'pending with a time of its own': () => base({ state: 'pending', snoozed: { until: ago(-300), at: ago(40), by: 'agent' } }),
  'put aside by him': () => base({ snoozed: { until: ago(-300), at: ago(40), by: 'human' } }),
  'a last answer that also stands in its old slot': () => { const t = base(); t.messages[2].answer = { text: A[2], at: ago(54) }; return t },
}

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** The shapes whose card says words that no message says. */
const OWN_WORDS: Record<string, string> = { 'words older than all he wrote there': NOTE, 'words his task\'s report added to, the question over': `${A[2]}\n\n${NOTE}`, 'words that no message says': NOTE, 'an earlier note under its words': NOTE, 'an earlier note kept apart alone': NOTE }
const repliesOf = (t: Raw): Raw[] => [t.opener, ...t.messages].flatMap((m: Raw) => validReplies(m?.replies) as Raw[])
/** All of a card but what a summary may change: the marks (of each reply, and the old ones), the card's time, and which words head it, with the message they are. */
const rest = (whole: Raw): Raw => {
  const t = withoutRequests(whole), { updatedAt: _u, entriesRead: _e, reply: _r, replyAt: _ra, replyKey: _k, replyEarlier: _re, reportSaid: _rs, reply_by: _b, reply_sid: _s, reply_host: _h, last: _id, whichMessage: _sa, lineReplyAt: _l, latestSaid: _ls, nextN: _n, messages, ...card } = t
  return { ...card, messages: messages.map(({ replies: _x, readAt: _ra2, answerFiled: _af, answer, ...m }: Raw) => { const { whichMessage: _which, ...kept } = answer ?? {}; return { ...m, ...(answer ? { answer: kept } : {}) } }) }
}

describe.each([['files', false], ['the database', true]] as const)('a summary, on %s', (_store, onDb) => {
  const put = async (t: Raw): Promise<Raw> => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [t] }))
    if (onDb) _resetThreadsBackendForTesting(true)
    return card()
  }
  const card = async (): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === ID)! as Raw
  const covers = (t: Raw): string => coversNow(t as never, Date.now())

  describe.each([['its own task', BY], ['another task', 'task:pond-b']] as const)('written by %s', (_who, by) => {
    it.each(Object.keys(SHAPES))('adds one message and marks those it holds, and changes nothing else: %s', async (name) => {
      const before = await put(SHAPES[name]!()), stood = repliesOf(before), waited = waitingOnCard(before as never).map((w) => [w.ask, w.labels])
      await patchThread(N, ID, { reply: SUM, covers: covers(before) } as never, by as never, { sid: SID, host: '__local__' }, { author: true })
      const after = await card(), now = repliesOf(after), had = new Set(stood.map((r) => r.id)), added = now.filter((r) => !had.has(r.id))
      expect(rest(after)).toEqual(rest(before))
      // The one new message, unread; a decision only the card showed is a message from now on.
      // The card's own words that no message said are kept as one, held by the summary: else the next write would lose them.
      const own = OWN_WORDS[name] ? [[OWN_WORDS[name], true]] : []
      expect(added.filter((r) => r.kind !== 'ask').map((r) => [r.text, !!r.acted])).toEqual([...own, [SUM, false]])
      expect(added.filter((r) => r.kind === 'ask')).toHaveLength(name.startsWith('a decision only') || name === 'a decision whose words are an update' ? 1 : 0)
      // Each that stood is as it was but for its mark; a decision has none.
      expect(withoutRequests(now.filter((r) => had.has(r.id)).map(({ acted: _a, ...r }) => r))).toEqual(withoutRequests(stood.map(({ acted: _a, ...r }) => r)))
      expect(now.filter((r) => !r.acted && r.kind !== 'ask').map((r) => r.text), 'one to read').toEqual([SUM])
      expect(waitingOnCard(after as never).map((w) => [w.ask, w.labels])).toEqual(waited)
      // The card's own words change only where a message says them all, and never over a decision.
      if (before.state === 'needs' || name.endsWith('its question still open')) expect([after.reply, after.replyEarlier, after.reportSaid]).toEqual([before.reply, before.replyEarlier, before.reportSaid])
      else expect([after.reply, after.replyEarlier, after.reportSaid, after.last]).toEqual([SUM, undefined, undefined, added.find((r) => r.text === SUM)!.id])
      if (!before.snoozed) expect(status5Of(after as never, Date.now()).thread).toBe(waited.length ? 'decide' : 'read')
    })
  })

  it('names a time the store takes on every one of them, and refuses one that misses a reply', async () => {
    const before = await put(SHAPES['a last answer that also stands in its old slot']!()), upTo = covers(before)
    expect(upTo, 'the reply, not its older copy in the slot').toBe(before.messages[2].replies[0].at)
    // One step earlier misses it, and the refusal names the time a second call takes.
    const send = (covers: string) => patchThread(N, ID, { reply: SUM, covers } as never, BY as never, { sid: SID, host: '__local__' }, { author: true })
    await expect(send(before.messages[1].replies[0].at)).rejects.toThrow(`"covers": "${upTo}"`)
    expect((await card()).messages).toEqual(before.messages)
    await send(upTo)
  })

  it('sent again it files nothing', async () => {
    const before = await put(SHAPES['a decision that is a message']!()), send = (covers: string) => patchThread(N, ID, { reply: SUM, covers } as never, BY as never, { sid: SID, host: '__local__' }, { author: true })
    await send(covers(before)); const once = await card()
    await send(covers(before)); await send(covers(once))
    expect(await card()).toEqual(once)
    const m = once.messages.find((x: Raw) => x.replies.some((r: Raw) => r.text === SUM))
    await patchThread(N, ID, { ack_replies: [{ req: m.req, name: m.replies.find((r: Raw) => r.text === SUM).name }] } as never, 'human')
    const read = repliesOf(await card())
    await send(covers(before))
    expect(repliesOf(await card()), 'read by him, it stays read').toEqual(read)
  })

  /** Two more cards whose note a summary must keep: one that says the summary already, and one of his own words. */
  const NOTED: Record<string, () => Raw> = {
    ...SHAPES,
    'the summary itself with a note under it': () => base({ reply: `${SUM}${UNDER}${NOTE}`, replyAt: ago(30) }, [reply('A2', 9, 30, SUM)]),
    'his own words with a note kept apart': () => { const t = base({ reply: 'Leave the gate as it is.', replyAt: ago(30), reply_by: 'human', reply_sid: undefined, replyEarlier: NOTE }); t.messages.push({ id: tm(9), at: ago(30), text: 'Leave the gate as it is.', via: 'follow-up', req: 4, round: 'A', n: 15, sid: SID, replies: [reply('A1', 8, 28, 'The gate stays.')] }); return t },
  }
  it.each(Object.keys(NOTED))('no word of the card is lost by the next plain write: %s', async (name) => {
    const before = await put(NOTED[name]!()), said = [before.reply, before.replyEarlier, ...repliesOf(before).map((r) => r.text)].filter(Boolean).flatMap((x: string) => x.split(UNDER)).flatMap((x: string) => x.split('\n\n'))
    await patchThread(N, ID, { reply: SUM, covers: covers(before) } as never, BY as never, { sid: SID, host: '__local__' }, { author: true })
    await patchThread(N, ID, { state: 'answered', reply: 'The hose is mended too.' } as never, BY as never, { sid: SID, host: '__local__' }, { author: true })
    const all = JSON.stringify(await card())
    for (const x of said) expect(all, x).toContain(JSON.stringify(x).slice(1, -1))
    expect(waitingOnCard(await card() as never).map((w) => w.ask)).toEqual(waitingOnCard(before as never).map((w) => w.ask))
  })

  it('what else the call names is written as ever: a title', async () => {
    const before = await put(SHAPES['a decision that is a message']!())
    await patchThread(N, ID, { reply: SUM, covers: covers(before), title: 'Beds, fence and seeds' } as never, BY as never, { sid: SID, host: '__local__' }, { author: true })
    const after = await card()
    expect(after.title).toBe('Beds, fence and seeds')
    expect([after.state, after.reply, after.options, after.snoozed]).toEqual([before.state, before.reply, before.options, before.snoozed])
  })
})
