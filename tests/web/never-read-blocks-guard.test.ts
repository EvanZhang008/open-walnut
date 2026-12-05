/**
 * What he never reads in the chat is one rule (web/src/stream/render-filter.ts neverReadBlocks), and a
 * thread card's live words leave out exactly that (web/src/components/org/card-stream.ts). Review
 * 2026-12-05 round 3, S1: the live card rebuilt three of the chat's steps and missed a fourth (the
 * failed response a retry notice replaced), so a retried response that opened a thread read as
 * that thread opened twice.
 *
 * Class guard, read from the chat's own filter: every place the chat adds a block to its hidden set
 * is listed here, either as a block he reads as its saved row (history absorbed it: the card reads
 * the stream, whose words are the same) or as one he never reads, which only neverReadBlocks may say.
 * A new place fails until it is placed; a never-read kind outside neverReadBlocks has nowhere to go.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** The body of `export function <name>` in `src` (to its closing brace at column 0). */
function body(src: string, name: string): string {
  const at = src.indexOf(`export function ${name}(`)
  expect(at, `${name} is gone`).toBeGreaterThanOrEqual(0)
  return src.slice(at, src.indexOf('\n}\n', at))
}

/** Each place computeRenderFilter hides a block, by its line, and why. */
const FILTER_HIDES: Record<string, string> = {
  'if (liveTail >= 0 && tailHasPersistedTwin(blocks[liveTail], messages, fullEv)) absorbed.add(liveTail);': 'read as its saved row: history holds the tail\'s whole text',
  'if (isRetryNotice(block) && block.uuid && fullEv.systemMsgIds.has(block.uuid)) absorbed.add(i);': 'read as its saved row: the retry notice\'s own system row',
  'for (const i of neverReadBlocks(blocks, { sentBackMsgIds: input.sentBackMsgIds })) absorbed.add(i);': 'never read: neverReadBlocks',
}

describe('what he never reads is one rule, for the chat and the live card (guard)', () => {
  const filter = read('web/src/stream/render-filter.ts')

  it('every place the chat\'s filter hides a block is placed', () => {
    const own = body(filter, 'computeRenderFilter')
    const hides = own.split('\n').map((l) => l.trim()).filter((l) => /\babsorbed\.add\(/.test(l))
    expect(hides, 'a new hide in computeRenderFilter: a block he reads as its saved row, or one he never reads (put that in neverReadBlocks)').toEqual(Object.keys(FILTER_HIDES))
    // The rest comes from history evidence alone (cache/promote-blocks.ts): blocks he reads as their saved rows.
    expect(own).toContain('computeAbsorbedIndices(')
  })

  it('the chat\'s last step (under a selection too) and the live card both ask neverReadBlocks, with the same inputs', () => {
    const chat = read('web/src/components/sessions/SessionChatHistory.tsx')
    expect(chat).toContain('withNeverRead(frozenHiddenBlocks, blocks, { sentBackMsgIds, held })')
    // Nothing else composes the chat's hidden set.
    const memo = chat.slice(chat.indexOf('const hiddenBlocks = useMemo('), chat.indexOf('const hiddenBlocks = useMemo(') + 300)
    expect(memo.match(/\b\w+Hidden\w*\(/g) ?? []).toEqual([])
    const card = read('web/src/components/org/card-stream.ts')
    expect(card).toContain('neverReadBlocks(st.blocks, { sentBackMsgIds: sentBackMsgIdsOf(sid), held: heldReplies(st.blocks, st.isStreaming, replyHoldScript()) })')
    expect(read('web/src/components/org/card-stream-model.ts')).toContain('!unshown.has(i)')
  })

  it('no second copy of a never-read kind outside the one rule', () => {
    const own = body(filter, 'computeRenderFilter')
    expect(own).not.toMatch(/replacesMsgId|sentBackBlockIndices|heldReplies/)
    for (const f of ['web/src/components/org/card-stream.ts', 'web/src/components/org/card-stream-model.ts']) {
      expect(read(f), f).not.toMatch(/replacesMsgId|sentBackBlockIndices\(/)
    }
  })
})
