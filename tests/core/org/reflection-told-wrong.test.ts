/**
 * How often a lead told the user a wrong fact first and took it back later, counted once a day
 * (src/core/org/reflection/told-wrong.ts): read by a model from what he could read, never by words;
 * each stands on words of the reply; nothing is held or sent.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('reflection-told-wrong'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import type { ReflectionThread } from '../../../src/core/org/reflection/candidates.js'
import { CALLS_MAX, countAllToldWrong, countToldWrong, readToldWrong, TRIES_MAX } from '../../../src/core/org/reflection/told-wrong.js'
import { reflectionDayFileOf } from '../../../src/core/org/reflection/records.js'
import { localDate, readReflectionState } from '../../../src/core/org/reflection/state.js'

const evening = new Date(2026, 11, 24, 20, 0, 0).getTime()
const DAY = 24 * 3600_000
const at = (hour: number, day = 24) => new Date(2026, 11, day, hour).toISOString()
const NODES = [
  { id: 'node-main', title: 'Main', org_role: 'main', session_id: 's1' },
  { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', session_id: 's1' },
] as Task[]
type Row = { role: string; kind: string; timestamp: string; text: string; sentBy?: string }
const row = (hour: number, text: string, day = 24): Row => ({ role: 'assistant', kind: 'text', timestamp: at(hour, day), text })
const BACK = 'I was wrong about the lantern: it was the switch, not the bulb.'

function world(over: { sessionAt?: (t: Task, at: string) => Promise<string>; rows?: Record<string, Row[]>; threads?: ReflectionThread[]; answer?: (user: string) => string } = {}) {
  const prompts: string[] = []
  const rows = over.rows ?? { s1: [row(8, 'The bulb of the lantern is broken.'), row(9, BACK), row(10, '<walnut-turn status="agent-ack"/>')] }
  return {
    prompts,
    deps: {
      readTranscript: async (sid: string, o: { before?: string; visible?: number }) => (rows[sid] ?? []).filter((r) => !o.before || r.timestamp < o.before).slice(-(o.visible ?? 40)) as never,
      readThreads: async () => over.threads ?? [],
      readMessages: async () => [],
      ...(over.sessionAt ? { sessionAt: over.sessionAt } : {}),
      callModel: async (_s: string, user: string) => {
        prompts.push(user)
        if (over.answer) return over.answer(user)
        const m = /\[(\d+)\] [^\n]*\nI was wrong about the lantern/.exec(user)
        return JSON.stringify({ corrections: m ? [{ reply: Number(m[1]), words: 'it was the switch, not the bulb', was: 'The bulb is broken.' }] : [] })
      },
    },
  }
}
const dayFile = (id: string, ms = evening) => fs.readFile(reflectionDayFileOf(id, localDate(ms)), 'utf-8')

beforeEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

describe.each(NODES)('$title', (node) => {
  it('counts a fact taken back once a day, with its place, in the state and the day\'s record', async () => {
    const w = world()
    expect(await countToldWrong(node, node.title, w.deps, new Date(2026, 11, 24, 12).getTime())).toBeNull()
    const day = await countToldWrong(node, node.title, w.deps, evening)
    expect(day).toMatchObject({ date: '2026-12-24', replies: 2, items: [{ at: at(9), where: 'chat', words: 'it was the switch, not the bulb', was: 'The bulb is broken.' }] })
    expect(await dayFile(node.id)).toContain('Told him wrong first, corrected after: 1 in 2 replies')
    // Once a day, and the line hidden from him is not read.
    expect(await countToldWrong(node, node.title, w.deps, evening + 60_000)).toBeNull()
    expect(w.prompts).toHaveLength(1)
    expect(w.prompts[0]).not.toContain('agent-ack')
    // The next day reads on from there.
    const next = world({ rows: { s1: [row(9, BACK), row(9, 'All ropes are counted.', 25)] } })
    expect(await countToldWrong(node, node.title, next.deps, evening + DAY)).toMatchObject({ date: '2026-12-25', replies: 1, items: [] })
    expect((await readReflectionState(node.id, evening)).toldWrong).toHaveLength(2)
  })

  it('reads his Threads\' cards too, one that repeats its reply once, and the session that wrote them', async () => {
    const threads = [{ id: 'th-1', title: 'Lantern', messages: [
      { id: 'm1', at: at(8), text: 'why is it dark?', answer: { text: BACK, at: at(9), sid: 's1' } },
      { id: 'm2', at: at(10), text: 'and the rope?', answer: { text: 'The rope is wet.', at: at(11), sid: 's0' } },
    ], reply: 'The rope is wet.', replyAt: at(11) }] as ReflectionThread[]
    const w = world({ threads, rows: { s1: [row(9, BACK)], s0: [row(7, 'An earlier session said this.')] } })
    expect(await countToldWrong(node, node.title, w.deps, evening)).toMatchObject({ replies: 3 })
    expect(w.prompts[0]!.split(BACK)).toHaveLength(2)
    expect(w.prompts[0]).toContain('thread th-1:\nThe rope is wet.')
    expect(w.prompts[0]).toContain('An earlier session said this.')
  })
})

describe('a count', () => {
  const node = NODES[1]!
  it('that cannot be read is tried again, then the day is said as not counted, never as none', async () => {
    const bad = world({ answer: () => 'no json' })
    for (let i = 0; i < TRIES_MAX; i++) expect(await countToldWrong(node, node.title, bad.deps, evening + i)).toBeNull()
    expect((await readReflectionState(node.id, evening)).toldWrong).toMatchObject([{ date: '2026-12-24', failed: true }])
    expect(bad.prompts).toHaveLength(TRIES_MAX)
    await countToldWrong(node, node.title, bad.deps, evening + 9)
    expect(bad.prompts).toHaveLength(TRIES_MAX)
  })

  it('longer than one call goes on in the next, told what was found; what no call reached is said', async () => {
    const long = Array.from({ length: 300 }, (_, i) => ({ ...row(1, `${i} ${'x'.repeat(3900)}`), timestamp: new Date(Date.parse(at(1)) + i * 60_000).toISOString() }))
    const w = world({ rows: { s1: [...long.slice(0, 1), { ...row(1, BACK), timestamp: new Date(Date.parse(at(1)) + 30_000).toISOString() }, ...long.slice(1)] } })
    const day = await countToldWrong(node, node.title, w.deps, evening)
    expect(w.prompts).toHaveLength(CALLS_MAX)
    expect(w.prompts[1]).toContain('FOUND EARLIER:\n- The bulb is broken.')
    expect(day!.items).toHaveLength(1)
    expect(day!.replies + day!.unread!).toBe(301)
    expect(await dayFile(node.id)).toContain('more not read')
  })

  it('reads a session replaced in the day, and not the next day what stood on a card a moment after its reply', async () => {
    const rows = { s0: [row(7, BACK)], s1: [row(12, 'The rope is wet.')] }
    const threads = [{ id: 'th-1', title: 'Rope', messages: [], reply: 'The rope is wet.', replyAt: new Date(Date.parse(at(12)) + 3000).toISOString() }] as ReflectionThread[]
    const sessionAt = async (_t: Task, t: string) => (t < at(11) ? 's0' : 's1')
    const w = world({ rows, threads, sessionAt })
    expect(await countToldWrong(node, node.title, w.deps, evening)).toMatchObject({ replies: 2, items: [{ at: at(7) }] })
    const next = world({ rows, threads, sessionAt })
    expect(await countToldWrong(node, node.title, next.deps, evening + DAY)).toMatchObject({ replies: 0, items: [] })
    expect(next.prompts).toEqual([])
    // A later count is told what was counted, so the same fact said again is not a new one.
    const third = world({ rows: { s1: [row(9, 'As I said, the switch.', 26)] }, sessionAt })
    await countToldWrong(node, node.title, third.deps, evening + 2 * DAY)
    expect(third.prompts[0]).toContain('FOUND EARLIER:\n- The bulb is broken.')
  })

  it('that starts late says the days between were not read', async () => {
    await countToldWrong(node, node.title, world().deps, evening)
    expect(await countToldWrong(node, node.title, world({ rows: {} }).deps, evening + 5 * DAY)).toMatchObject({ cut: true, replies: 0 })
    expect(await dayFile(node.id, evening + 5 * DAY)).toContain('older ones were not read')
  })

  it('is started apart from the pass, one round at a time', async () => {
    vi.useFakeTimers({ now: evening, toFake: ['Date'] })
    try {
      const w = world()
      await Promise.all([countAllToldWrong([node], () => 'x', w.deps), countAllToldWrong([node], () => 'x', w.deps)])
      expect(w.prompts).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })

  it('takes only what stands in the reply it names', () => {
    const told = [{ at: at(9), text: BACK, where: 'chat' }]
    const c = (o: object) => readToldWrong(JSON.stringify({ corrections: [{ reply: 1, words: 'the switch, not the bulb', was: 'x', ...o }] }), told)
    expect(c({})).toHaveLength(1)
    expect(c({ reply: 2 })).toEqual([])
    expect(c({ words: 'words it never wrote' })).toEqual([])
    expect(readToldWrong('{"corrections":"none"}', told)).toBeNull()
  })
})
