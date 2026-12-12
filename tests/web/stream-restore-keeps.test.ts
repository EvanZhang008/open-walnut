/**
 * A reconnect that brought nothing new keeps an open chat's live blocks, its saved messages and its
 * workflow progress, so its panel and its history do not draw again (stream-restore.ts restoredBlocks,
 * same-json.ts keptJson and keptEmpty).
 *
 * 2026-12-11, his data on a dev copy: each open chat's panel drew 6 to 7 times in the 15 s after a
 * dropped socket, 0 before. The stream's subscribe ran again and restored the cache's own copies as
 * a new array, an idle chat adopted the snapshot's fresh empty list, and the saved messages and the
 * workflow progress were read again and replaced unconditionally.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { restoredBlocks } from '../../web/src/hooks/stream-restore'
import { keptEmpty, keptJson } from '../../web/src/utils/same-json'
import type { StreamingBlock } from '../../web/src/stream/stream-reducer'
import type { SavedMessage } from '../../web/src/api/saved-messages'

const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const blocks = [
  { type: 'text', content: 'Reading the file first.', msgId: 'm1' },
  { type: 'tool_use', toolUseId: 'tu-1', name: 'Read', input: { file_path: 'src/a.ts' }, status: 'done', result: 'ok' },
] as unknown as StreamingBlock[]

describe('restoredBlocks', () => {
  it('keeps the blocks on screen when the cache holds the same ones', () => {
    expect(restoredBlocks(blocks, copy(blocks))).toBe(blocks)
  })
  it('takes the cache when a block, the count or the order differs', () => {
    const grown = [...copy(blocks), { type: 'text', content: 'Done.', msgId: 'm2' }] as unknown as StreamingBlock[]
    expect(restoredBlocks(blocks, grown)).toEqual(grown)
    const edited = copy(blocks)
    ;(edited[0] as { content: string }).content = 'Reading the file first, then the test.'
    expect(restoredBlocks(blocks, edited)).toEqual(edited)
    expect(restoredBlocks(blocks, [...copy(blocks)].reverse())).not.toBe(blocks)
  })
  it('takes a new array when the turn boundary moved, the blocks the same', () => {
    expect(restoredBlocks(blocks, copy(blocks), false)).not.toBe(blocks)
    expect(restoredBlocks(blocks, copy(blocks), false)).toEqual(blocks)
  })
  it('keeps an idle chat\'s empty list for a snapshot that is empty too', () => {
    const none: StreamingBlock[] = []
    expect(restoredBlocks(none, [])).toBe(none)
    expect(keptEmpty(none)).toBe(none)
    expect(keptEmpty(blocks)).toEqual([])
  })
})

describe('keptJson (saved messages, workflow progress)', () => {
  const saved = [{ id: 's1', text: 'Ask about the deploy', createdAt: '2026-12-11T00:00:00.000Z' }] as unknown as SavedMessage[]
  it('keeps the list on screen for the same answer, takes a changed one', () => {
    expect(keptJson(saved, copy(saved))).toBe(saved)
    const changed = [{ ...copy(saved)[0]!, text: 'Ask about the deploy today' }] as unknown as SavedMessage[]
    expect(keptJson(saved, changed)).toBe(changed)
  })
})

describe('the reconnect paths use them', () => {
  const WEB = path.join(__dirname, '../../web/src/hooks')
  it('the stream restores and adopts through restoredBlocks, the rereads keep equal answers', () => {
    const stream = fs.readFileSync(path.join(WEB, 'useSessionStream.ts'), 'utf8')
    expect(stream).not.toMatch(/setBlocks\(\[\.\.\.cached\.blocks\]\)/)
    // The cache's blocks read when the restore is asked for, never later in the updater (review r1).
    expect(stream).toMatch(/const cachedBlocks = cached\.blocks;\n\s+const sameBoundary = completedLen\.current === cached\.completedLen;\n\s+setBlocks\(\(prev\) => restoredBlocks\(prev, cachedBlocks, sameBoundary\)\);/)
    expect(stream).not.toMatch(/restoredBlocks\(prev, cached\.blocks/)
    // Every snapshot adoption (the subscribe and the resubscribe) keeps the same blocks and boundary.
    expect(stream).not.toMatch(/return foldCarriedThinking\(/)
    expect(stream.match(/return restoredBlocks\(prev, foldCarriedThinking\(snapshot\.blocks, carried, snapCompletedLen\) as StreamingBlock\[\], sameBoundary\);/g)?.length).toBe(2)
    // An idle chat's empty list is kept, with no session, on a cache miss, and on a switch while the page rests.
    expect(stream.match(/setBlocks\(keptEmpty\)/g)?.length).toBe(3)
    const saved = fs.readFileSync(path.join(WEB, 'useSavedMessages.ts'), 'utf8')
    expect(saved).not.toMatch(/setItems\(list\)/)
    expect(saved).toMatch(/setItems\(\(prev\) => keptJson\(prev, list\)\)/)
    expect(saved).toMatch(/setItems\(keptEmpty\)/)
    const progress = fs.readFileSync(path.join(WEB, 'useBackgroundTasks.ts'), 'utf8')
    expect(progress).toMatch(/setState\(\(prev\) => keptJson\(prev, snapshotToState\(snap\)\)\)/)
  })
})
