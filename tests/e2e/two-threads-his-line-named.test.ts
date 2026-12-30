/**
 * One reply writes two threads while his newest line is only in the chat (2026-12-28: his question stood on neither, and
 * the answer to it went under his older question on its card, so he could not find what he had said). The line that
 * answers it names it, continues="#n", and Walnut files by that number alone (src/core/org/thread-chat-first.ts placeTurn):
 *   (a) his line joins that line's card and the answer stands under it; the other card gets its own words only;
 *   (b) named by both lines, it stands on the first one's card; the other's words are an update there, no answer to an older question;
 *   (c) named by a line that asks him: the decision stands, his line is on its card;
 *   (d) named by neither: chat, as before, and the next message says so.
 * Real: server, routes, stores, the send path, the Stop check, the turn end. Mocked: constants, the daemon file reader,
 * the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-two-threads-named', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { validReplies } from '../../src/core/org/thread-requests.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { cliTakesAndAnswers, filedUnderNow, flow, opensHisChat, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const line = (id: string, latest: string, more = '') => `<walnut-card thread="${id}" state="done" latest="${latest}"${more}/>`
const threads = async () => (await readThreads(flow.taskId)).threads
async function asks(text: string) {
  await say(text)
  const rows = await cliTakesAndAnswers(), id = await filedUnderNow(rows[0]!)
  return { rows, n: (await threads()).find((t) => t.id === id)!.messages.at(-1)!.req! }
}
/** Each line of his on the card with the words filed under it. */
const under = async (id: string) => Object.fromEntries((await threads()).find((t) => t.id === id)!.messages.map((m) => [m.text, validReplies((m as { replies?: unknown }).replies).map((r) => `${r.noAnswer ? 'none' : r.kind}: ${r.text}`)]))
const on = async (text: string) => (await threads()).filter((t) => t.messages.some((m) => m.text === text)).map((t) => t.id)
const two = (a: [string, string, string], b: [string, string, string]) => [a, b].map(([id, words, tag]) => `<walnut-card open="${id}"/>\n${words}\n${tag}`).join('\n\n')
async function ends(rows: Awaited<ReturnType<typeof asks>>['rows'], reply: string) { await stopHook(reply); await questionAfter(await turnEnds(rows, reply)) }

let compost = '', pond = ''
beforeAll(async () => {
  await startFlow({ sid: '5e55104a-0000-4000-8000-00000000cf41', title: 'Garden lead', project: 'Garden' })
  await setTag(true, LIVE_THREADS_FLAGS)
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
  const open = async (q: string, title: string, a: string) => { const { rows } = await asks(q), id = await opensHisChat(title, { tldr: a }); await ends(rows, `<walnut-card open="${id}"/>\n${a}\n${line(id, a)}`); return id }
  compost = await open('How often do I turn the compost?', 'Compost', 'Every two weeks.')
  pond = await open('How deep should the pond be?', 'Pond', 'Sixty centimetres.')
}, 180_000)
afterAll(stopFlow)

describe('a reply on two threads, his newest line only in the chat', () => {
  it('(a) the line that names it takes it, and the answer stands under it', async () => {
    const q = await asks('Does it need water in summer?')
    await ends(q.rows, two([compost, 'Yes, once a week.', line(compost, 'Water it weekly', ` continues="#${q.n}"`)], [pond, 'The liner came today.', line(pond, 'The liner is here')]))
    await vi.waitFor(async () => expect(await on('Does it need water in summer?')).toEqual([compost]), { timeout: 20_000, interval: 100 })
    expect(await under(compost)).toEqual({ 'How often do I turn the compost?': ['answer: Every two weeks.'], 'Does it need water in summer?': ['answer: Yes, once a week.'] })
    expect(Object.values(await under(pond)).flat().filter((w) => w.includes('The liner came today.'))).toHaveLength(1)
  }, 90_000)

  it('(b) named by both', async () => {
    const q = await asks('Can both wait until the rain stops?')
    await ends(q.rows, two([pond, 'The pond can wait.', line(pond, 'Waits for dry days', ` continues="#${q.n}"`)], [compost, 'The compost can wait too.', line(compost, 'Waits too', ` continues="#${q.n}"`)]))
    await vi.waitFor(async () => expect(await on('Can both wait until the rain stops?')).toEqual([pond]), { timeout: 20_000, interval: 100 })
    expect((await under(pond))['Can both wait until the rain stops?']).toEqual(['answer: The pond can wait.'])
    expect(Object.values(await under(compost)).flat().filter((w) => w.includes('can wait too'))).toEqual(['update: The compost can wait too.'])
  }, 90_000)

  it('(c) named by a line that asks him', async () => {
    const q = await asks('Which bin should I buy?')
    expect(q.rows[0]!.message, 'told once where his line of (b) stands').toContain(`${compost}: his message #${q.n - 1} stands on ${pond}`)
    await ends(q.rows, two([compost, 'Two bins fit the corner. The wooden one lasts ten years.', `<walnut-card thread="${compost}" state="needs" ask="Which bin?" options="Wood; Plastic" kind="spending" why="It is his money." latest="A bin to pick" continues="#${q.n}"/>`], [pond, 'The pump runs.', line(pond, 'The pump runs')]))
    await vi.waitFor(async () => expect(await on('Which bin should I buy?')).toEqual([compost]), { timeout: 20_000, interval: 100 })
    expect((await under(compost))['Which bin should I buy?']).toEqual(['ask: Two bins fit the corner. The wooden one lasts ten years.'])
    expect(waitingOnCard((await threads()).find((t) => t.id === compost) as never).map((w) => [w.ask, w.labels])).toEqual([['Which bin?', ['Wood', 'Plastic']]])
  }, 90_000)

  it('(e) the same when the check of the reply\'s end stores the decision early', async () => {
    const q = await asks('Which lid should I buy?')
    const reply = two([compost, 'Two lids fit. The heavy one stays on in the wind.', `<walnut-card thread="${compost}" state="needs" ask="Which lid?" options="Heavy; Light" kind="spending" why="It is his money." latest="A lid to pick" continues="#${q.n}"/>`], [pond, 'The pump is quiet.', `<walnut-card thread="${pond}" state="nonsense" latest="Quiet"/>`])
    await streamMessage(reply, q.rows)
    expect((await stopHook(reply)).decision).toBe('block')
    await vi.waitFor(async () => expect(waitingOnCard((await threads()).find((t) => t.id === compost) as never).map((w) => w.ask)).toContain('Which lid?'), { timeout: 20_000, interval: 100 })
    await questionAfter(await resultEnds(q.rows, reply))
    await vi.waitFor(async () => expect(await on('Which lid should I buy?')).toEqual([compost]), { timeout: 20_000, interval: 100 })
    expect((await under(compost))['Which lid should I buy?']).toEqual(['ask: Two lids fit. The heavy one stays on in the wind.'])
    const next = await asks('Is it raining?')
    expect(next.rows[0]!.message).not.toContain(`continues="#${q.n}" was not applied`)
    await ends(next.rows, two([pond, 'Dry until noon.', line(pond, 'Dry until noon')], [compost, 'The heap is covered.', line(compost, 'Covered')]))
  }, 120_000)

  it('(d) named by neither: on the card the last line writes', async () => {
    const q = await asks('Is the hose long enough?')
    expect(q.rows[0]!.message, 'no refusal of the number (c) named').not.toContain('was not applied')
    await ends(q.rows, two([pond, 'The fish come on Friday.', line(pond, 'Fish on Friday')], [compost, 'The heap is warm.', line(compost, 'The heap is warm')]))
    await vi.waitFor(async () => expect(await on('Is the hose long enough?')).toEqual([compost]), { timeout: 20_000, interval: 100 })
    const next = await asks('Thanks')
    expect(next.rows[0]!.message).toContain(`Put on ${compost}: #${q.n} "Is the hose long enough?"`)
  }, 90_000)
})
