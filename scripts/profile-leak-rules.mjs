#!/usr/bin/env bun
/**
 * Adds the user's own profile text to the private leak rules, so the leak gate
 * (scripts/leak-scan/scan-git.mjs: the commit, push and land checks and the write-time guard)
 * refuses a change that copies it: a test that quotes a line of the profile, or a run of six
 * words of it in a comment, a doc or a commit message.
 *
 *   bun scripts/profile-leak-rules.mjs (--profile <file> | --profile-walnut)...
 *       [--rules <file>] [--allow <file>] [--dry-run]
 *
 * Every run of PHRASE_WORDS words of the profile becomes one hashed, source-only term rule
 * labelled `user-profile-text` (the rule file never holds the words in the clear). A run is
 * matched the way any term is: case-insensitive, on word boundaries, whatever joins its words.
 * The rules only grow: a line the user later removes from the profile stays covered, since an
 * agent started before the change may still copy it. --allow names a file of phrases, one per
 * line, whose runs are left out (product wording that already says the same words in public).
 *
 * --profile-walnut reads the profile through the walnut CLI (memory_read doc "user"), for a
 * host that holds no copy of it on disk. --rules defaults to the private rule file the gate
 * reads (~/.config/walnut-leak/leak-rules.json). Exit: 0 written (or nothing new), 2 error.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { compileRules, decodeRules, termKey } from './leak-scan/core.mjs'

export const PROFILE_LABEL = 'user-profile-text'
// six words: the longest term a rule holds, and long enough that ordinary English rarely repeats it
export const PHRASE_WORDS = 6
const LONG_WORD = /[a-z]{4,}/

/** The profile's text without its front matter. */
function body(text) {
  return text.replace(/^---\n[\s\S]*?\n---\n/, '')
}

/** Every run of PHRASE_WORDS words of `text`, in the normal form a term is hashed in. */
export function profilePhrases(text, { allow = [] } = {}) {
  const words = (termKey(body(text), false) ?? '').split(' ').filter(Boolean)
  const allowed = allow.map((a) => ` ${termKey(a, false) ?? ''} `)
  const out = new Set()
  for (let i = 0; i + PHRASE_WORDS <= words.length; i++) {
    const run = words.slice(i, i + PHRASE_WORDS)
    // a run of only short words and numbers ("11 17 a b") says nothing of the user
    if (!run.some((w) => LONG_WORD.test(w))) continue
    const key = run.join(' ')
    if (allowed.some((a) => a.includes(` ${key} `))) continue
    out.add(key)
  }
  return [...out]
}

/**
 * The rule set with a term for every phrase it lacks, hashed with the set's own seed. The
 * other rules and the history baseline are kept as they are.
 */
export function addProfileRules(rules, phrases) {
  const seed = rules.seed ?? 0
  const labels = [...(rules.labels ?? [])]
  let l = labels.indexOf(PROFILE_LABEL)
  if (l < 0) l = labels.push(PROFILE_LABEL) - 1
  const have = new Set(rules.terms.map((t) => `${t.cs ? 's' : 'i'}:${t.h}`))
  const fresh = compileRules(phrases.map((value) => ({ label: PROFILE_LABEL, kind: 'term@source', value })), { seed }).terms
    .filter((t) => !have.has(`i:${t.h}`))
    .map((t) => ({ ...t, l }))
  return { rules: { ...rules, labels, terms: [...rules.terms, ...fresh] }, added: fresh.length }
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
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--profile') profiles.push(fs.readFileSync(argv[++i], 'utf8'))
    else if (a === '--profile-walnut') profiles.push(readWalnutProfile())
    else if (a === '--rules') rulesFile = argv[++i]
    else if (a === '--allow') allowFile = argv[++i]
    else if (a === '--dry-run') dry = true
    else throw new Error(`unknown argument ${a}`)
  }
  if (!profiles.length) throw new Error('pass --profile <file> or --profile-walnut')
  const allow = fs.existsSync(allowFile) ? fs.readFileSync(allowFile, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#')) : []
  const phrases = [...new Set(profiles.flatMap((p) => profilePhrases(p, { allow })))]
  const rules = JSON.parse(decodeRules(fs.readFileSync(rulesFile, 'utf8')))
  const { rules: next, added } = addProfileRules(rules, phrases)
  const total = next.terms.filter((t) => next.labels[t.l] === PROFILE_LABEL).length
  console.error(`profile-leak-rules: ${phrases.length} phrases, ${added} new, ${total} ${PROFILE_LABEL} rules in ${rulesFile}${dry ? ' (dry run, nothing written)' : ''}`)
  if (dry || added === 0) return
  const tmp = `${rulesFile}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 })
  fs.renameSync(tmp, rulesFile)
}

if (import.meta.main ?? process.argv[1] === new URL(import.meta.url).pathname) {
  try { main() } catch (e) { console.error(`profile-leak-rules: ${e.message}`); process.exit(2) }
}
