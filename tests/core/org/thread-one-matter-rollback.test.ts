/**
 * Going back from the lossless merge (docs/reference/threads.md, "Going back to the release before"): a
 * card whose result a decision or a node's write kept under the new summary (`**Earlier on this card:**`)
 * is read by the last release's threads model word for word. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { normalizeThreads, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { withEarlier } from '../../../src/core/org/thread-one-matter.js'
import { releaseThreadsReader } from '../../helpers/release-threads-reader.js'

const AT = '2026-11-30T10:00:00.000Z'
describe('back to the last release, from a card the new code wrote', () => {
  const reader = releaseThreadsReader('cardCheckNow')
  it.skipIf(!reader)('a result kept under the new summary reads as the card\'s summary, word for word', async () => {
    const reply = withEarlier('Order motor A: it is quieter and in stock.', 'The greenhouse vents open again since the new motor went in.', 2000)
    expect(reply).toContain('**Earlier on this card:**')
    const file: ThreadsFile = normalizeThreads({ version: 1, taskId: 'node-garden', threads: [{ id: 'th-3c3c3c3c3c3c', title: 'Vent motor', state: 'needs', createdAt: AT, updatedAt: AT, reply, replyAt: AT, ask: 'Which vent motor do we order?', messages: [{ id: 'tm-3c3c3c3c3c3c', at: AT, text: 'The vents stay shut at noon.', via: 'chat' }] }] }, 'node-garden')
    const old = await import(reader!) as { normalizeThreads: (raw: unknown, taskId: string) => ThreadsFile }
    const back = old.normalizeThreads(JSON.parse(JSON.stringify(file)), 'node-garden')
    expect(back.threads[0]!.reply).toBe(reply)
    expect(normalizeThreads(JSON.parse(JSON.stringify(back)), 'node-garden').threads[0]!.reply).toBe(reply)
  })
})
