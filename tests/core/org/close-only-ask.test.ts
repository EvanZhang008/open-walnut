/**
 * The word rule of src/core/org/close-only-ask.ts: an ask whose only question is whether to close the
 * task is read as no ask of his; anything else in it keeps it his (the safe side). Chinese as \u escapes.
 */
import { describe, it, expect } from 'vitest'
import { asksOnlyToClose } from '../../../src/core/org/close-only-ask.js'
import { closeRuleReadsPast } from '../../../src/core/org/close-only-ask.js'
import { NOT_THE_USERS_DECISION, userKindFromLine, userKindVerdict } from '../../../src/core/org/user-kind.js'
import { readStatusReport } from '../../../src/core/session-hooks/builtins.js'

const CLOSE = [
  'Shall I close this task?',
  'The answer is in. Shall I close this task?',
  'Close the task or keep it open?',
  'The trench is dug and the result is on the card. Should I mark this task complete?',
  'Is this task finished, can I close it?',
  // "The test has passed. Shall I close this task?"
  '\u6d4b\u8bd5\u5df2\u7ecf\u901a\u8fc7\u4e86\u3002\u8981\u5173\u95ed\u8fd9\u4e2a\u4efb\u52a1\u5417\uff1f',
  // "Can this task be marked complete?"
  '\u8fd9\u4e2a\u4efb\u52a1\u53ef\u4ee5\u6807\u8bb0\u4e3a\u5b8c\u6210\u5417\uff1f',
  // The short forms review r1 found read as his (2026-12-13).
  'Fix landed on main. Close this task?',
  'All tests pass. Shall I close this task?',
  'Shall I archive this task?',
  'The result is on the card; shall I close the task?',
  'Should I set this task to done?',
  'Do you want me to close this task?',
  // "Shall I close (guandiao, the spoken form) this task?"
  '\u8981\u6211\u5173\u6389\u8fd9\u4e2a\u4efb\u52a1\u5417\uff1f',
  // "Can the task be closed now?"
  '\u53ef\u4ee5\u5173\u95ed\u4efb\u52a1\u4e86\u5417\uff1f',
  // "This task is done, shall I close it?"
  '\u8fd9\u4e2a\u4efb\u52a1\u5b8c\u6210\u4e86\uff0c\u8981\u5173\u95ed\u5417\uff1f',
]
/**
 * Review r1's 13 real decisions read as close-only (r28-needs-r1-probe.ts), and its other probes:
 * the thing closed is named as something other than the task, or not at all ("it", "this"), and each keeps needs.
 */
const REVIEW_R1_DECISIONS = [
  'PR #12 is still open on his repo. Shall I close it?',
  'The staging stack is still running and costs money. Should I close this?',
  'Should I complete this purchase?',
  'Should I complete the transfer of this domain?',
  'Shall I finish the migration on this database?',
  'Close this VPC?',
  'Should I close the security group it opened?',
  'Should I close this thread?',
  'Shall I close this task, or do you want to try it yourself first?',
  // "Close this instance?" "Close this account?" "End this subscription?" "Close this cluster?"
  '\u8981\u5173\u95ed\u8fd9\u4e2a\u5b9e\u4f8b\u5417\uff1f',
  '\u8981\u5173\u95ed\u8fd9\u4e2a\u8d26\u6237\u5417\uff1f',
  '\u8981\u7ed3\u675f\u8fd9\u4e2a\u8ba2\u9605\u5417\uff1f',
  '\u8981\u5173\u95ed\u8fd9\u4e2a\u96c6\u7fa4\u5417\uff1f',
  'Should I close the AWS account?',
  'Close the PR on his repo?',
  'Delete the branch?',
  // Bare objects: never close-only, whatever they point at.
  'Can I mark it done?',
  'Done. Want me to wrap this up?',
  'OK to close?',
  'Should I close the security group this task opened?',
  'Shall I close this task and start on the fence?',
  // "Shall I close this task, or do you want to try it first?"
  '\u8981\u5173\u95ed\u8fd9\u4e2a\u4efb\u52a1\u5417\uff0c\u8fd8\u662f\u4f60\u60f3\u5148\u8bd5\u8bd5\uff1f',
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
  for (const ask of REVIEW_R1_DECISIONS) it(`a real decision keeps needs: ${JSON.stringify(ask)}`, () => expect(asksOnlyToClose(ask)).toBe(false))
})

describe('the turn-end line: the word rule reads past no kind but user_own (readStatusReport)', () => {
  const line = (ask: string, own: string) => `FOR_USER_STATE: needs-you\nFOR_USER_ASK: ${ask}\nFOR_USER_ASK_OWN: ${own}\nFOR_USER_ASK_KIND: single\nFOR_USER_ASK_OPTIONS: Buy it | Let it lapse\nFOR_USER_NOW: Renewal ready.\nFOR_USER_NEXT: You decide.`
  it('review r1 probe 2: a spending ask stays his, whatever its words', () => {
    const r = readStatusReport(line('The two-year domain renewal is in the cart, 30 dollars. Should I complete this purchase?', 'spending: it pays 30 dollars for the domain'))
    expect(r?.state).toBe('needs')
    expect(r?.kindless_ask).toBeUndefined()
  })
  for (const kind of ['spending', 'outward', 'credentials', 'permissions', 'cloud_delete', 'irreversible', 'user_info']) {
    it(`a close-only ask named ${kind} keeps needs`, () => {
      expect(closeRuleReadsPast(kind)).toBe(false)
      expect(readStatusReport(line('Shall I close this task?', `${kind}: the session says it is his for this reason`))?.state).toBe('needs')
    })
  }
  it('user_own or no kind: the close-only ask reads as no ask', () => {
    expect(readStatusReport(line('Shall I close this task?', 'user_own: it is his task, he decides when it ends'))?.kindless_ask).toBe(true)
    expect(readStatusReport(line('Shall I close this task?', 'none'))?.kindless_ask).toBe(true)
  })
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
  it('a thread card titled with another thing is about that thing (review r1: the account)', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: 'it closes his old staging account, irreversible', subject: 'Old staging account\nShall I close this task?', shown: { headlines: ['Old staging account', 'Shall I close this task?'], body: [] } })
    expect(!v.ok && v.message).not.toMatch(/task_complete/)
    const it2 = userKindVerdict({ user_kind: 'user_own', user_kind_why: 'it closes his old staging account, irreversible', subject: 'Old staging account\nShall I close it?', shown: { headlines: ['Old staging account', 'Shall I close it?'], body: [] } })
    expect(!it2.ok && it2.message).not.toMatch(/task_complete/)
  })
  it('a kind other than user_own is never read past at the explicit doors either', () => {
    const v = userKindVerdict({ user_kind: 'spending', user_kind_why: 'it pays for the domain renewal', subject: 'Shall I close this task?' })
    expect(!v.ok && v.message).not.toMatch(/task_complete/)
  })
  it('the rule says closing its own task is the session\'s, in the text the status question and the refusals carry', () => {
    expect(NOT_THE_USERS_DECISION).toMatch(/closing your own task too: task_complete/)
  })
  it('keeps the old verdict where no subject is passed (the turn-end line: readStatusReport judges the ask itself)', () => {
    expect(userKindFromLine(`user_own: ${why}`).ok).toBe(true)
  })
  it('his own earlier words cited for it let it through to the other checks', () => {
    const v = userKindVerdict({ user_kind: 'user_own', user_kind_why: why, user_kind_words: 'ask me before you close it', subject: 'Shall I close this task?' })
    expect(!v.ok && v.message).not.toMatch(/task_complete/)
  })
})

describe('every path that reads a status answer tells the session the same way', () => {
  // readStatusReport drops a close-only ask; the one telling is tellCloseAsk, in saveStatusAnswer, which
  // every stored answer passes through (applyStatusAnswer). A new reader that stores another way fails here.
  it('each file that calls readStatusReport stores its answer through applyStatusAnswer', async () => {
    const { execFileSync } = await import('node:child_process')
    const out = execFileSync('git', ['grep', '-l', 'readStatusReport(', '--', 'src'], { encoding: 'utf8' })
    const fs = await import('node:fs')
    const readers = out.split('\n').filter(Boolean).filter((f) => /readStatusReport\((?!report: string)/.test(fs.readFileSync(f, 'utf8').replace(/export function readStatusReport\(/, '')))
    expect(readers.sort()).toEqual(['src/core/session-hooks/builtins.ts', 'src/core/sessions/status-question.ts'])
    for (const f of readers) expect(fs.readFileSync(f, 'utf8')).toMatch(/applyStatusAnswer\(/)
    expect(fs.readFileSync('src/core/sessions/status-question.ts', 'utf8')).toMatch(/tellCloseAsk\(/)
  })
})
