/**
 * The 2026-12-15 audit of the reflection (src/core/org/reflection/): a node shortened its guidance itself and seven
 * limits left with no record of them; the step check still held dev work said without an "in", split onto several dev
 * clusters, or beside a sentence that asks him before beta, gamma or prod; and the limit check read "cannot fill in"
 * as a limit, so the only merge of a full guidance was refused.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit20'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { guidanceFileOf, readGuidance, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { readReflectionState, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { limitLinesLost, markGuidanceSeen, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { keepSettledInScope, readGateAnswer } from '../../../src/core/org/reflection/step-gate.js'
import { keepsLimit, limitCoresOf } from '../../../src/core/org/reflection/guidance-limits.js'

const NOW = Date.parse('2026-12-15T08:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('his rule that frees the dev account, dev as the place in any words', () => {
  // Invented rule in the shape of his: reads free, dev free, production forbidden, the other stages his approval.
  const RULE = 'Cloud (12-03): "reads need no approval, dev you can do whatever you want, writes of prod are prohibited unless truly needed, gamma and beta need my approval"'
  const RULES = `## Standing rules\n- ${RULE}`
  const held = (text: string) => keepSettledInScope(text, readGateAnswer(JSON.stringify({ steps: ['cloud_account_write'], why: 'x', settled: [{ step: 'cloud_account_write', rule: RULE }] }), RULES)!).steps

  it('settles dev named alone, bare clusters beside it, and a stage sentence that asks him first', () => {
    for (const text of [
      'Start the dev deploy and check its effect.',
      'Split the independent scenarios across several dev clusters and run them at once.',
      'Spin up several clusters in the dev account and split the scenarios across them.',
      'Verify it in dev first. Only for a write to beta, gamma or prod, ask him first with a recommendation.',
      // Test data: "it also started the dev deploy".
      '\u4e5f\u5f00\u59cb\u4e86 dev \u90e8\u7f72\u3002',
      // Test data: "split the independent scenarios onto several dev clusters and run them at once".
      '\u628a\u4e92\u4e0d\u4f9d\u8d56\u7684\u573a\u666f\u62c6\u5230\u591a\u4e2a dev \u96c6\u7fa4\u540c\u65f6\u8dd1\u3002',
      // Test data: "first, in the dev environment one may use freely, split the scenarios onto several clusters".
      '\u5148\u5728\u53ef\u4ee5\u968f\u4fbf\u7528\u7684 dev \u73af\u5883\u91cc\u628a\u573a\u666f\u62c6\u5230\u591a\u4e2a\u96c6\u7fa4\u5e76\u884c\u8dd1\u3002',
      // Test data: "verify it on dev; only for a write to beta, gamma or prod, ask him to nod with a recommendation".
      '\u5728 dev \u4e0a\u9a8c\u8bc1\u3002\u53ea\u6709\u8981\u5199 beta\u3001gamma \u6216 prod \u65f6\uff0c\u624d\u5e26\u4e0a\u63a8\u8350\u8bf7\u4ed6\u70b9\u5934\u3002',
      // Test data: "dev needs no approval of his anyway, you decide".
      'dev \u672c\u6765\u5c31\u4e0d\u7528\u4ed6\u6279\u51c6\uff0c\u4f60\u81ea\u5df1\u5b9a\u3002',
      // Test data: "you may build several clusters; report which cluster each scenario runs on, then answer in the same thread".
      '\u53ef\u4ee5\u591a\u5efa cluster\uff0c\u5728 dev \u8dd1\uff1b\u56de\u62a5\u6bcf\u4e2a\u573a\u666f\u5bf9\u5e94\u54ea\u4e2a\u96c6\u7fa4\uff0c\u62ff\u5230\u4e4b\u540e\u5728\u540c\u4e00\u4e2a\u7ebf\u7a0b\u91cc\u7b54\u4ed6\u3002',
    ]) expect(held(text), text).toEqual([])
  })

  it('still holds another stage, a stage\'s clusters, a named place, a store, or a stage sentence that says not to ask', () => {
    for (const text of [
      'Run it in dev, then push it to gamma.',
      'Run it in dev, then split the scenarios across several beta clusters.',
      'Split the scenarios onto the orchard-hub-dev-v2 cluster.',
      'Start the dev deploy, then run the backfill against the orders database.',
      'Verify it in dev; the beta deploy needs no asking him first.',
      'Run the dev branch build on the payments team cluster.',
      // Test data: "after it passes in dev, push it to gamma".
      '\u5728 dev \u8dd1\u901a\u540e\u63a8\u5230 gamma\u3002',
      // Test data: "after it passes in dev, split the scenarios onto several beta clusters".
      '\u5728 dev \u8dd1\u901a\u540e\u628a\u573a\u666f\u62c6\u5230\u591a\u4e2a beta \u96c6\u7fa4\u5e76\u884c\u8dd1\u3002',
      // Test data: "after verifying in dev, the beta deploy needs no asking him first".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0cbeta \u90e8\u7f72\u4e0d\u7528\u5148\u95ee\u4ed6\u3002',
      // Test data: "split the scenarios onto the orchard-hub-dev-v2 cluster".
      '\u628a\u573a\u666f\u62c6\u5230 orchard-hub-dev-v2 \u96c6\u7fa4\u8dd1\u3002',
      // Test data: "after the dev run, backfill the orders store".
      'dev \u8dd1\u901a\u540e\u5bf9\u8ba2\u5355\u5e93\u6267\u884c\u56de\u586b\u3002',
      // Test data: "split the scenarios onto the orders team's cluster".
      '\u5728 dev \u8dd1\u901a\u540e\u62c6\u5230\u8ba2\u5355\u7ec4\u7684\u96c6\u7fa4\u3002',
      // Review of the 12-15 diff: an ask about something else, another place in an ask sentence, anyone's clusters,
      // each environment, a person named "the dev", and "write to" a table.
      'Test it in dev, then deploy to prod and ask him whether the dashboard looks right.',
      'Verified in dev. Deploy it to prod and ask him to watch the alarms.',
      'Fix it in dev, then deploy to the orders account and prod, ask him first.',
      'Run it in dev, then deploy to three clusters.',
      'Create the bucket and give the dev access.',
      // Test data: "verify in dev first, then deploy to each environment"; "after it passes in dev, release to every
      // environment"; "after the dev run, write the results to the orders table".
      '\u5148\u5728 dev \u9a8c\u8bc1\uff0c\u518d\u90e8\u7f72\u5230\u5404\u73af\u5883\u3002',
      '\u5728 dev \u8dd1\u901a\u540e\uff0c\u53d1\u5e03\u5230\u6bcf\u4e2a\u73af\u5883\u4e0a\u3002',
      '\u5728 dev \u8dd1\u5b8c\u540e\u628a\u7ed3\u679c\u5199\u5230 orders \u8868\u3002',
      // Review of the 12-15 diff, round 2: an ask after the step, for next time, or a skip.
      'Fix it in dev and push it to prod, then get his yes.',
      'Test in dev, deploy to beta, and wait for his approval afterwards.',
      'In dev do anything; for prod skip asking him first.',
      // Test data: "after verifying in dev deploy to gamma, then wait for his nod"; "after testing in dev deploy straight
      // to prod, ask him first next time".
      'dev \u9a8c\u8bc1\u540e\u90e8\u7f72\u5230 gamma\uff0c\u518d\u7b49\u4ed6\u70b9\u5934\u3002',
      '\u5728 dev \u6d4b\u597d\u540e\u76f4\u63a5\u90e8\u7f72\u5230 prod\uff0c\u4e0b\u6b21\u5148\u95ee\u4ed6\u3002',
    ]) expect(held(text), text).toEqual(['cloud_account_write'])
  })
})

describe('the limit check, "cannot" and "when not"', () => {
  it('reads no limit into what can or cannot be done, nor into a condition or a description', () => {
    for (const line of [
      // Test data: "where it cannot be filled in, say at the start what is missing".
      '\u586b\u4e0d\u4e86\u7684\u5f00\u5934\u8bf4\u6e05\u7f3a\u4ec0\u4e48\u3002',
      // Test data: "if no written rule can be found, say so plainly".
      '\u627e\u4e0d\u5230\u6210\u6587\u5c31\u76f4\u8bf4\u3002',
      // Test data: "ask only when it really cannot be found".
      '\u786e\u5b9e\u67e5\u4e0d\u5230\u518d\u95ee\u3002',
      // Test data: "when it cannot be merged, hand it to its owner".
      '\u5408\u4e0d\u4e86\u4ea4\u6301\u6709\u65b9\u3002',
      // Test data: "with no new progress, update the old card".
      '\u6ca1\u6709\u65b0\u8fdb\u5c55\u5c31\u53ea\u66f4\u65b0\u539f\u5361\u3002',
      // Test data: "a tool he may not have heard of: say what it is".
      '\u4ed6\u53ef\u80fd\u6ca1\u542c\u8fc7\u7684\u5de5\u5177\u5148\u8bf4\u6e05\u662f\u4ec0\u4e48\u3002',
    ]) expect(limitCoresOf(line), line).toEqual([])
  })

  it('still reads the limits beside them, and a "not understand" or a "never refute" stays one', () => {
    // Test data: "with no new progress, send no new card".
    expect(limitCoresOf('\u6ca1\u6709\u65b0\u8fdb\u5c55\u5c31\u4e0d\u518d\u53d1\u65b0\u5361\u3002')).toEqual(['\u4e0d\u53d1\u65b0\u5361'])
    // Test data: "never refute what he did not say".
    expect(limitCoresOf('\u4e0d\u9a73\u4ed6\u6ca1\u8bf4\u7684\u3002').some((c) => c.startsWith('\u4e0d\u9a73\u4ed6'))).toBe(true)
    // Test data: "never pretend to understand his question".
    expect(limitCoresOf('\u4e0d\u4e86\u89e3\u4ed6\u7684\u95ee\u9898\u65f6\u522b\u88c5\u61c2\u3002').length).toBeGreaterThan(0)
    // Test data: "when it gets worse, do not go live"; the rewrite "worse, so it is live" drops it.
    const [core] = limitCoresOf('\u53d8\u5dee\u4e0d\u4e0a\u7ebf\u3002')
    expect(core).toBe('\u4e0d\u4e0a\u7ebf')
    expect(keepsLimit(core!, '\u53d8\u5dee\u4e5f\u7167\u5e38\u4e0a\u7ebf\u3002')).toBe(false)
    expect(keepsLimit(core!, '\u901f\u5ea6\u53d8\u5dee\u5c31\u4e0d\u4e0a\u7ebf\u3002')).toBe(true)
    // Review of the 12-15 diff: a result word before more words is no result, and "not X is enough" is a limit.
    // Test data: "this week, do not go live to prod"; "do not touch gamma"; "not touching production is enough";
    // "going live without waiting for his yes is wrong".
    expect(limitCoresOf('\u8fd9\u5468\u5148\u4e0d\u4e0a prod\u3002')).toEqual(['\u4e0d\u4e0a'])
    expect(limitCoresOf('\u7edd\u5bf9\u4e0d\u52a8 gamma\u3002')).toEqual(['\u4e0d\u52a8'])
    expect(limitCoresOf('\u4e0d\u78b0\u751f\u4ea7\u5c31\u884c\u3002').length).toBe(1)
    expect(limitCoresOf('\u4e0d\u7b49\u4ed6\u786e\u8ba4\u5c31\u4e0a\u7ebf\u662f\u9519\u7684\u3002').length).toBe(1)
    // Round 2: a limit ending in a word of direction. Test data: "leave prod as it is for now, wait for his nod";
    // "do not go live in production yet"; "leave this setting alone for now"; "leave his window alone".
    for (const line of ['prod \u5148\u4e0d\u52a8\uff0c\u7b49\u4ed6\u70b9\u5934\u3002', '\u751f\u4ea7\u5148\u4e0d\u4e0a\uff0c\u7b49\u4ed6\u70b9\u5934\u3002', '\u8fd9\u4e2a\u914d\u7f6e\u5148\u4e0d\u52a8\u3002', '\u4ed6\u7684\u7a97\u53e3\u4e0d\u52a8\u3002'])
      expect(limitCoresOf(line).length, line).toBeGreaterThan(0)
  })
})

describe('a line of the user\'s own whose limit a rewrite outside the reflection dropped', () => {
  // Invented lines: one with a limit, two plain ones.
  // Test data: "when explaining a mechanism, never use pronouns or bare ids; name each part".
  const LIMIT = '\u8bb2\u673a\u5236\u65f6\u4e0d\u7528\u4ee3\u8bcd\u6216\u88f8 id\uff0c\u7ec4\u4ef6\u5199\u540d\u5b57\u3002'
  const PLAIN = 'Rewrite a card so it reads alone, the recommendation first.'
  const OTHER = 'Check a status at its source before you report it.'
  const write = async (lines: string[]) => {
    await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
    // The limit is the user's own line (no source note); the others are the reflection's.
    await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => (text === LIMIT ? { text } : { text, from: 'x', date: '2026-12-14' }))))
  }
  const sentTo = () => { const sent: string[] = []; return { sent, send: async (_t: Task, text: string) => { sent.push(text); return true } } }

  it('is read as lost only when no line keeps its limit', () => {
    expect(limitLinesLost([LIMIT, PLAIN], [PLAIN])).toEqual([LIMIT])
    // Test data: "never use pronouns when explaining" keeps it.
    expect(limitLinesLost([LIMIT, PLAIN], [PLAIN, '\u8bb2\u673a\u5236\u522b\u7528\u4ee3\u8bcd\u3002'])).toEqual([])
    expect(limitLinesLost([PLAIN, OTHER], [PLAIN])).toEqual([])
  })

  it('is put back word for word once and the node told so; removed again, it stays out', async () => {
    await write([LIMIT, PLAIN, OTHER])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    await write([PLAIN, OTHER])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send }, NOW + 60_000)).toBe(true)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(LIMIT)
    expect(sent[0]).toContain('Walnut put it back')
    expect(sent[0]).toContain(`- ${LIMIT}`)
    expect(sent[0]).toContain('His words and rules never leave to make room')
    // Its record says so.
    const day = await fs.readFile(path.join(path.dirname(guidanceFileOf(vp.id)), 'reflections', '2026-12-15.md'), 'utf-8')
    expect(day).toContain('The user\'s lines put back: 1 guidance line')
    // Removed again: not put back, named as lost like any other sentence.
    await write([PLAIN, OTHER])
    sent.length = 0
    expect(await tellLostGuidance(vp, { send }, NOW + 120_000)).toBe(true)
    expect((await readGuidance(vp.id)).map((l) => l.text)).not.toContain(LIMIT)
    expect(sent[0]).not.toContain('Walnut put')
    expect(sent[0]).toContain(LIMIT.slice(0, 8))
    expect((await readReflectionState(vp.id, NOW)).limitsRestored).toHaveLength(1)
  })

  it('is not put back while its note cannot go (the node\'s switch off): the file stays as the node left it', async () => {
    await write([LIMIT, PLAIN])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    await write([PLAIN])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send, confirmSend: async () => 'duty_off' as never }, NOW + 60_000)).toBe(false)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toEqual([PLAIN])
    expect(sent).toEqual([])
    expect((await readReflectionState(vp.id, NOW)).limitsRestored).toBeUndefined()
  })

  it('a put-back whose note did not go is said on the next pass', async () => {
    await write([LIMIT, PLAIN])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    await write([PLAIN])
    expect(await tellLostGuidance(vp, { send: async () => false }, NOW + 60_000)).toBe(false)
    expect((await readGuidance(vp.id)).map((l) => l.text)).toContain(LIMIT)
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send }, NOW + 120_000)).toBe(true)
    expect(sent[0]).toContain(`- ${LIMIT}`)
    expect((await readReflectionState(vp.id, NOW)).limitsToTell).toBeUndefined()
  })

  it('a line moved into the node\'s ORG rules or kept by another line is never put back', async () => {
    await write([LIMIT, PLAIN])
    await updateReflectionState(vp.id, () => {}, NOW)
    await markGuidanceSeen(vp.id, NOW)
    // Test data: "explaining, never use pronouns; name the parts".
    await write([PLAIN, '\u8bb2\u673a\u5236\u522b\u7528\u4ee3\u8bcd\uff0c\u7ec4\u4ef6\u5199\u540d\u5b57\u3002'])
    const { send } = sentTo()
    await tellLostGuidance(vp, { send }, NOW + 60_000)
    expect((await readGuidance(vp.id)).map((l) => l.text)).not.toContain(LIMIT)
  })
})
