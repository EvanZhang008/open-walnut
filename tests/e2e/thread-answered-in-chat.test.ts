/**
 * He answers a decision card in the chat, not by its button (2026-12-22, real use: the card kept asking and stayed under
 * "Waiting on him"). The session that read his words says that they answer it, on its card line (words="...") or by an op, and
 * the question ends with his message as the answer (src/core/org/asked-answer.ts). With no such word his message is
 * kept on the card and the question stays, whatever he wrote and whatever the line says: Walnut reads nothing into his words
 * (2026-12-27: two tries that did ended questions he had not answered). For every kind of decision a card holds.
 *
 * What's real: server, routes, stores, the ops, the send path, the turn end. Mocked: constants, the
 * daemon file reader, the CLI and the side question's answer. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answered-in-chat', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { applyReplyCards } from '../../src/core/org/reply-card.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { threadsHeldFor, threadsHeldText } from '../../src/core/org/threads-held.js'
import { waitingOnCard } from '../../src/core/org/asked-answer.js'
import { validReplies, type ThreadReply } from '../../src/core/org/thread-requests.js'
import { _resetThreadsBackendForTesting, threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { mergeThread, readThreads } from '../../src/core/org/threads-store.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import type { Task } from '../../src/core/types.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { executeOp } from '../../src/ops/executor.js'
import { cliTakesAndAnswers, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000c4a7'
const OTHER_SID = '5e55104a-0000-4000-8000-00000000c4a8'
let otherId = ''

const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
const op = (name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
/** A turn's card lines, written as the session of another task writes them (`own`: this task's). */
const applyLine = async (reply: string, own = false) => applyReplyCards({ task: await getTask(own ? flow.taskId : otherId) as Task, sessionId: own ? SID : OTHER_SID, reply })
/** The rows under "Waiting on him" in the task's thread list, as its session is told it. */
const waitingOnHim = async (): Promise<string> => {
  const text = threadsHeldText((await threadsHeldFor(await getTask(flow.taskId)))!) ?? ''
  return /^Needs you[^\n]*\n((?:- [^\n]*\n?)*)/m.exec(text)?.[1] ?? ''
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Hang the garden gate', project: 'Garden' })
  await setTag(true, LIVE_THREADS_FLAGS)
  setAuditReadOverride('join', async () => '')
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Hanging the gate.'
  otherId = (await addTask({ title: 'Pond care', project: 'Pond' })).task.id
  await updateTaskRaw(otherId, { phase: 'IN_PROGRESS', session_id: OTHER_SID, threads_on: true } as never, { source: 'test' })
  await createSessionRecord(OTHER_SID, otherId, 'Pond', WALNUT_HOME)
  await updateSessionRecord(OTHER_SID, { process_status: 'idle' })
}, 180_000)
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  setAuditReadOverride('join', null)
  await stopFlow()
})

/** The card as every page reads it. */
const shown = async (id: string) => ((await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`)).json()) as { thread: { state: string; options?: unknown; status5: { thread: string } } }).thread
const questions = async (id: string): Promise<ThreadReply[]> => { const t = await thread(id); return [t.opener, ...t.messages].flatMap((m) => validReplies((m as { replies?: unknown } | undefined)?.replies)).filter((r) => r.kind === 'ask') }
const asksOn = async (id: string) => { expect((await shown(id)).status5.thread, 'the card says it needs him to decide').toBe('decide'); expect(await waitingOnHim()).toContain(id) }
/** Nothing on the card waits on his decision; an answer there may still be his to read. */
const over = async (id: string) => { expect((await shown(id)).status5.thread).not.toBe('decide'); const t = await thread(id); expect([waitingOnCard(t), t.state === 'needs', t.options], 'its question and its buttons are gone').toEqual([[], false, undefined]) }
const once = async (id: string, text: string) => vi.waitFor(async () => expect((await thread(id)).messages.filter((m) => m.text === text), `"${text}" is on the card, once`).toHaveLength(1), { timeout: 20_000, interval: 100 })
/** What the session is told with its next message. */
const refusedOf = (out: { refused: ReadonlyArray<{ reason?: string }>; notes: ReadonlyArray<{ reason?: string }> }) => [...out.refused, ...out.notes].map((r) => r.reason ?? '').join('\n')

/** The agent asks him on a card of its own, in a turn that ends before he answers. */
const asked = async (title: string, ask: string, picks: [string, string]): Promise<string> => {
  await say(`Look at the ${title.toLowerCase()}.`)
  const rows = await cliTakesAndAnswers()
  const made = await op('thread_create', {
    title, from: 'task', text: `${ask} I recommend ${picks[0]}: it costs less.`, reply: `${ask} I recommend ${picks[0]}, as it costs less. Once you pick, I start on it today.`,
    options: [{ label: picks[0], recommended: true }, { label: picks[1] }], user_kind: 'user_own', user_kind_why: 'He asked to pick this himself for his own garden.',
  })
  expect(made.ok, JSON.stringify(made)).toBe(true)
  await questionAfter(await turnEnds(rows, 'The card holds the choice.'))
  const id = (made as { result: { thread: { id: string } } }).result.thread.id
  await asksOn(id)
  return id
}
/** He writes each of `texts` in the chat, in one turn; the reply writes this one card with `attrs`. */
const chats = async (id: string, texts: string[], attrs: string, words = 'The one is brighter, the other wears longer, and both cost the same.') => {
  for (const text of texts) await say(text)
  const rows = await cliTakesAndAnswers()
  await questionAfter(await turnEnds(rows, `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" ${attrs}/>`))
  for (const text of texts) await once(id, text)
}

describe('the question of the task\'s own report', () => {
  it('stays on its card through his chat words and a plain line, and ends by the words the agent quotes', async () => {
    await say('Look at the hen house.')
    const rows = await cliTakesAndAnswers()
    const rep = await op('task_report_set', { id: flow.taskId, report: { state: 'needs', ask: 'Is the hen house red or brown?', options: [{ label: 'Red paint' }, { label: 'Brown paint' }], next: 'I build it.', did: 'Measured it.', user_kind: 'user_own', user_kind_why: 'He asked to choose it himself for his garden' } })
    expect(rep.ok, JSON.stringify(rep)).toBe(true)
    await questionAfter(await turnEnds(rows, 'It is on the card.'))
    const card = await vi.waitFor(async () => { const t = (await readThreads(flow.taskId)).threads.find((x) => x.reportAsk); expect(t).toBeTruthy(); return t! }, { timeout: 20_000, interval: 100 })
    for (const text of ['what is the difference?', 'the warmer one please']) await op('thread_file', { text, thread: card.id })
    expect(waitingOnCard(await thread(card.id)).map((w) => w.kind)).toEqual(['report'])
    expect(refusedOf(await applyLine(`<walnut-card open="${card.id}"/>\nRed it is.\n<walnut-card thread="${card.id}" state="wip" words="the warmer one please" latest="Red"/>`, true))).toBe('')
    expect(waitingOnCard(await thread(card.id))).toEqual([])
    expect((await op('task_report_set', { id: flow.taskId, report: { state: 'working', now: 'Painting the hen house red.' } })).ok).toBe(true)
  }, 120_000)
})

describe.each([['the JSON files', false], ['the database', true]] as const)('a decision he answers in the chat, on %s', (_store, onDb) => {
  beforeAll(async () => { _resetThreadsBackendForTesting(onDb); await readThreads(flow.taskId); expect(threadsDbOnNow()).toBe(onDb) })
  // A decision of its own each: one asked again before the one he ended has its answer is refused (threads_answer_before_ask).
  const N = onDb ? ' at the pond' : ''

  it.each([
    ['wip', 'state="wip"', 'Garden gate', 'Should the gate swing inward or outward', ['Inward', 'Outward'], 'Inward please, for the garden gate.'],
    ['snoozed', 'state="snoozed" until="2h"', 'Pump', 'Which pump goes in, solar or mains', ['Solar', 'Mains'], 'Solar please, for the pump.'],
    ['done', 'state="done"', 'Bean seeds', 'Are the beans sown in April or in May', ['April', 'May'], 'April please, for the bean seeds.'],
  ] as const)('its own %s line with his words ends the asking, his message on it once', async (_state, attrs, title, q, picks, answer) => {
    const id = await asked(`${title}${N}`, `${q}${N}?`, [...picks])
    await chats(id, [answer], `${attrs} words="${answer}" latest="${picks[0]} it is"`, `${picks[0]} it is: I ordered it today, and it comes on Friday.`)
    await over(id)
    const t = await thread(id), m = t.messages.find((x) => x.text === answer)!
    expect([t.closed, t.state === 'needs', m.beside]).toEqual([undefined, false, undefined])
    expect((await questions(id))[0]!.acted).toMatchObject({ at: m.at, how: 'reply', ended: true })
  }, 120_000)

  it('another task\'s line with his words ends it too, and one whose words are not his ends nothing and is told why', async () => {
    const answer = `Felt please, for the shed roof${N}.`
    const id = await asked(`Shed roof${N}`, `Felt or shingles on the shed roof${N}?`, ['Felt', 'Shingles'])
    await say(answer)
    await questionAfter(await turnEnds(await cliTakesAndAnswers(), 'The pond task does it.'))
    const line = (words: string) => applyLine(`<walnut-card open="${id}"/>\nStarting on it.\n<walnut-card thread="${id}" state="wip" words="${words}" latest="Felt it is"/>`)
    const wrong = await line('He wants the felt one')
    expect(refusedOf(wrong)).toContain('no message of his says "He wants the felt one"')
    await asksOn(id)
    // His chat of that turn went on no card, so it is his message only once it is filed.
    expect((await op('thread_file', { text: answer, thread: id })).ok).toBe(true)
    await asksOn(id)
    expect(refusedOf(await line(answer))).toBe('')
    await over(id); await once(id, answer)
  }, 120_000)

  it('with no words on the line it asks on, whatever he wrote: the agent answers him beside the question, and may say so in a later turn', async () => {
    const id = await asked(`Bench wood${N}`, `Is the bench cedar or beech${N}?`, ['Cedar', 'Beech'])
    for (const [text, attrs] of [['what is the difference?', 'state="wip"'], ['no, wait', 'state="done"'], ['wait, beech', 'state="snoozed" until="2h"'], ['the lighter one please', 'state="wip"']] as const) {
      await chats(id, [text], `${attrs} latest="Explained"`)
      await asksOn(id)
      expect((await questions(id)).map((r) => [r.acted, r.options?.length]), text).toEqual([[undefined, 2]])
    }
    // The turn after, with nothing new of his on it.
    await say('And how is the path?')
    await questionAfter(await turnEnds(await cliTakesAndAnswers(), `<walnut-card open="${id}"/>\nBeech it is, I start today.\n<walnut-card thread="${id}" state="wip" words="the lighter one please" latest="Beech it is"/>`))
    await over(id); await once(id, 'the lighter one please')
  }, 240_000)

  it('his whole message is a choice: his pick, as a click is; not when he wrote on after it', async () => {
    const id = await asked(`Gate wood${N}`, `Is the gate willow or maple${N}?`, ['Willow', 'Maple'])
    await chats(id, ['Willow', `actually, maple please${N}`], 'state="wip" latest="On it"')
    await asksOn(id)
    await chats(id, [onDb ? 'maple.' : 'Maple'], 'state="wip" latest="On it"')
    await over(id)
    expect((await questions(id))[0]!.acted).toMatchObject({ how: 'choice', pick: { label: 'Maple' } })
  }, 180_000)

  it('two decisions on one card: the line names one by its id, else it is told both ids and none ends', async () => {
    const id = await asked(`Fence colour${N}`, `Is the fence grey or white${N}?`, ['Grey', 'White']), two = await asked(`Fence wood${N}`, `Is the fence larch or oak${N}?`, ['Larch', 'Oak'])
    await mergeThread(flow.taskId, two, id, 'human', { sameDecision: true } as never)
    const words = `the darker one please${N}`
    await chats(id, [words], `state="wip" words="${words}" latest="On it"`)
    await asksOn(id)
    expect((await questions(id)).filter((r) => !r.acted)).toHaveLength(2)
    const grey = (await questions(id)).find((r) => r.options?.includes('Grey'))!
    const out = await applyLine(`<walnut-card open="${id}"/>\nGrey it is.\n<walnut-card thread="${id}" state="wip" words="${words}" latest="Grey"/>`, true)
    expect(refusedOf(out)).toContain(`decision="${grey.askId}"`)
    expect(refusedOf(await applyLine(`<walnut-card open="${id}"/>\nGrey it is, ordered.\n<walnut-card thread="${id}" state="wip" words="${words}" decision="${grey.askId}" latest="Grey"/>`, true))).toBe('')
    expect((await questions(id)).filter((r) => !r.acted).map((r) => r.options)).toEqual([['Larch', 'Oak']])
    await asksOn(id)
  }, 180_000)

  it('the ops say it too: thread_update user_words, and thread_file answers; words not his are refused whole', async () => {
    const id = await asked(`Trellis${N}`, `Is the trellis steel or cane${N}?`, ['Steel', 'Cane']), words = `the natural one please${N}`
    await chats(id, [words], 'state="wip" latest="Looking"')
    const no = await op('thread_update', { id, user_words: 'He said cane, I think', reply: 'Cane it is.', state: 'done' })
    expect([no.ok, JSON.stringify(no)]).toEqual([false, expect.stringContaining('no message of his says')])
    await asksOn(id)
    const yes = await op('thread_update', { id, user_words: words, reply: 'Cane it is, tied up today.', state: 'done' })
    expect(yes.ok, JSON.stringify(yes)).toBe(true)
    await over(id); await once(id, words)
    expect((await shown(id)).status5.thread, 'the answer is his to read').toBe('read')

    const other = await asked(`Compost${N}`, `Is the compost bin wood or wire${N}?`, ['Wood', 'Wire']), told = `whatever breathes best${N}`
    expect((await op('thread_file', { text: 'what is the difference?', thread: other })).ok).toBe(true)
    await asksOn(other)
    const filed = await op('thread_file', { text: told, thread: other, answers: true })
    expect(filed.ok, JSON.stringify(filed)).toBe(true)
    await over(other); await once(other, told)
  }, 240_000)

  it('a decision letter\'s card asks on, and the agent is told the letter\'s own door', async () => {
    const subject = `Cedar or beech for the seat${N}?`
    await say(`Look at the seat${N}.`)
    const rows = await cliTakesAndAnswers()
    const sent = await op('human_inbox_send', { subject, type: 'action_required', markdown: `# ${subject}\n\nBoth fit the plan. I recommend Cedar, it costs less.\n\nAfter you pick: I order the wood today and start on it.`, actions: ['Cedar', 'Beech'].map((label) => ({ id: label.toLowerCase(), label })), user_kind: 'user_own', user_kind_why: 'He asked to choose it himself' })
    expect(sent.ok, JSON.stringify(sent)).toBe(true)
    await questionAfter(await turnEnds(rows, 'It is in your inbox.'))
    const t = (await readThreads(flow.taskId)).threads.find((x) => x.letter && !x.letter.done && x.ask === subject)!
    for (const text of ['no, wait', 'what is the difference?']) { await chats(t.id, [text], 'state="wip" latest="Explained"'); await asksOn(t.id) }
    const out = await applyLine(`<walnut-card open="${t.id}"/>\nOn it.\n<walnut-card thread="${t.id}" state="wip" words="what is the difference?" latest="On it"/>`, true)
    expect(refusedOf(out)).toContain('human_inbox_answer')
    await asksOn(t.id)
    expect((await thread(t.id)).letter?.done).toBeUndefined()
  }, 180_000)
})
