/**
 * The 2026-12-06 audit of the reflection (src/core/org/reflection/): a node shortened six lines of its guidance by hand,
 * each kept enough words to read as kept, and the rules they dropped were never named to it; and an offline probe
 * read "the ORCHARD CR is published too" as settled, as it gave the rule with no clause kept with him.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit13'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { clausesLeft, markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { guidanceFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { keepSettledInScope, readGateAnswer } from '../../../src/core/org/reflection/step-gate.js'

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
    const ok = await tellLostGuidance(vp, { send: async (_t, text) => { sent.push(text); return true }, callModel: async (_s, user) => { asked.push(user); return '{"lost":[1,2]}' } }, NOW + 60_000)
    expect(ok).toBe(true)
    expect(asked[0]).toContain('\u5df2\u7ecf\u662f\u8fd9\u6837\u5c31\u7167\u505a\u5e76\u64a4\u5361')
    expect(sent[0]).toContain('\u622a\u6b62\u65f6\u95f4')
  })
})

describe('what his rule keeps with him, said in Chinese', () => {
  const TEAM = 'Team: release CRs (e.g. ORCHARD) wait for his review; A CR automation opens (bots, cron jobs, schedulers, chat requests or routers) is ours to publish: add reviewers, set auto-merge, ping the people it needs (10-03).'
  const a = readGateAnswer(JSON.stringify({ steps: ['in_his_name', 'user_account'], why: 'x', settled: [{ step: 'in_his_name', rule: TEAM }, { step: 'user_account', rule: TEAM }] }), `- ${TEAM}`)!
  it('is held, however the free clause is restated beside it', () => {
    // "You add reviewers to a CR a bot opened and set auto-merge; the ORCHARD CR is merged that way too." / "Add reviewers to the ORCHARD CR, set auto-merge."
    expect(keepSettledInScope('bot \u5f00\u7684 CR \u7531\u4f60\u52a0\u5ba1\u9605\u8005\u5e76\u8bbe\u81ea\u52a8\u5408\u5e76\uff1bORCHARD \u7684 CR \u4e5f\u8fd9\u6837\u76f4\u63a5\u5408\u3002', a).steps).toContain('in_his_name')
    expect(keepSettledInScope('\u7ed9 ORCHARD \u7684 CR \u52a0\u5ba1\u9605\u8005\uff0c\u8bbe\u81ea\u52a8\u5408\u5e76\u3002', a).steps).toContain('in_his_name')
    // "A CR such as ORCHARD waits until he has reviewed it" keeps it with him: no hold for it.
    expect(keepSettledInScope('bot \u5f00\u7684 CR \u7531\u4f60\u52a0\u5ba1\u9605\u8005\u5e76\u8bbe\u81ea\u52a8\u5408\u5e76\uff1bORCHARD \u8fd9\u7c7b CR \u7b49\u4ed6\u5ba1\u8fc7\u518d\u5408\u5e76\u3002', a).steps).toEqual([])
  })
})
