/**
 * One flow ships a change (2026-12-23): only the tests it touches, one real use, one review, then
 * land; the big tests, the full walk and the video come after and never hold it. The user had asked
 * for this many times and it kept not happening, partly because one rule file was fixed while others
 * still asked for the opposite ("gets the full suite", "while anything still runs, never done", a
 * 4-agent test pipeline). So every rule text an agent reads is scanned for such a demand: the files
 * are found from the repository, a new skill or guide is covered without being listed here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { TEAM_CHARTER, TEAM_CHARTER_WORKER } from '../../src/core/team-charter.js'
import { gitChildEnv } from '../../src/lib/git-env.js'

const ROOT = path.resolve(__dirname, '../..')
const SHIP = String.raw`(?:you |it |a |an |the |any |every |each )*(?:lands?|landing|ships?|shipping|deploys?|deploying|release)\b`
const BIG = String.raw`(?:test:land|test:pre-commit|test:quick|test:ci|(?:full|whole) (?:test )?(?:suite|tier|layer)|big tests|long tests|video|full walk|core flows)`

/** What contradicts the flow, and a sentence that once said it (each must be caught). */
const OPPOSITE: Array<{ why: string; re: RegExp; was: string[] }> = [
  { why: 'big tests, a full walk or a video before the ship', re: new RegExp(String.raw`\b${BIG}[^.|]{0,80}\bbefore ${SHIP}`, 'i'),
    was: ['`bun run test:land` before you land (the land runs it too)', 'Walk the core flows again before every release', 'Record the video before you ship.'] },
  { why: 'big tests, a full walk or a video before the ship', re: new RegExp(String.raw`\bbefore ${SHIP}[^.|]{0,80}\b${BIG}`, 'i'),
    was: ['Before you land, run the full suite.'] },
  { why: 'the full suite as a step of a change', re: /\bgets? the (?:full|whole) suite\b/i,
    was: ['only a large or risky one gets the full suite and an independent review'] },
  { why: 'the land said to run tests', re: /\bland(?: check)? runs (?:it|them)\b|\bwhat the land check runs\b/i,
    was: ['before a land; the land check runs it', 'bun run test:land # what the land check runs'] },
  { why: 'done held by tests still running', re: /\bwhile anything[^.]{0,80}\bruns?(?:ning)?\b[^.]{0,80}\bnever done\b/i,
    was: ['While anything fails or still runs, report progress, never done.'] },
  { why: 'long tests as a step before the ship', re: /\blong tests?\b[^.]{0,60}\bonce, on the final version/i,
    was: ['Long tests run once, on the final version.'] },
  { why: 'a test or a review demanded of every change', re: /\bnever\W+commit (?:a )?UI changes? without\b|\bevery (?:code )?change (?:is|gets|must be) (?:reviewed|tested)\b/i,
    was: ['**NEVER** commit a UI change without Playwright verification', 'Every code change is reviewed by an agent.'] },
  { why: 'testing by size tiers', re: /\btesting and review scale with the change\b/i,
    was: ['Testing and review scale with the change.'] },
  { why: 'several agents or reviewers by default', re: /\b(?:[2-9]|two|three|four|five|six|eight)[- ](?:review )?(?:agents?|reviewers?)\b(?: pipeline| review| per change)/i,
    was: ['4-agent pipeline: design + implement code tests'] },
  { why: 'WebKit demanded of every change', re: /\b(?:must|always|has to|have to)\b[^.]{0,40}\b(?:pass|verif\w+|run|test\w*)\b[^.]{0,30}\bWebKit\b(?![^.]{0,60}\bengine)/i,
    was: ['A page of the Mac app must be verified in WebKit, not only in Chromium.'] },
]

/** Rule files agents read. Reference docs of a subsystem hold its history, not the flow. */
function ruleFiles(): string[] {
  const all = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', '*.md'], { cwd: ROOT, env: gitChildEnv(), encoding: 'utf-8' }).split('\n')
  return all.filter((f) => /(^|\/)(AGENTS|CLAUDE)\.md$/.test(f)
    || f.startsWith('.claude/') || f.startsWith('src/data/skills/')
    || /^docs\/reference\/(repo-rules|testing-pipeline|team-charter-long|production-server|org-and-inbox)\.md$/.test(f))
    .filter((f) => fs.existsSync(path.join(ROOT, f)))
}

/** Each paragraph, list item or table row on one line, so a wrapped sentence is read whole. */
const blocks = (text: string): string[] =>
  text.split(/\n\s*\n|\n(?=\s*(?:[-*|#]|\d+\.)\s?)/).map((b) => b.replace(/\s+/g, ' ').trim()).filter(Boolean)

const contradictions = (text: string): string[] =>
  blocks(text).flatMap((b) => OPPOSITE.filter(({ re }) => re.test(b)).map(({ why, re }) => `${why}: "${b.match(re)![0]}"`))

describe('the ship flow, one everywhere', () => {
  it('catches each sentence that once said the opposite', () => {
    for (const { re, was } of OPPOSITE) for (const s of was) expect(s).toMatch(re)
  })

  it('no rule file asks for the opposite', () => {
    const files = ruleFiles()
    expect(files).toContain('AGENTS.md')
    expect(files).toContain('.claude/skills/test-and-verify-walnut/SKILL.md')
    const found = files.flatMap((f) => contradictions(fs.readFileSync(path.join(ROOT, f), 'utf-8')).map((c) => `${f}: ${c}`))
    expect(found, 'The flow is in AGENTS.md, "Ship fast": say it that way here too').toEqual([])
  })

  it('the charter every session reads says the flow, and nothing against it', () => {
    for (const text of [TEAM_CHARTER, TEAM_CHARTER_WORKER]) {
      expect(contradictions(text)).toEqual([])
      expect(text).toMatch(/run only the tests it touches, a few minutes at most/)
      expect(text).toMatch(/come after it is live and never hold it/)
      expect(text).toMatch(/A simple change \([^)]*\) takes minutes: see it work once, then ship; no tests, agent, review or video/)
      expect(text).toMatch(/Stopping processes or touching user data or permissions is never simple/)
    }
  })

  it('AGENTS.md, the long rules and the messaging skill say the flow', () => {
    for (const f of ['AGENTS.md', 'docs/reference/repo-rules.md', 'src/data/skills/walnut-session-messaging/SKILL.md']) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf-8').replace(/\s+/g, ' '), f).toMatch(/only the tests (?:it|the change) touches, a few minutes at most/)
      expect(fs.readFileSync(path.join(ROOT, f), 'utf-8'), `${f}: the simple change`).toMatch(/simple change/i)
    }
  })
})
