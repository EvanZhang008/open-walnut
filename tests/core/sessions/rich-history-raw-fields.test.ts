/**
 * The v1 rich history (readSessionRichHistory) is also what the control relay sends over the daemon
 * bridge to a cloud companion, which may be one build behind and have no filter: the producer never
 * hands out an assistant row's raw fields (src/lib/raw-reply.ts), whatever its rows hold.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-rich-history-raw-fields'))

const state = vi.hoisted(() => ({ cached: undefined as unknown[] | undefined }))
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>()
  return {
    ...actual,
    readSessionHistory: vi.fn(async () => state.cached),
    getCachedSessionHistory: vi.fn(() => state.cached),
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { readSessionRichHistory } from '../../../src/core/sessions/session-lifecycle.js'

describe('readSessionRichHistory', () => {
  beforeEach(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    await fs.mkdir(WALNUT_HOME, { recursive: true })
  })

  it('hands out no assistant row\'s raw fields, a user row\'s stay', async () => {
    await createSessionRecord('rich-raw-fields', '', 'p')
    state.cached = [
      { role: 'user', text: 'water the beds', rawText: 'water the beds + hint', timestamp: '2026-12-05T00:00:00Z' },
      { role: 'assistant', text: 'Watered.', rawTail: '\n<walnut-card thread="th-a1b2c3d4e5f6"/>', timestamp: '2026-12-05T00:00:01Z' },
      { role: 'assistant', text: 'Sorted.', rawText: '[v1] Sorted.', timestamp: '2026-12-05T00:00:02Z' },
    ]
    const res = await readSessionRichHistory('rich-raw-fields', 400)
    expect(res.messages).toHaveLength(3)
    expect(JSON.stringify(res.messages.slice(1))).not.toMatch(/rawText|rawTail/)
    expect(res.messages[0]).toHaveProperty('rawText', 'water the beds + hint')
  })
})
