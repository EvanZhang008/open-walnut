/**
 * A watch that names no largest answer judges each op by the op's own cap (ops/answer.ts
 * answerPolicy), whatever it is: no second number to drift from it.
 *
 * 2026-12-28: watch uw-413bcfa2-e96 failed op:browser on "largest answer 20,921 over 20,000" with 47
 * calls and no failure: 20,000 was the watch's own number, the tool's cap is 24,000. 13 ops had a cap
 * over 20,000, and 105 one of 2,000 that the watch let grow ten times over.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { addHours, closeUsageWatchStore, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { emptyAgg } from '../../../src/core/usage-watch/agg.js'
import { _resetUsageRecorderForTesting, flushUsage, recordOpCall } from '../../../src/core/usage-watch/record.js'
import { DEFAULT_CHECKS, judgeTarget } from '../../../src/core/usage-watch/watches.js'
import { handleGatewayCapability, type CapabilityRouterDeps } from '../../../src/core/peers/capability-router.js'
import { PeerThrottle } from '../../../src/core/peers/peer-throttle.js'
import { definePluginOp, removePluginOps } from '../../../src/ops/index.js'
import { getOp, opNames } from '../../../src/ops/registry.js'
import { ANSWER_CEILING_CHARS, answerPolicy } from '../../../src/ops/answer.js'

const HOUR = 3_600_000
const SID = '7c2e9a10-4b6d-4f1e-8a3b-5d9c0e1f2a3b'
let dir: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-answer-cap-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
})

afterEach(() => {
  removePluginOps('own-cap-test')
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

const sizeNotes = (op: string, since: number, checks = {}) =>
  judgeTarget(`op:${op}`, checks, since, since + HOUR).notes.filter((n) => /largest/.test(n))
/** An answer of `size` characters, as the gateway records one a session's MCP tool read. */
const answered = (op: string, size: number, now: number) => recordOpCall({ op, client: 'mcp', cls: 'ok', size, overLimit: false, ms: 5, now })

describe('a watch and an op\'s own answer cap', () => {
  it('every op: an answer at its own cap is right, one character more is over it', () => {
    const names = opNames()
    expect(names.length).toBeGreaterThan(150)
    const caps = new Map(names.map((n) => [n, answerPolicy(getOp(n)!).max]))
    for (const n of names) { answered(n, caps.get(n)!, HOUR); answered(n, caps.get(n)! + 1, 3 * HOUR) }
    flushUsage(3 * HOUR)
    expect(names.filter((n) => sizeNotes(n, HOUR).length)).toEqual([])
    expect(names.filter((n) => !sizeNotes(n, 3 * HOUR).length)).toEqual([])
    expect(DEFAULT_CHECKS).not.toHaveProperty('max_answer_chars')
  })

  it('the browser answer that rang in real use passes, and a number the watch names still wins', () => {
    answered('browser', 20_921, HOUR)
    flushUsage(HOUR)
    expect(sizeNotes('browser', HOUR)).toEqual([])
    expect(sizeNotes('browser', HOUR, { max_answer_chars: 20_000 })).toEqual(['largest answer 20,921 over 20,000'])
  })

  it('an op whose plugin is off is judged by the most any op may answer', () => {
    answered('no_such_op_now', ANSWER_CEILING_CHARS, HOUR)
    answered('no_such_op_now', ANSWER_CEILING_CHARS + 1, 3 * HOUR)
    flushUsage(3 * HOUR)
    expect(sizeNotes('no_such_op_now', HOUR)).toEqual([])
    expect(sizeNotes('no_such_op_now', 3 * HOUR)).toEqual(['1 answer over the tool\'s own limit of 24,000, the largest 24,001'])
  })

  it('a failed call\'s words are no answer of the op', () => {
    const now = 5 * HOUR
    recordOpCall({ op: 'thread_update', client: 'mcp', cls: 'refused', code: 'user_kind', size: 9_000, overLimit: false, ms: 5, now })
    recordOpCall({ op: 'thread_update', client: 'mcp', cls: 'ok', size: 1_500, overLimit: false, ms: 5, now })
    flushUsage(now)
    const judged = judgeTarget('op:thread_update', {}, now, now + HOUR)
    expect(judged.largest).toBe(1_500)
    expect(judged.notes.filter((n) => /largest/.test(n))).toEqual([])
  })

  // 2026-12-28: 21 watches were running over hours where thread_update read 2,206 against its 2,000:
  // those hours' sizes hold refusals' words and notes, so they say nothing of the cap.
  it('an hour an older version wrote is not failed by a limit it was not measured for', () => {
    addHours([{ hour: HOUR, kind: 'op', name: 'thread_update', agg: { ...emptyAgg(), calls: 30, charsMax: 2_206, heldMax: 2_206 } }])
    expect(sizeNotes('thread_update', HOUR)).toEqual([])
    expect(sizeNotes('thread_update', HOUR, { max_answer_chars: 2_000 })).toEqual(['largest answer 2,206 over 2,000'])
    // Hours of both kinds add up.
    answered('thread_update', 2_300, 2 * HOUR)
    answered('thread_update', 2_500, 3 * HOUR)
    flushUsage(3 * HOUR)
    expect(judgeTarget('op:thread_update', {}, HOUR, 4 * HOUR).notes).toContain('2 answers over the tool\'s own limit of 2,000, the largest 2,500')
  })

  // Real use, 7 days: agent_memory_write read 807 to 929 characters against its 800, with no failure:
  // "text" sent for "content" is said in a note the executor adds after the cap.
  it('the note added after the cap is not counted against it, through the real gateway', async () => {
    definePluginOp('own-cap-test', {
      name: 'own_cap_write', title: 'Write', description: 'Answers just under its cap, as a long receipt does.',
      answer: { kind: 'receipt', max: 800 }, renamedInput: [{ from: 'text', to: 'content' }], input: { content: z.string() },
      handler: async () => ({ outcome: 'x'.repeat(770) }),
      tags: { readonly: false, remote: 'allow' },
    })
    const deps: CapabilityRouterDeps = { throttle: new PeerThrottle(), cloudMode: false }
    const from = Date.now()
    for (const client of ['mcp', 'cli']) {
      const r = await handleGatewayCapability('tools.call', SID, { name: 'own_cap_write', args: { text: 'a line' }, client }, 'clouddev', deps)
      expect(r.ok && (r.result as { walnut_note?: string }).walnut_note).toContain('content')
      expect(JSON.stringify(r.ok && r.result).length).toBeGreaterThan(800)
    }
    flushUsage()
    const judged = judgeTarget('op:own_cap_write', {}, from - HOUR, Date.now() + HOUR)
    expect(judged.uses).toBe(2)
    expect(judged.largest).toBeGreaterThan(770)
    expect(judged.notes.filter((n) => /largest/.test(n))).toEqual([])
  })
})
