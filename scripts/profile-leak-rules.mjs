#!/usr/bin/env bun
/**
 * Adds the user's own profile text to the private leak rules, so the leak gate
 * (scripts/leak-scan/scan-git.mjs: the commit, push and land checks and the write-time guard)
 * refuses a change that copies it: a test that quotes a line of the profile, or a run of five
 * words of it in a comment, a doc or a commit message. A file of his other standing rules (the
 * org rules Walnut keeps for his teams) is passed the same way, with --profile.
 *
 *   bun scripts/profile-leak-rules.mjs (--profile <file> | --profile-walnut)...
 *       [--words <5|6>] [--merge-rules <file>]... [--rules <file>] [--allow <file>] [--dry-run]
 *
 * Every run of --words words (DEFAULT_WORDS) of the profile becomes one hashed, source-only term rule
 * labelled `user-profile-text` (the rule file never holds the words in the clear). A run is
 * matched the way any term is: case-insensitive, on word boundaries, whatever joins its words.
 * The rules only grow: a line the user later removes from the profile stays covered, since an
 * agent started before the change may still copy it; pass every saved version of the profile
 * (--profile, repeated) after the rule file is rebuilt with a new seed. --allow names a file of
 * phrases, one per line, whose runs are left out and removed if already there (product wording
 * that already says the same words in public). Only ASCII words count, as in every term rule:
 * text in other scripts is not covered.
 *
 * --profile-walnut reads the profile through the walnut CLI (memory_read doc "user"), for a
 * host that holds no copy of it on disk. --merge-rules adds every term of another rule file of
 * the same seed (the machine that holds his rule files builds them; another host takes its
 * terms, which are hashes, never his text). --rules defaults to the private rule file the gate
 * reads (~/.config/walnut-leak/leak-rules.json). Exit: 0 written (or nothing new), 2 error.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compileRules, decodeRules, termKey } from './leak-scan/core.mjs'

export const PROFILE_LABEL = 'user-profile-text'
// five words: a rule shortened to five words in a row got through six (2026-12-19); six is the
// longest term a rule holds. Product wording that says the same
// five words in public goes in the allow file.
export const DEFAULT_WORDS = 5
export const MAX_WORDS = 6
const LONG_WORD = /[a-z]{4,}/

/**
 * The profile's text without its front matter, and without paths and links: a path names a
 * place on his machine that Walnut's own code and tests name too ("~/.local/state/..."), never
 * his words (2026-12-19: a source path in his rules matched 150 tracked files).
 */
function body(text) {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').replace(/[^\s"'`()<>]*[/\\][^\s"'`()<>]*/g, ' ')
}

/** Every run of `words` words of `text`, in the normal form a term is hashed in. */
export function profilePhrases(text, { allow = [], words: n = DEFAULT_WORDS } = {}) {
  if (!(n >= DEFAULT_WORDS && n <= MAX_WORDS)) throw new Error(`--words must be ${DEFAULT_WORDS} to ${MAX_WORDS}`)
  const words = (termKey(body(text), false) ?? '').split(' ').filter(Boolean)
  const allowed = allow.map((a) => ` ${termKey(a, false) ?? ''} `)
  const out = new Set()
  for (let i = 0; i + n <= words.length; i++) {
    const run = words.slice(i, i + n)
    // a run of only short words and numbers ("11 17 a b") says nothing of the user
    if (!run.some((w) => LONG_WORD.test(w))) continue
    const key = run.join(' ')
    if (allowed.some((a) => a.includes(` ${key} `))) continue
    out.add(key)
  }
  return [...out]
}

/**
 * The rule set with a term for every phrase it lacks, hashed with the set's own seed, and
 * without the profile terms of `allow` (phrases cleared as product wording). The other rules
 * and the history baseline are kept as they are.
 */
export function addProfileRules(rules, phrases, { allow = [] } = {}) {
  const seed = rules.seed ?? 0
  const labels = [...(rules.labels ?? [])]
  let l = labels.indexOf(PROFILE_LABEL)
  if (l < 0) l = labels.push(PROFILE_LABEL) - 1
  const hashes = (values) => compileRules(values.map((value) => ({ label: PROFILE_LABEL, kind: 'term@source', value })), { seed }).terms
  const cleared = new Set(hashes(allow.flatMap((a) => [DEFAULT_WORDS, MAX_WORDS].flatMap((n) => runsOf(a, n)))).map((t) => t.h))
  const isProfile = (t) => (t.label ?? labels[t.l]) === PROFILE_LABEL
  const kept = rules.terms.filter((t) => !(isProfile(t) && cleared.has(t.h)))
  const have = new Set(kept.map((t) => `${t.cs ? 's' : 'i'}:${t.h}`))
  const fresh = hashes(phrases)
    .filter((t) => !have.has(`i:${t.h}`) && !cleared.has(t.h))
    .map((t) => ({ ...t, l }))
  return { rules: { ...rules, labels, terms: [...kept, ...fresh] }, added: fresh.length, removed: rules.terms.length - kept.length }
}

/** Every run of `n` words of one phrase (none when it is shorter). */
function runsOf(text, n) {
  const w = (termKey(text, false) ?? '').split(' ').filter(Boolean)
  return Array.from({ length: Math.max(0, w.length - n + 1) }, (_, i) => w.slice(i, i + n).join(' '))
}

/**
 * The rule set with every term of `other` it lacks (and its history baseline), labels mapped by
 * name. Refused when the seeds differ: a hash of another seed matches nothing.
 */
export function mergeRules(rules, other) {
  if ((rules.seed ?? 0) !== (other.seed ?? 0)) throw new Error('the rule files to merge have different seeds')
  const labels = [...(rules.labels ?? [])]
  const labelOf = (t, set) => t.label ?? set.labels?.[t.l]
  const have = new Set(rules.terms.map((t) => `${t.cs ? 's' : 'i'}:${t.h}`))
  const fresh = []
  for (const t of other.terms) {
    const k = `${t.cs ? 's' : 'i'}:${t.h}`
    if (have.has(k)) continue
    have.add(k)
    const name = labelOf(t, other)
    let l = labels.indexOf(name)
    if (l < 0) l = labels.push(name) - 1
    const { label: _drop, ...rest } = t
    fresh.push({ ...rest, l })
  }
  const baseline = [...new Set([...(rules.baseline ?? []), ...(other.baseline ?? [])])]
  return { rules: { ...rules, labels, terms: [...rules.terms, ...fresh], ...(baseline.length ? { baseline } : {}) }, added: fresh.length }
}

function readWalnutProfile() {
  const r = spawnSync('walnut', ['tools', 'call', 'memory_read', JSON.stringify({ doc: 'user', limit: 1_000_000 })], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 60_000 })
  if (r.status !== 0) throw new Error(`walnut memory_read failed: ${(r.stderr || r.stdout || '').trim().split('\n').pop()}`)
  const answer = JSON.parse(r.stdout)
  // a page of the text is not the profile: phrases of the rest would go missing
  if (answer?.page) throw new Error('walnut memory_read returned one page of the profile, not the whole text')
  const content = answer?.memory?.content
  if (typeof content !== 'string' || !content.trim()) throw new Error('walnut memory_read returned no profile text')
  return content
}

function main() {
  const argv = process.argv.slice(2)
  const profiles = []
  let rulesFile = path.join(os.homedir(), '.config/walnut-leak/leak-rules.json')
  let allowFile = path.join(os.homedir(), '.config/walnut-leak/profile-allow.txt')
  let dry = false
  let words = DEFAULT_WORDS
  const merges = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--profile') profiles.push(fs.readFileSync(argv[++i], 'utf8'))
    else if (a === '--profile-walnut') profiles.push(readWalnutProfile())
    else if (a === '--rules') rulesFile = argv[++i]
    else if (a === '--allow') allowFile = argv[++i]
    else if (a === '--dry-run') dry = true
    else if (a === '--words') words = Number(argv[++i])
    else if (a === '--merge-rules') merges.push(argv[++i])
    else throw new Error(`unknown argument ${a}`)
  }
  if (!profiles.length && !merges.length) throw new Error('pass --profile <file>, --profile-walnut or --merge-rules <file>')
  const allow = fs.existsSync(allowFile) ? fs.readFileSync(allowFile, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')) : []
  const phrases = [...new Set(profiles.flatMap((p) => profilePhrases(p, { allow, words })))]
  let rules = JSON.parse(decodeRules(fs.readFileSync(rulesFile, 'utf8')))
  let merged = 0
  for (const m of merges) {
    const r = mergeRules(rules, JSON.parse(decodeRules(fs.readFileSync(m, 'utf8'))))
    rules = r.rules
    merged += r.added
  }
  const { rules: next, added: own, removed } = addProfileRules(rules, phrases, { allow })
  const added = own + merged
  const total = next.terms.filter((t) => next.labels[t.l] === PROFILE_LABEL).length
  console.error(`profile-leak-rules: ${phrases.length} phrases, ${own} new, ${merged} merged, ${removed} cleared by the allow file, ${total} ${PROFILE_LABEL} rules in ${rulesFile}${dry ? ' (dry run, nothing written)' : ''}`)
  if (dry || added + removed === 0) return
  const tmp = `${rulesFile}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 })
  fs.renameSync(tmp, rulesFile)
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  try { main() } catch (e) { console.error(`profile-leak-rules: ${e.message}`); process.exit(2) }
}
