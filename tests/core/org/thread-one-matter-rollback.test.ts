/**
 * Going back from threads_card_check and the lossless merge (since removed; docs/reference/threads.md, "Going
 * back to the release before"): what an earlier build does with the files the new code wrote. The
 * thread check's store (a judged pair nominated `made`, kept apart by the node, with a second read's
 * KEEP) is read by the last release and by the build production ran before (refs/trunk/main, when
 * this clone has it); a card whose result a decision or a node's write kept under the new summary
 * (`**Earlier on this card:**`) is read by the last release's threads model. Nothing breaks either
 * reader; what each drops is pinned here so the doc's list stays true. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { normalizeAudit, type AuditFile } from '../../../src/core/org/thread-audit-store.js'
import { normalizeThreads, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { withEarlier } from '../../../src/core/org/thread-one-matter.js'
import { releaseModule, releaseThreadsReader } from '../../helpers/release-threads-reader.js'

const AT = '2026-11-30T10:00:00.000Z'
const KEY = 'repeat:th-1a1a1a1a1a1a+th-2b2b2b2b2b2b'
/** A pair as the new code writes it: nominated at the card's making, kept apart by the node, a second read said KEEP. */
const written = (): AuditFile => ({
  version: 1,
  nodes: {
    'node-garden': {
      told: {},
      judged: {
        [KEY]: {
          verdict: 'same', sig: 'sig-1', at: AT, reason: 'one greenhouse vent motor', by: 'made',
          cards: [{ id: 'th-1a1a1a1a1a1a', title: 'Vent motor', state: 'answered', taskId: 'node-garden' }, { id: 'th-2b2b2b2b2b2b', title: 'Vent invoice', state: 'answered', taskId: 'node-garden' }],
          second: { verdict: 'keep', sig: 'sig-1', at: AT, reason: 'the invoice is its own matter' },
          apart: { sig: 'either-1', at: AT, by: 'task:node-garden', reason: 'The invoice for the motor, not the fault.' },
          outcome: { how: 'left', at: AT, code: 'kept_apart', detail: 'The invoice for the motor, not the fault.' },
        },
      },
    },
  },
} as unknown as AuditFile)

type Normalize = (raw: unknown) => AuditFile
const judgedBy = async (file: string): Promise<Record<string, unknown>> => {
  const mod = await import(file) as { normalizeAudit: Normalize }
  return mod.normalizeAudit(JSON.parse(JSON.stringify(written()))).nodes['node-garden']!.judged[KEY] as unknown as Record<string, unknown>
}

describe('back to the build before, from a store the new code wrote', () => {
  it('the new reader keeps every field it still reads; the second read of the retired Walnut merging is dropped', () => {
    const j = normalizeAudit(written()).nodes['node-garden']!.judged[KEY]!
    expect(j).toMatchObject({ verdict: 'same', by: 'made', apart: { sig: 'either-1' }, outcome: { code: 'kept_apart' } })
    expect(j).not.toHaveProperty('second')
  })

  const release = releaseModule('src/core/org/thread-audit-store.ts', 'apart.sig', undefined, ['src/core/org/thread-dup-words.ts'])
  it.skipIf(!release)('the last release keeps the verdict, its reason and the second read, and passes the rest through unread', async () => {
    const j = await judgedBy(release!)
    expect(j).toMatchObject({ verdict: 'same', sig: 'sig-1', reason: 'one greenhouse vent motor', second: { verdict: 'keep', sig: 'sig-1' } })
    expect(j).toMatchObject({ by: 'made', apart: { sig: 'either-1' }, outcome: { code: 'kept_apart' } })
  })

  // Its rule lists (the nominators, outcomes and reasons it knows) read from that build too.
  const before = releaseModule('src/core/org/thread-audit-store.ts', 'apart.sig', 'refs/trunk/main', ['src/core/org/thread-dup-words.ts'])
  it.skipIf(!before)('the build production ran before drops the nominator made and the kept_apart outcome, and keeps the verdict and the second read', async () => {
    const j = await judgedBy(before!)
    expect(j).toMatchObject({ verdict: 'same', sig: 'sig-1', reason: 'one greenhouse vent motor', second: { verdict: 'keep', sig: 'sig-1' } })
    expect(j.by).toBeUndefined()
    expect(j.outcome).toBeUndefined()
    // The kept-apart record stays in the file, but that build reads it nowhere.
    expect(j.apart).toMatchObject({ sig: 'either-1' })
  })
})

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
