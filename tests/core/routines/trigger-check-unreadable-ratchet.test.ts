/**
 * Every check Walnut ships says when it could not read, never a quiet "nothing new"
 * (trigger-unreadable-core.ts; 2026-12-20: an expired sign-in left a dozen watches reporting
 * "no change" for twelve hours while none of them had read anything).
 *
 * - Each trigger template in src (a plugin's ready-made check, registered with
 *   `registry.triggerTemplate`) has a path that answers `unreadable`: a new template without one
 *   fails here until it reports a failed read (an account to sign in again, a source that refused
 *   it) as `unreadable`, or exits with an error for a broken check.
 * - The mail template does so for an account waiting for a new sign-in.
 * - What agents read when they write a check (the op's contract, the walnut-trigger skill) tells
 *   them to print `unreadable`, never a bare `fire: false`, for a failed read.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMailTriggerTemplate } from '../../../src/integrations/mail/trigger-template.js'
import type { MailAccountDto } from '../../../src/integrations/mail/contract.js'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|js|mjs)$/.test(e.name)) out.push(p)
  }
  return out
}

/** A module that defines a template's check: it names a check function beside a template's `every` and `params`. */
function definesTemplateCheck(text: string): boolean {
  return /\basync check\s*\(\s*params/.test(text) && /\bevery:\s*'/.test(text) && /\bparams:\s*\[/.test(text)
}

describe('every check Walnut ships says when it could not read', () => {
  const templates = walk(SRC).filter((f) => definesTemplateCheck(fs.readFileSync(f, 'utf8')))

  it('finds the template checks it guards (the scan still matches how templates are written)', () => {
    expect(templates.map((f) => path.relative(ROOT, f))).toContain('src/integrations/mail/trigger-template.ts')
  })

  it.each(templates.map((f) => path.relative(ROOT, f)))('%s answers unreadable for a failed read', (rel) => {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    expect(text, `${rel} defines a trigger template check with no "unreadable" answer: when its source cannot be read `
      + '(an account to sign in again, a refused call), return { fire: false, unreadable: "<why>" } instead of a quiet answer '
      + '(src/providers/trigger-unreadable-core.ts)').toMatch(/^(?!\s*(?:\/\/|\*|\/\*)).*\bunreadable\s*:\s*[`'"]/m)
  })

  it('the mail template: an account waiting for a new sign-in is said, never read as no new mail', async () => {
    const T0 = Date.parse('2026-12-20T04:00:00Z')
    const accounts = [
      { accountId: 'imap:me', address: 'me@example.com', displayName: 'Me', state: 'auth-required' },
      { accountId: 'imap:work', address: 'work@example.org', displayName: 'Work', state: 'active' },
    ] as MailAccountDto[]
    const template = createMailTriggerTemplate({
      listAccounts: async () => accounts,
      store: { mailboxesByRole: async () => [], listMessages: async () => [] },
    })
    const state = { armedAt: T0, since: {}, sentSince: {}, sentArmedAt: T0 }
    const now = new Date(T0 + 600_000).toISOString()
    const one = await template.check({ account: 'imap:me' }, { state, now }) as { fire: boolean; unreadable?: string; state?: unknown }
    expect(one.fire).toBe(false)
    expect(one.unreadable).toContain('me@example.com')
    expect(one.state).toEqual(state)
    // A watch on the account that reads, or on all of them while one still reads, is quiet as before.
    expect((await template.check({ account: 'imap:work' }, { state, now }) as { unreadable?: string }).unreadable).toBeUndefined()
    expect((await template.check({}, { state, now }) as { unreadable?: string }).unreadable).toBeUndefined()
    accounts[1]!.state = 'auth-required'
    expect((await template.check({}, { state, now }) as { unreadable?: string }).unreadable).toContain('work@example.org')
  })

  it('what an agent reads when it writes a check says to print unreadable, never a bare fire:false', () => {
    const op = fs.readFileSync(path.join(SRC, 'ops/triggers.ts'), 'utf8')
    expect(op).toMatch(/"unreadable":"why"\}, never a bare fire:false/)
    const skill = fs.readFileSync(path.join(SRC, 'data/skills/walnut-trigger/SKILL.md'), 'utf8')
    expect(skill).toContain('{"fire": false, "unreadable": "')
    expect(skill).toMatch(/never a bare\s+`fire: false`/)
  })
})
