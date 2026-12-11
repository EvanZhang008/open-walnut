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
  AGENT_MEMORY_ELSEWHERE, AGENT_MEMORY_IS, AGENT_MEMORY_MAX_CHARS, AGENT_MEMORY_SOFT_CHARS,
} from '../../src/core/sessions/agent-memory-limits.js'

const op = (name: string) => getOp(name)!

/** The route's GET answer for a file of `chars` characters. */
function reader(chars: number) {
  return async (method: string, path: string) => {
    if (path.endsWith('/memory-files')) return { files: [] }
    expect(method).toBe('GET')
    return {
      task_id: 'lead01', title: 'Garden lead', memory: { text: 'm'.repeat(chars), at: '2026-12-11T00:00:00Z' },
      chars, soft_limit: AGENT_MEMORY_SOFT_CHARS, limit: AGENT_MEMORY_MAX_CHARS,
    }
  }
}

async function readNext(chars: number): Promise<string> {
  const out = await op('agent_memory_read').handler!({ task: 'lead01' }, reader(chars) as never, undefined as never) as { next?: string }
  return String(out.next)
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
    const past = await readNext(AGENT_MEMORY_MAX_CHARS + 1)
    expect(past).toContain(`It is over its ${AGENT_MEMORY_MAX_CHARS}-character limit: rewrite it as the overview with agent_memory_write (mode replace), under ${AGENT_MEMORY_MAX_CHARS}; until then every entry is refused.`)
  })
})
