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

describe('the compaction\'s edit check', () => {
  it('refuses an edit that keeps a rule\'s aim but drops two or more of its steps', () => {
    expect(EDIT_CHECK_SYSTEM).toContain('drops two or more of the steps, orders or limits that line sets')
    expect(EDIT_CHECK_SYSTEM).toContain('nor is one lesser rule of an old line that the general line no longer states')
  })
})
