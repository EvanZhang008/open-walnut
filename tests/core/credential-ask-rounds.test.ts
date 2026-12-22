/**
 * One round of sign-in is one letter, whoever sends it (2026-12-21, the Walnut VP: every night
 * the user signs both machines in together, 11 seconds apart, yet read two letters: the Mac
 * certificate letter of Walnut's own alert, and a dev box sign-in letter that also asked for the
 * Mac's step). A letter that names several machines folds every later ask about any of them while
 * it is open, in either order, and its own sender closing it frees the others to be asked again.
 *
 * The fixture is the 2026-12-20 letter's body with neutral names.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('credential-ask-rounds', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { sendLetterOnce, listLetters, getLetter, setArchived, settleLetter, archiveAlertLetter } from '../../src/core/human-inbox/store.js'
import { CREDENTIAL_KINDS, resolveCredentialAsk, credentialAskOf, credentialAskContext, credentialFoldAddsTurn, credentialAfterFold, findCredentialLetter, credentialAskLeft, type CredentialAsk, type CredentialKind } from '../../src/core/human-inbox/credential-ask.js'
import type { LetterRecord, NewLetter } from '../../src/core/human-inbox/types.js'

const SUBJECT = 'cloudbox \u7684 SSO \u767b\u5f55 90 \u5206\u949f\u5185\u5230\u671f\uff0c\u8bf7\u63d0\u524d\u5728 cloudbox \u91cd\u65b0\u767b\u5f55'
const BODY = 'cloudbox\uff08box.example.test\uff09\u4e0a\u7684 SSO \u51ed\u636e\u5feb\u5230\u671f\u4e86\uff082026-12-20T02:30:37Z \u67e5\u8fc7\uff09\uff1a\n\n- SSH \u8bc1\u4e66 2026-12-20T04:00:06Z \u5230\u671f\uff08\u8fd8\u5269 89 \u5206\u949f\uff1b12 \u5c0f\u65f6\u6709\u6548\u671f\uff0cgit.example.test \u7528\u5b83\uff09\n\n\u4e24\u53f0\u673a\u5668\u5206\u5f00\u7eed\uff1a\n\n- cloudbox\uff1a\u5728 cloudbox \u4e0a\u8dd1\u4e00\u6b21 `acmelogin -o -s`\uff08PIN \u52a0\u5b89\u5168\u94a5\u5319\uff09\uff0ccookie\u3001SSH \u8bc1\u4e66\u548c AEA \u4e00\u8d77\u7eed\u4e0a\u3002\n- Mac\uff1aMac \u81ea\u5df1\u7684 SSH \u8bc1\u4e66 2026-12-20T03:59:55Z \u5230\u671f\uff08\u8fd8\u5269 89 \u5206\u949f\uff09\uff0c\u4e5f\u8981\u7eed\uff1a\u5728 Mac \u4e0a\u8dd1 acmelogin\uff08\u548c Walnut \u90a3\u5c01 Mac \u8bc1\u4e66\u4fe1\u91cc\u7684\u540c\u4e00\u6b65\uff09\u3002cloudbox \u4e0a\u7684 acmelogin \u4e0d\u4f1a\u66f4\u65b0 Mac \u7684\u8bc1\u4e66\uff0cMac \u4e0a\u7684\u4e5f\u4e0d\u4f1a\u66f4\u65b0 cloudbox\u3002\n\n\u7eed\u4e0a\u540e\u8fd9\u5c01\u4fe1\u4f1a\u81ea\u5df1\u5173\u6389\uff0c\u7b49\u7740\u767b\u5f55\u7684\u4efb\u52a1\u4e5f\u4f1a\u6536\u5230\u901a\u77e5\uff1bcloudbox \u7684\u767b\u5f55\u53ea\u5728\u8fd9\u4e00\u5c01\u91cc\u95ee\u3002'
const BODY_MAC_FINE = 'cloudbox\uff08box.example.test\uff09\u4e0a\u7684 SSO \u51ed\u636e\u5feb\u5230\u671f\u4e86\uff082026-12-20T02:30:37Z \u67e5\u8fc7\uff09\uff1a\n\n- SSH \u8bc1\u4e66 2026-12-20T04:00:06Z \u5230\u671f\uff08\u8fd8\u5269 89 \u5206\u949f\uff1b12 \u5c0f\u65f6\u6709\u6548\u671f\uff0cgit.example.test \u7528\u5b83\uff09\n\n\u4e24\u53f0\u673a\u5668\u5206\u5f00\u7eed\uff1a\n\n- cloudbox\uff1a\u5728 cloudbox \u4e0a\u8dd1\u4e00\u6b21 `acmelogin -o -s`\uff08PIN \u52a0\u5b89\u5168\u94a5\u5319\uff09\uff0ccookie\u3001SSH \u8bc1\u4e66\u548c AEA \u4e00\u8d77\u7eed\u4e0a\u3002\n- Mac\uff1aMac \u81ea\u5df1\u7684 SSH \u8bc1\u4e66 \u5230 2026-12-20T15:59:55Z \u90fd\u6709\u6548\u3002\u8fd9\u6b21\u4e0d\u7528\u52a8 Mac\u3002\n\n\u7eed\u4e0a\u540e\u8fd9\u5c01\u4fe1\u4f1a\u81ea\u5df1\u5173\u6389\uff0c\u7b49\u7740\u767b\u5f55\u7684\u4efb\u52a1\u4e5f\u4f1a\u6536\u5230\u901a\u77e5\uff1bcloudbox \u7684\u767b\u5f55\u53ea\u5728\u8fd9\u4e00\u5c01\u91cc\u95ee\u3002'
const NEWS = '\u6628\u665a\u6211\u5df2\u7ecf\u5728 cloudbox \u4e0a\u8dd1\u4e86 acmelogin\uff0c\u73b0\u5728\u4e24\u53f0\u90fd\u597d\u4e86\u3002'
const MAC_EXPIRY = Date.UTC(2026, 11, 20, 3, 59, 55)
const BOX_EXPIRY = Date.UTC(2026, 11, 20, 4, 0, 6)

/** The dev box watch's letter: a script with no session. */
function roundLetter(credentialAsk?: CredentialAsk, markdown = BODY): NewLetter {
  return { subject: SUBJECT, type: 'action_required', markdown, actions: [{ id: 'done', label: 'Signed in again' }],
    ...(credentialAsk ? { credentialAsk } : {}), sender: { sessionId: 'external' } }
}
/** Walnut's own Mac certificate warning, as ssh-cert-expiry-alert.ts sends it. */
function macWarning(expiresAt = MAC_EXPIRY): [NewLetter, { opKey: string }] {
  return [{ subject: 'The SSH certificate on your Mac expires soon', type: 'review', markdown: 'Run acmelogin on the Mac before then.',
    credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt }, sender: { sessionId: 'external', host: 'local' } },
    { opKey: `ssh-cert-expiry:${expiresAt}` }]
}
const STRUCTURED: CredentialAsk = { host: 'cloudbox', kind: 'login', expiresAt: BOX_EXPIRY, also: [{ host: '__local__', kind: 'ssh-certificate', expiresAt: MAC_EXPIRY }] }

beforeEach(async () => {
  // A write the last test's events started finishes before the wipe, or it puts that test's letters back.
  await listLetters().catch(() => {})
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  await saveConfig({ ssh_login_hint: 'run acmelogin on the Mac', hosts: { cloudbox: { hostname: 'box.example.test', label: 'Cloud workstation', user: 'dev' } } } as never)
})

describe('a letter that hands each machine its own step names every machine', () => {
  it('the 2026-12-20 body: the dev box first, the Mac beside it, each with the kind its line names', async () => {
    expect(await credentialAskOf({ subject: SUBJECT, markdown: BODY }, await credentialAskContext()))
      .toEqual({ host: 'cloudbox', kind: 'login-cookie', also: [{ host: '__local__', kind: 'ssh-certificate' }] })
  })
  it('a machine its letter says needs nothing this time, and news of a sign-in already run, name no machine', async () => {
    const ctx = await credentialAskContext()
    expect(await credentialAskOf({ subject: SUBJECT, markdown: BODY_MAC_FINE }, ctx)).toEqual({ host: 'cloudbox', kind: 'login-cookie' })
    expect(await credentialAskOf({ subject: 'Report', markdown: NEWS }, ctx)).toBeUndefined()
  })
  it('an explicit ask keeps its other machines, one scope per machine, and refuses a malformed one', async () => {
    const ctx = await credentialAskContext()
    expect(await credentialAskOf({ subject: 's', credential_ask: { ...STRUCTURED, also: [...STRUCTURED.also!, { host: 'cloudbox', kind: 'login' }] } }, ctx)).toEqual(STRUCTURED)
    await expect(credentialAskOf({ subject: 's', credential_ask: { ...STRUCTURED, also: [{ host: '', kind: 'login' }] } as never }, ctx)).rejects.toThrow(/credential_ask/)
  })
})

describe('one round of sign-in is one letter, in either order (guard: every kind of the Mac part)', () => {
  // Enumerated from CREDENTIAL_KINDS, so a new kind is covered by itself.
  for (const kind of CREDENTIAL_KINDS) {
    const round = (k: CredentialKind, expiresAt?: number): CredentialAsk => ({ ...STRUCTURED, also: [{ host: '__local__', kind: k, ...(expiresAt ? { expiresAt } : {}) }] })
    it(`the round letter first (its Mac part a ${kind}): the Mac warning sends nothing`, async () => {
      const first = await sendLetterOnce(roundLetter(round(kind, MAC_EXPIRY)))
      const core = await sendLetterOnce(...macWarning())
      expect(core.letter.id).toBe(first.letter.id)
      expect(core.duplicate).toBe(true)
      expect(core.joined?.yours).toBe(false)
      expect((await listLetters()).letters).toHaveLength(1)
      // Another kind or an unknown expiry tells the Mac's own words once, in that same letter.
      expect((await getLetter(first.letter.id))?.thread).toHaveLength(kind === 'ssh-certificate' ? 0 : 1)
      await sendLetterOnce(...macWarning())
      expect((await getLetter(first.letter.id))?.thread).toHaveLength(kind === 'ssh-certificate' ? 0 : 1)
    })
    it(`the Mac warning first, then the round letter (its Mac part a ${kind}): one letter, the dev box step a turn once`, async () => {
      const core = await sendLetterOnce(...macWarning())
      const all = await Promise.all([sendLetterOnce(roundLetter(round(kind, MAC_EXPIRY))), sendLetterOnce(roundLetter(round(kind, MAC_EXPIRY)))])
      expect(all.map((o) => o.letter.id)).toEqual([core.letter.id, core.letter.id])
      expect((await listLetters()).letters).toHaveLength(1)
      const detail = await getLetter(core.letter.id)
      expect(detail?.thread).toHaveLength(1)
      expect(detail?.read).toBe(false)
      expect(detail?.credentialAsk?.also?.map((s) => s.host)).toEqual(['cloudbox'])
    })
  }
  it('the round letter in prose only (the 2026-12-20 body, no metadata): the Mac warning joins it', async () => {
    const first = await sendLetterOnce(roundLetter())
    expect(first.letter.credentialAsk?.also?.[0]?.host).toBe('__local__')
    const core = await sendLetterOnce(...macWarning())
    expect(core.letter.id).toBe(first.letter.id)
    expect((await listLetters()).letters).toHaveLength(1)
  })
  it('concurrent sends of both make one letter', async () => {
    const all = await Promise.all([sendLetterOnce(...macWarning()), sendLetterOnce(roundLetter(STRUCTURED)), sendLetterOnce(roundLetter())])
    expect(new Set(all.map((o) => o.letter.id)).size).toBe(1)
    expect((await listLetters()).letters).toHaveLength(1)
  })
})

describe('a closed round letter frees its other machines', () => {
  it('settled by its sender (the dev box renewed alone): the Mac warning is its own letter', async () => {
    const first = await sendLetterOnce(roundLetter(STRUCTURED))
    await settleLetter(first.letter.id, { reason: 'The dev box is signed in again' })
    const core = await sendLetterOnce(...macWarning())
    expect(core.letter.id).not.toBe(first.letter.id)
    expect(core.duplicate).toBe(false)
  })
  it('archived by the user, who saw the Mac step in it: the same warning finds it and sends nothing', async () => {
    const first = await sendLetterOnce(roundLetter(STRUCTURED))
    await setArchived(first.letter.id, true)
    const core = await sendLetterOnce(...macWarning())
    expect(core.letter.id).toBe(first.letter.id)
    expect((await listLetters({ archived: false })).letters).toHaveLength(0)
    // Another expiry is another sign-in: a letter of its own.
    expect((await sendLetterOnce(...macWarning(MAC_EXPIRY + 43_200_000))).letter.id).not.toBe(first.letter.id)
  })
  it('a sender re-run after the user archived the round letter makes no new letter', async () => {
    const first = await sendLetterOnce(roundLetter(STRUCTURED))
    await setArchived(first.letter.id, true)
    expect((await sendLetterOnce(roundLetter(STRUCTURED))).letter.id).toBe(first.letter.id)
  })
})

describe('an alert closes only what it saw done (store.ts archiveAlertLetter)', () => {
  const DONE = { done: { host: '__local__', kinds: ['ssh-certificate'] as CredentialKind[] }, reason: 'The certificate is renewed.' }
  const OP = `ssh-cert-expiry:${MAC_EXPIRY}`
  it('the Mac warning first, the round letter folded in: the Mac renewal narrows it to the dev box, and the sweep keeps it for that', async () => {
    const core = await sendLetterOnce(...macWarning())
    await sendLetterOnce(roundLetter(STRUCTURED))
    expect(await archiveAlertLetter({ letterId: core.letter.id, opKey: OP }, DONE)).toBe('narrowed')
    const kept = await getLetter(core.letter.id)
    expect(kept?.archived).toBe(false)
    expect(kept?.credentialAsk).toEqual({ host: 'cloudbox', kind: 'login', expiresAt: BOX_EXPIRY })
    // The certificate alert no longer holds it, yet the sweep keeps it: it asks for the dev box.
    const { setLetterAlertsForTest } = await import('../../src/core/human-inbox/walnut-letters/alert-held.js')
    const { SSH_CERT_EXPIRY } = await import('../../src/core/human-inbox/walnut-letters/ssh-cert-expiry.js')
    setLetterAlertsForTest({ cert: { holdsLetter: async () => false }, hostAuth: null })
    try {
      const rule = SSH_CERT_EXPIRY.stillNeeded as { check: (l: LetterRecord, c: { lang: 'en' }) => Promise<string | null> }
      expect(await rule.check(kept!, { lang: 'en' } as never)).toBeNull()
      expect(await rule.check({ ...kept!, credentialAsk: { host: '__local__', kind: 'ssh-certificate' } }, { lang: 'en' } as never)).not.toBeNull()
    } finally { setLetterAlertsForTest(null) }
    // The dev box's sender asking again lands in it.
    expect((await sendLetterOnce(roundLetter(STRUCTURED))).letter.id).toBe(core.letter.id)
  })
  it('the round letter first, the Mac warning joined: the Mac renewal narrows it to the dev box, still open', async () => {
    const first = await sendLetterOnce(roundLetter(STRUCTURED))
    await sendLetterOnce(...macWarning())
    expect(await archiveAlertLetter({ letterId: first.letter.id, opKey: OP }, DONE)).toBe('narrowed')
    const kept = await getLetter(first.letter.id)
    expect(kept?.archived).toBe(false)
    expect(kept?.credentialAsk).toEqual({ host: 'cloudbox', kind: 'login', expiresAt: BOX_EXPIRY })
  })
  it('a task\'s Mac login cookie letter the warning joined: the certificate renewal leaves the cookie ask open', async () => {
    const cookie = await sendLetterOnce({ subject: 'Renew the login cookie on the Mac', type: 'review', markdown: 'Run acmelogin on the Mac.',
      credentialAsk: { host: '__local__', kind: 'login-cookie' }, sender: { sessionId: 'external' } })
    await sendLetterOnce(...macWarning())
    expect(await archiveAlertLetter({ letterId: cookie.letter.id, opKey: OP }, DONE)).toBe('narrowed')
    expect((await getLetter(cookie.letter.id))?.credentialAsk).toEqual({ host: '__local__', kind: 'login-cookie' })
  })
  it('the Mac warning alone, nobody joined: archived as before', async () => {
    const core = await sendLetterOnce(...macWarning())
    expect(await archiveAlertLetter({ letterId: core.letter.id, opKey: OP }, DONE)).toBe('archived')
    expect((await getLetter(core.letter.id))?.archivedReason).toBeUndefined()
  })
  it('an alert that cannot say which machine is done keeps another sender\'s letter about several', async () => {
    const first = await sendLetterOnce(roundLetter(STRUCTURED))
    expect(await archiveAlertLetter({ letterId: first.letter.id, opKey: 'host-sign-in:x' }, { reason: 'Connected again.' })).toBe('kept')
    expect((await getLetter(first.letter.id))?.archived).toBe(false)
  })
  it('what is left once a part is done', () => {
    expect(credentialAskLeft(STRUCTURED, DONE.done)).toEqual({ host: 'cloudbox', kind: 'login', expiresAt: BOX_EXPIRY })
    expect(credentialAskLeft({ host: '__local__', kind: 'ssh-certificate', folded: [{ kind: 'login' }] }, DONE.done)).toEqual({ host: '__local__', kind: 'login' })
    expect(credentialAskLeft({ host: '__local__', kind: 'ssh-certificate' }, DONE.done)).toBeUndefined()
    expect(credentialAskLeft(STRUCTURED)).toEqual({ host: '__local__', kind: 'ssh-certificate', expiresAt: MAC_EXPIRY })
  })
})

describe('a letter about several machines is the sign-in place of each', () => {
  it('another task asking for the Mac meets the round letter, and so does one asking for the dev box', async () => {
    const first = await sendLetterOnce(roundLetter(STRUCTURED))
    const { readSignInPlaces, findSignInPlace } = await import('../../src/core/sign-in-places.js')
    const places = await readSignInPlaces([])
    expect(places.filter((p) => p.letterId === first.letter.id).map((p) => p.host).sort()).toEqual(['__local__', 'cloudbox'])
    expect(findSignInPlace('__local__', places, { taskId: 'task-other', outlet: 'status' })?.letterId).toBe(first.letter.id)
  })
})

describe('a renewal step is a step for the user now, not news, a plan or a condition', () => {
  // The store's own path: the gate and the parser agree (resolveCredentialAsk).
  const ask = async (markdown: string) => resolveCredentialAsk({ subject: 'Sign in again', markdown })
  it('reads a step after its label, in English and Chinese', async () => {
    expect((await ask('- cloudbox: run acmelogin on cloudbox'))?.host).toBe('cloudbox')
    expect((await ask('- Mac\uff1a\u5728 Mac \u4e0a\u8dd1 acmelogin\uff0c\u8dd1\u5b8c\u544a\u8bc9\u6211'))?.host).toBe('__local__')
  })
  it('a step with a later clause about something else is still a step', async () => {
    expect((await ask('- cloudbox: run acmelogin on cloudbox, then tasks will reconnect'))?.host).toBe('cloudbox')
  })
  it('a fallback under a condition names no second machine', async () => {
    expect(await ask('Run acmelogin on the Mac. If it still fails, run acmelogin in cloudbox.')).toEqual({ host: '__local__', kind: 'login' })
  })
  it('one step per sentence, on the machine it names first', async () => {
    expect(await ask('Please run acmelogin on this Mac so tasks in cloudbox can reach the repo.')).toEqual({ host: '__local__', kind: 'login' })
  })
  for (const text of [
    'Deployed. To retest on cloudbox, run acmelogin on cloudbox first.',
    'acmelogin was run on cloudbox at 09:00.',
    'Rerun of acmelogin on cloudbox succeeded.',
    'The watcher reminds you to run acmelogin on cloudbox when the cookie expires.',
    'Fixed the deploy. If it breaks again, run acmelogin on cloudbox.',
    'The nightly job will run acmelogin on cloudbox at 9am.',
    '\u5728 cloudbox \u4e0a\u8fd0\u884c acmelogin \u65f6\u62a5\u9519 403\uff0c\u5df2\u4fee\u590d\u3002',
  ]) {
    it(`no ask: ${text.slice(0, 50)}`, async () => { expect(await ask(text)).toBeUndefined() })
  }
})

describe('the fold rule over several machines', () => {
  const letter = (credentialAsk: CredentialAsk, over: Partial<LetterRecord> = {}) => ({ id: 'lt-example-000002', createdAt: Date.now(), archived: false, credentialAsk, ...over } as LetterRecord)
  it('an open letter takes an ask of any machine it names; one the user closed only the same ask again', () => {
    const mac = { host: '__local__', kind: 'ssh-certificate', expiresAt: MAC_EXPIRY } as const
    expect(findCredentialLetter(mac, [letter(STRUCTURED)])?.id).toBe('lt-example-000002')
    expect(findCredentialLetter({ host: 'other', kind: 'login' }, [letter(STRUCTURED)])).toBeUndefined()
    // Archived by the user, who saw it: the same ask (kind and known expiry) of any machine in it.
    expect(findCredentialLetter(mac, [letter(STRUCTURED, { archived: true })])?.id).toBe('lt-example-000002')
    expect(findCredentialLetter({ ...mac, expiresAt: MAC_EXPIRY + 1 }, [letter(STRUCTURED, { archived: true })])).toBeUndefined()
    expect(findCredentialLetter(mac, [letter(mac, { archived: true })])?.id).toBe('lt-example-000002')
    expect(findCredentialLetter(mac, [letter(mac, { archived: true, archivedReason: 'settled' })])).toBeUndefined()
    expect(findCredentialLetter(STRUCTURED, [letter(mac, { archived: true })])).toBeUndefined()
  })
  it('a machine the letter does not name yet adds a turn once', () => {
    const mac: CredentialAsk = { host: '__local__', kind: 'ssh-certificate', expiresAt: MAC_EXPIRY }
    expect(credentialFoldAddsTurn(STRUCTURED, mac)).toBe(true)
    const after = credentialAfterFold(STRUCTURED, mac)
    expect(after).toEqual({ ...mac, also: [{ host: 'cloudbox', kind: 'login', expiresAt: BOX_EXPIRY }] })
    expect(credentialFoldAddsTurn(STRUCTURED, after)).toBe(false)
    expect(credentialFoldAddsTurn(mac, STRUCTURED)).toBe(false)
  })
})
