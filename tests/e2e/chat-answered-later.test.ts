/**
 * He asks, the agent first says it will look (no thread), and a later turn answers with continues="#N" on its line: his message
 * comes back from the chat onto that thread, the answer stands under it, and no older question of his takes it
 * (src/core/org/thread-chat-back.ts, 2026-12-28: the number was refused and the answer hung under another question).
 *
 * What's real: server, routes, stores, the send path, the Stop check and the turn end's lines. Mocked: constants, the daemon file reader,
 * the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-answered-later', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { validReplies } from '../../src/core/org/thread-requests.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { executeOp } from '../../src/ops/executor.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { SHORT_SETTLE_MS, cliTakesAndAnswers, filedUnderNow, flow, opensHisChat, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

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


const said = 'OK, I am looking.'
let shed = ''
beforeAll(async () => {
  await startFlow({ sid: '5e55104a-0000-4000-8000-00000000cf42', title: 'Garden lead', project: 'Garden', settleMs: SHORT_SETTLE_MS })
  await setTag(true, LIVE_THREADS_FLAGS)
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
  const { rows } = await asks('Is the shed dry?')
  shed = await opensHisChat('Shed', { tldr: 'Dry.' })
  await ends(rows, `<walnut-card open="${shed}"/>\nIt is dry.\n${line(shed, 'It is dry.')}`)
}, 180_000)
afterAll(stopFlow)

/** He asks and the reply only says it looks: his line is on no thread once the turn ended. */
async function looks(text: string): Promise<number> {
  const q = await asks(text)
  await ends(q.rows, said)
  await vi.waitFor(async () => expect(await on(text)).toEqual([]), { timeout: 20_000, interval: 100 })
  return q.n
}

describe('an answer in a later turn, by the number of his chat line', () => {
  it('(a) stands under that line, on the thread the answer writes, and the number is not refused', async () => {
    const n = await looks('Does the shed roof leak?')
    const next = await asks('And how warm is it?')
    expect(next.rows[0]!.message).toContain(`#${n} "Does the shed roof leak?"`)
    await ends(next.rows, `Eight degrees.\n\n<walnut-card open="${shed}"/>\nThe roof leaks at one nail.\n${line(shed, 'One nail leaks', ` continues="#${n}"`)}`)
    await vi.waitFor(async () => expect(await on('Does the shed roof leak?')).toEqual([shed]), { timeout: 20_000, interval: 100 })
    const now = await under(shed)
    expect(now['Does the shed roof leak?']).toEqual(['answer: The roof leaks at one nail.'])
    expect(now['Is the shed dry?']).toEqual(['answer: It is dry.'])
    // What he asked in this turn goes on the card the turn wrote too.
    await vi.waitFor(async () => expect((await threads()).filter((t) => t.forNow)).toEqual([]), { timeout: 20_000, interval: 100 })
    expect(await on('And how warm is it?')).toEqual([shed])
    const after = await asks('Thanks')
    expect(after.rows[0]!.message).not.toContain('was not applied')
    await ends(after.rows, said)
  }, 120_000)

  it('(b) a line that asks him takes it too', async () => {
    const n = await looks('Which lamp fits the shed?')
    const next = await asks('Is the kettle on?')
    await ends(next.rows, `It is.\n\n<walnut-card open="${shed}"/>\nTwo lamps fit. The round one is brighter.\n<walnut-card thread="${shed}" state="needs" ask="Which lamp?" options="Round; Square" kind="spending" why="It is his money." latest="A lamp to pick" continues="#${n}"/>`)
    await vi.waitFor(async () => expect(await on('Which lamp fits the shed?')).toEqual([shed]), { timeout: 20_000, interval: 100 })
    await vi.waitFor(async () => expect(await on('Is the kettle on?')).toEqual([shed]), { timeout: 20_000, interval: 100 })
    expect((await under(shed))['Which lamp fits the shed?']).toEqual(['ask: Two lamps fit. The round one is brighter.'])
    expect(waitingOnCard((await threads()).find((t) => t.id === shed) as never).map((w) => w.ask)).toEqual(['Which lamp?'])
  }, 120_000)

  it('(c) and a decision the check of the reply\'s end stores early', async () => {
    const n = await looks('Which shelf fits the shed?')
    const q = await asks('Is the gate shut?')
    const reply = `It is.\n\n<walnut-card open="${shed}"/>\nTwo shelves fit. The deep one holds the pots.\n<walnut-card thread="${shed}" state="needs" ask="Which shelf?" options="Deep; Flat" kind="spending" why="It is his money." latest="A shelf to pick" continues="#${n}"/>\n<walnut-card thread="th-00000000dead" state="nonsense" latest="x"/>`
    await streamMessage(reply, q.rows)
    expect((await stopHook(reply)).decision).toBe('block')
    await vi.waitFor(async () => expect(waitingOnCard((await threads()).find((t) => t.id === shed) as never).map((w) => w.ask)).toContain('Which shelf?'), { timeout: 20_000, interval: 100 })
    await questionAfter(await resultEnds(q.rows, reply))
    await vi.waitFor(async () => expect(await on('Which shelf fits the shed?')).toEqual([shed]), { timeout: 20_000, interval: 100 })
    expect((await under(shed))['Which shelf fits the shed?']).toEqual(['ask: Two shelves fit. The deep one holds the pots.'])
    const after = await asks('Good')
    expect(after.rows[0]!.message).not.toContain(`request="#${n}" was not applied`)
    await ends(after.rows, said)
  }, 120_000)

  it('(e) one the agent filed meanwhile by his words does not come back beside itself', async () => {
    const n = await looks('Is the ladder safe?')
    const made = await executeOp('thread_file', { text: 'Is the ladder safe?', thread: shed }, { apiBase: `${flow.base}/api/v1`, callerSid: flow.sid, origin: LOCAL_ORIGIN })
    expect(made.ok, JSON.stringify(made)).toBe(true)
    const q = await asks('Is it noon?')
    await ends(q.rows, `Yes.\n\n<walnut-card open="${shed}"/>\nThe ladder is safe.\n${line(shed, 'Ladder safe', ` continues="#${n}"`)}`)
    await vi.waitFor(async () => expect(JSON.stringify(await under(shed))).toContain('The ladder is safe.'), { timeout: 20_000, interval: 100 })
    expect((await threads()).flatMap((t) => t.messages).filter((m) => m.text === 'Is the ladder safe?')).toHaveLength(1)
  }, 120_000)

  it.each<[string, boolean, boolean]>([['the new one named by no number', false, false], ['both by number', true, false], ['the new one first', false, true]])('(f) two answers on one card, %s: each stands under its own question', async (how, both, first) => {
    const older = `Is the shed door square, ${how}?`, newer = `And is the floor flat, ${how}?`, n = await looks(older), q = await asks(newer)
    const block = (words: string, latest: string, more: string) => `<walnut-card open="${shed}"/>\n${words}\n${line(shed, latest, more)}`
    const blocks = [block('The door is square.', 'Door square', ` continues="#${n}"`), block('The floor is flat.', 'Floor flat', both ? ` continues="#${q.n}"` : '')]
    await ends(q.rows, (first ? blocks.reverse() : blocks).join('\n\n'))
    await vi.waitFor(async () => expect(await on(newer)).toEqual([shed]), { timeout: 20_000, interval: 100 })
    const now = await under(shed)
    expect([now[older], now[newer]]).toEqual([['answer: The door is square.'], ['answer: The floor is flat.']])
    const after = await asks('Thanks')
    expect(after.rows[0]!.message).not.toContain('was not applied')
    await ends(after.rows, said)
  }, 120_000)

  it('(d) a number no message of his has is told as before, and nothing comes back', async () => {
    const before = (await threads()).length, q = await asks('Is it late?')
    await ends(q.rows, `No.\n\n<walnut-card open="${shed}"/>\nThe door is painted.\n${line(shed, 'Door painted', ' continues="#977"')}`)
    const after = await asks('Fine')
    expect(after.rows[0]!.message).toContain('request="#977" was not applied')
    await ends(after.rows, said)
    await vi.waitFor(async () => expect((await threads()).filter((t) => !t.mergedInto).length).toBeLessThanOrEqual(before), { timeout: 20_000, interval: 100 })
  }, 120_000)
})

/** The card with the messages of `mine` on it, and the threads that hold one of them. */
const places = async (mine: readonly string[]) => (await threads()).filter((t) => t.messages.some((m) => mine.includes(m.text))).map((t) => [t.id, t.messages.filter((m) => mine.includes(m.text)).map((m) => m.text)])
const block = (words: string, more = '', id = shed) => `<walnut-card open="${id}"/>\n${words}\n${line(id, words, more)}`

describe('several short questions one after another, in the chat', () => {
  it('each line names the message before: every one of them is on the card with its turn, none is left as chat', async () => {
    await say('Does the door close?', shed)
    await ends(await cliTakesAndAnswers(), block('The door closes.'))
    let before = (await threads()).find((t) => t.id === shed)!.messages.at(-1)!.req!
    const mine = ['How wide is the door?', 'Which lock is on it?', 'Who hung the door?', 'When was it hung?', 'Does it need paint?']
    for (const [i, text] of mine.entries()) {
      const q = await asks(text)
      expect(q.rows[0]!.message).not.toContain('On no thread')
      await ends(q.rows, block(`Answer number ${i + 1}.`, ` continues="#${before}"`))
      await vi.waitFor(async () => expect(await places(mine)).toEqual([[shed, mine.slice(0, i + 1)]]), { timeout: 20_000, interval: 100 })
      before = q.n
    }
    const said = Object.values(await under(shed)).flat()
    for (const i of mine.keys()) expect(said.filter((x) => x.endsWith(`Answer number ${i + 1}.`)), 'said once').toHaveLength(1)
  }, 240_000)

  it('two read in one turn, one of them only "ok": both go on the card the turn writes', async () => {
    const mine = ['ok', 'Is there a window?'], [, two] = [await asks(mine[0]!), await asks(mine[1]!)]
    await ends(two.rows, block('One small window.'))
    await vi.waitFor(async () => expect(await places(mine)).toEqual([[shed, mine]]), { timeout: 20_000, interval: 100 })
  }, 120_000)

  it('two read in one turn, whose one line names a much older message: both are on the card at the end of that turn', async () => {
    const old = (await threads()).find((t) => t.id === shed)!.messages[0]!.req!, mine = ['Is the bench inside?', 'And the wheelbarrow?'], [one, two] = [await asks(mine[0]!), await asks(mine[1]!)]
    await ends([...one.rows, ...two.rows], block('Both are inside.', ` continues="#${old}"`))
    await vi.waitFor(async () => expect(await places(mine)).toEqual([[shed, mine]]), { timeout: 20_000, interval: 100 })
    expect(Object.values(await under(shed)).flat().filter((x) => x.endsWith('Both are inside.'))).toHaveLength(1)
  }, 120_000)

  it('two blocks on one card, the first over a wip line that names nothing, the second for an older question: each stands where its line puts it', async () => {
    const older = 'Is the gutter clean?', n = await looks(older), newer = 'And what about the ladder?', q = await asks(newer)
    await ends(q.rows, `<walnut-card open="${shed}"/>\nI am looking for the ladder.\n<walnut-card thread="${shed}" state="wip" latest="Looking for the ladder"/>\n\n${block('The gutter is clean.', ` continues="#${n}"`)}`)
    await vi.waitFor(async () => expect(await places([older, newer])).toEqual([[shed, [older, newer]]]), { timeout: 20_000, interval: 100 })
    const now = await under(shed)
    expect(now[older]).toEqual(['answer: The gutter is clean.'])
    expect(now[newer]!.map((x) => x.replace(/^\w+: /, ''))).toEqual(['I am looking for the ladder.'])
  }, 120_000)

  it('a turn that opens a card for one of his messages with thread_create and writes another card: each message is on the card its turn gave it', async () => {
    const [one, two] = [await asks('Can we build a hen house?'), await asks('Is the shed floor level?')]
    const hens = await opensHisChat('Hen house', { tldr: 'Not started.' })
    await ends([...one.rows, ...two.rows], `${block('It can stand by the wall.', '', hens)}\n\n${block('The floor is level.', ` continues="#${two.n}"`)}`)
    await vi.waitFor(async () => expect((await threads()).filter((t) => t.forNow)).toEqual([]), { timeout: 20_000, interval: 100 })
    expect((await on('Can we build a hen house?'))).toEqual([hens])
    expect((await on('Is the shed floor level?'))).toHaveLength(1)
  }, 120_000)
})

describe('the card its line writes is closed', () => {
  /** The shed's card is closed, by the agent unless said. */
  const closed = async (by = `task:${flow.taskId}`) => {
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === shed ? { ...t, state: 'answered' as const, closed: { how: 'acked' as const, at: new Date().toISOString(), by } } : t)) }, out: undefined, changed: { kind: 'swept' as const } }))
    expect((await threads()).find((t) => t.id === shed)!.closed).toBeTruthy()
  }
  const open = async () => !(await threads()).find((t) => t.id === shed)!.closed
  const notRefused = async (n: number) => {
    const after = await asks('Thank you')
    expect(after.rows[0]!.message).not.toContain(`request="#${n}" was not applied`)
    expect(after.rows[0]!.message).not.toContain('was not applied')
    await ends(after.rows, said)
  }

  it.each([
    ['(h) his line of this turn, by its number, on the card alone', 'Is the hinge oiled?', '', 'Yes, since Monday.'],
    ['(i) and beside words for the chat', 'Is the latch new?', 'I looked at it.\n\n', 'It is from last year.'],
  ])('%s', async (_what, text, before, words) => {
    await closed()
    const q = await asks(text)
    await ends(q.rows, `${before}<walnut-card open="${shed}"/>\n${words}\n${line(shed, words, ` continues="#${q.n}"`)}`)
    await vi.waitFor(async () => expect(await on(text)).toEqual([shed]), { timeout: 20_000, interval: 100 })
    await vi.waitFor(async () => expect((await under(shed))[text]).toEqual([`answer: ${words}`]), { timeout: 20_000, interval: 100 })
    expect(await open()).toBe(true)
    await notRefused(q.n)
  }, 120_000)

  it('(j) his line of an earlier turn, by its number: it stands under that line, on the opened card', async () => {
    const n = await looks('Does the gutter drip?')
    await closed()
    const q = await asks('Is it Tuesday?')
    await ends(q.rows, `It is.\n\n<walnut-card open="${shed}"/>\nThe gutter drips at the corner.\n${line(shed, 'Drips at the corner', ` continues="#${n}"`)}`)
    await vi.waitFor(async () => expect(await on('Does the gutter drip?')).toEqual([shed]), { timeout: 20_000, interval: 100 })
    await vi.waitFor(async () => expect((await under(shed))['Does the gutter drip?']).toEqual(['answer: The gutter drips at the corner.']), { timeout: 20_000, interval: 100 })
    expect(await open()).toBe(true)
    await notRefused(n)
  }, 120_000)

  it('(k) and by a line that asks him', async () => {
    const n = await looks('Which hose fits the tap?')
    await closed()
    const q = await asks('Is it raining?')
    await ends(q.rows, `No.\n\n<walnut-card open="${shed}"/>\nTwo hoses fit. The green one is longer.\n<walnut-card thread="${shed}" state="needs" ask="Which hose?" options="Green; Grey" kind="spending" why="It is his money." latest="A hose to pick" continues="#${n}"/>`)
    await vi.waitFor(async () => expect(await on('Which hose fits the tap?')).toEqual([shed]), { timeout: 20_000, interval: 100 })
    await vi.waitFor(async () => expect((await under(shed))['Which hose fits the tap?']).toEqual(['ask: Two hoses fit. The green one is longer.']), { timeout: 20_000, interval: 100 })
    expect(await open()).toBe(true)
    await notRefused(n)
  }, 120_000)

  it('(l) one he closed himself takes nothing, and stays closed', async () => {
    const n = await looks('Is the bench dry?')
    await closed('human')
    const q = await asks('Is it cold?')
    await ends(q.rows, `No.\n\n<walnut-card open="${shed}"/>\nThe bench is dry.\n${line(shed, 'Bench dry', ` continues="#${n}"`)}`)
    const after = await asks('Good night')
    await ends(after.rows, said)
    expect(await open()).toBe(false)
    expect(await on('Is the bench dry?')).toEqual([])
  }, 120_000)

  it.each<[string, boolean]>([['the new one named by no number', false], ['both by number', true]])('(m) two answers on it, %s: each stands under its own question', async (how, both) => {
    const older = `Is the shed key brass, ${how}?`, newer = `And is the lock oiled, ${how}?`, n = await looks(older)
    await closed()
    const q = await asks(newer), block = (words: string, more: string) => `<walnut-card open="${shed}"/>\n${words}\n${line(shed, words, more)}`
    await ends(q.rows, [block(`The key is brass, ${how}.`, ` continues="#${n}"`), block(`The lock is oiled, ${how}.`, both ? ` continues="#${q.n}"` : '')].join('\n\n'))
    await vi.waitFor(async () => { const now = await under(shed); expect([now[older], now[newer]]).toEqual([[`answer: The key is brass, ${how}.`], [`answer: The lock is oiled, ${how}.`]]) }, { timeout: 20_000, interval: 100 })
    expect(await open()).toBe(true)
    await notRefused(n)
  }, 120_000)

  it('(n) new words for his older question first, and a last line with only old words: the new words stand under it', async () => {
    const older = 'Is the shed lamp new?', newer = 'And is the bulb warm?', n = await looks(older), old = 'It is dry.'
    await closed()
    const q = await asks(newer)
    await ends(q.rows, `<walnut-card open="${shed}"/>\nThe lamp is from May.\n${line(shed, 'Lamp from May', ` continues="#${n}"`)}\n\n<walnut-card open="${shed}"/>\n${old}\n${line(shed, old)}`)
    await vi.waitFor(async () => expect((await under(shed))[older]).toEqual(['answer: The lamp is from May.']), { timeout: 20_000, interval: 100 })
    expect(await open()).toBe(true)
    await notRefused(n)
  }, 120_000)
})

describe.each([['open', false], ['closed', true]] as const)('a decision for one of his questions and an answer for another, on a card that is %s', (_state, shut) => {
  it.each([['the decision first', false], ['the answer first', true]] as const)('(o) %s: each stands under its own question', async (how, turned) => {
    const older = `Which rake fits the shed, ${_state}, ${how}?`, newer = `And is the ladder mended, ${_state}, ${how}?`, n = await looks(older)
    if (shut) await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === shed ? { ...t, state: 'answered' as const, closed: { how: 'acked' as const, at: new Date().toISOString(), by: `task:${flow.taskId}` } } : t)) }, out: undefined, changed: { kind: 'swept' as const } }))
    const q = await asks(newer), words = `Two rakes fit, ${how}. The wide one is lighter.`
    const blocks = [`<walnut-card open="${shed}"/>\n${words}\n<walnut-card thread="${shed}" state="needs" ask="Which rake, ${_state}, ${how}?" options="Wide; Narrow" kind="spending" why="It is his money." latest="A rake to pick" continues="#${n}"/>`,
      `<walnut-card open="${shed}"/>\nThe ladder is mended, ${how}.\n${line(shed, 'Ladder mended', ` continues="#${q.n}"`)}`]
    await ends(q.rows, (turned ? blocks.reverse() : blocks).join('\n\n'))
    await vi.waitFor(async () => { const now = await under(shed); expect([now[older], now[newer]]).toEqual([[`ask: ${words}`], [`answer: The ladder is mended, ${how}.`]]) }, { timeout: 20_000, interval: 100 })
    expect(waitingOnCard((await threads()).find((t) => t.id === shed) as never).map((w) => w.ask)).toContain(`Which rake, ${_state}, ${how}?`)
  }, 120_000)
})

describe('a decision with no number, beside answers that name his questions', () => {
  const asksHim = (words: string, ask: string) => `<walnut-card open="${shed}"/>\n${words}\n<walnut-card thread="${shed}" state="needs" ask="${ask}" options="Left; Right" kind="spending" why="It is his money." latest="A side to pick"/>`
  const answers = (words: string, n: number) => `<walnut-card open="${shed}"/>\n${words}\n${line(shed, words, ` continues="#${n}"`)}`
  const waits = async () => waitingOnCard((await threads()).find((t) => t.id === shed) as never).map((w) => w.ask)

  it.each([['the answer first', false], ['the decision first', true]] as const)('(p) one answer, %s: both stand under the question he just wrote', async (how, turned) => {
    const text = `Is the gutter clean, ${how}?`, q = await asks(text), ask = `Which side first, ${how}?`
    const blocks = [answers(`The gutter is clean, ${how}.`, q.n), asksHim(`Both sides need paint, ${how}.`, ask)]
    await ends(q.rows, (turned ? blocks.reverse() : blocks).join('\n\n'))
    await vi.waitFor(async () => expect([...((await under(shed))[text] ?? [])].sort()).toEqual([`answer: The gutter is clean, ${how}.`, `ask: Both sides need paint, ${how}.`]), { timeout: 20_000, interval: 100 })
    expect(await waits()).toContain(ask)
  }, 120_000)

  it('(q) both his questions answered first: each answer stands under its own, and the decision waits on him', async () => {
    const older = 'Is the drain open?', newer = 'And is the tap shut?', n = await looks(older), q = await asks(newer)
    await ends(q.rows, [answers('The drain is open.', n), answers('The tap is shut.', q.n), asksHim('One pipe is left to lay.', 'Which side for the pipe?')].join('\n\n'))
    await vi.waitFor(async () => { const now = await under(shed); expect([now[older], now[newer]?.[0]]).toEqual([['answer: The drain is open.'], 'answer: The tap is shut.']) }, { timeout: 20_000, interval: 100 })
    expect((await under(shed))[newer]).toContain('ask: One pipe is left to lay.')
    expect(await waits()).toContain('Which side for the pipe?')
  }, 120_000)
})
