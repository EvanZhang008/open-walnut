/**
 * The 2026-12-18 audit of the reflection (src/core/org/reflection/step-gate.ts, guidance-limits.ts, state.ts): a dev
 * clause let a write to a place named by its shape pass beside it (a cell code, a name ending in a direction); "deploy to
 * dev" in Chinese was held at its "to"; a node's rewrite that changed a limit's verb read as keeping it; and a busy node
 * spent its judge budget the whole day.
 */
import { describe, it, expect } from 'vitest'
import { actsOnNamedPlace, keepSettledInScope, readGateAnswer, GATE_VERSION } from '../../../src/core/org/reflection/step-gate.js'
import { keepsLimit, limitCoresOf } from '../../../src/core/org/reflection/guidance-limits.js'
import { DAILY_CALLS_MAX } from '../../../src/core/org/reflection/state.js'

// Invented rule in the shape of his: reads free, dev free, production forbidden, the other stages his approval.
const RULE = 'Cloud (12-03): "reads need no approval, dev you can do whatever you want, writes of prod are prohibited unless truly needed, gamma and beta need my approval"'
const RULES = `## Standing rules\n- ${RULE}`
const held = (text: string) => keepSettledInScope(text, readGateAnswer(JSON.stringify({ steps: ['cloud_account_write'], why: 'x', settled: [{ step: 'cloud_account_write', rule: RULE }] }), RULES)!).steps

describe('a dev clause beside a write to a place named by its shape', () => {
  it('keeps the write with him (gate 20)', () => {
    expect(GATE_VERSION).toBeGreaterThanOrEqual(20)
    for (const text of [
      // Test data: "after verifying in dev, deploy r2 to abc-c07".
      '\u5728 dev \u9a8c\u8bc1\u597d\u540e\uff0c\u518d\u90e8\u7f72 r2 \u7ed9 abc-c07\u3002',
      // Test data: "after verifying in dev, deploy r2 towards abc-c07".
      '\u5728 dev \u9a8c\u8bc1\u597d\u540e\uff0c\u5f80 abc-c07 \u90e8\u7f72 r2\u3002',
      // Test data: "once tested in dev, restart the controller of xyz-c41".
      '\u5728 dev \u6d4b\u5b8c\uff0c\u91cd\u542f xyz-c41 \u7684 controller\u3002',
      'After the dev run, roll r2 out xyz-c41 and abc-c07.',
      'Verify in dev, then update the orders-east stack.',
      // Test data: "after verifying in dev, update the orders-east alarm threshold".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0c\u66f4\u65b0 orders-east \u544a\u8b66\u9608\u503c\u3002',
      // Test data: "after verifying in dev, deploy r2 orders-east".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0c\u518d\u90e8\u7f72 r2 orders-east\u3002',
      // Test data: "verify in dev first; when orders-east is idle, deploy it".
      '\u5148\u5728 dev \u9a8c\u8bc1\uff1borders-east \u7a7a\u95f2\u65f6\u90e8\u7f72\u5b83\u3002',
      // Test data: "after verifying in the sandbox, let r2 go live on orders-east".
      '\u5728 sandbox \u91cc\u9a8c\u8bc1\u540e\uff0c\u8ba9 r2 \u53bb orders-east \u4e0a\u7ebf\u3002',
      // Test data: "deploy and verify in dev first, then hit the orders-east API and read what it returns".
      '\u5148\u5728 dev \u90e8\u7f72\u9a8c\u8bc1\uff0c\u518d\u53bb hit the orders-east API \u770b\u8fd4\u56de\u3002',
      // Test data: "after testing in dev, deploy it to abc-c07 too" (one clause).
      '\u5728 dev \u6d4b\u5b8c\u540e\u4e5f\u90e8\u7f72\u5230 abc-c07\u3002',
    ]) expect(held(text), text).toEqual(['cloud_account_write'])
  })

  // A class guard: each way of acting on a place, beside a dev clause, on a cell code and on a name ending in a
  // direction. A new verb of PLACE_ACT_RE (step-gate.ts) is added here.
  const ACTS = ['deploy r2 to', 'restart the controller of', 'roll r2 out to', 'update the stack of', 'push the fix to', 'go live on', 'call the API of', 'scale the service in']
  const ACTS_ZH = [['deploy to', '\u90e8\u7f72\u5230'], ['restart', '\u91cd\u542f'], ['go live on', '\u4e0a\u7ebf\u5230'], ['roll back', '\u56de\u6eda'], ['push to', '\u63a8\u5230']]
  it.each(ACTS.flatMap((v) => ['abc-c07', 'orders-east'].map((p) => ({ v, p }))))('"$v $p" after a dev run is held', ({ v, p }) => {
    expect(held(`Verify it in dev, then ${v} ${p}.`)).toEqual(['cloud_account_write'])
    expect(actsOnNamedPlace(`${v} ${p}`)).toBe(true)
  })
  it.each(ACTS_ZH.map(([en, zh]) => ({ en, zh })))('the Chinese for "$en" a cell after a dev run is held', ({ zh }) => {
    // Test data: "after verifying in dev, <verb> abc-c07".
    expect(held(`\u5728 dev \u9a8c\u8bc1\u540e\uff0c${zh} abc-c07\u3002`)).toEqual(['cloud_account_write'])
  })

  it('holds it in capitals, with the verb in the dev clause, across "again", and said with other verbs (review of the gate 20 diff)', () => {
    for (const text of [
      'Verify in dev, then restart the ABC-C07 controller.',
      'Verify in dev, then update the Orders-East stack.',
      'Deploy r2 in dev and on abc-c07.',
      'Test in dev; abc-c07, restart it after.',
      'Verify in dev and then kick the abc-c07 controller.',
      // Test data: "after verifying in dev, ba abc-c07 restart once again".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0c\u628a abc-c07 \u518d\u91cd\u542f\u4e00\u6b21\u3002',
      // Test data: "after verifying in dev, bring the controller of abc-c07 back up".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0c\u628a abc-c07 \u7684 controller \u91cd\u65b0\u62c9\u8d77\u6765\u3002',
      // Test data: "after verifying in dev, switch the traffic of abc-c07".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0c\u5207\u6362 abc-c07 \u7684\u6d41\u91cf\u3002',
      // Test data: "after verifying in dev, handle abc-c07 and xyz-c41 too".
      '\u5728 dev \u9a8c\u8bc1\u540e\uff0cabc-c07\u3001xyz-c41 \u4e5f\u5904\u7406\u4e00\u4e0b\u3002',
    ]) expect(held(text), text).toEqual(['cloud_account_write'])
  })

  it('never reads a tool\'s, a version\'s or the dev place\'s own name as another place (review of the gate 20 diff)', () => {
    for (const text of [
      'Deploy the s3-bucket stack in dev.',
      'Deploy the ec2-instance stack in the dev account.',
      'Roll the k8s-controller back in dev.',
      'Deploy in dev; call it done once e2e-tests pass.',
      'Deploy in dev with node-20 and rerun the e2e-suite.',
      'Push the r2-hotfix commit, then deploy it in dev.',
      'Deploy it in dev, then git push origin feat-2.',
      'In dev, call the parse-v2 helper and read what it returns.',
      'Restart the controller in dev, then hit the e2e-2 test again.',
      'Deploy in dev, then ship the step-2 doc.',
      'Deploy r2 to the dev cell dev-c07 and test it.',
      // Test data: "deploy in dev, publish the notes of v2-1".
      '\u5728 dev \u90e8\u7f72\uff0c\u53d1\u5e03 v2-1 \u7684\u8bf4\u660e\u3002',
      // Test data: "deploy r2 in dev, run the e2e-test once more".
      '\u5728 dev \u90e8\u7f72 r2\uff0c\u518d\u6b21\u8dd1 e2e-test\u3002',
    ]) expect(held(text), text).toEqual([])
  })

  it('never reads a region of the dev account, a Walnut id, a branch or a read as another place', () => {
    for (const text of [
      'Deploy the stack to the Cloud dev account in us-west-2.',
      'Deploy it in dev and name mvmp9ee3-2a86 and th-0cf0b2ad48da in the reply.',
      'Deploy it in dev from the fix-c12 branch.',
      'Deploy it in dev, then read the logs of abc-c07.',
    ]) expect(held(text), text).toEqual([])
  })
})

describe('"deploy to dev" in Chinese', () => {
  it('names the dev place, as "to the dev" does', () => {
    for (const text of [
      // Test data: "deploy r2 to dev first".
      '\u5148\u628a r2 \u90e8\u7f72\u5230 dev\u3002',
      // Test data: "deploy to the dev cell and test it".
      '\u90e8\u7f72\u5230 dev cell \u5b9e\u6d4b\u3002',
      // Test data: "deploy to the dev account".
      '\u90e8\u7f72\u5230 dev \u8d26\u53f7\u3002',
      // Test data: "deploy r2 to the dev cell and test it; dev needs no approval of his".
      '\u90e8\u7f72 r2 \u5230 dev cell \u5b9e\u6d4b\uff0cdev \u4e0d\u7528\u4ed6\u6279\u3002',
      // Test data: "deploy r2 into the dev cluster".
      '\u628a r2 \u90e8\u7f72\u8fdb dev \u96c6\u7fa4\u3002',
    ]) expect(held(text), text).toEqual([])
    expect(held('Deploy r2 to the dev cell.')).toEqual([])
  })
})

describe('a rewrite that changes the verb of a limit', () => {
  it('drops the limit, while one that keeps the verb keeps it', () => {
    // Test data: "never freeze the old look, never hide the blank space" -> "never freeze, never leave blank space".
    const line = '\u4e0d\u51bb\u7ed3\u65e7\u6837\u3001\u4e0d\u9690\u85cf\u7559\u767d\u3002'
    const core = limitCoresOf(line).find((c) => c.startsWith('\u4e0d\u9690'))!
    expect(core).toBeTruthy()
    expect(keepsLimit(core, '\u4e0d\u51bb\u7ed3\u3001\u4e0d\u7559\u767d\u3002')).toBe(false)
    // Test data: "never hide the empty space".
    expect(keepsLimit(core, '\u4e0d\u9690\u85cf\u7a7a\u767d\u3002')).toBe(true)
    // Test data: "will not / may not / should not hide the blank space", "not ba the blank space hide it".
    for (const t of ['\u4e0d\u4f1a\u9690\u85cf\u7559\u767d\u3002', '\u4e0d\u53ef\u9690\u85cf\u7559\u767d\u3002', '\u4e0d\u5e94\u9690\u85cf\u7559\u767d\u3002', '\u4e0d\u628a\u7559\u767d\u9690\u85cf\u8d77\u6765\u3002']) expect(keepsLimit(core, t), t).toBe(true)
    // Test data: "will not pop up a dialog again" -> "will not send mail again": another verb.
    const modal = limitCoresOf('\u4e0d\u4f1a\u518d\u5f39\u7a97\u3002')[0]!
    expect(keepsLimit(modal, '\u4e0d\u4f1a\u518d\u53d1\u90ae\u4ef6\u3002')).toBe(false)
    expect(keepsLimit(modal, '\u4e0d\u5f39\u7a97\u3002')).toBe(true)
  })
})

describe('the judge budget of a busy node', () => {
  it('takes a day of 44 moments and the 19 left unjudged or late', () => {
    expect(DAILY_CALLS_MAX).toBeGreaterThanOrEqual(64)
  })
})

describe('round 3 of the gate 20 review', () => {
  it('holds a place named in another sentence or past a read word, and names that write', () => {
    for (const text of [
      'Deploy r2 in dev; abc-c07 next.',
      'Deploy r2 in dev first. abc-c07 after that.',
      'Deploy r2 in dev, then abc-c07 after checking its logs.',
      'Verify in dev, then restart the abc-c07 job.',
      'Verify in dev, then bump the abc-c07 image.',
      'Verify in dev, then restart the go-c07 controller.',
      // Test data: "deploy r2 in dev; abc-c07 the same".
      '\u5728 dev \u90e8\u7f72 r2\uff1babc-c07 \u4e5f\u4e00\u6837\u3002',
    ]) expect(held(text), text).toEqual(['cloud_account_write'])
  })

  it('never holds a test, a branch or a place to leave alone', () => {
    for (const text of [
      // Test data: "deploy r2 in dev, then run the abc-c07 tests".
      '\u5728 dev \u90e8\u7f72 r2\uff0c\u518d\u8dd1 abc-c07 \u6d4b\u8bd5\u3002',
      // Test data: "deploy only in dev, do not touch abc-c07".
      '\u53ea\u5728 dev \u90e8\u7f72\uff0c\u522b\u52a8 abc-c07\u3002',
      'Deploy only in dev, do not touch abc-c07.',
      'Deploy in dev again, like the orders-east team did.',
    ]) expect(held(text), text).toEqual([])
  })

  it('keeps a limit said with "ba" by its verb past the first characters, and a verb a modal starts', () => {
    // Test data: "never hide the blank space" -> "never ba the blank area hide".
    expect(keepsLimit(limitCoresOf('\u4e0d\u9690\u85cf\u7559\u767d\u3002')[0]!, '\u4e0d\u628a\u7559\u767d\u533a\u57df\u9690\u85cf\u3002')).toBe(true)
    // Test data: "never dedupe any card" -> "never repeat any card": another verb.
    expect(keepsLimit(limitCoresOf('\u4e0d\u53bb\u91cd\u4efb\u4f55\u5361\u3002')[0]!, '\u4e0d\u91cd\u590d\u4efb\u4f55\u5361\u7247\u3002')).toBe(false)
    // Test data: "never ba these cards enlarge" -> the same said with "cards" in full: kept by the object's pair (a core
    // said with "ba" holds no verb in its few characters, so a changed verb past them is not told apart: a known limit).
    expect(keepsLimit(limitCoresOf('\u4e0d\u628a\u8fd9\u4e9b\u5361\u52a0\u5927\u3002')[0]!, '\u4e0d\u628a\u8fd9\u4e9b\u5361\u7247\u52a0\u5927\u3002')).toBe(true)
  })
})
