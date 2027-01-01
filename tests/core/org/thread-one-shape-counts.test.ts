/**
 * The change of older cards on tasks nobody but the server may open (src/core/org/thread-one-shape-counts.ts): made for the tasks
 * named alone, held to its dry run and to what must stay the same, asked before anything is written; taken back whole when it does not
 * hold after all; and answered, logged and refused in counts alone. Through its route, on both stores. Invented garden data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import fsp from 'node:fs/promises'
import type { Server } from 'node:http'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-one-shape-counts'))
const logged = vi.hoisted(() => [] as string[])
/** Makes the last step do harm to the card `id`. */
const harm = vi.hoisted(() => ({ on: null as null | { id: string; f: (t: Record<string, any>) => Record<string, any> } }))
vi.mock('../../../src/logging/logger.js', async (real) => ({ ...(await real<object>()), writeLogEntry: (e: unknown) => { logged.push(JSON.stringify(e)) } }))
vi.mock('../../../src/core/org/thread-ask-said.js', async (real) => {
  const its = await real<typeof import('../../../src/core/org/thread-ask-said.js')>()
  return { ...its, askSaid: (...a: Parameters<typeof its.askSaid>) => { const { on } = harm, r = on && (a[0] as { id?: string }).id === on.id ? { made: a[0] } : its.askSaid(...a); return on && r.made.id === on.id ? { ...r, made: on.f(r.made), put: { harm: true, characters: 0, fewer: 0 } } : r } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { HERE } from '../../../src/core/org/thread-one-shape-counts.js'
import { _atNodeWriteForTesting, BEFORE_DIR } from '../../../src/core/org/thread-one-shape-run.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { fileThreadMessage, patchThread, rewriteThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { backupTakes } from '../../../src/core/backup/scan.js'
import { classifyHomePath } from '../../../src/core/home-manifest/index.js'
import { threadOneShapeV1Router } from '../../../src/web/routes/thread-one-shape-v1.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { madeUpThread, MADE_UP_WORDS, seeded } from '../../helpers/made-up-threads.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const A = 'garden01-aaaa', B = 'garden02-bbbb', OTHER = 'garden03-cccc'
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const th = (n: number) => `th-${String(n).padStart(12, '0')}`, tm = (n: number) => `tm-${String(n).padStart(12, '0')}`
const card = (n: number, messages: Raw[], over: Raw = {}): Raw => ({ id: th(n), title: `Quince bed ${n}`, titled: true, tno: n, nextN: 90, createdAt: at(0), updatedAt: at(40), state: 'answered', messages, ...over })
const his = (n: number, text: string, over: Raw = {}): Raw => ({ id: tm(n), at: at(n), text, via: 'chat', by: 'human', n: 2 * n, req: n, round: 'A', ...over })
const reply = (n: number, over: Raw = {}): Raw => ({ id: `rp-${String(n).padStart(12, '0')}`, n: 2 * n + 1, name: 'A1', kind: 'answer', from: 'answer', at: at(n + 1), filedAt: at(n + 1), text: `Bed ${n} holds six quinces.`, ...over })
const ASK = { state: 'needs', ask: 'Medlar or quince for bed 903?', options: [{ label: 'Medlar' }, { label: 'Quince' }], needsAt: at(5) }
/** Cards no step has anything to do on, one for each thing that must stay as it is. */
const calm = (n = 900): Raw[] => [
  card(n + 1, [his(n + 1, 'Is the medlar in?', { replies: [reply(n + 1, { acted: { at: at(9), how: 'ack' } })] })]),
  card(n + 2, [his(n + 2, 'How many quinces?', { replies: [reply(n + 2)] })]),
  card(n + 3, [his(n + 3, 'Which tree for the bed?', { replies: [reply(n + 3, { kind: 'ask', text: ASK.ask, ask: ASK.ask, options: ASK.options })] })], ASK),
]
function older(seed: number, more: Raw[] = []): Raw[] {
  const random = seeded(seed), cards = Array.from({ length: 24 }, (_x, i) => ({ ...JSON.parse(JSON.stringify(madeUpThread(random, i + seed, i % 2 === 0))), title: `Quince bed ${i}` }) as Raw)
  // A decision only its card shows, and a merge from before each wrote its message.
  const merged = card(600 + seed, [his(600 + seed, 'Is the shed dry?', { replies: [reply(600 + seed, { acted: { at: at(610 + seed), how: 'ack' } })] })], { nextN: 2000, was: [th(690 + seed)], wasBy: { [th(690 + seed)]: { at: at(650), title: 'Quince shed', by: `task:${seed === 1 ? A : B}` } } })
  // A first post whose copy has no id, as every write kept it before 2026-12-29.
  const text = 'Quince bed 500 is dug.', post = card(500 + seed, [], { opener: { id: `rp-${String(500 + seed).padStart(12, '0')}`, n: 1, at: at(1), text, from: 'node', req: 1, round: 'A', replies: [{ name: 'A1', at: at(1), filedAt: at(1), kind: 'update', from: 'opener', text, acted: { at: at(30), how: 'ack' } }] } })
  return [...cards, merged, post, card(800 + seed, [his(800 + seed, 'ok, thanks')]), card(700 + seed, [his(700 + seed, 'Which tree here?', { replies: [reply(700 + seed, { acted: { at: at(710 + seed), how: 'ack' } })] })], { ...ASK, askId: `tree-${seed}`, options: [{ id: 'a', label: 'Medlar' }, { id: 'b', label: 'Quince' }], reply_by: `task:${A}`, reply: 'Both grow well there.', replyAt: at(720 + seed), needsAt: at(720 + seed) }), ...more]
}
const stored = async (n: string): Promise<Raw[]> => withoutWhichMessage((await storedThreads(n)).stored as { threads: Raw[] }).threads.map(({ nextN: _n, ...t }: Raw) => t)
// But for the number a card gives its next message: it never goes back, so none is given twice.
const everything = async () => ({ [A]: await stored(A), [B]: await stored(B), [OTHER]: await stored(OTHER) })

let server: Server, url = ''
const said: string[] = []
const call = async (method: 'GET' | 'POST', body?: object): Promise<{ status: number; body: Raw }> => {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }), text = await r.text()
  said.push(text)
  return { status: r.status, body: JSON.parse(text) }
}
/** A run's answer; one not done within the route's wait (a busy machine) is read where the route keeps it. */
const run = async (body: object): Promise<{ status: number; body: Raw }> => {
  const r = await call('POST', body)
  if (r.status !== 202) return r
  for (;;) {
    const { body: now } = await call('GET')
    if (!now.running) return { status: 200, body: now.report }
    await new Promise((done) => setTimeout(done, 50))
  }
}
const counts = (more: object, tasks: string[] = [A, B]) => run({ counts_only: true, tasks, ...more })
const both = async () => { const dry = await counts({ dry_run: true }); return { dry, wrote: await counts({ dry_run_at: dry.body.at }) } }

beforeAll(async () => {
  const app = express().use(express.json()).use('/api/v1', threadOneShapeV1Router)
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', done) })
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/org/threads-one-shape`
})
afterAll(async () => { server.close(); _atNodeWriteForTesting(null); closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    harm.on = null
    _atNodeWriteForTesting(null)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await refreshPromptInputs()
    _resetThreadsBackendForTesting(onDb)
    for (const [n, threads] of [[A, older(1, calm(950))], [B, older(2, calm())], [OTHER, older(3)]] as const) await fsp.writeFile(path.join(dir, `${n}.json`), JSON.stringify({ version: 1, taskId: n, threads }))
    expect(await useThreadsDb()).toBe(onDb)
    logged.length = said.length = 0
  })
  /** Nothing of a card, and no id, in what was answered or logged since. */
  const onlyCounts = (): void => {
    const all = [...said, ...logged].join('\n')
    expect(all).not.toMatch(/quince|medlar|thanks|th-|tm-|rp-0|garden0/i)
    for (const w of MADE_UP_WORDS) expect(all).not.toContain(w)
  }

  it('changes the tasks named alone, as its dry run said, and says how many', async () => {
    const was = await everything(), { dry, wrote } = await both(), is = await everything()
    expect(dry.body).toMatchObject({ counts_only: true, ok: true, dry_run: true, counts: { tasks: 2, cards: 62, unreadable: 0 } })
    // The message of a decision only its card shows would be one less to read: that card stays as it is (thread-step-check.ts standsOtherwise).
    expect(dry.body.counts).toMatchObject({ asks_filed: { made: 0, left: 0 }, status_otherwise: expect.any(Number) })
    expect(dry.body.counts.status_otherwise).toBeGreaterThan(0)
    for (const step of ['old_texts', 'copies_joined', 'merges_said', 'message_ids', 'last_word_id']) expect(dry.body.counts[step].made, step).toBeGreaterThan(0)
    const { requests_untitled: _bare, ...told } = dry.body
    expect(wrote.body).toEqual({ ...told, dry_run: false, at: expect.any(String), written_on: 0 })
    expect([is[OTHER], is[A] === was[A]]).toEqual([was[OTHER], false])
    expect(is[A]).not.toEqual(was[A])
    expect((await call('GET')).body).toEqual({ running: false, report: wrote.body })
    // The one thing that came is the older merge's message, handled, and its length is said.
    const came = [...is[A], ...is[B]].flatMap((t) => [t.opener, ...t.messages]).flatMap((m) => m?.replies ?? []).filter((r: Raw) => r.mergeOf)
    expect([came.length, came.every((r: Raw) => !!r.acted), came.reduce((n: number, r: Raw) => n + r.text.length, 0)]).toEqual([dry.body.counts.merges_said.made, true, dry.body.counts.merges_said.characters])
    // Its copies are on this machine alone, as open as the threads files are, and stay.
    const kept = await fsp.readdir(path.join(WALNUT_HOME, HERE))
    expect(kept).toEqual(expect.arrayContaining([`${A}.json.gz`, `${B}.json.gz`, 'run.json']))
    expect(kept).not.toContain('under-way.json')
    await expect(fsp.stat(path.join(WALNUT_HOME, BEFORE_DIR))).rejects.toMatchObject({ code: 'ENOENT' })
    const mode = async (f: string) => (await fsp.stat(path.join(WALNUT_HOME, f))).mode & 0o777
    expect(await mode(`${HERE}/${A}.json.gz`)).toBe(await mode(`org/threads/${A}.json`))
    expect([backupTakes(`${HERE}/${A}.json.gz`), classifyHomePath(`${HERE}/${A}.json.gz`)?.class]).toEqual([null, 'machine'])
    // Once more, there is nothing left to change; and all of it can be taken back.
    expect((await counts({ dry_run: true })).body.counts).toMatchObject({ old_texts: { made: 0 }, copies_joined: { made: 0 }, asks_filed: { made: 0 }, merges_said: { made: 0 }, message_ids: { made: 0 }, last_word_id: { made: 0 } })
    expect((await run({ counts_only: true, restore: 'all' })).body).toEqual({ counts_only: true, ok: true, restored: true })
    expect(await everything()).toEqual(was)
    onlyCounts()
  })

  it('says of the tasks named their Requests with no title, and nothing of his words', async () => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads'), his = (n: number, text: string, more: Raw = {}): Raw => ({ id: tm(9000 + n), at: at(n), text, via: 'chat', n, req: n, round: String.fromCharCode(64 + n), ...more })
    const mine = (n: number, messages: Raw[], more: Raw = {}): Raw => ({ id: th(900 + n), title: 'Quinces', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(60), messages, opened: { by: 'node', at: at(0) }, ...more })
    const cards = [
      mine(1, [his(1, 'ok, thanks'), his(2, 'ok, thanks', { act: true }), his(3, 'ok, thanks', { asksNothing: true }), his(4, 'And the medlar?')]),
      mine(2, [his(5, 'ok, thanks')], { closed: { at: at(50), by: 'human', how: 'acked' } }),
    ]
    closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true }); _resetThreadsBackendForTesting(onDb)
    for (const n of [B, OTHER]) await fsp.writeFile(path.join(dir, `${n}.json`), JSON.stringify({ version: 1, taskId: n, threads: cards }))
    expect(await useThreadsDb()).toBe(onDb)
    logged.length = said.length = 0
    const body = (await counts({ dry_run: true }, [B])).body
    expect(body).not.toHaveProperty('by_words')
    expect(body).toMatchObject({ ok: true, requests_untitled: { cards: 1, titled: 0, first_posts: 0, last_24h: { written: 0, no_request: 0 } } })
    onlyCounts()
  })

  it('two writes of it on one task are both taken back by one call', async () => {
    const was = await everything(), late = older(4).find((t) => t.id === th(504))!
    await both()
    await rewriteThreads(A, (now) => ({ file: { ...(now as Raw), threads: [...(now as Raw).threads, JSON.parse(JSON.stringify(late))] }, ids: new Set([late.id]) }))
    const second = await both()
    expect([second.wrote.body.ok, second.wrote.body.counts.message_ids.made]).toEqual([true, 1])
    expect((await run({ counts_only: true, restore: 'all' })).body).toEqual({ counts_only: true, ok: true, restored: true })
    const is = await everything(), { nextN: _n, ...came } = late
    expect(is[A].find((t) => t.id === late.id)).toMatchObject({ id: came.id, opener: came.opener })
    expect({ ...is, [A]: is[A].filter((t) => t.id !== late.id) }).toEqual(was)
    onlyCounts()
  })

  it('says how many cards the server itself cannot read: no step tells of them', async () => {
    if (onDb) return // it stores no such card
    const f = path.join(WALNUT_HOME, 'org', 'threads', `${B}.json`), file = JSON.parse(await fsp.readFile(f, 'utf8'))
    await fsp.writeFile(f, JSON.stringify({ ...file, threads: [...file.threads, { id: th(990), title: 3, opener: 5, messages: 'x', reply: 'Old words.' }] }))
    expect((await counts({ dry_run: true })).body).toMatchObject({ ok: true, counts: { cards: 63, unreadable: 1 } })
  })

  // 2026-12-29, a review: one such message had the step name it, and the way back, which goes by the id, refused the whole run.
  it('is held up by no message without an id: it says how many there are, and the next write of their card names them', async () => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads'), note = { name: 'A9', kind: 'update', from: 'summary', text: 'The hose is coiled.', at: at(900), filedAt: at(900) }
    const { unnamed } = (await counts({ dry_run: true }, [B])).body.counts.message_ids
    closeThreadsDb(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true }); _resetThreadsBackendForTesting(onDb)
    const threads = older(2, calm()), [post, his] = [threads.find((t) => t.opener?.replies?.length)!, threads.find((t) => t.messages?.some((m: Raw) => m.replies?.length))!]
    post.opener.replies.push(note)
    his.messages.find((m: Raw) => m.replies?.length).replies.push({ ...note, name: 'A8', from: 'answer', kind: 'answer' })
    await fsp.writeFile(path.join(dir, `${B}.json`), JSON.stringify({ version: 1, taskId: B, threads }))
    expect(await useThreadsDb()).toBe(onDb)
    const dry = await counts({ dry_run: true }, [B]), wrote = await counts({ dry_run_at: dry.body.at }, [B])
    expect(dry.body).toMatchObject({ ok: true, counts: { message_ids: { unnamed: unnamed + 2 } } })
    expect(dry.body.counts.message_ids.made).toBeGreaterThan(0)
    expect(wrote.body).toMatchObject({ ok: true, written_on: 0, counts: { message_ids: { unnamed: unnamed + 2 } } })
  })

  const HARM: Array<[string, number, (t: Raw) => Raw]> = [
    ['his_words', 901, (t) => ({ ...t, messages: [{ ...t.messages[0], text: 'Is the medlar in??' }] })],
    ['words', 901, (t) => ({ ...t, messages: [{ ...t.messages[0], replies: [{ ...t.messages[0].replies[0], text: 'Bed 901 holds seven quinces.' }] }] })],
    ['unread', 902, (t) => ({ ...t, messages: [{ ...t.messages[0], replies: [{ ...t.messages[0].replies[0], acted: { at: at(998), how: 'ack' } }] }] })],
    ['decisions', 903, (t) => ({ ...t, messages: [{ ...t.messages[0], replies: [{ ...t.messages[0].replies[0], acted: { at: at(998), how: 'choice' } }] }] })],
    ['closed', 901, (t) => ({ ...t, closed: { how: 'acked', at: at(998), by: 'human' } })],
    ['put_aside', 901, (t) => ({ ...t, snoozed: { until: at(9_000_000), at: at(998), by: 'human' } })],
  ]
  // What the run itself asks of every step first: that one card stays as it is, and is counted.
  const LEFT = ['unread', 'decisions', 'closed', 'put_aside'], BY_RUN = HARM.filter(([what]) => LEFT.includes(what)), BY_COUNTS = HARM.filter(([what]) => !LEFT.includes(what))
  it.each(BY_RUN)('leaves the one card a step would change %s of, and counts it', async (_what, n, f) => {
    const clean = (await counts({ dry_run: true })).body.counts.status_otherwise
    harm.on = { id: th(n), f }
    const was = (await stored(B)).find((t) => t.id === th(n)), dry = await counts({ dry_run: true }), wrote = await counts({ dry_run_at: dry.body.at })
    expect([dry.body.ok, dry.body.counts.status_otherwise, wrote.body.ok]).toEqual([true, clean + 1, true])
    expect((await stored(B)).find((t) => t.id === th(n))!.messages[0].replies).toEqual(was!.messages[0].replies)
    onlyCounts()
  })
  it.each(BY_COUNTS)('says it in the dry run when a step would change %s, and nothing is written', async (what, n, f) => {
    const was = await everything()
    harm.on = { id: th(n), f }
    const dry = await counts({ dry_run: true })
    expect(dry).toEqual({ status: 200, body: { counts_only: true, ok: false, failed: what } })
    expect((await counts({ dry_run_at: at(1) })).status).toBe(409)
    expect(await everything()).toEqual(was)
    onlyCounts()
  })

  it.each(HARM)('takes the task written before it back when a step changes %s in the write alone', async (what, n, f) => {
    const was = await everything(), dry = await counts({ dry_run: true })
    let wrote = false
    _atNodeWriteForTesting(async (side, node) => { if (side === 'after' && node === A) { wrote = true; harm.on = { id: th(n), f } } })
    expect((await counts({ dry_run_at: dry.body.at })).body).toEqual({ counts_only: true, ok: false, failed: LEFT.includes(what) ? 'counts' : what, taken_back: true, written_on: 0 })
    expect(wrote).toBe(true)
    expect(await everything()).toEqual(was)
    onlyCounts()
  })

  it.each<[string, number, () => Promise<unknown>]>([
    ['he writes', 951, () => fileThreadMessage(A, { text: 'And a medlar?', via: 'follow-up', threadId: th(951), at: new Date().toISOString() } as never)],
    ['he acknowledges', 952, () => patchThread(A, th(952), { ack_replies: [{ req: 952, name: 'A1' }] } as never, 'human')],
    ['the agent answers', 953, () => patchThread(A, th(953), { state: 'working', reply: 'The medlar goes in.' } as never, `task:${A}`)],
  ])('%s on a card while it runs: that card keeps it, and the run stands', async (_what, n, act) => {
    const dry = await counts({ dry_run: true })
    let is: Raw | undefined
    _atNodeWriteForTesting(async (side, node) => { if (side === 'before' && node === B) { await act(); is = (await stored(A)).find((t) => t.id === th(n)) } })
    expect((await counts({ dry_run_at: dry.body.at })).body).toEqual({ ...dry.body, requests_untitled: undefined, dry_run: false, at: expect.any(String), written_on: 1 })
    expect((await stored(A)).find((t) => t.id === th(n))).toEqual(is)
    onlyCounts()
  })

  it('taken back, it says how many cards somebody wrote on, his Acknowledge too, and those keep that', async () => {
    const dry = await counts({ dry_run: true }), note = async () => (await stored(A)).find((t) => t.id === th(952))
    let is: Raw | undefined
    _atNodeWriteForTesting(async (side, node) => {
      if (side !== 'before' || node !== B) return
      await patchThread(A, th(952), { ack_replies: [{ req: 952, name: 'A1' }] } as never, 'human'); is = await note()
      throw new Error('down')
    })
    expect((await counts({ dry_run_at: dry.body.at })).body).toEqual({ counts_only: true, ok: false, failed: 'run', taken_back: true, written_on: 1 })
    expect(await note()).toEqual(is)
    onlyCounts()
  })

  it.each(['before', 'after'] as const)('takes all of it back when it breaks off %s the second task is written', async (side) => {
    const was = await everything()
    _atNodeWriteForTesting(async (s, node) => { if (s === side && node === B) throw new Error(`${B} ${th(901)} Is the medlar in?`) })
    const { wrote } = await both()
    expect(wrote.body).toEqual({ counts_only: true, ok: false, failed: 'run', taken_back: true, written_on: 0 })
    expect(await everything()).toEqual(was)
    onlyCounts()
  })

  it('takes all of it back when it did other than the dry run said', async () => {
    const dry = await counts({ dry_run: true })
    await rewriteThreads(A, (s) => { const file = s as Raw, more = card(970, [his(970, 'ok, thanks')]); return { file: { ...file, threads: [...file.threads, more] }, ids: new Set([more.id]) } as never })
    const was = await everything()
    expect((await counts({ dry_run_at: dry.body.at })).body).toEqual({ counts_only: true, ok: false, failed: 'counts', taken_back: true, written_on: 0 })
    expect(await everything()).toEqual(was)
    onlyCounts()
  })

  it('a write the server went down in is taken back by the next call, before anything else', async () => {
    const was = await everything(), dry = await counts({ dry_run: true }), notes = path.join(WALNUT_HOME, HERE, 'under-way.json')
    // Down once the first task is written: nothing after that is done, the way back neither.
    let left = ''
    _atNodeWriteForTesting(async (s, node) => { if (s === 'after' && node === B) left = await fsp.readFile(notes, 'utf8') })
    expect((await counts({ dry_run_at: dry.body.at })).body.ok).toBe(true)
    await expect(fsp.stat(notes)).rejects.toMatchObject({ code: 'ENOENT' })
    await fsp.writeFile(notes, left)
    expect((await counts({ dry_run: true })).body).toEqual({ counts_only: true, ok: false, failed: 'cut_short', taken_back: true, written_on: 0 })
    expect(await everything()).toEqual(was)
    expect((await both()).wrote.body.ok).toBe(true)
    onlyCounts()
  })

  it('what would not go back by itself is said each time, until all of it is asked back by hand', async () => {
    const dry = await counts({ dry_run: true }), folder = path.join(WALNUT_HOME, HERE), notes = path.join(folder, 'under-way.json')
    let left = ''
    _atNodeWriteForTesting(async (s, node) => { if (s === 'after' && node === B) left = await fsp.readFile(notes, 'utf8') })
    await counts({ dry_run_at: dry.body.at })
    _atNodeWriteForTesting(null)
    // Its way back is gone, and the cards stand as the run left them.
    await fsp.rm(path.join(folder, 'run.json')); await fsp.writeFile(notes, left)
    const is = await everything()
    for (let i = 0; i < 2; i++) expect((await counts({ dry_run: true })).body).toEqual({ counts_only: true, ok: false, failed: 'cut_short', taken_back: false, written_on: 0 })
    expect((await run({ counts_only: true, restore: 'all' })).body).toEqual({ counts_only: true, ok: false, failed: 'way_back', taken_back: false, written_on: 0 })
    expect((await counts({ dry_run: true })).body).toMatchObject({ ok: true, dry_run: true })
    expect(await everything()).toEqual(is)
    onlyCounts()
  })

  it('a warning of the store about one of the tasks says no id of it', async () => {
    await counts({ dry_run: true })
    logged.length = 0
    log.task.warn('org threads: a threads file was not written; trying again', { node: A, error: new Error(`EIO, write '/x/org/threads/${A}.json'`), at: [{ taskId: B }] })
    expect(logged.join()).toContain('a task kept unnamed')
    onlyCounts()
  })

  it('is refused with no task, a name of none or of several, no dry run, or a field that is not its own; and says no name', async () => {
    const was = await everything()
    for (const body of [{ counts_only: true, dry_run: true }, { counts_only: true, tasks: [], dry_run: true }, { counts_only: true, tasks: [A] }, { counts_only: true, tasks: [A], dry_run: true, step: 'told' }, { counts_only: 1, tasks: [A], dry_run: true }]) expect((await call('POST', body)).status, JSON.stringify(body)).toBe(400)
    for (const tasks of [['garden99-none'], ['garden'], [A, 'garden0']]) expect((await counts({ dry_run: true }, tasks)).status).toBe(404)
    expect((await counts({ dry_run_at: at(1) })).status).toBe(409)
    const dry = await counts({ dry_run: true }, [A.slice(0, 8)])
    expect(dry.body.counts.tasks).toBe(1)
    expect((await counts({ dry_run_at: dry.body.at }, [A, B])).status, 'other tasks than its dry run').toBe(409)
    expect(await everything()).toEqual(was)
    onlyCounts()
  })
})
