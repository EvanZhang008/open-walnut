/**
 * Prompt rules for messages between tasks and to the user (src/core/sessions/session-context.ts):
 *   - Main's and every lead's chat is read by the user whoever started the turn, so it is written
 *     in the user's reply language, also when a Walnut notice started the turn; messages to
 *     other tasks are in that language too.
 *   - A task answering another task's request sends its result only to that task, and letters
 *     the user only when the user asked it for a letter or report (otherwise finished work
 *     reaches the user twice, in a worker's letter and in Main's chat).
 * Both ride the default instructions, so a running session hears them through the instruction notice.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-org-messaging-rules'))

import { LEAD_NEWS_ONCE_LINE, MAIN_NEWS_ONCE_LINE, ONE_CAUSE_LINE, ORG_REPLY_LANGUAGE_LINE, WALNUT_PROMPT_MARK, defaultInstructions } from '../../../src/core/sessions/session-context.js'
import { instructionNoticeFor } from '../../../src/core/sessions/instruction-notice.js'

describe('the org messaging rules ride the default instructions', () => {
  it('Main and a lead write their chat in the user\'s language; a worker is not told so', () => {
    expect(ORG_REPLY_LANGUAGE_LINE).toMatch(/whoever started the turn/)
    // Messages to other tasks follow the user's language too, so the line must not name a fixed one.
    expect(ORG_REPLY_LANGUAGE_LINE).toMatch(/What you send to other tasks \(task_send, org_send, a reply\) is in it too/)
    expect(ORG_REPLY_LANGUAGE_LINE).not.toMatch(/English/)
    expect(defaultInstructions({ org_role: 'main', project: 'Main' })).toContain(ORG_REPLY_LANGUAGE_LINE.trim())
    expect(defaultInstructions({ org_role: 'lead', project: 'Walnut' })).toContain(ORG_REPLY_LANGUAGE_LINE.trim())
    expect(defaultInstructions({ project: 'Walnut' })).not.toContain(ORG_REPLY_LANGUAGE_LINE.trim())
  })

  it('every task answers a request to the asker alone', () => {
    for (const t of [{ project: 'Walnut' }, { org_role: 'lead', project: 'Walnut' }, { org_role: 'main', project: 'Main' }]) {
      const text = defaultInstructions(t)
      expect(text).toMatch(/Answering another task's request \(Main, a lead\): your result goes only to it, in your reply, and it tells the user/)
      expect(text).toMatch(/only if the user themself asked this task for a letter or report/)
    }
  })

  // If a lead passes a result to Main and also writes the whole summary in its own chat,
  // the user reads the same news twice, because Main posts it as well.
  it('news reaches the user once: a lead that passed a result up says one line, Main tells the user', () => {
    expect(LEAD_NEWS_ONCE_LINE).toMatch(/end your own turn with one line saying what you passed and to whom/)
    expect(LEAD_NEWS_ONCE_LINE).toMatch(/Tell the user directly only what only you know and they must act on/)
    expect(MAIN_NEWS_ONCE_LINE).toMatch(/a result a lead passes up to you is yours to tell/)
    const lead = defaultInstructions({ org_role: 'lead', project: 'Walnut' })
    const main = defaultInstructions({ org_role: 'main', project: 'Main' })
    expect(lead).toContain(LEAD_NEWS_ONCE_LINE.trim())
    expect(lead).not.toContain(MAIN_NEWS_ONCE_LINE.trim())
    expect(main).toContain(MAIN_NEWS_ONCE_LINE.trim())
    expect(main).not.toContain(LEAD_NEWS_ONCE_LINE.trim())
    expect(defaultInstructions({ project: 'Walnut' })).not.toMatch(/News reaches the user once/)
  })

  // A fault with one cause can show on several screens; giving it to each screen's builder
  // splits the work and leaves the cause unfixed.
  it('one fault in several places is one deliverable: Main and a lead give it to the task that owns the cause', () => {
    expect(ONE_CAUSE_LINE).toMatch(/One fault that shows in several places is one deliverable, its cause/)
    expect(ONE_CAUSE_LINE).toMatch(/not to each screen's builder/)
    expect(defaultInstructions({ org_role: 'lead', project: 'Walnut' })).toContain(ONE_CAUSE_LINE.trim())
    expect(defaultInstructions({ org_role: 'main', project: 'Main' })).toContain(ONE_CAUSE_LINE.trim())
    expect(defaultInstructions({ project: 'Walnut' })).not.toContain(ONE_CAUSE_LINE.trim())
  })

  it('a running lead and Main spawned before the rule hear it through the instruction notice', () => {
    for (const [task, line] of [
      [{ org_role: 'lead', project: 'Walnut' }, LEAD_NEWS_ONCE_LINE],
      [{ org_role: 'main', project: 'Main' }, MAIN_NEWS_ONCE_LINE],
      [{ org_role: 'lead', project: 'Walnut' }, ONE_CAUSE_LINE],
      [{ org_role: 'main', project: 'Main' }, ONE_CAUSE_LINE],
    ] as const) {
      const old = `${WALNUT_PROMPT_MARK}\n` + defaultInstructions(task).split('\n').filter((l) => l.trim() !== line.trim()).join('\n')
      const notice = instructionNoticeFor({ appliedAppendSystemPrompt: old } as never, task)
      expect(notice).toContain(line.trim())
      const current = `${WALNUT_PROMPT_MARK}\n` + defaultInstructions(task)
      expect(instructionNoticeFor({ appliedAppendSystemPrompt: current } as never, task)).toBeNull()
    }
  })
})

