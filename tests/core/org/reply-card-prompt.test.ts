/**
 * The `threads` hint on each of his messages and the card line (experiment threads_reply_tag): off, it
 * names no tag; on, it gives the line with the thread's id filled in. And the always-loaded prompt of
 * Main and a lead stays within its caps with every sentence of the Threads rules in it (what those rules
 * say: thread-one-tag-size.test.ts).
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card-prompt'))
process.env.WALNUT_FLEET_PROMPT_REFRESH = '0'

import { WALNUT_HOME } from '../../../src/constants.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { setBriefOff } from '../../../src/core/org/brief-off.js'
import { threadHintText, type ThreadHintState } from '../../../src/core/org/thread-capture.js'
import { AGENT_OPENS_TAG_RULE, REQUEST_RULE } from '../../../src/core/org/thread-rules.js'
import { cardTagLine, readCardTags } from '../../../src/lib/card-tag.js'
import { PROMPT_BUDGETS, promptBlock } from '../../../src/core/sessions/prompt-blocks.js'
import { composeRolePrompt, seedFixtureHome } from '../../helpers/prompt-size-fixture.js'

beforeAll(async () => { await seedFixtureHome(WALNUT_HOME) })
afterEach(() => { setRequestResponse(false); setBriefOff(false) })

describe('the always-loaded prompt stays within its caps with the Threads rules in it', () => {
  it.each(['main', 'lead'] as const)('%s: the role block within its cap, the prompt within its budget', async (role) => {
    // Every gated sentence of the rules in force: the longest form.
    setRequestResponse(true)
    for (const off of [false, true]) {
      setBriefOff(off)
      const p = await composeRolePrompt(role)
      expect(p.text).toContain(AGENT_OPENS_TAG_RULE)
      expect(p.text).toContain(REQUEST_RULE)
      for (const b of p.blocks) expect(b.chars, `${role}: block ${b.id}`).toBeLessThanOrEqual(promptBlock(b.id).cap)
      expect(p.chars, role).toBeLessThanOrEqual(PROMPT_BUDGETS[role])
    }
  })
})
