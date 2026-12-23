/**
 * A sign-in ask goes only into an open letter of its own round, and that letter's title says what
 * it asks now (sign-in-round.ts). 2026-12-22, on the user's own inbox: the warning that the Mac's
 * certificate ran out in three hours went as a turn into a two-month-old letter titled about
 * something else; and a dev box's ask went under last night's title about the Mac, long renewed.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('sign-in-round', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { sendLetterOnce, listLetters, getLetter, archiveAlertLetter } from '../../src/core/human-inbox/store.js'
import { inSignInRound, SIGN_IN_ROUND_MS } from '../../src/core/human-inbox/sign-in-round.js'
import type { CredentialKind } from '../../src/core/human-inbox/credential-ask.js'

const HOUR = 3_600_000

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
  credentialAsk: { host: '__local__', kind: 'login' }, actions: [{ id: 'done', label: 'Done' }], sender: task }, { createdAt, quiet: true })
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
})

describe('Walnut\'s own sign-in letter is titled by what it asks now', () => {
  const done = (expiresAt: number) => ({ ref: `ssh-cert-expiry:${expiresAt}`, opts: { done: { host: '__local__', kinds: ['ssh-certificate'] as CredentialKind[] }, reason: 'Renewed.' } })
  it('a second machine joins: both are named; the Mac renewed: only the box is, by the name the user sees', async () => {
    const soon = Date.now() + 3 * HOUR
    const mac = await macWarning(soon)
    expect((await boxAsk(soon + HOUR, soon)).letter.id).toBe(mac.letter.id)
    const both = (await getLetter(mac.letter.id))!
    expect(both.subject).toMatch(/^Sign-in runs out as early as .+: sign in again on .+ and Cloud workstation(?: before bed)?$/)
    const d = done(soon)
    expect(await archiveAlertLetter({ letterId: mac.letter.id, opKey: d.ref }, d.opts)).toBe('narrowed')
    const left = (await getLetter(mac.letter.id))!
    expect(left.subject).toMatch(/^Sign-in runs out .+: sign in again on Cloud workstation(?: before bed)?$/)
  })
  it('another sender\'s letter keeps the title its sender gave it', async () => {
    const recent = await oldLetter(Date.now() - HOUR)
    await macWarning(Date.now() + 3 * HOUR)
    expect((await getLetter(recent.letter.id))?.subject).toBe('Form 9: please run acmelogin on the Mac')
  })
})
