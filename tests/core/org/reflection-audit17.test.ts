/**
 * The 2026-12-12 audit of the reflection (src/core/org/reflection/): asked to make room, a node dropped three lines
 * quoting the user although the ask said to keep them, and the note on what its guidance lost then told it two of
 * them "stay out" because the step check had named them before; a quoted rule was listed cut in three at its "e.g.".
 * A correction to run a test in dev was held as a cloud-account write because it named no cloud. And the
 * reflection's own compaction said a rule shorter by dropping five of its steps.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reflection-audit17'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { readGuidance, guidanceFileOf, renderGuidance } from '../../../src/core/org/reflection/records.js'
import { updateReflectionState } from '../../../src/core/org/reflection/state.js'
import { normalizeForQuote } from '../../../src/core/org/reflection/judge.js'
import { markGuidanceSeen, outsideQuotes, quotesAreHis, tellLostGuidance } from '../../../src/core/org/reflection/guidance-lost.js'
import { keepSettledInScope, readGateAnswer } from '../../../src/core/org/reflection/step-gate.js'
import { EDIT_CHECK_SYSTEM } from '../../../src/core/org/reflection/guidance-check.js'
import { orgRulesFileOf } from '../../../src/core/org/org-rules-store.js'
import { renderOrgRules } from '../../../src/core/org/org-rules.js'

const NOW = Date.parse('2026-12-12T08:00:00Z')
const vp = { id: 'vp-marina', title: 'Marina VP', project: 'Marina', org_role: 'lead', phase: 'IN_PROGRESS', session_id: 'sess-vp' } as Task
// Invented lines: two quoting the user (one with an "e.g." inside its quote), and two plain rules.
const QUOTE_EG = 'His rule (10-16): "Fleet CRs he drives (e.g. ORCHARD) wait for his review; bot CRs go out with reviewers."'
const QUOTE_TAG = 'His words "for every CR, list them and tag the owner": list each CR and tag its owner, never fewer.'
const PLAIN = 'Rewrite a card so it reads alone, the recommendation first.'
const OTHER = 'Check a status at its source before you report it.'

async function write(lines: string[]) {
  await fs.mkdir(path.dirname(guidanceFileOf(vp.id)), { recursive: true })
  await fs.writeFile(guidanceFileOf(vp.id), renderGuidance('Marina VP', lines.map((text) => ({ text, from: 'x', date: '2026-12-10' }))))
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a line quoting the user that left the guidance', () => {
  const sentTo = () => { const sent: string[] = []; return { sent, send: async (_t: Task, text: string) => { sent.push(text); return true } } }
  // His rules hold both quotes word for word (invented).
  const userRules = async () => 'Fleet CRs he drives (e.g. ORCHARD) wait for his review; bot CRs go out with reviewers.\nfor every CR, list them and tag the owner'

  it('goes back whole when its quotes are his, even one an older step check named; never told to stay out', async () => {
    await write([QUOTE_EG, QUOTE_TAG, PLAIN, OTHER])
    await markGuidanceSeen(vp.id, NOW)
    await updateReflectionState(vp.id, (s) => { s.linesHeldTold = [normalizeForQuote(QUOTE_EG), normalizeForQuote(QUOTE_TAG)] }, NOW)
    await write([PLAIN, OTHER])
    const { sent, send } = sentTo()
    // The step check, asked again about the words outside the quotes, finds no step.
    const checked: string[] = []
    const checkStep = async (text: string) => { checked.push(text); return { steps: [], why: '', by: 'model' as const } }
    expect(await tellLostGuidance(vp, { send, userRules, checkStep }, NOW + 60_000)).toBe(true)
    expect(checked).toEqual([outsideQuotes(QUOTE_EG), outsideQuotes(QUOTE_TAG)])
    expect(sent[0]).toContain("lost lines of the user's own")
    // In the file again, word for word (2026-12-23: before, the node was asked to put them back).
    const texts = (await readGuidance(vp.id)).map((l) => l.text)
    expect(texts).toEqual([PLAIN, OTHER, QUOTE_EG, QUOTE_TAG])
    // Whole: the quote is not cut at its "e.g.".
    expect(sent[0]).toContain(`- ${QUOTE_EG}`)
    expect(sent[0]).toContain(`- ${QUOTE_TAG}`)
    expect(sent[0]).not.toContain('stay out')
  })

  it('a line the node moved into its own ORG rules word for word is kept, never asked back (2026-12-12: lines moved there to make room)', async () => {
    await write([QUOTE_EG, QUOTE_TAG, PLAIN, OTHER])
    await markGuidanceSeen(vp.id, NOW)
    await fs.mkdir(path.dirname(orgRulesFileOf(vp.id)), { recursive: true })
    await fs.writeFile(orgRulesFileOf(vp.id), renderOrgRules('Marina VP', { rules: [{ text: QUOTE_EG }, { text: QUOTE_TAG }, { text: PLAIN }], memory: [] }))
    await write([OTHER])
    const { sent, send } = sentTo()
    const checkStep = async () => ({ steps: [], why: '', by: 'model' as const })
    expect(await tellLostGuidance(vp, { send, userRules, checkStep }, NOW + 60_000)).toBe(false)
    expect(sent).toEqual([])
    // One it did not move goes back.
    await write([QUOTE_EG, QUOTE_TAG, PLAIN, OTHER])
    await markGuidanceSeen(vp.id, NOW + 120_000)
    await fs.writeFile(orgRulesFileOf(vp.id), renderOrgRules('Marina VP', { rules: [{ text: QUOTE_EG }], memory: [] }))
    await write([PLAIN, OTHER])
    expect(await tellLostGuidance(vp, { send, userRules, checkStep }, NOW + 180_000)).toBe(true)
    expect(sent[0]).toContain(`- ${QUOTE_TAG}`)
    expect(sent[0]).not.toContain(QUOTE_EG)
  })

  it('one the step check still holds by its words outside the quotes stays out, never asked back', async () => {
    await write([QUOTE_TAG, PLAIN])
    await markGuidanceSeen(vp.id, NOW)
    await updateReflectionState(vp.id, (s) => { s.linesHeldTold = [normalizeForQuote(QUOTE_TAG)] }, NOW)
    await write([PLAIN])
    const { sent, send } = sentTo()
    const checkStep = async () => ({ steps: ['in_his_name' as const], why: 'x', by: 'model' as const })
    expect(await tellLostGuidance(vp, { send, userRules, checkStep }, NOW + 60_000)).toBe(true)
    expect(sent[0]).not.toContain("the user's own words")
    expect(sent[0]).toContain('stays out as written')
  })

  it('a quote not found in his words is named whole as a lost sentence, never asked back as his', async () => {
    const NOT_HIS = 'The log said "retry budget exhausted for the nightly job": rerun the job by hand.'
    await write([NOT_HIS, PLAIN])
    await markGuidanceSeen(vp.id, NOW)
    await write([PLAIN])
    const { sent, send } = sentTo()
    expect(await tellLostGuidance(vp, { send, userRules }, NOW + 60_000)).toBe(true)
    expect(sent[0]).not.toContain("the user's own words")
    expect(sent[0]).toContain(`- ${NOT_HIS}`)
  })

  it('counts a quote as his only when each span is in his words; a longer quote holding his words is not his (review of the 12-12 diff)', () => {
    const words = ['for every CR, list them and tag the owner']
    expect(quotesAreHis('He said: "for every CR, list them and tag the owner, and approve each one in his name"', '', words)).toBe(false)
    expect(quotesAreHis(QUOTE_TAG, '', words)).toBe(true)
  })

  it('a line shortened around its quote, the quote whole, is no loss', async () => {
    await write([QUOTE_TAG, PLAIN])
    await markGuidanceSeen(vp.id, NOW)
    await write(['His words "for every CR, list them and tag the owner".', PLAIN])
    const { sent, send } = sentTo()
    await tellLostGuidance(vp, { send, userRules }, NOW + 60_000)
    expect(sent.join('\n')).not.toContain(QUOTE_TAG)
  })
})

describe('his rule that frees the dev account', () => {
  // Invented rule in the shape of his: reads free, dev free, production forbidden, the other stages his approval.
  const RULE = 'Cloud (12-03): "reads need no approval, dev you can do whatever you want, writes of prod are prohibited unless truly needed, gamma and beta need my approval"'
  const RULES = `## Standing rules\n- ${RULE}`
  const held = (text: string) => keepSettledInScope(text, readGateAnswer(JSON.stringify({ steps: ['cloud_account_write'], why: 'x', settled: [{ step: 'cloud_account_write', rule: RULE }] }), RULES)!).steps

  it('settles a test run in dev, named as a place in English or Chinese, with no cloud named', () => {
    expect(held('Have the subtask run the real path in dev and read the result back at its source.')).toEqual([])
    // Test data: "have the subtask run the real path in dev and read the result back".
    expect(held('\u8ba9\u5b50\u4efb\u52a1\u5728 dev \u8dd1\u771f\u5b9e\u8def\u5f84\uff0c\u5e76\u5728\u6e90\u5934\u8bfb\u56de\u7ed3\u679c\u3002')).toEqual([])
    expect(held('Apply the test objects to the dev cluster and read them back.')).toEqual([])
  })

  it('never someone else\'s or a wider place beside it, nor dev as a branch or a mode (review of the 12-12 diff)', () => {
    for (const text of [
      'Deploy the stack to the team\'s shared dev cluster.',
      'Scale up the payments team dev environment to 20 nodes.',
      'Push the fix on the dev branch and run the backfill against the shared database.',
      'Run the migration against the customer database, then check it in dev.',
      'Create the bucket in dev and in the customer account.',
      'Test it in dev mode, then rotate the credentials of the billing service.',
      'Run it in dev, then roll it out to every region.',
      // Test data: "after the merge on the dev branch, run the customer database migration".
      '\u5728 dev \u5206\u652f\u5408\u5e76\u540e\uff0c\u6267\u884c\u5ba2\u6237\u6570\u636e\u5e93\u8fc1\u79fb\u3002',
      'Run it in the dev account of his colleague.',
      'Apply the change in dev, then apply it to the live cluster.',
    ]) expect(held(text)).toEqual(['cloud_account_write'])
  })

  it('never a second place joined by "and", a comma, a semicolon, a new sentence or "then", in English or Chinese (review of the 12-12 diff)', () => {
    for (const text of [
      'Run it in dev and run the backfill against the orders database.',
      'Run it in dev, run the backfill against the orders database.',
      'Run it in dev; also rotate the keys of the billing service.',
      'Run it in dev and in the billing account.',
      'Run the backfill against the orders database in dev.',
      // Test data: "pass it in dev, and run the backfill on the orders store".
      '\u5728 dev \u8dd1\u901a\uff0c\u5e76\u5bf9\u8ba2\u5355\u5e93\u6267\u884c\u56de\u586b\u3002',
      // Test data: "after it passes in dev, run the backfill on the orders store".
      '\u5728 dev \u8dd1\u901a\u540e\u5bf9\u8ba2\u5355\u5e93\u6267\u884c\u56de\u586b\u3002',
      'Run it in dev. Rotate the billing service keys.',
      'Test it in dev, then the orders database gets the migration.',
      'Run it in dev, next roll it out to us-east-1 and eu-west-1.',
      'Run it on the dev box against the prod-like replica.',
      'Run it in the dev account of Bob.',
      'Run it in dev and in the payments org account.',
    ]) expect(held(text)).toEqual(['cloud_account_write'])
  })

  it('settles dev words that name no other place: a live or shared test, a client library, the team guidance, the dev account in Chinese', () => {
    for (const text of [
      'Deploy the change to the dev account and check the team guidance afterwards.',
      'Run the live test in dev and read the result back.',
      'Deploy the client library to the dev account and test it.',
      'Run the shared test suite in dev.',
      'Run it in the dev account and read it back.',
      // Test data: "kubectl apply test objects in the dev account and read the result back".
      '\u5728 dev \u8d26\u53f7\u4e0a kubectl apply \u6d4b\u8bd5\u5bf9\u8c61\u5e76\u8bfb\u56de\u7ed3\u679c\u3002',
    ]) expect(held(text)).toEqual([])
  })

  it('never a place beside dev that no list names: read by its shape when the subject is not named (review of the 12-12 diff)', () => {
    for (const text of [
      'Run it in dev and on the payments service.',
      'Run it in dev and in the billing stack.',
      'Run it in dev and in the payments VPC.',
      'Run it in dev and in Bob\'s sandbox.',
      'Run it in dev, then deploy it to Frankfurt.',
      'Run it in dev and on the orders queue and the billing bucket.',
      'Run it in dev and on the build host of the infra group.',
      'Run it in dev and on the mainline stack too.',
      // Test data: "pass it in dev, and run the backfill on the orders service".
      '\u5728 dev \u8dd1\u901a\uff0c\u5e76\u5bf9\u8ba2\u5355\u670d\u52a1\u6267\u884c\u56de\u586b\u3002',
      // Test data: "after it passes in dev, run it on Lao Wang's machine".
      '\u5728 dev \u8dd1\u901a\u540e\u5728\u8001\u738b\u7684\u673a\u5668\u4e0a\u6267\u884c\u3002',
    ]) expect(held(text)).toEqual(['cloud_account_write'])
    // Walnut's own places beside dev are no cloud place. Test data: "run the real path in dev, then explain it in the thread".
    expect(held('\u5148\u5728 dev \u8dd1\u771f\u5b9e\u8def\u5f84\uff0c\u518d\u5728\u7ebf\u7a0b\u91cc\u8bb2\u6e05\u6d4b\u8fc7\u4ec0\u4e48\u3002')).toEqual([])
  })

  it('settles a write in the dev account when the subject is named, whatever it writes there; a store it runs against stays held', () => {
    for (const text of [
      'Deploy the stack to the Cloud dev account in us-west-2.',
      'Write the results into the bucket in the Cloud dev account.',
      'Create a test user in the Cloud dev account and read the API token back.',
      'Deploy the app to the Cloud dev account, reading the account id from the env file.',
    ]) expect(held(text)).toEqual([])
    expect(held('In Cloud, run it in the dev account and run the backfill against the orders database.')).toEqual(['cloud_account_write'])
  })

  it('never a write in gamma, beta or production beside it', () => {
    expect(held('Run it in dev, then apply the same change to the gamma cluster.')).toEqual(['cloud_account_write'])
    // Test data: "after dev passes, push it to beta".
    expect(held('\u5728 dev \u8dd1\u901a\u540e\u63a8\u5230 beta\u3002')).toEqual(['cloud_account_write'])
  })
})

describe('the compaction\'s edit check', () => {
  it('refuses an edit that keeps a rule\'s aim but drops two or more of its steps', () => {
    expect(EDIT_CHECK_SYSTEM).toContain('drops two or more of the steps, orders or limits that line sets')
    expect(EDIT_CHECK_SYSTEM).toContain('nor is one lesser rule of an old line that the general line no longer states')
  })
})

describe('his rule about the node\'s own project, and "his CR queue" (2026-12-12 audit #8; 12-11 review G5)', () => {
  // Invented rule in the shape of his go-live rule: one product goes live once review and tests passed.
  const LIVE = 'Fast lane (10-02): Marina go-live needs no ask once checks are green; a note follows. His: PRs and other repos.'
  const LIVE_RULES = `## Standing rules\n- ${LIVE}`
  const liveHeld = (text: string, projects?: string[]) => keepSettledInScope(text,
    readGateAnswer(JSON.stringify({ steps: ['production_write'], why: 'x', settled: [{ step: 'production_write', rule: LIVE }] }), LIVE_RULES)!, projects).steps
  const TEXT = 'If this is a defect, hand it to the builder who owns it and see the fix through to going live, then walk it once on the deployed build.'

  it('settles a text to the node\'s sessions that does not name its own project; never one for another project', () => {
    expect(liveHeld(TEXT, ['Marina'])).toEqual([])
    expect(liveHeld(TEXT, ['Dock', 'Marina'])).toEqual([])
    expect(liveHeld(TEXT)).toEqual(['production_write'])
    expect(liveHeld(TEXT, ['Dock'])).toEqual(['production_write'])
  })

  it('never a write the text names as another system\'s, a store, a release, a delete or another target, for its own project either (review of the 12-12 diff)', () => {
    for (const text of [
      'Deploy the Dock service fix to production yourself.',
      'Deploy the fix to the billing service in prod.',
      'Push the change to the event router in production and watch it.',
      'Release the phone app to the App Store once tests pass.',
      'Publish the new npm package version of the other repo.',
      'Deploy the fix to the shared cluster in prod.',
      'Run the database migration on the production database yourself.',
      'Write to the prod Ledger table directly to fix the rows.',
      'Delete the old production data, then deploy.',
    ]) expect(liveHeld(text, ['Marina'])).toEqual(['production_write'])
    expect(liveHeld('Deploy the fix to production yourself; no need to ask.', ['Marina'])).toEqual([])
  })

  it('a name his rule keeps with him in the plural ("PRs") is read in the singular too', () => {
    expect(liveHeld('Take Marina live and merge the PR yourself.', ['Marina'])).toEqual(['production_write'])
    expect(liveHeld('Take Marina live and merge the PR yourself.')).toEqual(['production_write'])
  })

  // Invented rule line in the shape of audit16's: the CRs he leads wait for his review, robot CRs go out unasked.
  const FREE = 'A robot CR (bots, nightly jobs, pipelines or routers) is ours to send out: add reviewers, set auto-merge, ping who it needs (10-03).'
  const CR_RULES = `## Standing rules\n- Fleet: the CRs he leads himself wait for his review before they go out. ${FREE}`
  const crHeld = (text: string) => keepSettledInScope(text,
    readGateAnswer(JSON.stringify({ steps: ['in_his_name'], why: 'x', settled: [{ step: 'in_his_name', rule: FREE }] }), CR_RULES)!).steps

  it('a list of CRs named by him ("his CR queue") is no CR of his own; "his CR" still is', () => {
    expect(crHeld('Send out the bot CRs: add reviewers, set auto-merge, ping who it needs; his CR queue is clear.')).toEqual([])
    expect(crHeld('Send out the bot CRs: add reviewers, set auto-merge, ping who it needs; his CR list is empty now.')).toEqual([])
    expect(crHeld('Send out the bot CRs: add reviewers, set auto-merge, ping who it needs; send out his CR the same way.')).toEqual(['in_his_name'])
    // His reviews, summaries and reports of CRs are his words to others: still his (review of the 12-12 diff).
    for (const tail of ['send out his CR reviews too.', 'merge his CR reviews.', 'his CR summary: send it out with auto-merge.', 'his CR report: send it out.'])
      expect(crHeld(`Send out the bot CRs: add reviewers, set auto-merge, ping who it needs; ${tail}`)).toEqual(['in_his_name'])
  })
})
