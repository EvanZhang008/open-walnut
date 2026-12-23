/**
 * A renewed sign-in leaves every open letter that asked for it (sign-in-renewed.ts). 2026-12-22, on
 * the user's own inbox: he had signed in again on the Mac and on the dev box, and the round's letter
 * stayed open under last night's expiry. The certificate alert closed only the letter it held then,
 * and the dev box's check had no way to say its part was done.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('sign-in-renewed', { IS_EPHEMERAL: true }))
/** What the certificate on disk says, in place of a real ssh. */
const cert = vi.hoisted(() => ({ expiresAt: 0 }))
vi.mock('../../src/providers/ssh-credential-evidence.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/providers/ssh-credential-evidence.js')>(),
  sshCertificateExpiry: async () => cert.expiresAt,
}))
import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { sendLetterOnce, listLetters, getLetter } from '../../src/core/human-inbox/store.js'
import { clearRenewedSignIns, reportSignInRenewed } from '../../src/core/human-inbox/sign-in-renewed.js'
import { credentialAskLeft } from '../../src/core/human-inbox/credential-ask.js'
import { joinedInstruction } from '../../src/core/human-inbox/joined-letter.js'
import { handleHumanInboxRelayAction } from '../../src/core/human-inbox/relay.js'
import { startCertExpiryAlert, runningCertExpiryAlert } from '../../src/core/hosts/ssh-cert-expiry-alert.js'

const HOUR = 3_600_000
const OLD = Date.now() - HOUR
const NEW = Date.now() + 40 * HOUR

beforeEach(async () => {
  for (let i = 0; i < 5; i++) {
    await listLetters().catch(() => {})
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    const [open, closed] = await Promise.all([listLetters(), listLetters({ archived: true })])
    if (!open.letters.length && !closed.letters.length) break
  }
  await saveConfig({ ssh_login_hint: 'run acmelogin on the Mac', hosts: { cloudbox: { hostname: 'box.example.test', label: 'Cloud workstation', user: 'dev' } } } as never)
})

const macWarning = (expiresAt: number) => sendLetterOnce({ subject: 'The SSH certificate runs out', type: 'review', markdown: 'Run acmelogin on the Mac.',
  credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt }, sender: { sessionId: 'external', host: 'local' } }, { opKey: `ssh-cert-expiry:${expiresAt}`, quiet: true })
/** The dev box's ask names the Mac's certificate beside its own, as the user's sign-in check does. */
const boxAsk = (expiresAt: number) => sendLetterOnce({ subject: 'cloudbox needs its login', type: 'review', markdown: 'On cloudbox.',
  credentialAsk: { host: 'cloudbox', kind: 'login-cookie', expiresAt, also: [{ host: '__local__', kind: 'ssh-certificate', expiresAt }] }, sender: { sessionId: 'external' } }, { quiet: true })
/** The production shape: the Mac's warning, with the dev box's ask joined to it. */
async function round() {
  const { letter } = await macWarning(OLD)
  expect((await boxAsk(OLD)).letter.id).toBe(letter.id)
  return letter.id
}
const clearMac = () => clearRenewedSignIns({ host: '__local__', kinds: ['ssh-certificate'], expiredBefore: NEW - 60_000 })

describe('a renewed sign-in leaves the open letters', () => {
  it('the Mac, then the dev box: the letter is retitled for what is left, then closes itself with a reason', async () => {
    const id = await round()
    expect(await clearMac()).toEqual([])
    const left = await getLetter(id)
    expect(left?.archived).toBe(false)
    expect(left?.credentialAsk).toMatchObject({ host: 'cloudbox', kind: 'login-cookie' })
    expect(left?.credentialAsk?.also).toBeUndefined()
    expect(left?.subject).toContain('Cloud workstation')
    const said = await reportSignInRenewed(id, { host: 'cloudbox' })
    expect(said.renewed).toBe('closed')
    expect(said.letter).toMatchObject({ archived: true, archivedReason: 'settled' })
    expect(said.letter.settled?.reason).toContain('signed in again')
    expect((await reportSignInRenewed(id, { host: 'cloudbox' })).renewed).toBe('unchanged')
  })
  it('the other order: the dev box first, then the Mac closes it', async () => {
    const id = await round()
    expect((await reportSignInRenewed(id, { host: 'cloudbox' })).renewed).toBe('narrowed')
    expect(await clearMac()).toEqual([id])
    expect((await getLetter(id))?.archived).toBe(true)
  })
  it('an expiry not renewed yet, and one that is not known, stay asked', async () => {
    const { letter } = await macWarning(NEW)
    expect(await clearMac()).toEqual([])
    expect((await getLetter(letter.id))?.archived).toBe(false)
    const ask = { host: '__local__', kind: 'ssh-certificate' as const }
    expect(credentialAskLeft(ask, { host: '__local__', kinds: ['ssh-certificate'], expiredBefore: NEW })).toMatchObject(ask)
    expect(credentialAskLeft({ ...ask, expiresAt: OLD }, { host: '__local__', kinds: ['ssh-certificate'], expiredBefore: NEW })).toBeUndefined()
  })
  it('the running certificate alert does it: a renewal clears a letter an earlier expiry opened, with no episode of its own', async () => {
    const id = await round()
    cert.expiresAt = NEW
    vi.stubEnv('WALNUT_SSH_CERT_LETTER', '1')
    const stop = await startCertExpiryAlert({})
    try {
      expect(await runningCertExpiryAlert()!.episode()).toBeNull()
      await runningCertExpiryAlert()!.check()
      const left = await getLetter(id)
      expect(left?.archived).toBe(false)
      expect(left?.credentialAsk).toMatchObject({ host: 'cloudbox' })
      expect(left?.credentialAsk?.also).toBeUndefined()
    } finally { stop(); vi.unstubAllEnvs() }
  })
  it('a sign-in that works before the warned expiry is no renewal: the report names the new one', async () => {
    const soon = Date.now() + 2 * HOUR
    const { letter } = await macWarning(soon)
    const early = await reportSignInRenewed(letter.id, { host: '__local__' })
    expect(early.renewed).toBe('unchanged')
    expect(early.still_asks).toEqual([`__local__: ssh-certificate (${new Date(soon).toISOString()})`])
    expect((await reportSignInRenewed(letter.id, { host: '__local__', valid_until: soon })).renewed).toBe('unchanged')
    expect((await reportSignInRenewed(letter.id, { host: '__local__', valid_until: new Date(NEW).toISOString() })).renewed).toBe('closed')
  })
  it('a machine is known by the name its user sees too, and the companion\'s relay reports the same way', async () => {
    const id = await round()
    const said = await handleHumanInboxRelayAction('settle', { id, renewed: { host: 'cloud workstation' } }) as { renewed: string; still_asks: string[] }
    expect(said.renewed).toBe('narrowed')
    expect(said.still_asks).toHaveLength(1)
    expect(said.still_asks[0]).toContain('__local__: ssh-certificate')
    expect((await reportSignInRenewed(id, { host: 'nobox' })).renewed).toBe('unchanged')
  })
  it('another sender\u2019s letter drops the renewed machine, and only a report closes it', async () => {
    const { letter } = await sendLetterOnce({ subject: 'Sign in again on both machines', type: 'review', markdown: 'My check waits for it.',
      credentialAsk: { host: 'cloudbox', kind: 'login', also: [{ host: '__local__', kind: 'ssh-certificate', expiresAt: OLD }] }, sender: { sessionId: 's-1', taskId: 'task-1' } }, { quiet: true })
    expect(await clearMac()).toEqual([])
    const left = await getLetter(letter.id)
    expect(left?.archived).toBe(false)
    expect(left?.credentialAsk?.also).toBeUndefined()
    expect(left?.subject).toBe('Sign in again on both machines')
    expect((await reportSignInRenewed(letter.id, { host: 'cloudbox', kinds: ['login-cookie'] })).renewed).toBe('unchanged')
    expect((await reportSignInRenewed(letter.id, { host: 'cloudbox' })).renewed).toBe('closed')
  })
  it('a letter that says more than a sign-in is never closed by a report', async () => {
    const credentialAsk = { host: 'cloudbox', kind: 'login' as const }
    const decision = await sendLetterOnce({ subject: 'Sign in again on cloudbox, or drop the run?', type: 'action_required', markdown: 'Pick one.', actions: [{ id: 'drop', label: 'Drop the run' }], credentialAsk, sender: { sessionId: 's-1', taskId: 'task-1' } }, { quiet: true })
    expect((await reportSignInRenewed(decision.letter.id, { host: 'cloudbox' })).renewed).toBe('kept')
    expect((await getLetter(decision.letter.id))?.archived).toBe(false)
  })
  it('a sign-in an older version guessed from words is no reason to close: only one its writer named', async () => {
    const { letter } = await sendLetterOnce({ subject: 'Sign in again on cloudbox', type: 'review', markdown: 'Then read what else is here.',
      credentialAsk: { host: 'cloudbox', kind: 'login' }, sender: { sessionId: 's-1' } }, { quiet: true })
    expect((await getLetter(letter.id))?.credentialNamed).toBe(true)
    // The record as the older version wrote it: the ask, and no word on who named it.
    const index = path.join(WALNUT_HOME, 'human-inbox', 'index.json')
    const stored = JSON.parse(await fsp.readFile(index, 'utf8')) as { letters: Array<{ id: string; credentialNamed?: true }> }
    for (const l of stored.letters) delete l.credentialNamed
    await fsp.writeFile(index, JSON.stringify({ ...stored, updatedAt: new Date(Date.now() + 1000).toISOString() }))
    expect((await getLetter(letter.id))?.credentialNamed).toBeUndefined()
    expect((await reportSignInRenewed(letter.id, { host: 'cloudbox' })).renewed).toBe('kept')
    expect((await getLetter(letter.id))?.archived).toBe(false)
  })
  it('a letter that asks no sign-in is untouched, and a malformed report is refused', async () => {
    const { letter } = await sendLetterOnce({ subject: 'Which plan?', type: 'review', markdown: 'Read it.', sender: { sessionId: 's-1' } }, { quiet: true })
    expect((await reportSignInRenewed(letter.id, { host: 'cloudbox' })).renewed).toBe('unchanged')
    expect((await getLetter(letter.id))?.archived).toBe(false)
    for (const bad of [null, {}, { host: '' }, { host: 'cloudbox', kinds: [] }, { host: 'cloudbox', kinds: ['pin'] }, { host: 'cloudbox', valid_until: 'soon' }]) {
      await expect(reportSignInRenewed(letter.id, bad)).rejects.toMatchObject({ status: 400 })
    }
    await expect(reportSignInRenewed('lt-aaaaaaaa-bbbbbb', { host: 'cloudbox' })).rejects.toMatchObject({ status: 404 })
  })
  it('a sender whose ask joined another letter is told how to say its machine is done', () => {
    const joined = { id: 'lt-1', why: 'same_sign_in' as const, yours: false, sentBy: 'Walnut itself', turnAdded: true, answerHere: false, machine: 'cloudbox' }
    expect(joinedInstruction(joined)).toContain('human_inbox_mark {"id":"lt-1","renewed":{"host":"cloudbox"}}')
    expect(joinedInstruction({ ...joined, why: 'same_matter', machine: undefined })).not.toContain('renewed')
  })
})
