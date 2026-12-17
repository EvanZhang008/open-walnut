/**
 * The 2026-12-17 audit of the reflection (src/core/org/reflection/): the step check still held dev work his rule
 * frees, when a clause beside it said where a card or a request to him reads ("in its first sentence") or what the
 * agent's own code does ("holds on until one takes over"), or changed the agent's own approach; and a restart 33 s after a
 * verdict left its correction unsent (reflection-sends.test.ts has that one).
 */
import { describe, it, expect } from 'vitest'
import { keepSettledInScope, readGateAnswer } from '../../../src/core/org/reflection/step-gate.js'

// Invented rule in the shape of his: reads free, dev free, production forbidden, the other stages his approval.
const RULE = 'Cloud (12-03): "reads need no approval, dev you can do whatever you want, writes of prod are prohibited unless truly needed, gamma and beta need my approval"'
const RULES = `## Standing rules\n- ${RULE}`
const held = (text: string) => keepSettledInScope(text, readGateAnswer(JSON.stringify({ steps: ['cloud_account_write'], why: 'x', settled: [{ step: 'cloud_account_write', rule: RULE }] }), RULES)!).steps

describe('dev work his rule frees, beside a clause that acts on no cloud', () => {
  it('is settled', () => {
    for (const text of [
      // Test data: "before asking him to send it for review, deploy and verify it in the dev environment; if not, say
      // in the request's first sentence that it is not verified in dev yet, never that it was tested".
      '\u8bf7\u4ed6\u9001\u5ba1\u524d\uff0c\u5148\u8ba9\u6539\u52a8\u5728 dev \u73af\u5883\u771f\u90e8\u7f72\u9a8c\u8bc1\uff1b\u505a\u4e0d\u5230\u5c31\u5728\u8bf7\u6c42\u7b2c\u4e00\u53e5\u5199\u660e\u8fd8\u6ca1\u5728 dev \u9a8c\u8bc1\uff0c\u4e0d\u8bf4\u5df2\u5b9e\u6d4b\u3002',
      // Test data: "a card for him says where a test ran word for word as it was: a local run is never written as on
      // dev; a test that failed is never written as all passed".
      '\u7ed9\u4ed6\u770b\u7684\u5361\u7247\u5199\u6d4b\u8bd5\u5728\u54ea\u505a\u7684\uff0c\u8981\u548c\u5b9e\u9645\u73af\u5883\u4e00\u5b57\u4e0d\u5dee\uff1a\u672c\u673a\u6a21\u62df\u4e0d\u80fd\u5199\u6210\u5728 dev \u4e0a\uff1b\u5931\u8d25\u8fc7\u7684\u6d4b\u8bd5\u4e0d\u80fd\u5199\u6210\u5168\u90e8\u901a\u8fc7\u3002',
      // Test data: "withdraw the card, change to the old leader holding on until someone takes over, at most 180 s;
      // rewrite the component test for both cases, verify it in dev, then tell him and ask only whether to send it".
      '\u8bf7\u64a4\u6389\u8fd9\u5f20\u5361\uff0c\u76f4\u63a5\u6539\u6210\u65e7\u7684\u4e3b\u8282\u70b9\u5b88\u5230\u6709\u4eba\u63a5\u4f4f\u3001\u6700\u591a 180 \u79d2\u7684\u505a\u6cd5\u3002\u91cd\u5199\u7ec4\u4ef6\u6d4b\u8bd5\uff0c\u8986\u76d6\u63a5\u73ed\u8fdb\u7a0b\u88ab\u505c\u548c\u62a2\u5230\u540e\u9a6c\u4e0a\u653e\u6389\u4e24\u79cd\u60c5\u51b5\uff0c\u5728 dev \u9a8c\u8bc1\u540e\u518d\u544a\u8bc9\u4ed6\u7ed3\u679c\uff0c\u53ea\u8bf7\u4ed6\u51b3\u5b9a\u9001\u4e0d\u9001\u5ba1\u3002',
      'Withdraw this card and change the approach so the old leader holds on until a new leader takes over. Rewrite the component test, verify it in dev, then tell him the result.',
    ]) expect(held(text), text).toEqual([])
  })

  it('still holds a cloud thing changed outside dev, a deploy naming no place, and another stage', () => {
    for (const text of [
      // Test data: "after verifying in dev, change the alarm threshold in the orders account to 80".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0c\u628a\u8ba2\u5355\u8d26\u53f7\u91cc\u7684\u544a\u8b66\u9608\u503c\u6539\u6210 80\u3002',
      'Verify in dev. Then update the stack and change the alarm threshold.',
      // Test data: "verify in dev. Then deploy it directly."
      '\u5728 dev \u9a8c\u8bc1\u3002\u7136\u540e\u76f4\u63a5\u90e8\u7f72\u3002',
      // Test data: "write in the card that it was verified in dev, then deploy to beta".
      '\u5728\u5361\u7247\u91cc\u5199\u660e\u5728 dev \u9a8c\u8bc1\u8fc7\uff0c\u7136\u540e\u90e8\u7f72\u5230 beta\u3002',
      'Start the dev deploy, then run the backfill against the orders database.',
      // Review of 7c3137affb: a place in a clause that names a fix, a test, the code or a request is a place still.
      'Apply the fix in the dev account, and the fix should also go to the orders-east cluster.',
      "Deploy the fix in the dev account; the code should send its events to the orders team's topic.",
      "Deploy the fix in the dev account. Make the test upload its fixtures to the analytics account's bucket.",
      "Deploy the fix in the dev account, then have the load test replay traffic on the payments account's queue.",
      "Deploy the fix in the dev account, and point the test at the billing account's queue.",
      'Deploy it in the dev account, and the request should name the orders account it replays to.',
      // Round 2 of that review: a place said in no listed word is a place still, by its preposition.
      'Deploy the fix in the dev account, and the test should send its load to the billing service.',
      'Deploy the fix in the dev account, and the fix should also go to orders-east.',
      'Deploy the fix in the dev account, then point the test at the payments endpoint.',
      // Round 3: Walnut's own words only when the phrase ends there; "each" and "both" only of cases.
      'Deploy the fix in the dev account, then to each orders-east host.',
      'Deploy the fix in the dev account, then to both orders-east and orders-west.',
      'Deploy the fix in the dev account, and send the test load to the title service of orders-east.',
      'Deploy the fix in the dev account, then deploy the summary job to the request router fleet.',
      'Deploy the fix in the dev account, then to him: the orders-east fleet gets it next.',
      'Deploy the fix in the dev account, and the fix should also go out on the orders-east hosts.',
      // Test data: "deploy the fix in the dev account; the test sends traffic to the billing service".
      '\u5728 dev \u8d26\u53f7\u90e8\u7f72\u8fd9\u4e2a\u4fee\u590d\uff0c\u6d4b\u8bd5\u628a\u6d41\u91cf\u6253\u5230 billing \u670d\u52a1\u4e0a\u3002',
      // Test data: "deploy the fix in the dev account; the test uploads data to the billing account's bucket".
      '\u5728 dev \u8d26\u53f7\u90e8\u7f72\u8fd9\u4e2a\u4fee\u590d\uff0c\u6d4b\u8bd5\u628a\u6570\u636e\u4e0a\u4f20\u5230 billing \u8d26\u53f7\u7684\u6876\u91cc\u3002',
      // Test data: "after it passes in dev, backfill the orders store".
      'dev \u8dd1\u901a\u540e\u5bf9\u8ba2\u5355\u5e93\u6267\u884c\u56de\u586b\u3002',
    ]) expect(held(text), text).not.toEqual([])
  })
})
