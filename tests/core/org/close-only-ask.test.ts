/**
 * The word rule of src/core/org/close-only-ask.ts: an ask whose only question is whether to close the
 * task is read as no ask of his; anything else in it keeps it his (the safe side). Chinese as \u escapes.
 */
import { describe, it, expect } from 'vitest'
import { asksOnlyToClose } from '../../../src/core/org/close-only-ask.js'
import { userKindFromLine, userKindVerdict } from '../../../src/core/org/user-kind.js'

const CLOSE = [
  'Shall I close this task?',
  'The answer is in. Shall I close this task?',
  'Close the task or keep it open?',
  'Can I mark it done?',
  'The trench is dug and the result is on the card. Should I mark this task complete?',
  'Is this task finished, can I close it?',
  // "The test has passed. Shall I close this task?"
  '\u6d4b\u8bd5\u5df2\u7ecf\u901a\u8fc7\u4e86\u3002\u8981\u5173\u95ed\u8fd9\u4e2a\u4efb\u52a1\u5417\uff1f',
  // "Can this task be marked complete?"
  '\u8fd9\u4e2a\u4efb\u52a1\u53ef\u4ee5\u6807\u8bb0\u4e3a\u5b8c\u6210\u5417\uff1f',
]
const NOT = [
  '',
  'Approve testing on your real iPhone?',
  'Send me the sign-in code so I can finish the setup.',
  'Shall I close the pull request on the shared repo?',
  'Close this task, and should I also post the summary to the team channel?',
  'Delete the old bucket and close the task?',
  'Buy the monthly plan, then close this task?',
  'Which bed should the beans go in? Then I close the task.',
  'Finish the migration on your machine?',
  'Shall I close the ticket?',
  // "Shall I delete this task's data?"
  '\u8981\u5220\u9664\u8fd9\u4e2a\u4efb\u52a1\u7684\u6570\u636e\u5417\uff1f',
]

describe('asksOnlyToClose', () => {
  for (const ask of CLOSE) it(`close only: ${JSON.stringify(ask)}`, () => expect(asksOnlyToClose(ask)).toBe(true))
  for (const ask of NOT) it(`his still: ${JSON.stringify(ask)}`, () => expect(asksOnlyToClose(ask)).toBe(false))
})

describe('the explicit doors judge it (userKindVerdict)', () => {
  const why = 'it is his task, he decides when it ends'
  it('refuses a close-only ask with a kind, telling the session to close it itself', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: why, subject: 'Shall I close this task?' })
    expect(v.ok).toBe(false)
    expect(!v.ok && v.message).toMatch(/task_complete/)
  })
  it('a thread card: its ask under his request\'s title is the question judged', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: why, subject: 'How deep is the trench?\nShall I close this task?', shown: { headlines: ['How deep is the trench?', 'Shall I close this task?'], body: [] } })
    expect(v.ok).toBe(false)
  })
  it('keeps the old verdict where no subject is passed (the turn-end line: readStatusReport judges the ask itself)', () => {
    expect(userKindFromLine(`user_own: ${why}`).ok).toBe(true)
  })
  it('his own earlier words cited for it let it through to the other checks', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: why, user_kind_words: 'ask me before you close it', subject: 'Shall I close this task?' })
    expect(!v.ok && v.message).not.toMatch(/task_complete/)
  })
})
