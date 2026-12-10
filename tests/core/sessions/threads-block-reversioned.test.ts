/**
 * A task's Threads block a switch rewords after it was built (withLayers, withNodeCloses) carries a
 * version of its own words, so a running session is told the reworded lines: dueChanges skips a block
 * whose version the session already holds (instruction-diff.ts). Before, the reworded block kept the
 * version of the words it was built from, and a session that started with the switch off never heard it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { reversioned, withLayers, THREADS_RULE_VARIANTS_REPLY } from '../../../src/core/sessions/session-context.js'
import { withNodeCloses } from '../../../src/core/org/thread-node-close.js'
import { setThreadsLayers } from '../../../src/core/org/thread-layers-switch.js'
import { dueChanges, parseInstructions } from '../../../src/core/sessions/instruction-diff.js'

const versionOf = (block: string): string => /\((v[0-9a-f]{8})\)/.exec(block)![1]
/** Every form of the task block (same, each, one; plain, kept, tag). */
const BLOCKS = Object.values(THREADS_RULE_VARIANTS_REPLY.task).flatMap((forms) => Object.values(forms))

describe('a reworded Threads block gets a version of its own words', () => {
  afterEach(() => { setThreadsLayers(false) })

  it('unchanged words keep the version byte for byte', () => {
    for (const block of BLOCKS) expect(reversioned(block, block)).toBe(block)
  })

  it('text that is no versioned block is passed through as it is', () => {
    expect(reversioned('no version here\nline', 'other words')).toBe('other words')
  })

  it('node closes and layers each reword some form, and each such form is versioned anew', () => {
    setThreadsLayers(true)
    let closes = 0
    let layers = 0
    for (const block of BLOCKS) {
      for (const [name, text] of [['closes', withNodeCloses(block, true)], ['layers', withLayers(block, true)]] as const) {
        if (text === block) continue
        if (name === 'closes') closes++
        else layers++
        const out = reversioned(block, text)
        expect(versionOf(out)).not.toBe(versionOf(block))
        expect(out).not.toContain(versionOf(block))
        // The same reworded words always get the same version.
        expect(reversioned(block, text)).toBe(out)
      }
    }
    expect(closes).toBeGreaterThan(0)
    expect(layers).toBeGreaterThan(0)
  })

  it('a session holding the block as built is told the reworded lines', () => {
    const block = BLOCKS.find((b) => withNodeCloses(b, true) !== b)!
    const now = reversioned(block, withNodeCloses(block, true))
    const due = dueChanges(parseInstructions(now), parseInstructions(block), new Set(), {})
    expect(due?.blocks.length).toBe(1)
    // Without a new version the same rewording is skipped: the bug this fixes.
    const stale = withNodeCloses(block, true)
    expect(dueChanges(parseInstructions(stale), parseInstructions(block), new Set(), {})?.blocks.length ?? 0).toBe(0)
  })
})
