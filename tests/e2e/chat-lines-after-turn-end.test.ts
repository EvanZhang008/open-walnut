/**
 * Lines he typed in the chat while a turn ran, which the CLI took once that turn had ended and before
 * its words were filed: that turn never saw them, so they go on no card of its and take no answer of its
 * (2026-12-28, production: two chat lines about one matter were put on the card the ending turn named,
 * and answered by its reply; providers/lines-taken-since.ts). The turn that reads them files them. A real
 * server, only the CLI faked, the end's write held so the CLI is always first. Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-lines-after-turn-end'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { cliAnswers, cliStarts, cliTakes, flow, opensHisChat, runnerGen, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'
import { queueCardWrite } from '../../src/core/sessions/status-thread-carded.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { resetLinesTakenForTesting } from '../../src/providers/lines-taken-since.js'
import type { QueuedMessage } from '../../src/core/session-message-queue.js'

const SID = '5e55104a-0000-4000-8000-0000000f0c1a'
const PROJECT = 'Garden'

const said = (id: string, words: string) => `<walnut-card open="${id}"/>\n${words}\n<walnut-card thread="${id}" state="answered" latest="${words}"/>`
const open = async () => (await readThreads(flow.taskId)).threads.filter((t) => !t.closed && !t.mergedInto && !t.movedTo)
/** Where a message of his stands: its card (none while it is chat), and every reply stored under it. */
async function standing(text: string): Promise<{ card: string | undefined; replies: string[] }> {
  const t = (await open()).find((x) => x.messages.some((m) => m.text === text))
  const m = t?.messages.find((x) => x.text === text)
  return { card: t && !t.chatOnly ? t.id : undefined, replies: [...new Set([...(m?.answer ? [m.answer.text] : []), ...(m?.replies ?? []).map((r) => r.text ?? '')])] }
}
/** Every card write of the session waits behind this one, until the answer is called. */
function holdWrites(): () => void {
  let go!: () => void
  const held = new Promise<void>((r) => { go = r })
  void queueCardWrite(SID, () => held)
  return go
}
/** The turn's words stand under `text`, and every write before now is over. */
async function filed(text: string, words: string): Promise<void> {
  await vi.waitFor(async () => expect((await standing(text)).replies).toEqual([words]), { timeout: 15_000, interval: 100 })
  await queueCardWrite(SID, async () => {})
}

let n = 0
const words = (what: string) => `${what} (${++n})`

beforeAll(async () => {
  await startFlow({
    sid: SID, title: 'Garden lead', project: PROJECT,
    task: async (base) => {
      const api = async (method: string, path: string, body: unknown) => (await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()
      await api('POST', '/api/tasks', { title: 'Turn the compost', project: PROJECT, source: 'local' })
      return (await api('POST', '/api/v1/org/contact', { to: PROJECT })).task.id
    },
  })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_card_stream: true, reply_thread_line: true, reply_turn_threads: true })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Helping with the garden.'
}, 180_000)
afterAll(stopFlow)

interface Shape { name: string; card: 'stands' | 'made in the turn'; late: number; oneLine?: true; read?: true; ends?: true; restart?: true; twice?: true; plain?: true }
const SHAPES: Shape[] = [
  { name: 'one line, a card that stands', card: 'stands', late: 1 },
  { name: 'two lines, a card that stands', card: 'stands', late: 2 },
  { name: 'two lines the CLI takes as one, a card that stands', card: 'stands', late: 2, oneLine: true },
  { name: 'one line, a card made in the turn', card: 'made in the turn', late: 1 },
  { name: 'two lines, a card made in the turn', card: 'made in the turn', late: 2 },
  { name: 'two lines, the Threads read before the write', card: 'stands', late: 2, read: true },
  { name: 'two lines, a restart between the end and the write (the end is read again, nothing is remembered)', card: 'stands', late: 2, restart: true },
  { name: 'two lines, the end said twice, the second time after they were taken', card: 'stands', late: 2, twice: true },
  { name: 'one line, the end said twice, its own turn made its card before the write and wrote no card line', card: 'stands', late: 1, twice: true, ends: true, plain: true },
  { name: 'two lines, the turn that read them made its card and ended too before the write', card: 'stands', late: 2, ends: true },
]

describe('chat lines the CLI took after the turn ended, before its words were filed', () => {
  for (const s of SHAPES) {
    it(`${s.name}: on no card and unanswered, then filed by the turn that read them`, async () => {
      const [q1, a1, a2] = [words('How wet should the heap be?'), words('As wet as a wrung sponge.'), words('Prune the roses in March.')]
      const late = Array.from({ length: s.late }, (_, i) => words(i ? 'And the climbing ones?' : 'When do I prune the roses?'))
      let card = ''
      if (s.card === 'stands') {
        const [q0, a0] = [words('Where does the heap go?'), words('Behind the shed.')]
        await say(q0)
        const zero = await cliTakes()
        cliStarts(zero)
        card = await opensHisChat(words('Compost'))
        await turnEnds(zero, said(card, a0))
        await filed(q0, a0)
      }
      await say(q1)
      const first = await cliTakes()
      cliStarts(first)
      if (s.card !== 'stands') card = await opensHisChat(words('Compost'))
      const held: QueuedMessage[][] = []
      for (const q of late) { await say(q); if (!s.oneLine) held.push(await cliTakes()) }
      if (s.oneLine) held.push(await cliTakes())
      expect(held.flat()).toHaveLength(s.late)

      const go = holdWrites()
      if (s.restart) {
        // The first end was heard by the server that went away: the new one reads it from the stream, its lines still in the queue.
        for (const rows of held) cliStarts(rows)
        resetLineConsumption()
        resetLinesTakenForTesting()
      }
      await turnEnds(first, said(card, a1))
      if (!s.restart) for (const rows of held) cliStarts(rows)
      if (s.twice) bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId: SID, taskId: flow.taskId, source: 'followup-result', result: said(card, a1), turnGen: runnerGen() - 1 }, ['*'], { source: 'session-runner' })
      if (s.read) await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
      let other = ''
      const next = async () => {
        other = await opensHisChat(words('Roses'))
        for (const rows of held.slice(0, -1)) await cliAnswers(rows)
        await turnEnds(held.at(-1)!, s.plain ? a2 : said(other, a2))
      }
      if (s.ends) await next()
      go()
      await filed(q1, a1)
      expect((await standing(q1)).card).toBe(card)
      if (!s.ends) {
        for (const q of late) expect(await standing(q), q).toEqual({ card: undefined, replies: [] })
        await next()
      }
      await filed(late.at(-1)!, a2)
      for (const q of late) expect((await standing(q)).card, q).toBe(other)
      expect(await standing(q1)).toEqual({ card, replies: [a1] })
      for (const q of late.slice(0, -1)) expect((await standing(q)).replies.filter((r) => r !== a2), q).toEqual([])
    }, 90_000)
  }
})
