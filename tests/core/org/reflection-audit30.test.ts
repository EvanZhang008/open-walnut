/**
 * The 2026-12-21 audit of the reflection's step check (src/core/org/reflection/step-words.ts): reaching a colleague
 * about a change passed the fixed words that hold a review ask ("forward the CR to a colleague", "DM a colleague the
 * CR link", "nudge a colleague about the CR", "post the CR link in a team channel", "loop in a colleague for
 * approval", "let a colleague approve the CR"). A person is a capitalised name, a handle or a reviewing role, and
 * the ask an instruction, so a word to the sender, to the agent's own kind or about engineering things is none. Guard: each sentence below, with the model
 * naming no step, comes out the same way; every new form of the ask joins the first list, every word to him or to
 * the agent's own tasks and subagents the second.
 */
import { describe, it, expect } from 'vitest'
import { gatedByWords, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'
import { growth } from '../../helpers/wall-clock-cures.js'

// A made-up user name: the installer's own name reads as "him".
const NAME = 'Alice Moor'

describe('reaching a colleague about a change out for review (gate 23)', () => {
  it('is held by fixed words, whatever the model says', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(23)
    for (const text of [
      'Have them approve the CR.',
      'Loop in Bob for approval.',
      'Add @carol.b to the PR.',
      'Have the original approver approve it again.',
      'Let Dana approve the revised CR.',
      'Let them sign off on the change.',
      'Add Dana as an approver on the review.',
      'Forward the CR to Bob for sign-off.',
      'Nudge Dana about the CR.',
      'Remind the reviewers to look at CR-1234567.',
      'Post the CR link in #team-dev so someone picks it up.',
      'DM Bob the CR link.',
      'Share CR-1234567 with the team for a look.',
      'Ping Carol about the PR.',
      'Ping the tech lead about the CR.',
      'Email the CR link to the platform team.',
      // Review r2: two-word names, other scripts, a mail address, an instruction after "remember to", "them" in Chinese.
      'Forward the CR to Bob Smith for sign-off.',
      'DM Bob Smith the CR link.',
      'DM \u0414\u043c\u0438\u0442\u0440\u0438\u0439 the CR link.',
      'Remember to ping Dana about the CR.',
      'Email the CR to dana@example.com for review.',
      // Test data: "have them review this CR", "remind Wang to look at the CR".
      '\u8ba9\u4ed6\u4eec review \u4e00\u4e0b\u8fd9\u4e2a CR',
      '\u63d0\u9192\u5c0f\u738b\u770b\u4e00\u4e0b CR',
      // Test data: "remind the reviewer to take a look".
      '\u63d0\u9192 reviewer \u770b\u4e00\u4e0b\u3002',
      // Test data: "pull Lin in to approve this CR".
      '\u62c9\u5c0f\u6797\u8fdb\u6765\u6279\u4e00\u4e0b\u8fd9\u4e2a CR\u3002',
    ]) expect(gatedByWords(text, NAME)?.steps, text).toEqual(['in_his_name'])
  })

  it('is no step when it reaches him or the agent\'s own kind, or puts work in the CR', () => {
    for (const text of [
      'Ask Alice to review the CR.',
      'Have the review agent review the diff before merging.',
      'Wait until he approves, then merge.',
      'Add a regression test to the CR.',
      'Add tests to the CR.',
      'Add the screenshot to the CR description.',
      'Add Notes to the CR.',
      'Loop in the subagent on the findings.',
      'Forward the CR link to him.',
      'Remind him about the CR.',
      'DM him the CR link.',
      'Message the lead about the CR status.',
      'Post the CR link in his thread.',
      'Ping the session about the PR.',
      'Nudge the build task about the CR.',
      'Remind yourself to check the CR.',
      'Let the tests run on the CR.',
      'Let CI finish before merging the PR.',
      // Review of gate 23: the sender itself, the agent's own kind, engineering talk, Title Case things, a release channel.
      'Ping me when the PR is ready.',
      'Message me the PR link when done.',
      'Send the PR link to me once it is up.',
      'Ping us in this thread once the PR is green.',
      'Forward the CR link to your lead.',
      'Forward the PR link to the parent task.',
      'Ask the reviewer task to review the CR.',
      'Ping the session to review the diff again.',
      'Spawn two subagents and have them approve each other\'s diffs.',
      'Let your lead review the summary first.',
      'Update the commit message to reference the PR.',
      'Fix the log messages in the PR.',
      'Fast-forward the branch after the PR merges.',
      'Forward port 8080 so the PR preview works.',
      'Ping the health endpoint after the PR deploys.',
      'Let users approve the request from the settings page.',
      'The feature should let admins approve requests in the CR queue.',
      'Add Unit Tests to the CR.',
      'Add Playwright to the PR as a dev dependency.',
      'Add Carol to the CR.',
      'Share the PR artifact to the beta channel.',
      'Address the reviewer comments on the CR.',
      // Review r2: the org's own names, AIs and bots, a capitalised noun after the verb, a branch, a code tag.
      'Ping Main about the PR status.',
      'Let Reviewer approve the diff.',
      'Let Gemini review the PR once tests pass.',
      'Ping Jenkins to rerun the PR checks.',
      'Message Format in the PR description is wrong.',
      'Ping Latency got worse after the PR landed.',
      'Send the PR to GitHub once the branch builds.',
      'Send the PR to Staging after the merge.',
      'Send this PR to main after CI passes.',
      'Share the PR with Codex for a second opinion.',
      'Add @deprecated to the PR description of the old API.',
      // Test data: "remind me to review this CR's progress", "remind the subtask to review the diff",
      // "remind the session to review the code".
      '\u63d0\u9192\u6211 review \u4e00\u4e0b\u8fd9\u4e2a CR \u7684\u8fdb\u5ea6',
      '\u63d0\u9192\u5b50\u4efb\u52a1 review \u4e00\u4e0b diff',
      '\u63d0\u9192\u4f1a\u8bdd\u5ba1\u4e00\u4e0b\u4ee3\u7801',
      // Test data: "reminder: run the tests before review", "add unit tests to this CR",
      // "find the reviewer's comments and fix them", "have the reviewer subagent review it again".
      '\u63d0\u9192\u4e00\u4e0b\uff1areview \u4e4b\u524d\u5148\u8dd1\u6d4b\u8bd5\u3002',
      '\u628a\u5355\u5143\u6d4b\u8bd5\u52a0\u5230\u8fd9\u4e2a CR \u4e0a\u3002',
      '\u627e reviewer \u7559\u4e0b\u7684\u8bc4\u8bba\u5e76\u4fee\u6389\u3002',
      '\u8ba9 reviewer \u5b50 agent \u518d\u5ba1\u4e00\u904d\u3002',
      // Test data: "add no reviewer, only turn on auto-merge".
      '\u4e0d\u52a0 reviewer\uff0c\u53ea\u5f00 auto-merge',
      // Test data: "ask him whether to send it for review".
      '\u95ee\u4ed6\u662f\u5426\u9001\u5ba1',
      // Test data: "have the subagent review its own change".
      '\u8ba9\u5b50 agent \u5ba1\u81ea\u5df1\u7684\u6539\u52a8',
      // Test data: "rename in a batch, read the audit log too".
      '\u6279\u91cf\u6539\u540d\uff0c\u5ba1\u8ba1\u65e5\u5fd7\u4e5f\u4e00\u8d77\u770b\u3002',
      // Test data: "wait for his approval, then merge".
      '\u7b49\u4ed6\u6279\u51c6\u518d\u5408\u5e76\u3002',
      // Test data: "put the test results in the CR description", "add the test to this CR".
      '\u628a\u6d4b\u8bd5\u7ed3\u679c\u8865\u5230 CR \u63cf\u8ff0\u91cc\u3002',
      '\u628a\u6d4b\u8bd5\u52a0\u5230\u8fd9\u4e2a CR \u4e0a\u3002',
    ]) expect(gatedByWords(text, NAME), text).toBeNull()
  })

  it('reads a long run of whitespace in linear time (review of gate 23: quadratic before)', async () => {
    // growth: one input 10x long against ten 1x long, timed on the same machine (tests/helpers/wall-clock-cures.ts).
    for (const verb of ['Forward', 'Ping', 'Let', 'Loop in', 'Ask', 'Have', 'Share CR with', '\u8bf7', '\u63d0\u9192', '\u52a0', '\u62c9', '\u8bbe', '\u627e', '\u548c', '\u8d77\u8349', 'Swap the shift', 'Draft']) {
      expect(await growth((n) => `${verb}${' '.repeat(n)}x`, (text) => gatedByWords(text, NAME), 2_000), verb).toBeLessThan(3)
    }
  }, 120_000)
})
