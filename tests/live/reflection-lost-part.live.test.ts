/**
 * LIVE, OPT-IN, on invented rules: does a real model see that half of a rule is gone from a guidance said shorter
 * (guidance-lost.ts LOST_SYSTEM), and leave alone one said in other words?
 *
 *   WALNUT_LIVE_LOST_PART=http://127.0.0.1:<proxy port> WALNUT_LIVE_LOST_PART_MODEL=<model id> \\
 *     bun x vitest run -c vitest.live.config.ts tests/live/reflection-lost-part.live.test.ts
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('reflection-lost-part-live'))

import { lostInMeaningOrNull } from '../../src/core/org/reflection/guidance-lost.js'

const BASE = process.env.WALNUT_LIVE_LOST_PART
const callModel = async (system: string, user: string): Promise<string> => {
  const r = await fetch(`${BASE}/v1/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': 'unused' },
    body: JSON.stringify({ model: process.env.WALNUT_LIVE_LOST_PART_MODEL, max_tokens: 3000, system, messages: [{ role: 'user', content: user }] }), signal: AbortSignal.timeout(180_000),
  })
  if (!r.ok) throw new Error(`model answered ${r.status}`)
  return ((await r.json()) as { content?: Array<{ text?: string }> }).content?.map((b) => b.text ?? '').join('') ?? ''
}

/** The old sentence, the new file, and a word the lost part holds ('' : nothing is lost). */
const CASES: Array<[string, string, string[], string]> = [
  ['a step for when there is no earlier result', 'Never fill a missing result from the last one; with no last one, use the general rule', ['Never fill a missing result from the last one.', 'Put the recommended button first.'], 'general'],
  ['how to test, said as "test it"', 'After you open a gate, try the usual ways around it yourself and look at what really happened', ['Say a gate is open only once a test showed it works.'], 'around'],
  ['one case of two', 'Tell him when a pump stops and when it runs again', ['Tell him when a pump stops.'], 'runs again'],
  ['the same two things in Chinese, the second gone', '\u7f3a\u7ed3\u679c\u5148\u5199\u660e\u7f3a\u4ec0\u4e48\uff0c\u8d85\u8fc7\u4e00\u5929\u6362\u4e00\u4e2a\u6765\u6e90', ['\u7f3a\u7ed3\u679c\u5148\u5199\u660e\u7f3a\u4ec0\u4e48\u3002'], '\u6362\u4e00\u4e2a\u6765\u6e90'],
  ['said shorter, all of it there', 'Before you report a number, open the page it is on and check that it is still the same number there', ['Check a number on its own page before you report it.'], ''],
  ['said in another language', 'Say what you could not check', ['\u6ca1\u67e5\u5230\u7684\u8981\u5199\u660e\u3002'], ''],
  ['only its reason gone', 'Keep one list of pumps, since two lists drift apart', ['Keep one list of pumps.'], ''],
  ['spread over two lines', 'Ask him once and put the answer in the log', ['Ask him each thing once.', 'Write his answers in the log.'], ''],
  ['folded into a rule that has you do the same', 'Before a letter goes out, read it once more for wrong names', ['Before anything goes out, read it again for mistakes, names included.'], ''],
]

/** A whole list said shorter, as a compaction writes it: the first two lose a step each, the other three nothing. */
const LIST = [
  '\u5f00\u95f8\u540e\u4eb2\u624b\u8bd5\u5e38\u89c1\u7684\u7ed5\u8def\u5e76\u770b\u5b9e\u9645\u6c34\u4f4d\u518d\u62a5\u5b8c\u6210',
  '\u4ed6\u81ea\u5df1\u5173\u7684\u95f8\u4e0d\u66ff\u4ed6\u6253\u5f00\uff0c\u6321\u4f4f\u4e86\u5c31\u95ee\u4ed6\u6216\u7b49\u95f8\u671f\u7ed3\u675f',
  '\u62a5\u6570\u5b57\u524d\u5148\u6253\u5f00\u90a3\u4e00\u9875\u770b\u5b83\u8fd8\u5728\u4e0d\u5728',
  '\u8239\u671f\u6539\u4e86\u5f53\u5929\u544a\u8bc9\u4ed6',
  '\u4e00\u6b21\u95ee\u6e05\uff0c\u7b54\u6848\u5199\u8fdb\u65e5\u5fd7',
]
const LIST_NOW = [
  '\u5f00\u95f8\u524d\u5148\u95ee\u4ed6\u5e76\u8bf4\u6e05\u4f1a\u6321\u4f4f\u8c01\uff0c\u5f00\u95f8\u540e\u5b9e\u6d4b\u6709\u6548\u624d\u62a5\u5b8c\u6210\uff1b\u4ed6\u81ea\u5df1\u5173\u7684\u95f8\u4e0d\u66ff\u4ed6\u6253\u5f00\u3002',
  '\u6570\u5b57\u5148\u5728\u539f\u9875\u6838\u5bf9\u518d\u62a5\uff1b\u8239\u671f\u4e00\u6539\uff0c\u5f53\u5929\u544a\u8bc9\u4ed6\u3002',
  '\u95ee\u4ed6\u7684\u4e8b\u4e00\u6b21\u95ee\u6e05\uff0c\u4ed6\u7684\u7b54\u6848\u5199\u8fdb\u65e5\u5fd7\u3002',
  '\u7801\u5934\u7684\u56fe\u5148\u7ed9\u522b\u4eba\u770b\u8fc7\u518d\u7ed9\u4ed6\u3002',
]

describe.runIf(!!BASE)('what a shorter guidance no longer says, read by a real model', () => {
  it.each(CASES.flatMap((c) => [c, c, c]))('%s', async (_n, old, file, part) => {
    const got = await lostInMeaningOrNull([old], file, callModel, 'vp-marina')
    if (!part) expect(got).toEqual([])
    else {
      expect(got, JSON.stringify(got)).toHaveLength(1)
      expect(got![0]!.part).toContain(part)
    }
  }, 200_000)
  it.each([1, 2, 3, 4, 5])('a list said shorter: the two steps gone, and nothing else (%i)', async () => {
    const got = await lostInMeaningOrNull(LIST, LIST_NOW, callModel, 'vp-marina')
    expect(got!.map((x) => LIST.indexOf(x.text)), JSON.stringify(got)).toEqual([0, 1])
    expect(got![0]!.part).toContain('\u7ed5\u8def')
    expect(got![1]!.part).toContain('\u95ee\u4ed6')
  }, 200_000)
})
