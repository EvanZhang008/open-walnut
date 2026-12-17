/**
 * A letter that tells the user it archives itself stays archived once its matter is over
 * (src/core/human-inbox/walnut-letters/alert-held.ts). 2026-11-29: the certificate letter
 * ("this letter archives itself once a renewed certificate is in place") was archived on renewal;
 * seven minutes later an agent wrote a correction turn on it, agentReply put it back in the inbox,
 * unread, and it stayed there until it was closed by hand a day later.
 *
 * Pinned here, through the real letter store and the real alerts (no ssh, no network):
 *   - an agent's turn on such a letter after its episode ended leaves it archived, and read if it was;
 *   - the same turn while its episode is open (the user archived it early) still brings it back;
 *   - a letter open again by any other path is settled by the sweep, in the letter language;
 *   - with its alert not running here (a replica, the alert off) the letter is kept;
 *   - each alert's holdsLetter reads its own episodes, a pending send's op key included.
 * The ratchet in walnut-letters-ratchet.test.ts makes every kind whose words promise this carry
 * the check these run.
 */
import { describe, it, expect, vi, afterAll, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('self-archiving-letters'))
import { WALNUT_HOME } from '../../src/constants.js'
import { createCertExpiryAlert } from '../../src/core/hosts/ssh-cert-expiry-alert.js'
import { createHostAuthAlert } from '../../src/core/hosts/host-auth-alert.js'
import { createLocalNetworkAlert } from '../../src/core/hosts/local-network-alert.js'
import { agentReply, getLetter, listLetters, sendLetterOnce, setArchived, setRead } from '../../src/core/human-inbox/store.js'
import { settleUnneededWalnutLetters } from '../../src/core/human-inbox/walnut-letters/sweep.js'
import { setLetterAlertsForTest } from '../../src/core/human-inbox/walnut-letters/alert-held.js'
import { HOST_SIGN_IN } from '../../src/core/human-inbox/walnut-letters/host-sign-in.js'
import { LOCAL_NETWORK_BLOCKED } from '../../src/core/human-inbox/walnut-letters/local-network-blocked.js'

const LOCAL = path.join(WALNUT_HOME, 'local')
/** The alerts this process runs (the server's startX sets them; here, each case). */
const live: { cert?: HoldsLetters | null; hostAuth?: HoldsLetters | null; localNetwork?: HoldsLetters | null } = {}
type HoldsLetters = { holdsLetter: (ref: { id: string; op?: string }) => Promise<boolean> }
const walnut = { sessionId: 'external', host: 'local' }
/** The session that wrote the 2026-11-29 correction turn. */
const agent = { sessionId: 'main-session', host: 'local' }
afterAll(async () => { setLetterAlertsForTest(null); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

function certAlert(state: { expiresAt: number; now: number; signInWorks?: boolean }, statePath: string) {
  return createCertExpiryAlert({
    hosts: async () => [{ host: 'dev', label: 'Dev box' }],
    certExpiry: async () => state.expiresAt,
    freshSignIn: async () => (state.signInWorks ? { ok: true } : { ok: false, error: 'Permission denied (publickey).' }),
    send: async ({ subject, markdown, opKey }) => (await sendLetterOnce({ subject, markdown, type: 'review', sender: walnut }, { opKey })).letter.id,
    addTurn: async (id, text) => { await agentReply(id, { text }, { sender: walnut }) },
    archive: async ({ letterId }) => { if (letterId) await setArchived(letterId, true) },
    loginHint: async () => undefined,
    handedOff: async () => false,
    timeZone: () => 'UTC', online: () => true, now: () => state.now,
    statePath, setTimer: () => ({ unref: () => {} }), clearTimer: () => {},
  })
}

let expiries = 0

/** One expiry, its letter sent past the expiry, then (`renew`) a renewed certificate. */
async function expiredLetter(name: string, renew: boolean): Promise<{ id: string; statePath: string }> {
  const expiresAt = Date.parse('2026-11-29T03:14:38Z') + (++expiries) * 86_400_000
  const state = { expiresAt, now: expiresAt + 60_000 }
  const statePath = path.join(LOCAL, `cert-${name}.json`)
  const alert = certAlert(state, statePath)
  live.cert = alert
  await alert.check()
  const id = JSON.parse(await fs.readFile(statePath, 'utf8')).episode.letterId as string
  expect((await getLetter(id))?.archived).toBe(false)
  if (renew) {
    state.expiresAt = expiresAt + 12 * 3_600_000
    state.now += 60_000
    await alert.check()
    expect((await getLetter(id))?.archived, 'archived on renewal').toBe(true)
  }
  return { id, statePath }
}

beforeEach(async () => {
  await fs.mkdir(LOCAL, { recursive: true })
  live.cert = null; live.hostAuth = null; live.localNetwork = null
  setLetterAlertsForTest(live)
  // Each case starts with no open letter: an open sign-in letter takes a later expiry's (credential fold).
  for (const l of (await listLetters({ archived: false })).letters) await setArchived(l.id, true)
})

describe('an agent turn on a letter that archived itself', () => {
  it('leaves it archived, and as read as it was, once its certificate is renewed (2026-11-29)', async () => {
    const { id } = await expiredLetter('renewed', true)
    // Read it first: the turn must not mark it unread either.
    await setRead(id, true)
    await agentReply(id, { text: 'Correction: no need to sign in again.' }, { sender: agent })
    const after = await getLetter(id)
    expect(after?.archived).toBe(true)
    expect(after?.read).toBe(true)
    expect(after?.thread.at(-1)?.text).toBe('Correction: no need to sign in again.')
  })

  it('leaves it archived when a fresh sign-in still works past the expiry (its episode stays, the letter goes)', async () => {
    const expiresAt = Date.parse('2026-11-29T03:14:38Z') + (++expiries) * 86_400_000
    // Warned ahead of the expiry, then past it a fresh sign-in works.
    const state = { expiresAt, now: expiresAt - 2 * 3_600_000, signInWorks: true }
    const statePath = path.join(LOCAL, 'cert-sign-in-works.json')
    const alert = certAlert(state, statePath)
    live.cert = alert
    await alert.check()
    const id = JSON.parse(await fs.readFile(statePath, 'utf8')).episode.letterId as string
    expect((await getLetter(id))?.archived).toBe(false)
    state.now = expiresAt + 60_000
    await alert.check()
    expect(JSON.parse(await fs.readFile(statePath, 'utf8')).episode.signInWorks).toBe(true)
    expect((await getLetter(id))?.archived).toBe(true)
    await agentReply(id, { text: 'It still signs in.' }, { sender: agent })
    expect((await getLetter(id))?.archived).toBe(true)
  })

  it('still brings it back while its episode is open (the user archived it before the renewal)', async () => {
    const { id } = await expiredLetter('open', false)
    await setArchived(id, true)
    await agentReply(id, { text: 'Still expired: please sign in.' }, { sender: agent })
    expect((await getLetter(id))?.archived).toBe(false)
  })
})

describe('the sweep settles one open again by another path', () => {
  it('settles it with the kind\'s own words once its episode is gone', async () => {
    const { id } = await expiredLetter('swept', true)
    await setArchived(id, false)
    const settled = await settleUnneededWalnutLetters()
    expect(settled.map((s) => s.id)).toContain(id)
    const after = await getLetter(id)
    expect(after?.archived).toBe(true)
    expect(settled.find((s) => s.id === id)?.reason).toMatch(/certificate is renewed/)
  })

  it('keeps it while its episode holds it, and when its alert does not run here', async () => {
    const { id } = await expiredLetter('held', false)
    expect((await settleUnneededWalnutLetters()).map((s) => s.id)).not.toContain(id)
    const renewed = await expiredLetter('offhere', true)
    await setArchived(renewed.id, false)
    live.cert = null
    expect((await settleUnneededWalnutLetters()).map((s) => s.id)).not.toContain(renewed.id)
  })

  it('settles a host sign-in and a local network letter whose episode ended, and keeps the held ones', async () => {
    const send = async (op: string, subject: string) => (await sendLetterOnce({ subject, markdown: 'body', type: 'review', sender: walnut }, { opKey: op })).letter.id
    const signInOver = await send('host-sign-in:login:over', HOST_SIGN_IN.render('en', HOST_SIGN_IN.samples[0]!).subject)
    const signInHeld = await send('host-sign-in:login:held', HOST_SIGN_IN.render('en', HOST_SIGN_IN.samples[0]!).subject)
    const netOver = await send('local-network-blocked:over', LOCAL_NETWORK_BLOCKED.render('en', LOCAL_NETWORK_BLOCKED.samples[0]!).subject)
    const netHeld = await send('local-network-blocked:held', LOCAL_NETWORK_BLOCKED.render('en', LOCAL_NETWORK_BLOCKED.samples[0]!).subject)
    const authPath = path.join(LOCAL, 'auth.json')
    await fs.writeFile(authPath, JSON.stringify({ version: 1, episodes: [{ key: 'login', opKey: 'host-sign-in:login:held', letterId: signInHeld, openedAt: 1, hosts: ['dev'] }] }))
    const netPath = path.join(LOCAL, 'net.json')
    await fs.writeFile(netPath, JSON.stringify({ version: 1, episode: { opKey: 'local-network-blocked:held', openedAt: 1, confirmedAt: 2 } }))
    live.hostAuth = createHostAuthAlert({
      send: async () => 'never', archive: async () => {}, loginHint: async () => undefined, knownHosts: () => new Set(['dev']),
      statePath: authPath, setTimer: () => ({ unref: () => {} }), clearTimer: () => {},
    })
    live.localNetwork = createLocalNetworkAlert({
      probe: async () => ({ verdict: 'unknown', gateway: null, attempts: [], linkKnown: null }), send: async () => 'never', archive: async () => {},
      statePath: netPath, setTimer: () => ({ unref: () => {} }), clearTimer: () => {},
    })
    const settled = (await settleUnneededWalnutLetters()).map((s) => s.id)
    expect(settled).toEqual(expect.arrayContaining([signInOver, netOver]))
    // The held local network letter by its op key alone: its send had not returned an id yet.
    expect(settled).not.toContain(signInHeld)
    expect(settled).not.toContain(netHeld)
  })
})

describe('the low battery letter archives itself too', () => {
  it('settles a battery letter whose episode ended, keeps the held one, and keeps both while the alert does not run here', async () => {
    const { createBatteryAlert } = await import('../../src/core/battery-alert.js')
    const { MAC_BATTERY_LOW } = await import('../../src/core/human-inbox/walnut-letters/mac-battery-low.js')
    const subject = MAC_BATTERY_LOW.render('en', MAC_BATTERY_LOW.samples[0]!).subject
    const send = async (op: string) => (await sendLetterOnce({ subject, markdown: 'body', type: 'review', sender: walnut }, { opKey: op })).letter.id
    const over = await send('mac-battery-low:over')
    const held = await send('mac-battery-low:held')
    const statePath = path.join(LOCAL, 'battery.json')
    await fs.writeFile(statePath, JSON.stringify({ version: 1, episode: { opKey: 'mac-battery-low:held', openedAt: 1, pushed: {}, pushedPct: {}, tries: {} } }))
    const battery = createBatteryAlert({
      read: async () => null, enabled: async () => true, send: async () => 'never', push: async () => ({ sent: 0 }), archive: async () => {},
      statePath, setTimer: () => ({ unref: () => {} }), clearTimer: () => {},
    })
    // Not running here: both kept.
    setLetterAlertsForTest({ ...live, battery: null } as never)
    expect((await settleUnneededWalnutLetters()).map((s) => s.id)).not.toEqual(expect.arrayContaining([over]))
    setLetterAlertsForTest({ ...live, battery } as never)
    const settled = (await settleUnneededWalnutLetters()).map((s) => s.id)
    expect(settled).toContain(over)
    expect(settled).not.toContain(held)
  })
})
