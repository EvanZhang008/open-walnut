/**
 * A sign-in ask goes only into an open letter of its own round, and that letter's title says what
 * it asks now (sign-in-round.ts). 2026-12-22, on the user's own inbox: the warning that the Mac's
 * certificate ran out in three hours went as a turn into a two-month-old letter titled about
 * something else; a dev box's ask went under last night's title about the Mac, long renewed; and a
 * rolled-back deploy's decision letter, one option of which starts with a login, read as a sign-in ask.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('sign-in-round', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { sendLetterOnce, listLetters, getLetter, archiveAlertLetter } from '../../src/core/human-inbox/store.js'
import { resolveCredentialAsk } from '../../src/core/human-inbox/credential-ask.js'
import { inSignInRound, signInSubject, SIGN_IN_ROUND_MS } from '../../src/core/human-inbox/sign-in-round.js'
import { readSignInPlaces } from '../../src/core/sign-in-places.js'
import { openTaskSignInLetter } from '../../src/core/sign-in-ask.js'
import type { CredentialKind } from '../../src/core/human-inbox/credential-ask.js'

const HOUR = 3_600_000
const ROOT = path.resolve(__dirname, '../..')

beforeEach(async () => {
  // A write the last test's events started can land after the wipe: wipe until a read finds none.
  for (let i = 0; i < 5; i++) {
    await listLetters().catch(() => {})
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    const [open, closed] = await Promise.all([listLetters(), listLetters({ archived: true })])
    if (!open.letters.length && !closed.letters.length) break
  }
  await saveConfig({ ssh_login_hint: 'run acmelogin on the Mac', hosts: { cloudbox: { hostname: 'box.example.test', label: 'Cloud workstation', user: 'dev' } } } as never)
})

const task = { sessionId: 'session-old', taskId: 'task-old' }
/** A task's letter that once asked for the Mac's sign-in, still open. */
const oldLetter = (createdAt: number) => sendLetterOnce({ subject: 'Form 9: please run acmelogin on the Mac', type: 'action_required', markdown: 'The mail check stopped.',
  actions: [{ id: 'done', label: 'Done' }], sender: task }, { createdAt, quiet: true })
const macWarning = (expiresAt: number) => sendLetterOnce({ subject: `The SSH certificate runs out ${expiresAt}`, type: 'review', markdown: 'Run acmelogin on the Mac.',
  credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt }, sender: { sessionId: 'external', host: 'local' } }, { opKey: `ssh-cert-expiry:${expiresAt}`, quiet: true })
/** The dev box's own ask of the round: its login, and the Mac's certificate beside it. */
const boxAsk = (expiresAt: number, macExpiresAt: number) => sendLetterOnce({ subject: 'cloudbox needs its login', type: 'review', markdown: 'On cloudbox.',
  credentialAsk: { host: 'cloudbox', kind: 'login-cookie', expiresAt, also: [{ host: '__local__', kind: 'ssh-certificate', expiresAt: macExpiresAt }] }, sender: { sessionId: 'external' } }, { quiet: true })

describe('an open letter of an earlier round takes no sign-in ask', () => {
  it('the certificate warning is a letter of its own beside a two-month-old open letter about the Mac, under its own title', async () => {
    const old = await oldLetter(Date.now() - 60 * 24 * HOUR)
    const warning = await macWarning(Date.now() + 3 * HOUR)
    expect(warning.duplicate).toBe(false)
    expect(warning.letter.id).not.toBe(old.letter.id)
    expect(warning.letter.subject).toContain('SSH certificate runs out')
    expect((await getLetter(old.letter.id))?.thread).toHaveLength(0)
  })
  it('one asked this round takes it, whoever sent it', async () => {
    const recent = await oldLetter(Date.now() - HOUR)
    expect((await macWarning(Date.now() + 3 * HOUR)).letter.id).toBe(recent.letter.id)
  })
  it('another sender\'s turn never keeps an old letter alive; its own sender\'s does, and so does an expiry still ahead', () => {
    const now = Date.now()
    const letter = { createdAt: now - 30 * 24 * HOUR, sender: task, thread: [{ from: 'agent' as const, text: 'x', at: now - HOUR, sender: { sessionId: 'external' } }] }
    const scope = { host: '__local__', kind: 'login' as const }
    expect(inSignInRound(letter, scope, now)).toBe(false)
    expect(inSignInRound({ ...letter, thread: [{ ...letter.thread[0]!, sender: { sessionId: 'session-new', taskId: 'task-old' } }] }, scope, now)).toBe(true)
    expect(inSignInRound(letter, { ...scope, folded: [{ kind: 'ssh-certificate', expiresAt: now + HOUR }] }, now)).toBe(true)
    expect(inSignInRound(letter, { ...scope, expiresAt: now - HOUR }, now)).toBe(false)
    // A cookie good for a month keeps no old letter in the way of a certificate that runs out tonight.
    const cookie = { host: '__local__', kind: 'login-cookie' as const, expiresAt: now + 30 * 24 * HOUR }
    expect(inSignInRound(letter, cookie, now, { host: '__local__', kind: 'ssh-certificate', expiresAt: now + 3 * HOUR })).toBe(false)
    // Walnut's own alert about this machine closes its letter itself: open, it is still owed, however old.
    expect(inSignInRound({ ...letter, createdByOp: 'host-sign-in:login:1' }, scope, now)).toBe(true)
    expect(inSignInRound({ ...letter, createdByOp: 'ssh-cert-expiry:1' }, { host: 'cloudbox', kind: 'login' }, now)).toBe(false)
  })
  it('the same expiry sent again long after stays one letter', async () => {
    const gone = Date.now() - 2 * SIGN_IN_ROUND_MS
    const first = await sendLetterOnce({ subject: 'Renew cloudbox', type: 'review', markdown: 'On cloudbox.', credentialAsk: { host: 'cloudbox', kind: 'login', expiresAt: gone }, sender: task }, { createdAt: gone, quiet: true })
    const again = await sendLetterOnce({ subject: 'Renew cloudbox now', type: 'review', markdown: 'On cloudbox.', credentialAsk: { host: 'cloudbox', kind: 'login', expiresAt: gone }, sender: { sessionId: 'external' } }, { quiet: true })
    expect(again.letter.id).toBe(first.letter.id)
  })
  it('nor does it hold back a status or a card about that machine', async () => {
    await oldLetter(Date.now() - 60 * 24 * HOUR)
    expect((await readSignInPlaces([])).filter((p) => p.kind === 'letter')).toEqual([])
    expect(await openTaskSignInLetter()).toBeNull()
    const recent = await oldLetter(Date.now() - HOUR)
    expect((await readSignInPlaces([])).map((p) => p.letterId)).toEqual([recent.letter.id])
    expect((await openTaskSignInLetter())?.letterId).toBe(recent.letter.id)
  })
  it('guard: every reader that takes an open letter for a sign-in ask checks its round', () => {
    const readers: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`
        if (e.isDirectory()) { walk(rel); continue }
        if (!rel.endsWith('.ts')) continue
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf-8')
        // It lists the open letters and reads what each asks to sign in.
        if (/\b(?:listLetters|openLettersShared)\(/.test(src) && /\bstoredCredentialAskOf\(/.test(src)) readers.push(rel)
      }
    }
    walk('src')
    expect(readers).toEqual(expect.arrayContaining(['src/core/sign-in-ask.ts', 'src/core/sign-in-places.ts']))
    for (const file of readers) {
      const src = fs.readFileSync(path.join(ROOT, file), 'utf-8')
      expect(/\binSignInRound\(|\bfindCredentialLetter\(/.test(src), `${file}: skip a letter of an earlier round (sign-in-round.ts inSignInRound)`).toBe(true)
    }
  })
})

describe('Walnut\'s own sign-in letter is titled by what it asks now', () => {
  const done = (expiresAt: number) => ({ ref: `ssh-cert-expiry:${expiresAt}`, opts: { done: { host: '__local__', kinds: ['ssh-certificate'] as CredentialKind[] }, reason: 'Renewed.' } })
  it('a second machine joins: both are named; the Mac renewed: only the box is, by the name the user sees', async () => {
    const soon = Date.now() + 3 * HOUR
    const mac = await macWarning(soon)
    expect((await boxAsk(soon + HOUR, soon)).letter.id).toBe(mac.letter.id)
    const both = (await getLetter(mac.letter.id))!
    expect(both.subject).toMatch(/^Sign in again on .+ and Cloud workstation \(the first runs out .+ UTC\)$/)
    const d = done(soon)
    expect(await archiveAlertLetter({ letterId: mac.letter.id, opKey: d.ref }, d.opts)).toBe('narrowed')
    const left = (await getLetter(mac.letter.id))!
    expect(left.subject).toMatch(/^Sign in again on Cloud workstation \(it runs out .+ UTC\)$/)
  })
  it('another sender\'s letter keeps the title its sender gave it', async () => {
    const recent = await oldLetter(Date.now() - HOUR)
    await macWarning(Date.now() + 3 * HOUR)
    expect((await getLetter(recent.letter.id))?.subject).toBe('Form 9: please run acmelogin on the Mac')
  })
  it('names an expiry only when it is ahead, in each letter language', () => {
    const now = Date.UTC(2026, 11, 22, 16, 0)
    const past = { host: 'cloudbox', kind: 'login' as const, expiresAt: now - HOUR }
    expect(signInSubject('en', past, () => 'Cloud workstation', now)).toBe('Sign in again on Cloud workstation')
    expect(signInSubject('en', { ...past, also: [{ host: 'boxb', kind: 'login', expiresAt: now + HOUR }] }, (h) => h, now)).toBe('Sign in again on cloudbox and boxb')
    expect(signInSubject('en', { ...past, expiresAt: 1.8e18 }, () => 'Cloud workstation', now)).toBe('Sign in again on Cloud workstation')
    expect(signInSubject('zh', { ...past, expiresAt: now + HOUR }, () => 'Cloud workstation', now)).toBe('\u8bf7\u91cd\u65b0\u767b\u5f55\uff1aCloud workstation\uff082026-12-22 17:00 UTC \u8fc7\u671f\uff09')
  })
})

describe('a login step inside a letter about something else is no sign-in ask', () => {
  it('a rolled-back deploy whose option starts with another login on the box', async () => {
    const markdown = '\u9009\u201c\u5148\u8bfb\u539f\u56e0\u201d\u8981\u5148\u505a\uff1a\n\n\u5728 cloudbox \u4e0a\u8dd1\u4e00\u6b21\u767b\u5f55\uff1a`acmelogin --other -k key.pub`\u3002'
    expect(await resolveCredentialAsk({ subject: 'The staging deploy was rolled back: retry, or read the cause first', markdown })).toBeUndefined()
    // Nor a plain "run <command>" in it: a decision keeps its buttons.
    const actions = [{ id: 'retry', label: 'Retry' }, { id: 'read', label: 'Read the cause first' }]
    expect(await resolveCredentialAsk({ subject: 'The staging deploy was rolled back', markdown: '- Run acmelogin on cloudbox', actions })).toBeUndefined()
    for (const subject of ['Sign-in needed on cloudbox', 'cloudbox needs its login', 'Please sign in on cloudbox', '\u8bf7\u767b\u5f55 cloudbox']) {
      expect((await resolveCredentialAsk({ subject, markdown: '- cloudbox: run acmelogin on cloudbox', actions }))?.host, subject).toBe('cloudbox')
    }
    expect((await resolveCredentialAsk({ subject: 'cloudbox \u7684 SSO \u767b\u5f55 90 \u5206\u949f\u5185\u5230\u671f', markdown: '- cloudbox\uff1a\u5728 cloudbox \u4e0a\u8dd1\u4e00\u6b21 `acmelogin`' }))?.host).toBe('cloudbox')
  })
})
