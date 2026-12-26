/**
 * His reply on its way counts as read by the node only once a read showed all of it (2026-12-26: a plain
 * thread_get marked every reply of the thread read while it showed each cut to 600 characters, so the node
 * could answer past the end, and the reply then came with "you already read this whole").
 *
 * Every read of thread_get, on both surfaces an agent reads: what it tells the server it showed
 * (POST .../shown, the one door that marks) is exactly what its answer holds uncut. Invented garden words.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { getOp } from '../../src/ops/index.js'
import { ANSWER_SURFACES, agentAnswer, answerFit, type AnswerSurface } from '../../src/ops/answer.js'
import type { ThreadMessage } from '../../src/core/org/threads-model.js'

const ID = 'th-a0a0a0', AT = '2026-12-26T10:00:00.000Z'
const words = (chars: number) => `${'Move the pond to the north side. '.repeat(1 + chars / 33).slice(0, chars - 4)} end`
/** His replies on their way, by how long they are; and others no read may name. */
const SHORT = 'tm-0000000001', LONG = 'tm-0000000002', LONGEST = 'tm-0000000003', CUT = 'tm-0000000004', READ = 'tm-0000000005', SEEN = 'tm-0000000006', CHAT = 'tm-0000000007'
const claimed = { state: 'claimed' as const, at: AT, queued: 'qm-1' }
const msg = (id: string, text: string, more: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: AT, via: 'follow-up', text, delivery: claimed, answer: { text: words(300), at: AT }, ...more })
const messages = [
  msg(SHORT, 'By the north fence'), msg(LONG, words(3_000)), msg(LONGEST, words(16_000)), msg(CUT, `Cut: ${words(15_995)}`, { clipped: true, delivery: { ...claimed, whole: words(20_000) } }),
  msg(READ, 'Two ducks', { delivery: { state: 'delivered', at: AT } }), msg(SEEN, 'Three ducks', { delivery: { ...claimed, seen: AT } }), msg(CHAT, 'Four ducks', { delivery: undefined }),
]
const op = getOp('thread_get')!

/** The read as `surface` gets it, and the messages the server was told it showed. */
async function read(args: Record<string, unknown>, surface: AnswerSurface | 'full' | 'person') {
  let shown: string[] = []
  const call = async (method: string, p: string, body?: unknown) => {
    if (p === '/me') return { task: { id: 'vp-1' } }
    if (method === 'POST') { expect(p).toBe(`/tasks/vp-1/threads/${ID}/shown`); shown = (body as { messages: string[] }).messages; return { seen: shown.length } }
    return { task_id: 'vp-1', thread: { id: ID, title: 'The pond', state: 'working', createdAt: AT, updatedAt: AT, messages } }
  }
  const capped = surface === 'mcp' || surface === 'cli'
  const result = await op.handler!({ id: ID, ...args }, call as never, { kind: surface === 'person' ? 'person' : 'agent', sid: 's-1', ...(capped ? { answer: answerFit(op, surface) } : {}) } as never)
  return { shown, answer: capped ? agentAnswer(op, { id: ID, ...args }, result, false, surface) : result }
}
/** Every message whose words stand whole in `answer`, however it lays them out. */
const holds = (answer: unknown): string[] => { const all = JSON.stringify(answer); return messages.filter((m) => all.includes(JSON.stringify(m.text))).map((m) => m.id) }
const ON_THEIR_WAY = [SHORT, LONG, LONGEST]

const READS: Array<[string, Record<string, unknown>]> = [
  ['plain', {}], ['the newest one', { limit: 1 }], ['five of them', { limit: 5 }], ['longer bodies', { body_max: 4_000 }], ['the longest bodies', { body_max: 16_000 }],
  ...messages.flatMap((m): Array<[string, Record<string, unknown>]> => [[`message ${m.id}`, { message: m.id }], [`his words of ${m.id}`, { message: m.id, part: 'text' }], [`the answer of ${m.id}`, { message: m.id, part: 'answer' }]]),
]

describe.each(Object.keys(ANSWER_SURFACES) as AnswerSurface[])('thread_get on %s', (surface) => {
  it.each(READS)('%s: names as shown exactly his replies its answer holds whole', async (_name, args) => {
    const { shown, answer } = await read(args, surface)
    expect([...shown].sort()).toEqual(holds(answer).filter((id) => ON_THEIR_WAY.includes(id)))
  })
})

it('a plain read shows the short one and not the long ones; one message named shows it; the whole thread shows all but the one cut when stored', async () => {
  expect((await read({}, 'mcp')).shown).toEqual([SHORT])
  expect((await read({ message: LONG }, 'mcp')).shown).toEqual([LONG])
  expect((await read({ message: LONGEST }, 'mcp')).shown).toEqual([LONGEST])
  // The command line has no room for the longest: it is cut there, and only the whole thread shows it.
  expect((await read({ message: LONGEST }, 'cli')).shown).toEqual([])
  expect((await read({}, 'full')).shown).toEqual(ON_THEIR_WAY)
  expect((await read({ message: CUT }, 'mcp')).shown).toEqual([])
  expect((await read({}, 'person')).shown).toEqual([])
})

it('nothing else marks his reply read: one route, asked by thread_get alone', () => {
  const root = path.resolve(import.meta.dirname, '..', '..', 'src')
  const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.ts$/.test(f)).map((f) => ({ f, src: fs.readFileSync(path.join(root, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '') }))
  const having = (re: RegExp) => files.filter((x) => re.test(x.src)).map((x) => x.f).sort()
  expect(having(/\brepliesSeenByOwner\(/)).toEqual(['core/org/thread-reply.ts', 'web/routes/org-threads-v1.ts'])
  expect(having(/delivery!?,\s*seen:/)).toEqual(['core/org/thread-reply.ts'])
  expect(having(/\/shown`/)).toEqual(['ops/org-threads.ts'])
})
