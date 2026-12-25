/**
 * A task's Threads block a switch rewords after it was built (withCardRead, withNodeCloses, withSaid) carries a
 * version of its own words, so a running session is told the reworded lines: dueChanges skips a block
 * whose version the session already holds (instruction-diff.ts). Before, the reworded block kept the
 * version of the words it was built from, and a session that started with the switch off never heard it.
 */
import { describe, expect, it } from 'vitest'
import { reversioned, TASK_THREADS_LINE, TASK_THREADS_ONLY_LINE } from '../../../src/core/sessions/session-context.js'
import { withNodeCloses } from '../../../src/core/org/thread-node-close.js'
import { withCardRead } from '../../../src/core/org/thread-rules.js'
import { dueChanges, parseInstructions } from '../../../src/core/sessions/instruction-diff.js'

const versionOf = (block: string): string => /\((v[0-9a-f]{8})\)/.exec(block)![1]
/** Every form of the task block. */
const BLOCKS = [TASK_THREADS_LINE, TASK_THREADS_ONLY_LINE]

describe('a reworded Threads block gets a version of its own words', () => {
  it('unchanged words keep the version byte for byte', () => {
    for (const block of BLOCKS) expect(reversioned(block, block)).toBe(block)
  })

  it('text that is no versioned block is passed through as it is', () => {
    expect(reversioned('no version here\nline', 'other words')).toBe('other words')
  })

  it('node closes and the card read each reword every form, and each is versioned anew', () => {
    for (const block of BLOCKS) {
      for (const text of [withNodeCloses(block, true), withCardRead(block, true)]) {
        expect(text).not.toBe(block)
        const out = reversioned(block, text)
        expect(out).not.toContain(versionOf(block))
        // The same reworded words always get the same version.
        expect(reversioned(block, text)).toBe(out)
      }
    }
  })

  it('a session holding the block as built is told the reworded lines', () => {
    const block = TASK_THREADS_LINE
    const now = reversioned(block, withNodeCloses(block, true))
    const due = dueChanges(parseInstructions(now), parseInstructions(block), new Set(), {})
    expect(due?.blocks.length).toBe(1)
    // Without a new version the same rewording is skipped: the bug this fixes.
    const stale = withNodeCloses(block, true)
    expect(dueChanges(parseInstructions(stale), parseInstructions(block), new Set(), {})?.blocks.length ?? 0).toBe(0)
  })
})
