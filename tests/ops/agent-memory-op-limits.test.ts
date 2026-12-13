/**
 * The MEMORY.md ops at the write door (src/ops/tasks.ts agent_memory_read / agent_memory_write):
 * they say what the file is in the one sentence of agent-memory-limits.ts, name the limit, and a
 * read of a file an older Walnut let grow past today's limit says it must be rewritten under it.
 * The route is faked (its own limits are tested in tests/core/sessions/agent-memory.test.ts).
 */
import { describe, expect, it } from 'vitest'
import '../../src/ops/index.js'
import { getOp } from '../../src/ops/registry.js'
import {
  AGENT_MEMORY_ELSEWHERE, AGENT_MEMORY_IS, AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_ROOM, AGENT_MEMORY_SOFT_CHARS, FROM_THE_USER_FILE,
} from '../../src/core/sessions/agent-memory-limits.js'

/** The two over-limit lines (agent-memory-room.ts overShort), picked by the writer's own size; the web panel says the same. */
const OVER_OWN = AGENT_MEMORY_ROOM.overShort(AGENT_MEMORY_MAX_CHARS + 1, 0)
const OVER_KEPT = AGENT_MEMORY_ROOM.overShort(2_000, 7_000)

const op = (name: string) => getOp(name)!

/** The route's sizes: since 2026-12-11 soft_limit is the limit (what a client shows the size against), tighten_at the soft point. */
const SIZES = { soft_limit: AGENT_MEMORY_MAX_CHARS, limit: AGENT_MEMORY_MAX_CHARS, tighten_at: AGENT_MEMORY_SOFT_CHARS }
/** What a server before it answered: the soft point as soft_limit, no tighten_at. */
const OLD_SIZES = { soft_limit: AGENT_MEMORY_SOFT_CHARS, limit: AGENT_MEMORY_MAX_CHARS }

/** The route's GET answer for a file of `chars` characters. */
function reader(chars: number, sizes: Record<string, number | undefined> = SIZES) {
  return async (method: string, path: string) => {
    if (path.endsWith('/memory-files')) return { files: [] }
    expect(method).toBe('GET')
    return { task_id: 'lead01', title: 'Garden lead', memory: { text: 'm'.repeat(chars), at: '2026-12-11T00:00:00Z' }, chars, ...sizes }
  }
}

async function read(chars: number, sizes?: Record<string, number | undefined>): Promise<{ outcome: string; next: string }> {
  const out = await op('agent_memory_read').handler!({ task: 'lead01' }, reader(chars, sizes) as never, undefined as never) as { outcome?: string; next?: string }
  return { outcome: String(out.outcome), next: String(out.next) }
}
const readNext = async (chars: number, sizes?: Record<string, number>) => (await read(chars, sizes)).next

/** agent_memory_write's receipt for a route answer `body`. */
async function write(body: Record<string, unknown>, mode: 'append' | 'replace' = 'replace'): Promise<{ outcome: string; next: string }> {
  const call = async () => ({ title: 'Garden lead', ...SIZES, ...body })
  const out = await op('agent_memory_write').handler!({ task: 'lead01', content: 'x', mode }, call as never, undefined as never) as { outcome?: string; next?: string }
  return { outcome: String(out.outcome), next: String(out.next) }
}

describe('agent_memory_read and agent_memory_write', () => {
  it('say what the file is, once, and name the limit', () => {
    for (const name of ['agent_memory_read', 'agent_memory_write']) {
      const d = op(name).description
      expect(d).toContain(`is ${AGENT_MEMORY_IS}: ${AGENT_MEMORY_ELSEWHERE}.`)
      expect(d.split(AGENT_MEMORY_IS)).toHaveLength(2)
    }
    expect(op('agent_memory_write').description).toContain(`Past ${AGENT_MEMORY_MAX_CHARS} characters, all a compaction reads back, the write is refused whole`)
  })

  it('a read under the soft point asks nothing; past it, a rewrite; past the limit, a rewrite under it before any entry', async () => {
    expect(await readNext(100)).toBe('No further action is required.')
    expect(await readNext(AGENT_MEMORY_SOFT_CHARS + 1)).toMatch(/^It is over its size: rewrite it shorter/)
    const past = await read(AGENT_MEMORY_MAX_CHARS + 1)
    expect(past.next).toContain(`Rewrite it as the overview with agent_memory_write (mode replace), under ${AGENT_MEMORY_MAX_CHARS}; a replace shorter than now always lands.`)
    // An older server's answer reads the same.
    expect(await readNext(AGENT_MEMORY_SOFT_CHARS + 1, OLD_SIZES)).toMatch(/^It is over its size: rewrite it shorter/)
  })

  it('show the size as "N of 6k", and one line over the limit, picked by its own size', async () => {
    expect(OVER_OWN).toBe('Over the limit: new entries are refused until it is rewritten shorter.')
    expect(OVER_KEPT).toBe(`Over the limit only by the lines Walnut keeps: new entries still land, and those it has no room for move to ${FROM_THE_USER_FILE}.`)
    expect((await read(4_120)).outcome).toContain('4,120 of 6k characters')
    const past = await read(19_464)
    expect(past.outcome).toContain('19,464 of 6k characters, written')
    // An older server sends no split: its own text is all of it.
    expect(past.outcome).toContain(OVER_OWN)
    expect((await read(4_120)).outcome).not.toContain(OVER_OWN)
    // Over only by kept lines: entries still land, nothing to rewrite, never "refused".
    const byKept = await read(9_000, { ...SIZES, own_chars: 2_000, kept_chars: 7_000 } as never)
    expect(byKept.outcome).toContain(OVER_KEPT)
    expect(byKept.outcome).not.toContain('refused')
    expect(byKept.next).toBe('No further action is required.')
    const keptStep = await write({ chars: 9_000, own_chars: 2_000, kept_chars: 7_000 }, 'append')
    expect(keptStep.outcome).toContain(OVER_KEPT)
    expect(keptStep.next).toBe('No further action is required.')
    const step = await write({ chars: 9_000, moved: 3 })
    expect(step.outcome).toContain('replaced: 9,000 of 6k characters.')
    expect(step.outcome).toContain(OVER_OWN)
    expect(step.outcome).toContain(`3 kept lines it had no room for moved, word for word, to ${FROM_THE_USER_FILE} in its memory folder.`)
    expect(step.next).toContain('each replace shorter than now lands')
    expect((await write({ chars: 2_000 }, 'append')).outcome).toBe('MEMORY.md of "Garden lead" has a new entry: 2,000 of 6k characters.')
  })

  // 2026-12-13: kept lines took 2,734 of a lead's 6,000 and it learned its own room only from refusals.
  it('a read under the limit names the room its own text has once kept lines take some', async () => {
    const withKept = await read(5_409, { ...SIZES, own_chars: 2_675, kept_chars: 2_734 } as never)
    expect(withKept.outcome).toContain('5,409 of 6k characters, written 2026-12-11T00:00:00Z. Its room: your own text has 2675 characters, the lines Walnut keeps (another\'s, the user\'s words) take 2734; keep your own under 3266.')
    expect((await read(5_409)).outcome).not.toContain('Its room:')
  })
})
