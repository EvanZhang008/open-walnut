/**
 * Guard: agents use Walnut Passwords by default, and another password manager (Bitwarden, Apple
 * Passwords, 1Password) only when the person names it (2026-11-30, the person: "it should use walnut
 * password by default unless separately asked", after tasks kept saving new logins to Bitwarden
 * because the skills they read said it was "the main password store for agents").
 *
 * Reads every instruction Walnut ships to agents (its skills, the op descriptions, the repo's
 * agent guides) and fails on a line that makes another store the default again; and checks that
 * the passwords skill says Walnut Passwords is the default and that agents have a way to save
 * into it (password_save), without which they fall back to the other store.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const STORE = /\b(bitwarden|bw|apple passwords|apw|1password)\b/i
const DEFAULT = [
  /\b(main|default|primary)\s+password\s+store\b/i,
  /\b(bitwarden|apple passwords|1password)\s+is\s+(the|their|the user's)\b/i,
  /\buse\s+(the\s+)?(bitwarden|1password|apple passwords)(\s+skill)?\s+(for|to)\b/i,
  /\b(every|each|all)\s+(credential|password|login)s?\b/i,
  /\bcredentials?\s+(are|is|live|lives)?\s*in\s+(bitwarden|1password)\b/i,
  /\b(fall\s+back|switch)\s+to\s+(bitwarden|1password|apple passwords)\b/i,
  /\bsave\b[^.]*\b(to|in|into)\s+(bitwarden|1password|apple passwords)\b/i,
]
const QUALIFIED = /only when|unless|names? (it|that|them|bitwarden)|walnut passwords|walnut-passwords|walnut pass\b|password_save|sync|import|export|while (walnut )?passwords is locked|locked/i

function walk(dir: string, keep: (f: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, keep, out)
    else if (keep(p)) out.push(p)
  }
  return out
}

function offendingLines(text: string): Array<{ line: number; text: string }> {
  const bad: Array<{ line: number; text: string }> = []
  text.split('\n').forEach((l, i) => {
    if (!STORE.test(l) || QUALIFIED.test(l)) return
    if (DEFAULT.some((re) => re.test(l))) bad.push({ line: i + 1, text: l.trim().slice(0, 200) })
  })
  return bad
}

const FILES = [
  ...walk(path.join(ROOT, 'src/data/skills'), (f) => f.endsWith('.md')),
  ...walk(path.join(ROOT, '.claude/skills'), (f) => f.endsWith('.md')),
  ...walk(path.join(ROOT, 'src/ops'), (f) => f.endsWith('.ts')),
  path.join(ROOT, 'CLAUDE.md'), path.join(ROOT, 'AGENTS.md'),
].filter((f) => fs.existsSync(f))

describe('agents default to Walnut Passwords', () => {
  it('no instruction makes another password manager the default store', () => {
    expect(FILES.length).toBeGreaterThan(20)
    const found = FILES.flatMap((f) => offendingLines(fs.readFileSync(f, 'utf8')).map((b) => `${path.relative(ROOT, f)}:${b.line}: ${b.text}`))
    expect(found, 'say "only when the user names it"; Walnut Passwords is the default').toEqual([])
  })

  it('the passwords skill says so, and agents can save into Walnut Passwords', () => {
    const skill = fs.readFileSync(path.join(ROOT, 'src/data/skills/walnut-passwords/SKILL.md'), 'utf8')
    const head = skill.split('\n---')[0]
    expect(head).toMatch(/Walnut Passwords is the agents' password store by default/)
    expect(head).toMatch(/password_save/)
    expect(fs.readFileSync(path.join(ROOT, 'src/ops/vault.ts'), 'utf8')).toMatch(/name: 'password_save'/)
  })

  it('catches the wording that sent agents to Bitwarden', () => {
    for (const l of [
      "Evan's main password store for agents. Read, create, and manage passwords through Bitwarden CLI (bw).",
      '**Bitwarden is the password store agents use, for both reading and writing.**',
      'If it cannot, fall back to Bitwarden rather than prompting again.',
      '- Credentials in Bitwarden as "example.com"',
      'Generate the passcode and save it to Bitwarden.',
    ]) expect(offendingLines(l), l).not.toEqual([])
    expect(offendingLines('Use `bw` only when the user names Bitwarden for a step.')).toEqual([])
  })
})
