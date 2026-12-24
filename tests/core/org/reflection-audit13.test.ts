/**
 * The 2026-12-06 audit of the reflection (src/core/org/reflection/): a node shortened six lines of its guidance by hand,
 * each kept enough words to read as kept, and the rules they dropped were never named to it; and an offline probe
 * read "the ORCHARD CR is published too" as settled, as it gave the rule with no clause kept with him.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { withLimits } from '../../helpers/reflection-limits.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit13'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { clausesLeft, markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { guidanceFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'

const NOW = Date.parse('2026-12-06T12:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
async function write(lines: string[]) {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'x', date: '2026-12-01' }))))
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a line said shorter by hand that drops a rule of its own', () => {
  // "One matter, one thread; look at where it stands before asking; the card opens with where it came from, who decides and the
  // deadline, the pick first with its reason and an example; already so: do it and take the card down."
  const OLD = '\u4e00\u6761\u4e8b\u4e00\u4e2a\u7ebf\u7a0b\uff1b\u95ee\u4ed6\u524d\u5148\u770b\u73b0\u72b6\uff1b\u5361\u7247\u5f00\u5934\u5199\u6765\u6e90\u3001\u8c01\u6765\u5b9a\u3001\u622a\u6b62\u65f6\u95f4\uff0c\u63a8\u8350\u653e\u6700\u524d\u5e76\u9644\u7406\u7531\u548c\u4f8b\u5b50\uff1b\u5df2\u7ecf\u662f\u8fd9\u6837\u5c31\u7167\u505a\u5e76\u64a4\u5361\u3002'
  // The same line by hand: the deadline, the example and "do it" are gone.
  const NEW = '\u4e00\u6761\u4e8b\u4e00\u4e2a\u7ebf\u7a0b\uff1b\u95ee\u4ed6\u524d\u5148\u770b\u73b0\u72b6\uff1b\u5361\u7247\u5f00\u5934\u5199\u6765\u6e90\u3001\u8c01\u6765\u5b9a\uff0c\u63a8\u8350\u653e\u6700\u524d\u5e76\u9644\u7406\u7531\uff1b\u5df2\u7ecf\u662f\u8fd9\u6837\u5c31\u64a4\u5361\u3002'

  it('names the clauses no line holds by their words', () => {
    expect(clausesLeft([OLD], [NEW])).toEqual(['\u5361\u7247\u5f00\u5934\u5199\u6765\u6e90\u3001\u8c01\u6765\u5b9a\u3001\u622a\u6b62\u65f6\u95f4\uff0c\u63a8\u8350\u653e\u6700\u524d\u5e76\u9644\u7406\u7531\u548c\u4f8b\u5b50', '\u5df2\u7ecf\u662f\u8fd9\u6837\u5c31\u7167\u505a\u5e76\u64a4\u5361'])
    expect(clausesLeft([OLD], [OLD])).toEqual([])
    expect(clausesLeft(['Ask once. Keep cards short. Never post at night.'], ['Ask once.', 'Keep cards short, with the reason.'])).toEqual(['Never post at night'])
  })

  it('tells the node, with the meaning check weighing each clause', async () => {
    await write([OLD, 'Rewrite cards so they read alone.'])
    await markGuidanceSeen(vp.id, NOW)
    await write([NEW, 'Rewrite cards so they read alone.'])
    const sent: string[] = []
    const asked: string[] = []
    const ok = await tellLostGuidance(vp, { send: async (_t, text) => { sent.push(text); return true }, callModel: withLimits(async (_s, user) => { asked.push(user); return '{"lost":[1,2]}' }) }, NOW + 60_000)
    expect(ok).toBe(true)
    expect(asked[0]).toContain('\u5df2\u7ecf\u662f\u8fd9\u6837\u5c31\u7167\u505a\u5e76\u64a4\u5361')
    expect(sent[0]).toContain('\u622a\u6b62\u65f6\u95f4')
  })
})
