/**
 * A renewed sign-in leaves every open letter that asked for it (sign-in-renewed.ts). A letter can ask
 * for sign-ins on more than one machine, and it must not stay open under an expiry that is already
 * renewed. Closing only the letter the certificate alert currently holds is not enough, and a remote
 * host's check needs a way to report that its part is done.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('sign-in-renewed', { IS_EPHEMERAL: true }))
/** What the certificate on disk says, in place of a real ssh. */
const cert = vi.hoisted(() => ({ reads: 0, expiresAt: 0, signedAt: undefined as number | undefined }))
vi.mock('../../src/providers/ssh-credential-evidence.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/providers/ssh-credential-evidence.js')>(),
  sshCertificateExpiry: async () => { cert.reads++; return cert.expiresAt },
  certSignedAt: (at: number) => (at === cert.expiresAt ? cert.signedAt : undefined),
}))
import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { sendLetterOnce, getLetter, readLetterIndexForReplica, setLetterState } from '../../src/core/human-inbox/store.js'
import { clearRenewedSignIns, reportSignInRenewed } from '../../src/core/human-inbox/sign-in-renewed.js'
import { credentialAskLeft } from '../../src/core/human-inbox/credential-ask.js'
import { joinedInstruction } from '../../src/core/human-inbox/joined-letter.js'
import { handleHumanInboxRelayAction } from '../../src/core/human-inbox/relay.js'
import { startCertExpiryAlert, runningCertExpiryAlert } from '../../src/core/hosts/ssh-cert-expiry-alert.js'
import { wipeInbox } from '../helpers/wipe-inbox.js'
import { missedDue } from '../../src/core/watch-guard/due.js'

const HOUR = 3_600_000
const OLD = Date.now() - HOUR
const NEW = Date.now() + 40 * HOUR

beforeEach(async () => {
  await wipeInbox(WALNUT_HOME)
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
    cert.reads = 0
    const stop = await startCertExpiryAlert({})
    try {
      // Read at the start, minutes before the first check, so the words know when it was signed after a restart.
      await vi.waitFor(() => expect(cert.reads).toBe(1))
      expect(await runningCertExpiryAlert()!.episode()).toBeNull()
      await runningCertExpiryAlert()!.check()
      const left = await getLetter(id)
      expect(left?.archived).toBe(false)
      expect(left?.credentialAsk).toMatchObject({ host: 'cloudbox' })
      expect(left?.credentialAsk?.also).toBeUndefined()
    } finally { stop(); vi.unstubAllEnvs() }
  })
  describe('one command signs in to the whole machine (config sign_in_together)', () => {
    const TOGETHER = [{ machines: ['__local__', 'cloudbox'], run: 'acmelogin-all' }]
    const setTogether = async (sign_in_together?: unknown) => saveConfig({ ssh_login_hint: 'run acmelogin on the Mac', ...(sign_in_together ? { sign_in_together } : {}),
      hosts: { cloudbox: { hostname: 'box.example.test', label: 'Cloud workstation', user: 'dev' } } } as never)
    /** Setup: Walnut's own warning, joined by the remote host's check that also asks for this machine's cookie, then a sign-in on this machine. */
    async function renewedAfter(sign_in_together: unknown, signedAt: () => number) {
      await setTogether(sign_in_together)
      await fsp.rm(path.join(WALNUT_HOME, 'local'), { recursive: true, force: true })
      const soon = Date.now() + HOUR
      Object.assign(cert, { expiresAt: soon, signedAt: undefined })
      vi.stubEnv('WALNUT_SSH_CERT_LETTER', '1')
      const stop = await startCertExpiryAlert({})
      try {
        await runningCertExpiryAlert()!.check()
        const id = (await runningCertExpiryAlert()!.episode())!.letterId!
        const joined = await sendLetterOnce({ subject: 'cloudbox needs its login', type: 'review', markdown: 'Both.', sender: { sessionId: 'external' },
          credentialAsk: { host: 'cloudbox', kind: 'ssh-certificate', expiresAt: soon, also: [{ host: '__local__', kind: 'login-cookie', expiresAt: soon }] } }, { quiet: true })
        expect(joined.letter.id).toBe(id)
        expect((await reportSignInRenewed(id, { host: 'cloudbox', valid_until: NEW })).renewed).toBe('narrowed')
        Object.assign(cert, { expiresAt: NEW, signedAt: signedAt() })
        await runningCertExpiryAlert()!.check()
        return (await getLetter(id))!
      } finally { stop(); vi.unstubAllEnvs(); cert.signedAt = undefined }
    }
    it('a new certificate closes the letter that also asked for the cookie, at the first check', async () => {
      expect(await renewedAfter(TOGETHER, () => Date.now() + 1000)).toMatchObject({ archived: true, archivedReason: 'settled' })
    })
    it('nothing named, or a letter that asked again after the sign-in: the cookie stays asked', async () => {
      for (const l of [await renewedAfter(undefined, () => Date.now() + 1000), await renewedAfter(TOGETHER, () => Date.now() - HOUR)]) {
        expect(l.archived).toBe(false)
        expect(l.credentialAsk).toMatchObject({ host: '__local__', kind: 'login-cookie' })
        expect(l.credentialAsk?.also).toBeUndefined()
        await wipeInbox(WALNUT_HOME)
      }
    })
    it('a question with buttons the warning joined stays open: its sender\u2019s to close', async () => {
      await setTogether(TOGETHER)
      await fsp.rm(path.join(WALNUT_HOME, 'local'), { recursive: true, force: true })
      const soon = Date.now() + HOUR
      const { letter } = await sendLetterOnce({ subject: 'Sign in again here, or drop the run?', type: 'action_required', markdown: 'Pick one.', actions: [{ id: 'drop', label: 'Drop the run' }],
        credentialAsk: { host: '__local__', kind: 'login-cookie', expiresAt: soon }, sender: { sessionId: 's-1', taskId: 'task-1' } }, { quiet: true })
      Object.assign(cert, { expiresAt: soon, signedAt: undefined })
      vi.stubEnv('WALNUT_SSH_CERT_LETTER', '1')
      const stop = await startCertExpiryAlert({})
      try {
        await runningCertExpiryAlert()!.check()
        expect((await runningCertExpiryAlert()!.episode())!.letterId).toBe(letter.id)
        Object.assign(cert, { expiresAt: NEW, signedAt: Date.now() + 1000 })
        await runningCertExpiryAlert()!.check()
      } finally { stop(); vi.unstubAllEnvs(); cert.signedAt = undefined }
      const kept = (await getLetter(letter.id))!
      expect(kept.archived).toBe(false)
      expect(kept.signInDoneAt).toBeGreaterThan(0)
    })
    it('a letter he brings back after the sign-in asks again', async () => {
      const id = (await renewedAfter(TOGETHER, () => Date.now() + 1000)).id
      await setLetterState(id, 'archived', false)
      await clearRenewedSignIns({ host: '__local__', kinds: ['login-cookie', 'login'] }, { askedBefore: (await getLetter(id))!.archivedAt ?? 0 })
      expect((await getLetter(id))!.archived).toBe(false)
    })
    it('a letter no warning holds is cleared too; another sender\u2019s stays for its sender to close', async () => {
      await setTogether(TOGETHER)
      await fsp.rm(path.join(WALNUT_HOME, 'local'), { recursive: true, force: true })
      const { letter } = await sendLetterOnce({ subject: 'My check needs this login', type: 'review', markdown: 'Mine.',
        credentialAsk: { host: '__local__', kind: 'login-cookie', expiresAt: NEW }, sender: { sessionId: 's-1', taskId: 'task-1' } }, { quiet: true })
      Object.assign(cert, { expiresAt: NEW, signedAt: Date.now() + 1000 })
      vi.stubEnv('WALNUT_SSH_CERT_LETTER', '1')
      const stop = await startCertExpiryAlert({})
      try { await runningCertExpiryAlert()!.check() } finally { stop(); vi.unstubAllEnvs(); cert.signedAt = undefined }
      const kept = (await getLetter(letter.id))!
      expect(kept.archived).toBe(false)
      expect(kept.signInDoneAt).toBeGreaterThan(0)
    })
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
    expect(joinedInstruction({ ...joined, machine: undefined })).not.toContain('renewed')
  })
})

/**
 * A remote host's check can ask inside another machine's letter. Once it reports its credentials renewed,
 * each one leaves the letter, but the letter must still count as having asked. Otherwise the watch over
 * early reminders finds nothing sent and tells the task to ask for the same sign-in again.
 */
describe('what the user was asked stays asked, whatever the letter still asks', () => {
  const COOKIE = OLD + HOUR / 2
  const owed = async (host: string, expiresMs: number) => missedDue({
    schedule: { kind: 'every', everyMs: 300_000 }, state: { due: [{ id: `sign-in-${host}`, atMs: OLD - 2 * HOUR, what: 'the sign-in runs out', signIn: { host, expiresMs } }] },
  } as never, await readLetterIndexForReplica(), Date.now()).map((d) => d.id)
  const asked = async () => {
    const { letter } = await macWarning(OLD)
    const { letter: into } = await sendLetterOnce({ subject: 'cloudbox runs out', type: 'review', markdown: 'On cloudbox.', sender: { sessionId: 'external' },
      credentialAsk: { host: 'cloudbox', kind: 'ssh-certificate', expiresAt: OLD, also: [
        { host: 'cloudbox', kind: 'login-cookie', expiresAt: COOKIE }, { host: '__local__', kind: 'ssh-certificate', expiresAt: OLD }] } }, { quiet: true })
    // One letter holds both machines: a letter of its own would lose nothing to a renewal.
    expect(into.id).toBe(letter.id)
    return letter.id
  }
  const narrowed = async (id: string, done: object) => expect((await reportSignInRenewed(id, done)).renewed).toBe('narrowed')
  const cookie = { host: 'cloudbox', kinds: ['login-cookie'] }
  const certificate = { host: 'cloudbox', kinds: ['ssh-certificate'] }
  it.each<[string, (id: string) => Promise<unknown>]>([
    ['each credential on its own', async (id) => { await narrowed(id, certificate); await narrowed(id, cookie) }],
    ['one credential only', (id) => narrowed(id, cookie)],
    ['the whole machine', (id) => narrowed(id, { host: 'cloudbox' })],
    ['the Mac first', async (id) => { await clearMac(); await reportSignInRenewed(id, { host: 'cloudbox' }) }],
    ['the machine, then the Mac, which closes it', async (id) => { await narrowed(id, { host: 'cloudbox' }); await clearMac() }],
    ['the user archives it', (id) => setLetterState(id, { archived: true })],
  ])('renewed: %s', async (_how, renew) => {
    const id = await asked()
    await renew(id)
    for (const [host, at] of [['cloudbox', OLD], ['cloudbox', COOKIE], ['__local__', OLD]] as const) expect(await owed(host, at), host).toEqual([])
    // A later sign-in and another machine were never asked.
    expect(await owed('cloudbox', OLD + 20 * HOUR)).toHaveLength(1)
    expect(await owed('otherbox', OLD)).toHaveLength(1)
  })
  it('what is still to do is not what was asked: a renewed part never comes back into the ask', async () => {
    const id = await asked()
    await narrowed(id, { host: 'cloudbox' })
    const kept = await getLetter(id)
    expect([kept?.credentialAsk?.host, kept?.credentialAsk?.also]).toEqual(['__local__', undefined])
  })
  it('guard: whatever takes a part out of a letter\'s ask keeps it as asked first', async () => {
    const dir = path.resolve(__dirname, '../../src/core')
    const files = (await fsp.readdir(dir, { recursive: true })).filter((f) => f.endsWith('.ts'))
    const shrinks: string[] = []
    for (const file of files) {
      const lines = (await fsp.readFile(path.join(dir, file), 'utf8')).split('\n')
      lines.forEach((line, i) => {
        if (!/\.credentialAsk\s*=[^=]|delete\s+[\w.!]+\.credentialAsk\b/.test(line)) return
        // A fold only adds.
        if (/\.credentialAsk = credentialAfterFold\(/.test(line) || /^\s*noteSignInsAsked\(/.test(lines[i - 1] ?? '')) return
        shrinks.push(`${file}: ${line.trim()}`)
      })
    }
    expect(shrinks.sort(), 'call noteSignInsAsked on the line before, or list it here with why').toEqual([
      // Fills back what an older Walnut dropped.
      'human-inbox/fold-keep.ts: if (whole) letter.credentialAsk = whole;',
      // A new letter, before it is stored: the rest of its ask goes into the full letter.
      'human-inbox/store.ts: record.credentialAsk = beyond;',
    ])
  })
})
