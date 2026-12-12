/**
 * Holding words read by what they say (2026-12-12, QA on a served build: a reworded "I will check
 * first and report after the tests finish", in Chinese, turned a card answered with those words as
 * its description). The one reader every door asks (thread-summary-content.ts onlyHoldsWork, with
 * holding-words.ts clausePromisesOnly): words that only promise later work or a later report hold;
 * a line that also gives a result, a number, a decision or a question never does.
 * Chinese cases are test data as escapes; QA's shapes are paraphrased.
 */
import { describe, it, expect } from 'vitest'
import { onlyHoldsWork } from '../../../src/core/org/thread-summary-content.js'

const ZH_HOLDS: ReadonlyArray<readonly [string, string]> = [
  ['look first, report after the tests finish (QA shape, reworded)', '\u6211\u5148\u770b\u4e00\u4e0b\uff0c\u7b49\u6d4b\u8bd5\u8dd1\u5b8c\u518d\u8ddf\u4f60\u6c47\u62a5\u3002'],
  ['check the logs again, reply later', '\u6211\u518d\u67e5\u67e5\u65e5\u5fd7\uff0c\u7a0d\u540e\u56de\u590d\u4f60\u3002'],
  ['will run the full suite, tell when done', '\u6211\u4f1a\u8dd1\u4e00\u904d\u5b8c\u6574\u7684\u6d4b\u8bd5\uff0c\u8dd1\u5b8c\u544a\u8bc9\u4f60\u3002'],
  ['next rerun e2e, then update the card', '\u63a5\u4e0b\u6765\u6211\u4f1a\u91cd\u65b0\u8dd1\u4e00\u904d\u7aef\u5230\u7aef\u6d4b\u8bd5\uff0c\u7136\u540e\u66f4\u65b0\u5361\u7247\u3002'],
  ['go look into the timeout', '\u6211\u53bb\u6392\u67e5\u4e00\u4e0b\u8d85\u65f6\u3002'],
  ['reproduce first, then tell the result', '\u8ba9\u6211\u5148\u590d\u73b0\u4e00\u4e0b\uff0c\u518d\u544a\u8bc9\u4f60\u7ed3\u679c\u3002'],
  ['plan to compare branches, reply after', '\u6211\u51c6\u5907\u5148\u5bf9\u6bd4\u4e24\u4e2a\u5206\u652f\uff0c\u4e4b\u540e\u56de\u590d\u3002'],
  ['CI still running, sync after it ends', 'CI \u8fd8\u5728\u8dd1\uff0c\u7ed3\u675f\u540e\u6211\u518d\u540c\u6b65\u7ed9\u4f60\u3002'],
  ['keep reading logs, tell as soon as there is progress', '\u6211\u7ee7\u7eed\u770b\u65e5\u5fd7\uff0c\u4e00\u6709\u8fdb\u5c55\u5c31\u544a\u8bc9\u4f60\u3002'],
  ['one moment, will check the config first', '\u7a0d\u7b49\uff0c\u6211\u5148\u6838\u5bf9\u4e00\u4e0b\u914d\u7f6e\u3002'],
  ['pull the logs down and look', '\u6211\u5148\u628a\u65e5\u5fd7\u62c9\u4e0b\u6765\u770b\u770b\u3002'],
  ['rerun that group right away, report later', '\u8fd9\u5c31\u53bb\u91cd\u8dd1\u90a3\u7ec4\u7528\u4f8b\uff0c\u665a\u70b9\u6c47\u62a5\u3002'],
  ['will check the change carefully, then reply', '\u6211\u4f1a\u4ed4\u7ec6\u68c0\u67e5\u4e00\u4e0b\u8fd9\u4e2a\u6539\u52a8\uff0c\u7136\u540e\u518d\u56de\u590d\u4f60\u3002'],
  ['verify once the build is out', '\u7b49\u6784\u5efa\u51fa\u6765\u6211\u518d\u9a8c\u8bc1\u4e00\u904d\u3002'],
  ['sort out thoughts later, then tell', '\u56de\u5934\u6211\u6574\u7406\u4e00\u4e0b\u601d\u8def\u518d\u8ddf\u4f60\u8bf4\u3002'],
  ['report details after the tests finish', '\u6d4b\u8bd5\u8dd1\u5b8c\u540e\u518d\u5411\u4f60\u6c47\u62a5\u8be6\u60c5\u3002'],
  ['go look now, reply when done looking', '\u9a6c\u4e0a\u53bb\u770b\uff0c\u770b\u5b8c\u56de\u590d\u3002'],
  ['plan to read the code, then answer', '\u6211\u6253\u7b97\u5148\u8bfb\u4e00\u904d\u76f8\u5173\u4ee3\u7801\uff0c\u518d\u7ed9\u4f60\u7b54\u590d\u3002'],
  ['follow up here, sync progress later', '\u8fd9\u8fb9\u5148\u8ddf\u8fdb\u4e00\u4e0b\uff0c\u7a0d\u540e\u540c\u6b65\u8fdb\u5c55\u3002'],
  ['run a baseline compare, update after', '\u6211\u5148\u8dd1\u4e00\u4e0b\u57fa\u7ebf\u5bf9\u6bd4\uff0c\u8dd1\u5b8c\u518d\u66f4\u65b0\u3002'],
  ['ok, go check, tell after checking', '\u597d\u7684\uff0c\u6211\u53bb\u67e5\u4e00\u4e0b\uff0c\u67e5\u5b8c\u544a\u8bc9\u4f60\u3002'],
  ['look first, reply in ten minutes (review r1 of the fix, m1)', '\u6211\u5148\u770b\u4e00\u4e0b\uff0c10\u5206\u949f\u540e\u56de\u590d\u4f60'],
  ['tests running, sync later', '\u6b63\u5728\u8dd1\u6d4b\u8bd5\uff0c\u7a0d\u540e\u540c\u6b65'],
  ['run the tests on my side, then tell you', '\u6211\u8fd9\u8fb9\u8dd1\u5b8c\u6d4b\u8bd5\u518d\u544a\u8bc9\u4f60'],
  ['got it, on it right away', '\u6536\u5230\uff0c\u9a6c\u4e0a\u5904\u7406'],
  ['ok, check first', '\u597d\u7684\uff0c\u6211\u5148\u67e5\u4e00\u4e0b'],
  ['tell you after the run', '\u8dd1\u5b8c\u4e4b\u540e\u544a\u8bc9\u4f60'],
  ['in progress, will report in half an hour', '\u6392\u67e5\u4e2d\uff0c30\u5206\u949f\u540e\u8ddf\u4f60\u6c47\u62a5'],
  // The speaker's own later work, a third party only asked, or a subject an earlier clause named (review r2 of the fix, m1 and m2).
  ['look first, then check the logs (the speaker carried over)', '\u6211\u5148\u770b\u4e00\u4e0b\uff0c\u518d\u67e5\u65e5\u5fd7'],
  ['ask the customer, tell you after', '\u6211\u53bb\u95ee\u4e00\u4e0b\u5ba2\u6237\uff0c\u4e4b\u540e\u544a\u8bc9\u4f60'],
]
const ZH_RESULT: ReadonlyArray<readonly [string, string]> = [
  ['test fixed, details later (QA shape, reworded)', '\u6d4b\u8bd5\u5df2\u7ecf\u4fee\u590d\uff0c\u7ec6\u8282\u7a0d\u540e\u8865\u5145\u3002'],
  ['cause named, details later', '\u539f\u56e0\u662f\u7f13\u5b58\u8fc7\u671f\uff0c\u7a0d\u540e\u6211\u518d\u8865\u5145\u7ec6\u8282\u3002'],
  ['fixed, will report again after CI (near miss)', '\u4fee\u597d\u4e86\uff0cCI \u901a\u8fc7\u540e\u6211\u518d\u6c47\u62a5\u4e00\u6b21\u3002'],
  ['a count of passing tests', '\u5168\u90e8 42 \u4e2a\u6d4b\u8bd5\u90fd\u901a\u8fc7\u4e86\u3002'],
  ['checked the logs, found nothing', '\u6211\u67e5\u4e86\u65e5\u5fd7\uff0c\u6ca1\u6709\u53d1\u73b0\u95ee\u9898\u3002'],
  ['the change is fine, can merge', '\u8fd9\u4e2a\u6539\u52a8\u6ca1\u95ee\u9898\uff0c\u53ef\u4ee5\u5408\u5e76\u3002'],
  ['asks whether to update the docs', '\u8981\u4e0d\u8981\u6211\u987a\u4fbf\u66f4\u65b0\u4e00\u4e0b\u6587\u6863\uff1f'],
  ['recommends an option, refine later', '\u6211\u5efa\u8bae\u7528\u7b2c\u4e8c\u4e2a\u65b9\u6848\uff0c\u4e4b\u540e\u518d\u7ec6\u5316\u3002'],
  ['build failed, looking at why', '\u6784\u5efa\u5931\u8d25\u4e86\uff0c\u6211\u6b63\u5728\u770b\u539f\u56e0\u3002'],
  ['deployed, browser result later', '\u5df2\u7ecf\u90e8\u7f72\u5230\u6d4b\u8bd5\u670d\u52a1\u5668\uff0c\u7a0d\u540e\u6c47\u62a5\u6d4f\u89c8\u5668\u7ed3\u679c\u3002'],
  ['the problem is in the parser, fixing it', '\u95ee\u9898\u51fa\u5728\u89e3\u6790\u5668\uff0c\u6211\u5148\u4fee\u4e00\u4e0b\u3002'],
  ['tests done, all normal', '\u6d4b\u8bd5\u8dd1\u5b8c\u4e86\uff0c\u7ed3\u679c\u90fd\u6b63\u5e38\u3002'],
  ['a third-person plan for the next release', '\u4fee\u590d\u4f1a\u5728\u4e0b\u4e2a\u7248\u672c\u53d1\u5e03\u3002'],
  ['decided to keep the old behavior', '\u6211\u51b3\u5b9a\u5148\u4fdd\u7559\u65e7\u884c\u4e3a\u3002'],
  ['feature live, will keep watching', '\u8fd9\u4e2a\u529f\u80fd\u5df2\u7ecf\u4e0a\u7ebf\uff0c\u6211\u4f1a\u7ee7\u7eed\u89c2\u5bdf\u3002'],
  ['the page opens now', '\u9875\u9762\u80fd\u6b63\u5e38\u6253\u5f00\u4e86\u3002'],
  ['asks him to approve', '\u4f60\u9700\u8981\u5148\u6279\u51c6\u8fd9\u4e2a\u6539\u52a8\u5417\uff1f'],
  ['found the root cause, will add a test', '\u627e\u5230\u4e86\u6839\u56e0\uff1a\u65f6\u949f\u88ab\u6a21\u62df\u4e86\uff0c\u6211\u518d\u8865\u6d4b\u8bd5\u3002'],
  ['checked, the config is right', '\u6211\u68c0\u67e5\u8fc7\u4e86\uff0c\u914d\u7f6e\u662f\u5bf9\u7684\u3002'],
  ['old data still reads, rollback is fine', '\u65e7\u6570\u636e\u8fd8\u80fd\u8bfb\uff0c\u56de\u6eda\u4e5f\u6ca1\u95ee\u9898\u3002'],
  ['merge complete, will look at the deploy after', '\u5408\u5e76\u5b8c\u6210\uff0c\u4e4b\u540e\u6211\u4f1a\u518d\u770b\u4e00\u4e0b\u90e8\u7f72\u3002'],
  ['asks him to restart it (review r1 of the fix, B2)', '\u4f60\u91cd\u542f\u4e00\u4e0b'],
  ['asks him to confirm (review r1 of the fix, B2)', '\u5e2e\u6211\u786e\u8ba4\u4e00\u4e0b'],
  ['asks him to look first (review r1 of the fix, B2)', '\u4f60\u5148\u770b\u770b'],
  ['the database needs an update (a finding)', '\u6570\u636e\u5e93\u9700\u8981\u66f4\u65b0'],
  ['this API lacks docs (a finding)', '\u8fd9\u4e2a\u63a5\u53e3\u7f3a\u5c11\u8bf4\u660e'],
  ['the root cause lies in cache sync (a finding)', '\u6839\u56e0\u5728\u4e8e\u7f13\u5b58\u540c\u6b65'],
  ['only the config update is missing (a finding)', '\u53ea\u5dee\u914d\u7f6e\u66f4\u65b0'],
  ['please restart the server', '\u8bf7\u91cd\u542f\u4e00\u4e0b\u670d\u52a1\u5668'],
  ['asks him to run the migration', '\u4f60\u8dd1\u4e00\u4e0b\u8fc1\u79fb\u811a\u672c'],
  ['asks him for a hand checking the logs', '\u9ebb\u70e6\u5e2e\u5fd9\u770b\u770b\u65e5\u5fd7'],
  ['asks him to sync the branch first', '\u4f60\u5148\u540c\u6b65\u4e00\u4e0b\u5206\u652f'],
  ['the problem sits in the lock', '\u95ee\u9898\u51fa\u5728\u6587\u4ef6\u9501\u4e0a'],
  ['stuck in the login step', '\u5361\u5728\u767b\u5f55\u8fd9\u4e00\u6b65'],
  ['the index lacks a field', '\u7d22\u5f15\u7f3a\u4e00\u4e2a\u5b57\u6bb5'],
  ['the cache needs a refresh', '\u7f13\u5b58\u9700\u8981\u5237\u65b0\u4e00\u4e0b'],
  ['due to the clock skew', '\u7531\u4e8e\u65f6\u949f\u504f\u5dee'],
  ['asks him to tell the result', '\u60a8\u6d4b\u5b8c\u544a\u8bc9\u6211\u7ed3\u679c'],
  // Review r2 of the fix: a subjectless imperative (m1), a decision (M3), a telling to a third party or onto a thing (m2).
  ['restart it first (an imperative)', '\u5148\u91cd\u542f\u4e00\u4e0b'],
  ['check the config again (an imperative)', '\u518d\u68c0\u67e5\u4e00\u4e0b\u914d\u7f6e'],
  ['confirm the config first (an imperative)', '\u5148\u786e\u8ba4\u4e00\u4e0b\u914d\u7f6e'],
  ['look at the logs first (an imperative)', '\u5148\u770b\u770b\u65e5\u5fd7'],
  ['try option B first (a decision)', '\u6211\u5148\u8bd5\u8bd5\u65b9\u6848B'],
  ['try the second plan first (a decision)', '\u6211\u4eec\u5148\u8bd5\u65b9\u6848\u4e8c'],
  ['we go with the second one (a decision)', '\u6211\u4eec\u5c31\u7528\u7b2c\u4e8c\u4e2a'],
  ['reply to the customer (a third party)', '\u6211\u4f1a\u56de\u590d\u5ba2\u6237'],
  ['next, update the docs (a thing changed)', '\u63a5\u4e0b\u6765\u6211\u4f1a\u66f4\u65b0\u6587\u6863'],
  ['sync the database (a thing changed)', '\u6211\u4eec\u4f1a\u540c\u6b65\u6570\u636e\u5e93'],
  ['report to the customer (a third party)', '\u6211\u7a0d\u540e\u5411\u5ba2\u6237\u6c47\u62a5'],
]
const EN_HOLDS: ReadonlyArray<readonly [string, string]> = [
  ['look first, report once the tests are done (QA shape, reworded)', 'Let me look first; I\'ll report back once the tests are done.'],
  ['run the suite and get back', 'I\'ll run the full suite and get back to you.'],
  ['rerun e2e next and update the card', 'Next I will rerun the end-to-end tests and update the card.'],
  ['dig through logs and report', 'I\'m going to dig through the logs and report what I find.'],
  ['plan to compare branches then reply', 'I plan to compare both branches first, then reply here.'],
  ['reproduce and let you know', 'Let me reproduce it on a fresh server and I\'ll let you know.'],
  ['closer look after lunch', 'I\'ll take a closer look at the parser after lunch.'],
  ['check config first, follow up', 'First I\'ll check the config, then I\'ll follow up.'],
  ['review the diff and get back tomorrow', 'We\'ll review the diff and get back to you tomorrow.'],
  ['about to start a dry run, update after', 'I\'m about to start the migration dry run, will update you after it ends.'],
  ['investigate and report with details', 'I will investigate the timeout and report back with the details.'],
  ['verify before replying', 'Let me verify on the staging copy before I reply.'],
  ['write up the plan and share when ready', 'I\'ll write up the plan and share it when it\'s ready.'],
  ['bare will check and let you know', 'Will check the build output and let you know.'],
  ['wait for CI, report when it lands', 'I\'ll wait for the CI run and report back when it lands.'],
  ['ok, look into it and reply after the rerun', 'Okay, I\'ll look into it and reply after the rerun.'],
  ['going to kick off the deep test', 'Going to kick off the deep test and follow up once it completes.'],
  ['gather numbers then report', 'Let me gather the numbers first and then report.'],
  ['keep digging and post an update', 'I\'ll keep digging and post an update here.'],
  ['tests running, report back (review r1 of the fix, m1)', 'Tests are running; I\'ll report back.'],
  ['CI running, update when green', 'CI is still running, will update when it\'s green.'],
  ['checking logs now, report back', 'I\'m checking the logs now and will report back.'],
  ['report back in ten minutes', 'I\'ll report back in 10 minutes.'],
  ['still investigating, update shortly', 'Still investigating, will update shortly.'],
  ['an answer by tomorrow', 'I\'ll have an answer by tomorrow.'],
  // Work under way that names its object holds as a promise does (review r1 of the fix, m1): it was a result case before.
  ['a named run under way, update later', 'Still running the browser tests; I\'ll post an update when they finish.'],
  ['build is running, back in 5 min', 'The build is running; I\'ll be back in 5 minutes.'],
  // The speaker's own work with a third party, or a telling to him with what he gets (review r2 of the fix, m2).
  ['ask the vendor, get back to you', 'I\'ll ask the vendor and get back to you.'],
  ['send you the summary after the run', 'I\'ll send you the summary after the run.'],
  ['share the results when the tests finish', 'I\'ll share the results when the tests finish.'],
]
const EN_RESULT: ReadonlyArray<readonly [string, string]> = [
  ['a named check under way says more (review r1), report later', 'Checking the server logs now, will report back shortly.'],
  ['a named rerun under way says more', 'Running the failing spec again now.'],
  ['fix works, details later (QA shape, reworded)', 'The fix for the failing test works now, more details later.'],
  ['fixed, will report more after CI (near miss)', 'Fixed the race in the queue; I will report more after CI.'],
  ['a count of passing tests', 'All 42 tests pass; I\'ll report back on the browser run later.'],
  ['cause named, write up later', 'The cause is a stale cache entry; I\'ll write up the details.'],
  ['found the bug, follow up with a patch', 'Found the bug in the parser, will follow up with a patch.'],
  ['checked, nothing wrong', 'I checked the logs and nothing is wrong there.'],
  ['finished cleanly, more later', 'The migration finished cleanly. More updates later.'],
  ['will report a finding', 'I will report that the leak comes from the image cache.'],
  ['asks whether to merge', 'Should I merge it now, or wait for the review?'],
  ['a decision about the flag', 'I\'ll keep the old behavior behind the flag.'],
  ['suite green, e2e later', 'The suite is green; I\'ll report the e2e result after it ends.'],
  ['works again', 'It works again after the restart.'],
  ['working fine', 'Working fine on the new build.'],
  ['asks for approval', 'Can you approve the deploy? I\'ll handle the rest.'],
  ['cause named, fix next', 'The test fails because the clock is mocked; I\'ll fix it next.'],
  ['picks an option', 'I\'ll use the second option, since it keeps the old data.'],
  ['deployed, report after the walk', 'Deployed to the ephemeral server, will report after the walk.'],
  ['waits on him', 'Waiting on you to pick a name.'],
  ['no regression, browser next', 'No regression in the baseline run; I will check the browser tier next.'],
  ['asks him to choose', 'Let me know which one you prefer.'],
  ['counted flaky specs', 'The 3 flaky specs are tracked in the CI task; I\'ll check them later.'],
  ['merged and landed, watching deploy', 'Merged and landed; I\'ll watch the deploy.'],
  ['a plan to fix a named thing (review r1 of the fix, m1)', 'I\'ll fix the null check in the parser.'],
  ['a plan to add a retry', 'I\'ll add a retry to the upload client.'],
  ['a summary with its finding', 'Let me summarize: the cache is stale.'],
  ['a plan to implement the flag', 'I\'ll implement the flag behind the experiment switch.'],
  ['checking why a thing fails', 'I\'m checking why the cache is stale.'],
  ['asks him to restart', 'Please restart the server and confirm.'],
  ['a count with a promise', 'Found 3 failing specs; I\'ll report back.'],
  // Review r2 of the fix: a decision (M3), a telling to a third party or onto a thing (m2).
  ['tries an option (a decision)', 'Let\'s try option B.'],
  ['starts with one change (a decision)', 'Let\'s start with the API change.'],
  ['runs with an approach (a decision)', 'We\'ll run with the second approach.'],
  ['goes with the second one (a decision)', 'We go with the second one.'],
  ['sends the invoice to the customer', 'I\'ll send the invoice to the customer.'],
  ['replies to the customer', 'I\'ll reply to the customer.'],
  ['shares the doc with the team', 'I\'ll share the doc with the team.'],
  ['updates the docs', 'I\'ll update the docs.'],
]

describe('holding words by meaning', () => {
  it('the table has at least 40 Chinese and 40 English cases', () => {
    expect(ZH_HOLDS.length + ZH_RESULT.length).toBeGreaterThanOrEqual(40)
    expect(EN_HOLDS.length + EN_RESULT.length).toBeGreaterThanOrEqual(40)
  })
  describe('Chinese, holding', () => {
    it.each(ZH_HOLDS)('%s', (_name, words) => { expect(onlyHoldsWork(words)).toBe(true) })
  })
  describe('Chinese, a result', () => {
    it.each(ZH_RESULT)('%s', (_name, words) => { expect(onlyHoldsWork(words)).toBe(false) })
  })
  describe('English, holding', () => {
    it.each(EN_HOLDS)('%s', (_name, words) => { expect(onlyHoldsWork(words)).toBe(true) })
  })
  describe('English, a result', () => {
    it.each(EN_RESULT)('%s', (_name, words) => { expect(onlyHoldsWork(words)).toBe(false) })
  })
})
