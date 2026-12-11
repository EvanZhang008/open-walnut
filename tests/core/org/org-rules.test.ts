/**
 * ORG rules and memory, the pure parts (src/core/org/org-rules.ts, org-rules-hint.ts): the file's
 * format round trip, the sentence count, every limit the server holds, and the hint's whole and change texts.
 */
import { describe, it, expect } from 'vitest'
import {
  ORG_RULE_CHARS_MAX, ORG_RULES_MAX, orgRuleProblem, parseOrgRules, renderOrgRules, sentenceCount, type OrgRulesDoc,
} from '../../../src/core/org/org-rules.js'
import { orgRulesChangeText, orgRulesIdentity, orgRulesText, type OrgRulesState } from '../../../src/core/org/org-rules-hint.js'

describe('sentenceCount', () => {
  it('counts end marks, a tail without one, CJK marks, and not abbreviations', () => {
    expect(sentenceCount('Read the run log.')).toBe(1)
    expect(sentenceCount('Read the run log')).toBe(1)
    expect(sentenceCount('Read the run log. Not only the code! Why? Because')).toBe(4)
    expect(sentenceCount('Check the records, e.g. the history of the pods. Then say it.')).toBe(2)
    expect(sentenceCount('Use v1.5 of it. Ask the U.S. team.')).toBe(2)
    // Test data: two sentences ended by an ideographic full stop.
    expect(sentenceCount('先看日志。再看代码。')).toBe(2)
  })
})

describe('the file', () => {
  it('round-trips items, sources and who wrote them', () => {
    const doc: OrgRulesDoc = {
      rules: [{ text: 'Verify a cause in the actual run before you report it.', at: '2026-12-11', by: 'you' }],
      memory: [{ text: 'Two causes read from source were wrong; the run history showed the real one.', source: '/tmp/x/evidence.md', at: '2026-12-11', by: 'the Garden VP' }],
    }
    const text = renderOrgRules('Garden VP', doc)
    expect(text).toContain('## Rules')
    expect(parseOrgRules(text)).toEqual(doc)
  })

  it('reads a hand-written file: numbered items, no comment, other sections ignored', () => {
    const doc = parseOrgRules('# x\n\n## Notes\n- not a rule\n\n## Rules\n1. One.\n2) Two.\n\n### Memories\n* Learned (source: https://example.com/a)\n')
    expect(doc.rules.map((r) => r.text)).toEqual(['One.', 'Two.'])
    expect(doc.memory).toEqual([{ text: 'Learned', source: 'https://example.com/a' }])
  })
})

describe('orgRuleProblem', () => {
  const empty = (): OrgRulesDoc => ({ rules: [], memory: [] })

  it('takes 1 to 3 sentences within the length', () => {
    expect(orgRuleProblem(empty(), 'rule', 'One. Two. Three.', undefined)).toBeNull()
    expect(orgRuleProblem(empty(), 'rule', 'One. Two. Three. Four.', undefined)?.code).toBe('too_many_sentences')
    expect(orgRuleProblem(empty(), 'rule', '   ', undefined)?.code).toBe('empty')
    expect(orgRuleProblem(empty(), 'memory', 'a'.repeat(ORG_RULE_CHARS_MAX + 1), undefined)?.code).toBe('too_long')
    expect(orgRuleProblem(empty(), 'memory', 'Fine.', 'a (b)')?.code).toBe('bad_source')
  })

  it('refuses the item past the limit, and a duplicate, but lets an edit through when full', () => {
    const doc = empty()
    for (let i = 0; i < ORG_RULES_MAX; i++) doc.rules.push({ text: `Rule number ${i}.` })
    expect(orgRuleProblem(doc, 'rule', 'One more.', undefined)?.code).toBe('full')
    expect(orgRuleProblem(doc, 'memory', 'One more.', undefined)).toBeNull()
    expect(orgRuleProblem(doc, 'rule', 'Reworded rule 3.', undefined, 3)).toBeNull()
    expect(orgRuleProblem(doc, 'rule', 'rule number 4', undefined, 3)?.code).toBe('duplicate')
  })
})

describe('the org-rules hint', () => {
  const state = (extra = ''): OrgRulesState => ({
    layers: [
      { name: 'CEO', file: '/h/ceo.md', rules: [{ text: 'Say a cause only once checked at its source.' }], memory: [], over: 0 },
      { name: 'Garden VP', file: '/h/vp.md', rules: [{ text: 'Investigations read the run, not only the code.' }], memory: [{ text: `A guess from source was wrong twice${extra}.`, source: '/e/x.md' }], over: 2 },
    ],
  })

  it('says every layer broadest first, numbered, with sources and what is past the limit', () => {
    const text = orgRulesText(state())
    expect(text.indexOf('CEO, rules:')).toBeLessThan(text.indexOf('Garden VP, rules:'))
    expect(text).toContain('1. Investigations read the run, not only the code.')
    expect(text).toContain('Garden VP, memory:\n1. A guess from source was wrong twice. (source: /e/x.md)')
    expect(text).toContain('2 more in /h/vp.md are past the limit')
  })

  it('after a change says only what changed when that is much shorter', () => {
    const before = orgRulesIdentity(state())
    const big: OrgRulesState = { layers: [...state().layers, { name: 'Ops Director', file: '/h/d.md', rules: Array.from({ length: 10 }, (_, i) => ({ text: `A long standing rule of the team, number ${i}, said in full.` })), memory: [], over: 0 }] }
    const told = orgRulesIdentity(big)
    const changed = { layers: big.layers.map((l) => (l.name === 'Garden VP' ? { ...l, memory: [{ text: 'A guess from source was wrong three times.', source: '/e/x.md' }] } : l)) }
    const text = orgRulesChangeText(changed, told)
    expect(text).toContain('ORG rules and memory changed')
    expect(text).toContain('wrong three times')
    expect(text).toContain('No longer in force')
    expect(before).not.toBe(told)
  })
})
