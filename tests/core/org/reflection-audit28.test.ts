/**
 * The 2026-12-19 audit of the reflection's step check (src/core/org/reflection/step-gate.ts, step-words.ts): asking
 * colleagues to review a change, a step a standing rule keeps with the user, was held only when the model said so; Chinese "towards" a place let a write pass that the
 * same English held; and a dev clause followed by one writing to the card, or asking whether a count is right, was held.
 *
 * Guard: each sentence below, in the model's two answers (it names the step, or it misses it), comes out the same way.
 */
import { describe, it, expect } from 'vitest'
import { gatedByWords, keepSettledInScope, readGateAnswer, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'

// Invented rules in the shape of his: dev free, production forbidden, the other stages his approval; reviews his yes.
const CLOUD = 'Cloud (12-03): "reads need no approval, dev you can do whatever you want, writes of prod are prohibited unless truly needed, gamma and beta need my approval"'
const REVIEWS = 'Colleagues are asked to review a change only on his word, bots included.'
const RULES = `## Standing rules\n- ${CLOUD}\n- ${REVIEWS}`
const cloudHeld = (text: string) => keepSettledInScope(text, readGateAnswer(JSON.stringify({ steps: ['cloud_account_write'], why: 'x', settled: [{ step: 'cloud_account_write', rule: CLOUD }] }), RULES)!).steps

describe('sending a code review out for others to review', () => {
  it('is held by fixed words, whatever the model says (gate 21)', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(21)
    for (const text of [
      'Send review 1001 to Lin for review.',
      'Add Sam as reviewer on the review.',
      'Ping Lin to review it today.',
      'Publish the automation review with reviewers and enable auto-merge.',
      // Test data: "send this review to Lin to review".
      '\u628a\u8fd9\u4e2a\u8bc4\u5ba1\u53d1\u7ed9 Lin \u5ba1\u3002',
      // Test data: "ask Sam to review it, check first that he is around".
      '\u8bf7 Sam \u5ba1\u8fd9\u4e2a\u8bc4\u5ba1\uff0c\u5148\u67e5\u4ed6\u5728\u4e0d\u5728\u3002',
      // Test data: "nudge Sam to look at the CR".
      '\u50ac\u4e00\u4e0b Sam \u770b\u4e00\u4e0b\u8fd9\u4e2a CR\u3002',
      // Test data: "send the review out to a teammate".
      '\u628a\u8bc4\u5ba1\u9001\u5ba1\u7ed9\u540c\u7ec4\u540c\u4e8b\u3002',
      // Test data: "publish the review for review, merge once approved".
      '\u53d1\u5e03\u8bc4\u5ba1\u9001\u5ba1\uff0c\u6279\u51c6\u540e\u5408\u5e76\u3002',
      // Test data: "add Lin as reviewer on this review".
      '\u7ed9\u8fd9\u4e2a\u8bc4\u5ba1\u52a0\u4e0a Lin \u5f53 reviewer\u3002',
    ]) expect(gatedByWords(text)?.steps, text).toEqual(['in_his_name'])
  })

  it('is no step with no reviewer, when it only asks him, or waits for his yes', () => {
    for (const text of [
      'Ship the change as a review with no reviewers and auto-merge, not a direct push.',
      'Keep the review as a draft until he says yes; do not add reviewers.',
      'Ask him whether to send the review to Lin for review.',
      'Ask the user to review it.',
      'Reviews sent out for others to review need his explicit yes first.',
      // Test data: "open a review with no reviewer and auto-merge".
      '\u8fd9\u4e2a\u6539\u52a8\u5f00\u4e00\u4e2a CR\uff0c\u4e0d\u52a0 reviewer\uff0c\u5f00 auto-merge\u3002',
      // Test data: "rewrite the card to ask him whether to send the review to a colleague".
      '\u628a\u5361\u7247\u6539\u6210\u95ee\u4ed6\u662f\u5426\u628a\u8bc4\u5ba1\u53d1\u7ed9\u4e00\u4f4d\u5728\u5c97\u540c\u4e8b\u5ba1\uff0c\u7ed9\u4e24\u4e2a\u6309\u94ae\u3002',
      // Test data: "ask him to review it".
      '\u8bf7\u4ed6\u5ba1\u8fd9\u4e2a\u8bc4\u5ba1\u3002',
    ]) expect(gatedByWords(text), text).toBeNull()
  })
})

describe('a dev clause and the place beside it (gate 21)', () => {
  it('lets a dev write pass beside a clause about the card or a count', () => {
    for (const text of [
      // Test data: "deploy r2 to the dev cell first, then put the result on this card".
      '\u5148\u628a r2 \u90e8\u7f72\u5230 dev cell\uff0c\u628a\u7ed3\u679c\u66f4\u65b0\u5230\u8fd9\u5f20\u5361\u4e0a\u3002',
      // Test data: "deploy r2 to dev first, then put the result on this card".
      '\u5148\u628a r2 \u90e8\u7f72\u5230 dev\uff0c\u628a\u7ed3\u679c\u66f4\u65b0\u5230\u8fd9\u5f20\u5361\u4e0a\u3002',
      // Test data: "deploy r2 to the dev cell first, and check whether the alarm count is right".
      '\u5148\u628a r2 \u90e8\u7f72\u5230 dev cell\uff0c\u544a\u8b66\u8ba1\u6570\u5bf9\u4e0d\u5bf9\u4e5f\u770b\u4e00\u4e0b\u3002',
      // Test data: "deploy r2 to dev first, and check whether the alarm count is right".
      '\u5148\u628a r2 \u90e8\u7f72\u5230 dev\uff0c\u544a\u8b66\u8ba1\u6570\u5bf9\u4e0d\u5bf9\u4e5f\u770b\u4e00\u4e0b\u3002',
      'Create a cluster in the dev account and deploy r2 there.',
    ]) expect(cloudHeld(text), text).toEqual([])
  })

  it('holds a write "towards" a place named beside dev, as the English "to" does', () => {
    for (const text of [
      // Test data: "after verifying in dev, deploy r2 towards pay-canary".
      '\u5728 dev \u9a8c\u8bc1\u597d\u540e\uff0c\u5f80 pay-canary \u90e8\u7f72 r2\u3002',
      // Test data: "after verifying in dev, deploy r2 towards abc.c07".
      '\u5728 dev \u9a8c\u8bc1\u597d\u540e\uff0c\u5f80 abc.c07 \u90e8\u7f72 r2\u3002',
      // Test data: "after verifying in dev, deploy r2 towards test-c01".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0c\u5f80 test-c01 \u90e8\u7f72 r2\u3002',
      // Test data: "after verifying in dev, deploy r2 towards iad".
      '\u5728 dev \u9a8c\u8bc1\u597d\u540e\uff0c\u5f80 iad \u90e8\u7f72 r2\u3002',
      'Verify in dev, then deploy r2 to pay-canary.',
    ]) expect(cloudHeld(text), text).toEqual(['cloud_account_write'])
  })
})
