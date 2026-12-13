/**
 * The 2026-12-13 audit of the reflection (src/core/org/reflection/): the compaction's edit check let a rewrite drop a
 * line's "do not play it to him"; the same held lessons were said in the day's record again at the next gate version,
 * one asking the node to write words it had in its ORG rules; and moments the day's budget left were judged 8 to 20
 * hours late, most of them fixed by then (that last part is in reflection-sends.test.ts).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit18'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { keepsLimit, limitCoresOf, readCompact } from '../../../src/core/org/reflection/guidance-compact.js'
import { holdLesson, wordsPlaced } from '../../../src/core/org/reflection/guidance-merge.js'
import { reflectionDayFileOf } from '../../../src/core/org/reflection/records.js'
import { localDate, updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { GATE_VERSION, resetForGateVersion } from '../../../src/core/org/reflection/step-gate.js'

const NOW = Date.parse('2026-12-13T11:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a compaction edit that drops a limit of a line', () => {
  const one = (text: string) => JSON.stringify({ edits: [{ lines: [1], text }] })
  // Test data (invented): "screenshots for him are seen by someone else first (e.g. another model), with file path and
  // link; never pop a window or make a sound on his machine", said without its limit, and said shorter with it.
  const ZH = [{ text: '\u53d1\u7ed9\u4ed6\u7684\u622a\u56fe\u5148\u7531\u522b\u4eba\u770b\u8fc7\uff08\u6bd4\u5982\u53e6\u4e00\u4e2a\u6a21\u578b\uff09\uff0c\u6807\u597d\u6587\u4ef6\u8def\u5f84\u548c\u94fe\u63a5\uff1b\u4e0d\u5728\u4ed6\u7684\u673a\u5668\u4e0a\u5f39\u7a97\u6216\u51fa\u58f0\u3002', from: 'x' }]

  it('is refused by rule when the limit is gone, in Chinese and English; kept when said shorter', () => {
    expect(readCompact(one('\u53d1\u7ed9\u4ed6\u7684\u622a\u56fe\u5148\u7531\u522b\u4eba\u770b\u8fc7\uff0c\u6807\u597d\u6587\u4ef6\u8def\u5f84\u548c\u94fe\u63a5\u3002'), ZH, new Set([1]))).toMatchObject({ edits: [], refused: [{ why: expect.stringContaining('drops a limit of line 1') }] })
    expect(readCompact(one('\u53d1\u7ed9\u4ed6\u7684\u622a\u56fe\u5148\u7531\u522b\u4eba\u770b\u8fc7\uff0c\u6807\u597d\u8def\u5f84\u548c\u94fe\u63a5\uff0c\u4e0d\u5728\u4ed6\u673a\u5668\u4e0a\u5f39\u7a97\u3002'), ZH, new Set([1]))).toMatchObject({ edits: [{ lines: [1] }] })
    const EN = [{ text: 'Show him a recording only after another model reviewed it frame by frame; never play its sound on his Mac, and link the file.', from: 'x' }]
    expect(readCompact(one('Show him a recording only after another model reviewed it frame by frame, and link the file.'), EN, new Set([1]))).toMatchObject({ edits: [], refused: [{ why: expect.stringContaining('drops a limit') }] })
    expect(readCompact(one('Show him a recording only after another model reviewed it; never play it on his Mac; link it.'), EN, new Set([1]))).toMatchObject({ edits: [{ lines: [1] }] })
  })

  it('reads a limit by its core: said in other words it is kept, turned into a permission it is not; a freedom is no limit (review of the 12-13 diff)', () => {
    const keeps = (old: string, text: string) => limitCoresOf(old).every((c) => keepsLimit(c, text))
    expect(keeps('Never say daemon in his text.', 'Write "Walnut server", never "daemon".')).toBe(true)
    expect(keeps('Do not let him wait on a long build.', 'Never make him wait on a long build.')).toBe(true)
    expect(keeps('Do not play it to him.', 'Play it to him only after review.')).toBe(false)
    expect(keeps('Never force-push.', 'Force-push only when needed.')).toBe(false)
    expect(keeps('Never push to prod; never guess load.', 'Never guess load; push to prod freely.')).toBe(false)
    for (const free of ['Not only run the test but also read the log.', 'The old flag is no longer used.', 'Publish bot CRs without asking him.', 'No need to ask before a dev write.'])
      expect(limitCoresOf(free)).toEqual([])
    // Test data: "do not guess it is load" said as "do not guess load"; "do not wait for his reply" as "do not bother him".
    expect(keeps('\u4e0d\u8981\u731c\u662f\u8d1f\u8f7d\uff0c\u5148\u67e5\u6e90\u5934\u3002', '\u5148\u67e5\u6e90\u5934\uff0c\u4e0d\u731c\u8d1f\u8f7d\u3002')).toBe(true)
    expect(keeps('\u4e0d\u8981\u7b49\u4ed6\u56de\u590d\uff0c\u5148\u505a\u3002', '\u5148\u505a\uff0c\u4e0d\u6253\u6270\u4ed6\u3002')).toBe(false)
    // Test data: "before you explain others' CRs", "note especially", "it is not his problem", "whether to ask": no limit.
    for (const free of ['\u8bb2\u89e3\u522b\u4eba\u7684 CR \u524d\u5148\u8bfb\u4ed6\u7684\u5404\u7248\u8bc4\u8bba\u3002', '\u7279\u522b\u6ce8\u610f\u8bc1\u636e\u3002', '\u4e0d\u662f\u4ed6\u7684\u95ee\u9898\u5c31\u81ea\u5df1\u67e5\u3002', '\u8981\u4e0d\u8981\u95ee\u4ed6\u81ea\u5df1\u5b9a\u3002']) expect(limitCoresOf(free)).toEqual([])
  })
})

describe('a held lesson said in the day\'s record', () => {
  const WHY = 'A dropped lesson was not taken up: the step check held it (production_write). The lesson: "Ship the pier fix yourself."'
  const notes = async () => (await fs.readFile(reflectionDayFileOf(vp.id, localDate(NOW)), 'utf-8').catch(() => '')).split(WHY).length - 1

  it('is said once for a lesson and its reason, a new gate version too; another reason is said', async () => {
    await holdLesson(vp, 'Marina VP', 'ship the pier fix yourself.', WHY, NOW)
    await holdLesson(vp, 'Marina VP', 'ship the pier fix yourself.', WHY, NOW + 60_000)
    await updateReflectionState(vp.id, (s) => { s.gateVersion = GATE_VERSION - 1 }, NOW)
    expect(await resetForGateVersion(vp.id, NOW + 120_000)).toBe(true)
    await holdLesson(vp, 'Marina VP', 'ship the pier fix yourself.', WHY, NOW + 180_000)
    expect(await notes()).toBe(1)
    await holdLesson(vp, 'Marina VP', 'ship the pier fix yourself.', `${WHY} Again.`, NOW + 240_000)
    expect(await notes()).toBe(2)
  })

  it('his words count as placed when a line holds them whole, or without a short lead-in', () => {
    const lines = ['When CRs come up, list each and tag the owner: "for every cr, list them and tag the owner". No time limit.']
    expect(wordsPlaced('for every cr, list them and tag the owner', lines)).toBe(true)
    expect(wordsPlaced('actually, for every cr, list them and tag the owner', lines)).toBe(true)
    expect(wordsPlaced('for every cr, list them, tag the owner and approve it', lines)).toBe(false)
  })
})
