/**
 * The user's own profile text in the leak gate (scripts/profile-leak-rules.mjs): once its
 * phrases are in the private rules, a commit that copies a line of the profile into a test, or
 * rewords it around a run of six of its words, is refused by the range scan a push and a land
 * run, and by the write-time guard. Every word here is invented: the real profile is private.
 * (2026-12-12: a test quoted a line of the maintainer's profile and reached public main, since
 * the rules then held only names and shapes, never his sentences.)
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { compileRules, loadRules, scanText } from '../../scripts/leak-scan/core.mjs'
import { addProfileRules, DEFAULT_WORDS, mergeRules, PROFILE_LABEL, profilePhrases } from '../../scripts/profile-leak-rules.mjs'

const REPO = path.join(import.meta.dirname, '..', '..')
const SCAN = path.join(REPO, 'scripts', 'leak-scan', 'scan-git.mjs')
const BUILD = path.join(REPO, 'scripts', 'profile-leak-rules.mjs')

const PROFILE = [
  '---', 'name: User Profile', 'description: Who the user is.', '---', '',
  '## Standing rules',
  '- Water the greenhouse orchids only on cool mornings (ferns, mosses, cacti): one jug for each shelf in a row (03-14).',
  '- Every parcel to Marigold Lane goes out by the blue van, never the bicycle courier.',
  '- Ask the beekeeper before moving any hive.',
  '',
].join('\n')

let root: string
let rulesFile: string
let env: NodeJS.ProcessEnv

function run(cmd: string, args: string[], cwd: string, input = '') {
  return spawnSync(cmd, args, { cwd, env, input, encoding: 'utf8', maxBuffer: 1 << 26 })
}
function git(cwd: string, ...args: string[]) {
  const r = run('git', args, cwd)
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

/** A repository with one clean commit, then one commit adding `file` with `content`. */
function commitOf(name: string, file: string, content: string): { dir: string; base: string; tip: string } {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.email', 't@example.invalid')
  git(dir, 'config', 'user.name', 'T')
  fs.writeFileSync(path.join(dir, 'README.md'), 'A garden planner.\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'start')
  const base = git(dir, 'rev-parse', 'HEAD')
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  fs.writeFileSync(path.join(dir, file), content)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'add a test')
  return { dir, base, tip: git(dir, 'rev-parse', 'HEAD') }
}

function scanRange(c: { dir: string; base: string; tip: string }) {
  const r = run('bun', [SCAN, '--repo', c.dir, '--range', `${c.base}..${c.tip}`, '--rules', rulesFile], c.dir)
  return { status: r.status, out: `${r.stdout}\n${r.stderr}` }
}

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-leak-'))
  // a home with no private rules of the machine, so the scan judges with this test's rules only
  env = { ...process.env, HOME: root, GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'), WALNUT_LEAK_STRICT: '' }
  fs.writeFileSync(path.join(root, 'gitconfig'), '')
  fs.writeFileSync(path.join(root, 'profile.md'), PROFILE)
  fs.writeFileSync(path.join(root, 'allow.txt'), '# product wording already public\nask the beekeeper before moving any hive\n')
  // the private rules of this test: one invented term, as the real ones hold names
  rulesFile = path.join(root, 'leak-rules.json')
  fs.writeFileSync(rulesFile, JSON.stringify(compileRules([{ label: 'internal-tool', kind: 'term', value: 'zorblatt' }], { seed: 4242 })))
  const r = run('bun', [BUILD, '--profile', path.join(root, 'profile.md'), '--rules', rulesFile, '--allow', path.join(root, 'allow.txt')], root)
  expect(r.status, r.stderr).toBe(0)
})
afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('the profile phrases', () => {
  it('are every run of five words of the profile body, never its front matter or an allowed phrase', () => {
    const phrases = profilePhrases(PROFILE, { allow: ['Ask the beekeeper before moving any hive.'] })
    expect(phrases).toContain('water the greenhouse orchids only')
    expect(phrases).toContain('one jug for each shelf')
    expect(profilePhrases(PROFILE, { words: 6 })).toContain('water the greenhouse orchids only on')
    expect(() => profilePhrases(PROFILE, { words: 4 })).toThrow()
    expect(phrases.every((p) => p.split(' ').length === DEFAULT_WORDS)).toBe(true)
    expect(phrases.some((p) => p.includes('description'))).toBe(false)
    // a run inside the allowed line is left out; one bridging into it from the line before is kept
    expect(phrases.some((p) => ' ask the beekeeper before moving any hive '.includes(` ${p} `))).toBe(false)
    expect(phrases).toContain('bicycle courier ask the beekeeper')
  })

  it('are added once, with the rule set\'s own seed, and kept when the profile drops a line', () => {
    const rules = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
    expect(rules.seed).toBe(4242)
    expect(rules.labels).toContain(PROFILE_LABEL)
    const again = addProfileRules(rules, profilePhrases(PROFILE))
    // only the allowed line's runs, which this call did not leave out
    expect(again.added).toBe(profilePhrases(PROFILE).length - profilePhrases(PROFILE, { allow: ['Ask the beekeeper before moving any hive.'] }).length)
    expect(again.added).toBeGreaterThan(0)
    // a line gone from the profile keeps its rules (an older session may still copy it)
    const shorter = addProfileRules(rules, profilePhrases(PROFILE.replace(/- Every parcel[^\n]*\n/, '')))
    expect(shorter.rules.terms.length).toBe(rules.terms.length + shorter.added)
    expect(scanText(loadRules(shorter.rules, { scope: 'source' }), 'every parcel to marigold lane goes').map((h) => h.label)).toContain(PROFILE_LABEL)
    // the other rules are untouched and the file still loads as a rule set
    const loaded = loadRules(rules, { scope: 'source' })
    expect(scanText(loaded, 'deploys through zorblatt').map((h) => h.label)).toEqual(['internal-tool'])
  })

  it('are cleared by a later allow phrase, which takes out the terms already there', () => {
    const rules = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
    const text = 'every parcel to marigold lane goes out'
    const cleared = addProfileRules(rules, profilePhrases(PROFILE), { allow: ['Every parcel to Marigold Lane goes out by the blue van'] })
    expect(cleared.removed).toBeGreaterThan(0)
    expect(scanText(loadRules(cleared.rules, { scope: 'source' }), text)).toEqual([])
    expect(scanText(loadRules(cleared.rules, { scope: 'source' }), 'one jug for each shelf in a row').map((h) => h.label)).toContain(PROFILE_LABEL)
  })

  it('leave out paths and links, which name places Walnut itself names, never his words', () => {
    const phrases = profilePhrases('- Keep drafts in ~/.local/state/garden-planner/tasks/ always (see https://example.com/a/b/c/d).\n')
    expect(phrases.some((p) => /local|state|garden|planner|example|https/.test(p))).toBe(false)
    expect(profilePhrases('- Keep every seed tray by the window (03-14).\n')).toContain('keep every seed tray by')
  })

    it('leave out front matter written with CRLF line ends', () => {
    expect(profilePhrases(PROFILE.replace(/\n/g, '\r\n')).some((p) => p.includes('description'))).toBe(false)
  })

  it('of another rule file of the same seed are merged in, labels by name; another seed is refused', () => {
    const rules = JSON.parse(fs.readFileSync(rulesFile, 'utf8'))
    const other = compileRules([{ label: 'org-rule-text', kind: 'term@source', value: 'paint every fence green' }], { seed: rules.seed })
    const { rules: merged, added } = mergeRules(rules, { ...other, baseline: ['00112233aabbccdd'] })
    expect(added).toBe(1)
    expect(merged.baseline).toContain('00112233aabbccdd')
    expect(scanText(loadRules(merged, { scope: 'source' }), 'we paint every fence green here').map((h) => h.label)).toEqual(['org-rule-text'])
    expect(mergeRules(merged, other).added).toBe(0)
    expect(() => mergeRules(rules, compileRules([{ label: 'x', kind: 'term', value: 'paint' }], { seed: rules.seed + 1 }))).toThrow(/seeds/)
  })

  it('match only in the source scope: a build artifact is never judged by them', () => {
    const text = 'every parcel to marigold lane goes out'
    expect(scanText(loadRules(JSON.parse(fs.readFileSync(rulesFile, 'utf8')), { scope: 'source' }), text).map((h) => h.label)).toContain(PROFILE_LABEL)
    expect(scanText(loadRules(JSON.parse(fs.readFileSync(rulesFile, 'utf8'))), text)).toEqual([])
  })
})

describe('the range scan of a push or a land', () => {
  it('refuses a test that quotes a line of the profile', () => {
    const c = commitOf('quoted', 'tests/rules.test.ts', "const rule = 'Water the greenhouse orchids only on cool mornings (ferns, mosses, cacti)'\n")
    const r = scanRange(c)
    expect(r.status, r.out).toBe(1)
    expect(r.out).toContain(PROFILE_LABEL)
    expect(r.out).toContain('tests/rules.test.ts:1')
  })

  it('refuses a reworded line that keeps six of its words in a row, across a string split over two lines', () => {
    const c = commitOf('reworded', 'tests/parcel.test.ts', "const rule = '- Send every parcel to Marigold '\n  + 'Lane goes by bus.'\n")
    const r = scanRange(c)
    expect(r.status, r.out).toBe(1)
    expect(r.out).toContain(PROFILE_LABEL)
  })

  it('refuses a rule reworded around five of its words in a row (2026-12-19: a rule shortened to five words got through six)', () => {
    const c = commitOf('five', 'tests/five.test.ts', "const rule = '- Water the greenhouse orchids only at dusk (11-07)'\n")
    const r = scanRange(c)
    expect(r.status, r.out).toBe(1)
    expect(r.out).toContain(PROFILE_LABEL)
  })

  it('passes invented text, and the allowed product phrase', () => {
    const c = commitOf('invented', 'tests/ok.test.ts', "const rule = '- Label each seed packet with the month it was sown.'\n// ask the beekeeper before moving any hive\n")
    const r = scanRange(c)
    expect(r.status, r.out).toBe(0)
  })

  it('refuses the same text in the write-time guard (--text)', () => {
    const r = run('bun', [SCAN, '--repo', root, '--text', 'tests/x.test.ts', '--rules', rulesFile], root, 'one jug for each shelf in a row\n')
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(1)
  })
})
