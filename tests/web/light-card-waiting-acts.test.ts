/**
 * The lighter card holds back what comes while he looks ("1 new", web/src/components/org/news-later.ts). Whatever he does on that card,
 * what waits there stays his to read; once shown, his act reads it as the rest of its Request (src/core/org/request-replied.ts
 * hadBefore). He picked an option, and the message he had not seen was stored as read. The page's own naming of each
 * act, through the real store. Invented garden data in a temp home.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-light-waiting'))
const on = vi.hoisted(() => ({ flags: {} as Record<string, unknown> }))
// The page and the server read one set of rules here: the page's switches say what the server's do.
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({ ...(await orig<Record<string, unknown>>()), experimentalOn: (id: string) => !!on.flags[id] }))

import { WALNUT_HOME } from '../../src/constants.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { drawnTo } from '../../src/core/org/request-replied.js'
import { validReplies } from '../../src/core/org/thread-requests.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, readThreads, rewriteThreads } from '../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { boxReplyRef } from '../../web/src/components/org/box-reply-ref'
import { drawnOf, knownOf, readOn, showWaits } from '../../web/src/components/org/news-later'
import { asksOn } from '../../web/src/components/org/thread-light-count'
import { hadTo } from '../../web/src/components/org/words-begun'

type Raw = Record<string, any>
Object.assign(on.flags, LIVE_THREADS_FLAGS)
const N = 'bed-a', T = 'th-0000000be001', T0 = Date.now() - 3 * 3600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const reply = (n: number, min: number, over: Raw = {}): Raw => ({ id: `rp-0000000000${n}`, name: `A${n}`, kind: 'answer', from: 'answer', at: at(min), filedAt: at(min), text: `Bed ${n} holds six quinces.`, ...over })
const his = (n: number, replies: Raw[]): Raw => ({ id: `tm-0000000000${n}`, at: at(n), text: `Is bed ${n} planted?`, via: 'follow-up', req: 1, round: 'A', ownAnswer: true, replies })
const ASK = { state: 'needs', ask: 'Medlar or quince?', askId: 'ask-trees1', options: [{ label: 'Medlar' }, { label: 'Quince' }], needsAt: at(33) }
const asks = (): Raw => reply(31, 33, { kind: 'ask', askId: ASK.askId, ask: ASK.ask, text: ASK.ask, options: ['Medlar', 'Quince'] })
const LATE = 'rp-000000000032', [FIRST, SECOND] = ['rp-000000000011', 'rp-000000000012']

const card = async (): Promise<Raw> => (await readThreads(N)).threads.find((t) => t.id === T) as Raw
/** As the server serves it to the page. */
const served = async (): Promise<Raw> => { const t = await card(); return { ...t, drawn_to: drawnTo(t as never), status5: status5Of(t as never, Date.now()) } }
const put = (messages: Raw[], over: Raw) => rewriteThreads(N, () => ({ file: { version: 1, taskId: N, threads: [{ id: T, title: 'Quince beds', titled: true, tno: 1, createdAt: at(0), updatedAt: at(40), state: 'answered', messages, ...over }] }, ids: new Set([T]) }) as never)
const how = async (id: string): Promise<string> => { const r = ((await card()).messages as Raw[]).flatMap((m) => validReplies(m.replies) as Raw[]).find((x) => x.id === id)!; return r.acted?.how ?? 'unread' }
const type = (over: Raw) => fileThreadMessage(N, { text: 'And the gate?', via: 'follow-up', threadId: T, at: at(60), ...over } as never)
const named = (t: Raw, ref: Raw) => type({ re: ref.re, ...(ref.reply ? { reReply: { id: ref.reply } } : {}), ...(ref.replies ? { reReplies: ref.replies } : {}), drewTo: ref.drewTo ?? hadTo(t as never) })
const box = (t: Raw) => ({ key: t.messages[0].id, ackId: t.messages[0].id, kind: 'request', at: t.messages[0].replies.at(-1).at, text: t.messages[0].replies.at(-1).text, messages: [t.messages[0]] }) as never

/** Each thing he can do on that card, as the page names it: `t` is the card as drawn. */
const ACTS: Record<string, (t: Raw) => Promise<unknown>> = {
  'an option': (t) => type({ text: 'Quince', press: { ask: ASK.askId, pick: 'Quince', drewTo: hadTo(t as never) } }),
  'words typed in the decision': (t) => type({ text: 'Neither, plant a pear.', drewTo: hadTo(t as never) }),
  'a Reply on an answer, and "Reply to thread..."': (t) => named(t, boxReplyRef(t as never, box(t))!),
  'Acknowledge on one answer': () => patchThread(N, T, { ack_answers: [{ id: FIRST, at: at(11) }] } as never, 'human'),
  'Acknowledge on the box of one message of his': (t) => patchThread(N, T, { ack_answers: [{ id: t.messages[0].id, at: t.messages[0].replies.at(-1).at }] } as never, 'human'),
  'Acknowledge all': (t) => patchThread(N, T, { ack_answers: t.messages[0].replies.map((r: Raw) => ({ id: r.id, at: r.at })) } as never, 'human'),
}

beforeEach(async () => {
  closeThreadsDb(); _resetThreadsBackendForTesting(false)
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
})
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each(Object.keys(ACTS))('%s', (what) => {
  it.each([[false, 'waiting'], [true, 'shown']] as const)('shown: %s', async (shown) => {
    const old = (late: Raw[] = []): Raw[] => [his(10, [reply(11, 11), reply(12, 20), ...late]), his(30, [asks()])]
    await put(old(), ASK)
    const had = knownOf(await served() as never)
    await put(old([reply(32, 50, { kind: 'update' })]), ASK)
    readOn(had, await served() as never, () => true)
    if (shown) showWaits(had)
    const drawn = drawnOf(had) as Raw
    expect(drawn.messages[0].replies.some((r: Raw) => r.id === LATE), 'on the card before him').toBe(shown)
    await ACTS[what]!(drawn)
    expect(await how(FIRST), 'what he had before him').not.toBe('unread')
    if (what === 'Acknowledge on one answer') expect(await how(SECOND)).toBe('unread')
    if (!shown || what === 'Acknowledge on one answer') expect(await how(LATE)).toBe('unread')
    else expect(await how(LATE)).not.toBe('unread')
  })
})

// Whatever the agent writes meanwhile, he answers the one he sees, and that ends it.
describe('two decisions on one card, he answers one, and the agent writes', () => {
  const node = (p: Raw) => patchThread(N, T, p as never, `task:${N}` as never, {} as never, { author: true } as never)
  const asked = (ask: string, options: string[], ask_id: string) => ({ state: 'needs', ask, options, ask_id, user_kind: 'user_own', user_kind_why: 'It is his garden.' })
  const TREES = asked(ASK.ask, ['Medlar', 'Quince'], 'trees-1'), PATH = asked('Slate or bark on the path?', ['Slate', 'Bark'], 'path-1')
  const pick = (t: Raw, ask: string, label: string) => type({ text: label, at: new Date().toISOString(), press: { ask, pick: label, drewTo: hadTo(t as never) } })
  const asksOf = (t: Raw): Raw[] => t.messages.flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.kind === 'ask'))
  it.each([['an answer', { state: 'answered' }], ['a step', { state: 'working' }], ['words alone', {}], ['its open question once more', PATH]])('%s', async (_, more) => {
    await put([his(30, [])], { state: 'working' })
    await node({ reply: 'Both trees would do.', ...TREES })
    const trees = (await card()).askId as string
    await type({ text: 'And the path? What goes on it?', at: new Date().toISOString() })
    await node({ reply: 'Two things would do.', ...PATH })
    await pick(await served(), trees, 'Medlar')
    const had = knownOf(await served() as never), path = (await card()).askId as string
    await node({ reply: 'The soil came today.', ...more })
    readOn(had, await served() as never, () => true)
    const drawn = drawnOf(had) as Raw
    expect(had.waits.size, 'behind the key').toBeGreaterThan(0)
    expect([asksOn(drawn as never, undefined, Date.now()).decide, ...had.over], 'the path is his to pick').toEqual([1])
    await pick(drawn, path, 'Bark')
    readOn(had, await served() as never, () => true)
    expect(asksOn(await served() as never, undefined, Date.now()).decide, 'on the thread').toBe(0)
    expect(asksOn(drawnOf(had), undefined, Date.now()).decide, 'on the card').toBe(0)
    expect(asksOf(drawnOf(had) as Raw).map((r) => r.acted?.pick?.label), 'each says his choice').toEqual(['Medlar', 'Bark'])
  })
  it('the open one, put with no words of its own, with new ones: they wait, and are there once shown', async () => {
    await put([his(30, [])], { state: 'working' })
    await node({ reply: ASK.ask, ...TREES })
    const had = knownOf(await served() as never), trees = (await card()).askId as string
    await node({ reply: 'The medlar is late.', ...TREES })
    readOn(had, await served() as never, () => true)
    const drawn = drawnOf(had) as Raw
    expect([had.waits.size, asksOf(drawn).map((r) => r.text), ...had.over]).toEqual([1, [ASK.ask]])
    await pick(drawn, trees, 'Quince')
    readOn(had, await served() as never, () => true)
    expect([had.waits.size, asksOf(drawnOf(had) as Raw).map((r) => [r.text, r.acted?.pick?.label])]).toEqual([1, [[ASK.ask, 'Quince']]])
    showWaits(had)
    expect(asksOf(drawnOf(had) as Raw).map((r) => r.text)).toEqual(['The medlar is late.'])
  })
})
