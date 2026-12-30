/**
 * The SSH certificate letter (src/core/hosts/ssh-cert-expiry-alert.ts). 2026-11-04: the Mac's
 * certificate to a dev box expired at 15:52 UTC and nobody was told before a task hit
 * "Permission denied (publickey)"; the sign-in letter stayed quiet because Walnut's own long-lived
 * connection still worked. Pinned here: ONE letter a few hours ahead naming the hosts that share
 * the certificate, ONE more turn in it once the expiry passed and a fresh sign-in fails (never
 * while a fresh sign-in still works), archived once a renewed certificate is in place, a restart
 * that neither sends it twice nor forgets it, and the sign-in alert joining it instead of a second
 * letter.
 */
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { certSignInArgs, createCertExpiryAlert, type CertExpiryAlertDeps } from '../../src/core/hosts/ssh-cert-expiry-alert.js'
import { WARN_AHEAD_MS } from '../../src/core/hosts/cert-warning-time.js'
import { loopFaults, resetWatchLoopsForTest } from '../../src/core/watch-guard/loops.js'
import { createHostAuthAlert } from '../../src/core/hosts/host-auth-alert.js'
import { SSH_CERT_EXPIRY, sshCertExpiredTurn } from '../../src/core/human-inbox/walnut-letters/ssh-cert-expiry.js'
import { sshCertificateExpiry, type RunResult } from '../../src/providers/ssh-credential-evidence.js'

const HOUR = 3_600_000
const EXPIRES = Date.UTC(2026, 10, 4, 15, 52)

let dir: string
let clock: number
let expiry: Record<string, number | null>
let signIn: { ok: boolean; error?: string }
let probes: string[]
let sent: Array<{ subject: string; markdown: string; opKey: string }>
let turns: Array<{ id: string; text: string }>
let archived: Array<{ letterId?: string; opKey: string; joined?: boolean }>
let hosts: Array<{ host: string; label: string }>

function deps(over: Partial<CertExpiryAlertDeps> = {}): CertExpiryAlertDeps {
  return {
    hosts: async () => hosts,
    certExpiry: async (h) => expiry[h] ?? null,
    freshSignIn: async (h) => { probes.push(h); return signIn },
    send: async (l) => { sent.push(l); return `letter-${sent.length}` },
    addTurn: async (id, text) => { turns.push({ id, text }) },
    archive: async (ref) => { archived.push(ref) },
    loginHint: async () => 'run your login command',
    statePath: path.join(dir, 'cert.json'),
    now: () => clock,
    timeZone: () => 'UTC',
    setTimer: () => ({ unref: () => {} }),
    clearTimer: () => {},
    ...over,
  }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-cert-alert-'))
  clock = EXPIRES - 5 * HOUR
  expiry = { dev: EXPIRES, build: EXPIRES + 20_000, gpu: null }
  signIn = { ok: false, error: 'Permission denied (publickey).' }
  probes = []
  sent = []
  turns = []
  archived = []
  hosts = [{ host: 'dev', label: 'Dev box' }, { host: 'build', label: 'Build host' }, { host: 'gpu', label: 'GPU box' }]
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

describe('the SSH certificate letter', () => {
  it('nothing while the expiry is further than WARN_AHEAD_MS; one letter once it is nearer, naming the hosts that share it', async () => {
    const alert = createCertExpiryAlert(deps())
    await alert.check()
    expect(sent).toHaveLength(0)
    clock = EXPIRES - WARN_AHEAD_MS + 60_000
    await alert.check()
    await alert.check()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.subject).toMatch(/^SSH certificate runs out .+ at .+: sign in again on /)
    expect(sent[0]!.markdown).toContain('**Dev box**, **Build host**')
    expect(sent[0]!.markdown).toContain('run your login command')
    expect(sent[0]!.markdown).not.toContain('GPU box')
    // Before the expiry nothing dials the host.
    expect(probes).toEqual([])
  })

  it('past the expiry a fresh sign-in that fails adds ONE turn to the same letter; renewal archives it', async () => {
    const alert = createCertExpiryAlert(deps())
    clock = EXPIRES - HOUR
    await alert.check()
    clock = EXPIRES + 60_000
    await alert.check()
    await alert.check()
    expect(sent).toHaveLength(1)
    expect(turns).toHaveLength(1)
    expect(turns[0]!.id).toBe('letter-1')
    expect(turns[0]!.text).toContain('ran out, and a new SSH sign-in to Dev box, Build host was just refused')
    // A thread turn reads as written: no markdown marks in it.
    expect(turns[0]!.text).not.toMatch(/\*\*|~~~/)
    expect(turns[0]!.text).toContain('Permission denied (publickey).')
    expect(probes).toEqual(['dev'])
    // Renewed: valid for another day.
    expiry = { dev: EXPIRES + 24 * HOUR, build: EXPIRES + 24 * HOUR, gpu: null }
    await alert.check()
    expect(archived).toEqual([{ letterId: 'letter-1', opKey: sent[0]!.opKey }])
    expect(await alert.episode()).toBeNull()
  })

  it('every check writes the open letters again, before the turn that it ran out; one that fails stops nothing', async () => {
    const steps: string[] = []
    let fail = false
    const alert = createCertExpiryAlert(deps({
      refreshLetters: async () => { steps.push('refresh'); if (fail) throw new Error('store busy') },
      addTurn: async () => { steps.push('turn') },
    }))
    clock = EXPIRES - HOUR
    await alert.check()
    clock = EXPIRES + 60_000
    fail = true
    await alert.check()
    expect(steps).toEqual(['refresh', 'refresh', 'turn'])
  })

  it('each new expiry clears the older ones from the open letters once; unreadable or run-out certificates clear nothing', async () => {
    const cleared: number[] = []
    let fail = true
    const alert = createCertExpiryAlert(deps({ renewed: async (before) => { if (fail) throw new Error('store busy'); cleared.push(before) } }))
    expiry = { dev: null, build: null, gpu: null }
    await alert.check()
    expiry = { dev: clock - HOUR, build: null, gpu: null }
    await alert.check()
    expect(cleared).toEqual([])
    expiry = { dev: EXPIRES + 24 * HOUR, build: EXPIRES + 24 * HOUR, gpu: null }
    await alert.check()
    fail = false
    await alert.check()
    await alert.check()
    expect(cleared).toEqual([EXPIRES + 24 * HOUR - 60_000])
  })

  it('past the expiry, a fresh sign-in that still works archives the letter (the host needs no certificate); a host that does not answer is asked again', async () => {
    const alert = createCertExpiryAlert(deps())
    clock = EXPIRES - HOUR
    await alert.check()
    expect(sent).toHaveLength(1)
    signIn = { ok: false, unknown: true }
    clock = EXPIRES + 60_000
    await alert.check()
    expect(turns).toHaveLength(0)
    expect(archived).toHaveLength(0)
    signIn = { ok: true }
    await alert.check()
    expect(turns).toHaveLength(0)
    expect(archived).toHaveLength(1)
    // Nothing more about that certificate: no new letter, no join.
    await alert.check()
    expect(sent).toHaveLength(1)
    expect(await alert.joinLetter(['dev'])).toBeNull()
  })

  it('first seen past the expiry: a fresh sign-in first, then the letter that it ran out (never a warning for a time gone); unknown waits, working sends none', async () => {
    signIn = { ok: false, unknown: true }
    const alert = createCertExpiryAlert(deps())
    clock = EXPIRES + 60_000
    await alert.check()
    expect(sent).toHaveLength(0)
    signIn = { ok: false, error: 'Permission denied (publickey).' }
    await alert.check()
    await alert.check()
    expect(sent).toHaveLength(1)
    expect(sent[0]!.subject).toMatch(/^SSH certificate ran out: sign in again on /)
    expect(sent[0]!.markdown).toContain('Permission denied (publickey).')
    expect(turns).toHaveLength(0)
    expect((await alert.episode())?.expiredTold).toBe(true)
    // The sign-in alert joins it, with no second expired turn.
    expect(await alert.joinLetter(['dev'], 'denied')).toBe('letter-1')
    expect(turns).toHaveLength(0)
  })

  it('a step that fails (the turn could not be written) keeps the clock going, and the next check adds the turn', async () => {
    const arms: number[] = []
    let failTurn = true
    const alert = createCertExpiryAlert(deps({
      setTimer: (_fn, ms) => { arms.push(ms); return { unref: () => {} } },
      addTurn: async (id, text) => { if (failTurn) throw new Error('store busy'); turns.push({ id, text }) },
    }))
    clock = EXPIRES - HOUR
    await alert.check()
    clock = EXPIRES + 60_000
    const before = arms.length
    await alert.check()
    expect(arms.length).toBe(before + 1)
    expect(turns).toHaveLength(0)
    failTurn = false
    await alert.check()
    expect(turns).toHaveLength(1)
  })

  it('a renewed certificate valid forever is a renewal too', async () => {
    const alert = createCertExpiryAlert(deps())
    clock = EXPIRES - HOUR
    await alert.check()
    expiry = { dev: Infinity, build: Infinity, gpu: null }
    await alert.check()
    expect(archived).toHaveLength(1)
    expect(await alert.episode()).toBeNull()
    await alert.check()
    expect(sent).toHaveLength(1)
  })

  it('a certificate that cannot be read is no renewal', async () => {
    const alert = createCertExpiryAlert(deps())
    clock = EXPIRES - HOUR
    await alert.check()
    expiry = { dev: null, build: null, gpu: null }
    await alert.check()
    expect(archived).toEqual([])
    expect((await alert.episode())?.letterId).toBe('letter-1')
  })

  it('its hosts leaving Settings archive it', async () => {
    const alert = createCertExpiryAlert(deps())
    clock = EXPIRES - HOUR
    await alert.check()
    hosts = [{ host: 'gpu', label: 'GPU box' }]
    await alert.check()
    expect(archived).toHaveLength(1)
  })

  it('an old episode refreshes target names and removes duplicate daemon labels before its expired turn', async () => {
    clock = EXPIRES - HOUR
    await createCertExpiryAlert(deps()).check()
    hosts = [{ host: 'dev', label: 'Cloud workstation' }, { host: 'build', label: 'Cloud workstation' }]
    const again = createCertExpiryAlert(deps({ ownerLabel: async () => 'your Mac' }))
    clock = EXPIRES + 60_000
    await again.check()
    expect((await again.episode())?.labels).toEqual(['Cloud workstation'])
    expect(turns[0]!.text).toContain('Cloud workstation')
    expect(turns[0]!.text).not.toContain('Dev box')
    expect(turns[0]!.text).toContain('The SSH certificate on your Mac')
  })

  it('a restart neither sends it again nor forgets it', async () => {
    clock = EXPIRES - HOUR
    await createCertExpiryAlert(deps()).check()
    const again = createCertExpiryAlert(deps())
    clock = EXPIRES + 60_000
    await again.check()
    expect(sent).toHaveLength(1)
    expect(turns).toHaveLength(1)
    const third = createCertExpiryAlert(deps())
    await third.check()
    expect(turns).toHaveLength(1)
  })

  it('a failed send is tried again under the same op key', async () => {
    let fail = true
    const alert = createCertExpiryAlert(deps({ send: async (l) => { sent.push(l); if (fail) throw new Error('store busy'); return 'letter-x' } }))
    clock = EXPIRES - HOUR
    await alert.check()
    fail = false
    await alert.check()
    expect(sent).toHaveLength(2)
    expect(sent[1]!.opKey).toBe(sent[0]!.opKey)
    expect((await alert.episode())?.letterId).toBe('letter-x')
  })

  it('explicit opt-out archives the letter and refuses joins; toggling back never repeats this expiry', async () => {
    let off = false
    const alert = createCertExpiryAlert(deps({ handedOff: async () => off }))
    clock = EXPIRES - HOUR
    await alert.check()
    expect(sent).toHaveLength(1)
    off = true
    await alert.check()
    expect(archived).toHaveLength(1)
    expect(await alert.episode()).toBeNull()
    clock = EXPIRES + 60_000
    await alert.check()
    expect(sent).toHaveLength(1)
    expect(probes).toEqual([])
    expect(await alert.joinLetter(['dev'], 'denied')).toBeNull()
    off = false
    clock = EXPIRES - 30 * 60_000
    await alert.check()
    expect(sent).toHaveLength(1)
    expect(await alert.episode()).toBeNull()
  })

  it('a restart and hand-back never create a second delivery for an already retired expiry', async () => {
    // As sendLetterOnce: a key it has seen returns that letter and sends nothing.
    const byKey = new Map<string, string>()
    const delivered: string[] = []
    const send = async (l: { opKey: string }) => {
      if (byKey.has(l.opKey)) return byKey.get(l.opKey)!
      delivered.push(l.opKey)
      byKey.set(l.opKey, `letter-${delivered.length}`)
      return byKey.get(l.opKey)!
    }
    let off = false
    clock = EXPIRES - HOUR
    await createCertExpiryAlert(deps({ send, handedOff: async () => off })).check()
    off = true
    await createCertExpiryAlert(deps({ send, handedOff: async () => off })).check()
    off = false
    const back = createCertExpiryAlert(deps({ send, handedOff: async () => off }))
    await back.check()
    expect(delivered).toHaveLength(1)
    expect(await back.episode()).toBeNull()
  })

  it('reads in Chinese for a Chinese letter language, on the server\'s clock', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const { subject } = SSH_CERT_EXPIRY.render('zh', { hosts: ['Dev box'], owner: 'your Mac', expiresAt: EXPIRES, now: EXPIRES - 2 * HOUR })
    expect(subject).toBe('\u4eca\u5929 7:52 SSH \u8bc1\u4e66\u8fc7\u671f\uff0c\u8bf7\u5728\u4f60\u7684 Mac \u4e0a\u91cd\u65b0\u767b\u5f55\u4e00\u6b21')
    expect(sshCertExpiredTurn('zh', { hosts: ['Dev box'], expiresAt: EXPIRES })).toContain('11 \u6708 4 \u65e5 7:52')
  })

  it('a step in another script than the letter stands apart after a colon, and the generic step asks once', () => {
    // 2026-11-06 on prod: the user's English hint ran straight into the Chinese sentence.
    const withHint = SSH_CERT_EXPIRY.render('zh', { hosts: ['Dev box'], expiresAt: EXPIRES, now: EXPIRES - 2 * HOUR, hint: 'run your login command on this Mac.' }).markdown
    expect(withHint).toContain('**\uff1arun your login command on this Mac\uff08')
    const generic = SSH_CERT_EXPIRY.render('zh', { hosts: ['Dev box'], expiresAt: EXPIRES, now: EXPIRES - 2 * HOUR }).markdown
    expect(generic).toContain('**\uff1a\u7eed\u671f')
    // "please" once, never "please ... please".
    expect(generic.split('\u8bf7').length - 1).toBe(1)
    expect(sshCertExpiredTurn('zh', { hosts: ['Dev box'], expiresAt: EXPIRES, hint: 'run your login command' })).toContain('\uff1arun your login command\u3002')
  })
})

describe('the sign-in letter joins the certificate letter (one expiry, one thread)', () => {
  it('a login failure on a host of the open certificate letter sends no second letter', async () => {
    const cert = createCertExpiryAlert(deps())
    clock = EXPIRES - HOUR
    await cert.check()
    const signInSent: string[] = []
    const auth = createHostAuthAlert({
      send: async (l) => { signInSent.push(l.subject); return 'signin-1' },
      archive: async () => {},
      loginHint: async () => undefined,
      knownHosts: () => new Set(['dev', 'build']),
      joinLetter: (h, e) => cert.joinLetter(h, e),
      statePath: path.join(dir, 'auth.json'),
      graceMs: 0,
      now: () => clock,
      setTimer: () => ({ unref: () => {} }),
      clearTimer: () => {},
    })
    clock = EXPIRES + 60_000
    await auth.observe({ host: 'dev', label: 'Dev box', connected: false, phase: 'failed', kind: 'cert_expired', error: 'Permission denied (publickey).' })
    await auth.check()
    expect(signInSent).toEqual([])
    expect(await auth.openLetterIds()).toEqual(['letter-1'])
    // The expired turn went into the certificate letter, once, even before its own check ran.
    expect(turns).toHaveLength(1)
    await cert.check()
    expect(turns).toHaveLength(1)
  })

  it('a host connecting again over an old connection does not archive the joined letter; the renewal does', async () => {
    const cert = createCertExpiryAlert(deps())
    clock = EXPIRES - HOUR
    await cert.check()
    const authArchived: unknown[] = []
    const auth = createHostAuthAlert({
      send: async () => 'signin-1',
      archive: async (ref) => { authArchived.push(ref) },
      loginHint: async () => undefined,
      knownHosts: () => new Set(['dev', 'build']),
      joinLetter: (h, e) => cert.joinLetter(h, e),
      statePath: path.join(dir, 'auth.json'),
      graceMs: 0,
      now: () => clock,
      setTimer: () => ({ unref: () => {} }),
      clearTimer: () => {},
    })
    clock = EXPIRES + 60_000
    await auth.observe({ host: 'dev', label: 'Dev box', connected: false, phase: 'failed', kind: 'cert_expired', error: 'denied' })
    await auth.check()
    await auth.observe({ host: 'dev', label: 'Dev box', connected: true, phase: 'connected' })
    expect(await auth.openLetterIds()).toEqual([])
    expect(authArchived).toEqual([])
    expect((await cert.episode())?.letterId).toBe('letter-1')
    expiry = { dev: EXPIRES + 24 * HOUR, build: EXPIRES + 24 * HOUR, gpu: null }
    await cert.check()
    expect(archived).toHaveLength(1)
  })

  it('a certificate letter handed off while a login failure was joined to it: the failure gets its own letter', async () => {
    let off = false
    let auth: ReturnType<typeof createHostAuthAlert> | null = null
    const cert = createCertExpiryAlert(deps({ handedOff: async () => off, onLetterClosed: async (id) => { await auth?.unjoin(id) } }))
    clock = EXPIRES - HOUR
    await cert.check()
    const signInSent: string[] = []
    auth = createHostAuthAlert({
      send: async (l) => { signInSent.push(l.subject); return 'signin-1' },
      archive: async () => {},
      loginHint: async () => undefined,
      knownHosts: () => new Set(['dev', 'build']),
      joinLetter: (h, e) => cert.joinLetter(h, e),
      statePath: path.join(dir, 'auth.json'),
      graceMs: 0,
      now: () => clock,
      setTimer: () => ({ unref: () => {} }),
      clearTimer: () => {},
    })
    clock = EXPIRES + 60_000
    await auth.observe({ host: 'dev', label: 'Dev box', connected: false, phase: 'failed', kind: 'cert_expired', error: 'denied' })
    await auth.check()
    expect(await auth.openLetterIds()).toEqual(['letter-1'])
    off = true
    await cert.check()
    expect(archived).toHaveLength(1)
    await auth.check()
    expect(signInSent).toHaveLength(1)
    expect(await auth.openLetterIds()).toEqual(['signin-1'])
  })

  it('with no certificate letter open, the sign-in letter goes out as before', async () => {
    const cert = createCertExpiryAlert(deps())
    const signInSent: string[] = []
    const auth = createHostAuthAlert({
      send: async (l) => { signInSent.push(l.subject); return 'signin-1' },
      archive: async () => {},
      loginHint: async () => undefined,
      knownHosts: () => new Set(['dev']),
      joinLetter: (h, e) => cert.joinLetter(h, e),
      statePath: path.join(dir, 'auth.json'),
      graceMs: 0,
      now: () => clock,
      setTimer: () => ({ unref: () => {} }),
      clearTimer: () => {},
    })
    await auth.observe({ host: 'dev', label: 'Dev box', connected: false, phase: 'failed', kind: 'cert_expired', error: 'x' })
    await auth.check()
    expect(signInSent).toHaveLength(1)
  })
})

describe('sshCertificateExpiry', () => {
  const report = (to: string) => `/dev/stdin:\n        Type: ecdsa-sha2-nistp256-cert-v01@openssh.com user certificate\n        Valid: from 2026-11-04T03:52:00 to ${to}\n`
  const CERT_LINE = 'ecdsa-sha2-nistp256-cert-v01@openssh.com AAAAcert user@box'

  it("reads the host's own certificatefile and takes the latest valid-until", async () => {
    const reports = [report('2026-11-04T15:52:00'), report('2026-11-05T15:52:00')]
    const run = async (file: string, args: string[]): Promise<RunResult> => {
      if (file === 'ssh' && args[0] === '-G') return { code: 0, stdout: 'certificatefile ~/.ssh/a-cert.pub\ncertificatefile ~/.ssh/b-cert.pub\n', stderr: '' }
      if (file === 'ssh-keygen') return { code: 0, stdout: reports.shift()!, stderr: '' }
      return { code: 1, stdout: '', stderr: '' }
    }
    const at = await sshCertificateExpiry('dev', { env: { HOME: '/home/u' }, run, readFile: async () => CERT_LINE })
    expect(at).toBe(new Date('2026-11-05T15:52:00').getTime())
  })

  it('reads the -cert.pub ssh loads beside an identity file by itself', async () => {
    const reads: string[] = []
    const run = async (file: string, args: string[]): Promise<RunResult> => {
      if (file === 'ssh' && args[0] === '-G') return { code: 0, stdout: 'identityfile ~/.ssh/id_ed25519\n', stderr: '' }
      if (file === 'ssh-keygen') return { code: 0, stdout: report('2026-11-04T15:52:00'), stderr: '' }
      return { code: 1, stdout: '', stderr: '' }
    }
    const at = await sshCertificateExpiry('dev', { env: { HOME: '/home/u' }, run, readFile: async (p) => { reads.push(p); if (p.endsWith('-cert.pub')) return CERT_LINE; throw new Error('ENOENT') } })
    expect(reads).toEqual(['/home/u/.ssh/id_ed25519-cert.pub'])
    expect(at).toBe(new Date('2026-11-04T15:52:00').getTime())
  })

  it('a named certificatefile wins over an old -cert.pub beside the identity file', async () => {
    const reads: string[] = []
    const run = async (file: string, args: string[]): Promise<RunResult> => {
      if (file === 'ssh' && args[0] === '-G') return { code: 0, stdout: 'certificatefile ~/.ssh/named-cert.pub\nidentityfile ~/.ssh/key\n', stderr: '' }
      if (file === 'ssh-keygen') return { code: 0, stdout: report('2026-11-05T15:52:00'), stderr: '' }
      return { code: 1, stdout: '', stderr: '' }
    }
    const at = await sshCertificateExpiry('dev', { env: { HOME: '/home/u' }, run, readFile: async (p) => { reads.push(p); return CERT_LINE } })
    expect(reads).toEqual(['/home/u/.ssh/named-cert.pub'])
    expect(at).toBe(new Date('2026-11-05T15:52:00').getTime())
    // The named one not readable (mid-renewal): unknown, never the old one beside the key.
    reads.length = 0
    const missing = await sshCertificateExpiry('dev', { env: { HOME: '/home/u' }, run, readFile: async (p) => { reads.push(p); if (p.endsWith('named-cert.pub')) throw new Error('ENOENT'); return CERT_LINE } })
    expect(missing).toBeNull()
    expect(reads).toEqual(['/home/u/.ssh/named-cert.pub'])
  })

  it("falls back to the agent's certificates; none at all is null; forever is Infinity", async () => {
    const run = (keygen: string) => async (file: string, args: string[]): Promise<RunResult> => {
      if (file === 'ssh' && args[0] === '-G') return { code: 0, stdout: 'identityfile ~/.ssh/id_ed25519\n', stderr: '' }
      if (file === 'ssh-add') return { code: 0, stdout: `${CERT_LINE}\n`, stderr: '' }
      if (file === 'ssh-keygen') return { code: 0, stdout: keygen, stderr: '' }
      return { code: 1, stdout: '', stderr: '' }
    }
    expect(await sshCertificateExpiry('dev', { env: { HOME: '/h', SSH_AUTH_SOCK: '/s' }, run: run(report('2026-11-04T15:52:00')), readFile: async () => '' }))
      .toBe(new Date('2026-11-04T15:52:00').getTime())
    expect(await sshCertificateExpiry('dev', { env: { HOME: '/h' }, run: run(''), readFile: async () => '' })).toBeNull()
    expect(await sshCertificateExpiry('dev', { env: { HOME: '/h', SSH_AUTH_SOCK: '/s' }, run: run('        Valid: forever\n'), readFile: async () => '' }))
      .toBe(Infinity)
  })
})

describe('certSignInArgs: the fresh sign-in check dials what the session link dials', () => {
  it('a found host: its alias, the real hostname, Walnut\'s own command, no TTY, no forwards, no master', () => {
    expect(certSignInArgs({ hostname: 'devbox.example.test', sshAlias: 'devbox', user: 'builder', port: 2200 })).toEqual([
      '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'ConnectTimeout=15', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
      '-o', 'HostName=devbox.example.test', '-o', 'CanonicalizeHostname=yes', '-o', 'RemoteCommand=none', '-o', 'RequestTTY=no', '-o', 'ClearAllForwardings=yes',
      '-p', '2200', 'builder@devbox', 'true',
    ])
  })

  it('a manual host: exactly the argv it always had', () => {
    expect(certSignInArgs({ hostname: 'box.example.com', user: 'dev' })).toEqual([
      '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'ConnectTimeout=15', '-o', 'ControlMaster=no', '-o', 'ControlPath=none',
      'dev@box.example.com', 'true',
    ])
  })
})

describe('a letter another sender sent about this machine (one round of sign-in, 2026-12-21)', () => {
  it('the warning joins it: no letter of its own, its expired turn goes there, and renewal closes it through the store\'s rule', async () => {
    const send = async (l: { subject: string; markdown: string; opKey: string }) => { sent.push(l); return { letterId: 'round-letter', joined: true as const } }
    const alert = createCertExpiryAlert(deps({ send, joinedLetterOpen: async () => true }))
    clock = EXPIRES - HOUR
    await alert.check()
    expect((await alert.episode())?.letterId).toBe('round-letter')
    clock = EXPIRES + 60_000
    await alert.check()
    expect(turns.map((t) => t.id)).toEqual(['round-letter'])
    expiry = { dev: EXPIRES + 12 * HOUR, build: EXPIRES + 12 * HOUR, gpu: null }
    await alert.check()
    expect(archived).toEqual([{ letterId: 'round-letter', opKey: `ssh-cert-expiry:${EXPIRES}` }])
  })
  it('a letter the renewal leaves open for its other asks lets no joined sign-in failure go', async () => {
    const closed: string[] = []
    const send = async (l: { subject: string; markdown: string; opKey: string }) => { sent.push(l); return { letterId: 'round-letter', joined: true as const } }
    const alert = createCertExpiryAlert(deps({ send, archive: async () => false, onLetterClosed: async (id) => { closed.push(id) }, joinedLetterOpen: async () => true }))
    clock = EXPIRES - HOUR
    await alert.check()
    expiry = { dev: EXPIRES + 12 * HOUR, build: EXPIRES + 12 * HOUR, gpu: null }
    await alert.check()
    expect(closed).toEqual([])
  })
  it('its sender closed it: a joined sign-in failure is let go, and joinLetter never reopens it', async () => {
    let open = true
    const closed: string[] = []
    let n = 0
    const send = async (l: { subject: string; markdown: string; opKey: string }) => { sent.push(l); n++; return n === 1 ? { letterId: 'round-letter', joined: true as const } : 'own-letter' }
    const alert = createCertExpiryAlert(deps({ send, onLetterClosed: async (id) => { closed.push(id) }, joinedLetterOpen: async () => open }))
    clock = EXPIRES - HOUR
    await alert.check()
    open = false
    clock = EXPIRES + 60_000
    expect(await alert.joinLetter(['dev'], 'Permission denied (publickey)')).toBeNull()
    expect(turns).toEqual([])
    await alert.check()
    expect(closed).toEqual(['round-letter'])
  })
  it('its sender closed it while the certificate still waits: the warning is sent on its own, once', async () => {
    let open = true
    let n = 0
    const send = async (l: { subject: string; markdown: string; opKey: string }) => { sent.push(l); n++; return n === 1 ? { letterId: 'round-letter', joined: true as const } : 'own-letter' }
    const alert = createCertExpiryAlert(deps({ send, joinedLetterOpen: async () => open }))
    clock = EXPIRES - HOUR
    await alert.check()
    await alert.check()
    expect(sent).toHaveLength(1)
    open = false
    await alert.check()
    await alert.check()
    expect(sent).toHaveLength(2)
    expect((await alert.episode())?.letterId).toBe('own-letter')
    expect((await alert.episode())?.joinedLetter).toBeUndefined()
  })
  it('a restart keeps that the letter is another sender\'s', async () => {
    const send = async (l: { subject: string; markdown: string; opKey: string }) => { sent.push(l); return { letterId: 'round-letter', joined: true as const } }
    clock = EXPIRES - HOUR
    await createCertExpiryAlert(deps({ send, joinedLetterOpen: async () => true })).check()
    const again = createCertExpiryAlert(deps({ send, joinedLetterOpen: async () => true }))
    expect((await again.episode())?.joinedLetter).toBe(true)
    await again.check()
    expect(sent).toHaveLength(1)
  })
})

describe('its heartbeat', () => {
  afterEach(() => resetWatchLoopsForTest())
  const down = () => loopFaults(clock, () => 0).map((f) => `${f.id}:${f.kind}`)

  it('2026-12-23: checks the user\'s presence starts each minute keep it beating, though its timer never rings', async () => {
    const alert = createCertExpiryAlert(deps())
    alert.start()
    for (let i = 0; i < 45; i++) { clock += 60_000; await alert.check(); expect(down()).toEqual([]) }
    // Nothing checks any more: that is a fault.
    clock += 31 * 60_000
    expect(down()).toEqual(['ssh-login-expiry:stopped'])
    alert.stop()
    expect(down()).toEqual([])
  })

  it('a check that hangs is seen, whoever started it', async () => {
    const alert = createCertExpiryAlert(deps({ hosts: () => new Promise(() => {}) }))
    alert.start()
    for (let i = 0; i < 31; i++) { void alert.check(); clock += 60_000 }
    expect(down()).toEqual(['ssh-login-expiry:hung'])
    alert.stop()
  })

  it('checks that fail every time are seen', async () => {
    const alert = createCertExpiryAlert(deps({ hosts: async () => { throw new Error('no config') } }))
    alert.start()
    for (let i = 0; i < 18; i++) { await alert.check(); clock += 60_000 }
    expect(down()).toEqual(['ssh-login-expiry:failing'])
    alert.stop()
  })
})
