/**
 * The companion's own APNs key (scripts/cloud/install-apns-key.sh): run here with ETC_WALNUT in a
 * temp dir, this user as the service user and root, and a stub systemctl. Keys made in the test,
 * never a real one.
 *
 * Pinned: the key file is the service user's 0600 in a 0750 directory, renamed in; walnut.env
 * keeps its other lines and gets the four WALNUT_APNS_* lines once, at 0600; the service restarts
 * on the new settings and only then is a key of another id removed (a failed restart keeps it);
 * the output names the public key's SHA-256 and never the key. Refused with nothing changed: bad
 * arguments, a terminal on stdin (a forgotten `< file`, under a pseudo-terminal), no openssl, a
 * stdin that is not a private key, a key that is not EC P-256, an encrypted key (never a pass
 * phrase prompt). An older box's /etc/walnut is taken back first as setup.sh does: a walnut.env
 * link is removed unread, a planted apns link is never written through, the dir is chowned to root.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO = path.resolve(__dirname, '../..')
const SCRIPT = path.join(REPO, 'scripts/cloud/install-apns-key.sh')
const dirs: string[] = []
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })

// Numeric ids: a test container's uid may have no name in its passwd.
const me = String(process.getuid?.() ?? 0)
const myGroup = String(process.getgid?.() ?? 0)
// util-linux `script` gives the run a pseudo-terminal, so a read from the terminal shows.
const HAS_PTY = (spawnSync('script', ['--version'], { encoding: 'utf8' }).stdout ?? '').includes('util-linux')

const OLD_ENV = 'OTHER_SECRET=keep-me\nWALNUT_APNS_KEY_ID=OLDKEY0000\nWALNUT_APNS_ENV=sandbox\n'

function world(envText = OLD_ENV, opts: { restartFails?: boolean } = {}) {
  const etc = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-key-'))
  dirs.push(etc)
  fs.chmodSync(etc, 0o750)
  fs.writeFileSync(path.join(etc, 'walnut.env'), envText, { mode: 0o600 })
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-key-bin-'))
  dirs.push(bin)
  const systemctl = path.join(bin, 'systemctl')
  // It records its call, and what the key dir and walnut.env held at the moment of the restart.
  fs.writeFileSync(systemctl, [
    '#!/usr/bin/env bash',
    `echo "$*" >> '${bin}/calls'`,
    `{ ls '${etc}/apns' | tr '\\n' ' '; echo; grep '^WALNUT_APNS_KEY_ID=' '${etc}/walnut.env'; } > '${bin}/seen' 2>&1`,
    `exit ${opts.restartFails ? 1 : 0}`,
    '',
  ].join('\n'), { mode: 0o755 })
  return { etc, bin, systemctl }
}

function env(w: ReturnType<typeof world>, extra: Record<string, string> = {}) {
  return { ...process.env, ETC_WALNUT: w.etc, ROOT_USER: me, WALNUT_USER: me, WALNUT_GROUP: myGroup, SYSTEMCTL: w.systemctl, ...extra }
}

function calls(w: ReturnType<typeof world>) {
  return fs.existsSync(path.join(w.bin, 'calls')) ? fs.readFileSync(path.join(w.bin, 'calls'), 'utf8').trim().split('\n') : []
}

function run(w: ReturnType<typeof world>, args: string[], stdin: string, extra: Record<string, string> = {}) {
  const r = spawnSync('bash', [SCRIPT, ...args], { input: stdin, encoding: 'utf8', timeout: 30_000, env: env(w, extra) })
  return { ...r, calls: calls(w) }
}

/** The script under a pseudo-terminal: `script` folds its stdout and stderr into one transcript. */
function runInPty(w: ReturnType<typeof world>, command: string) {
  return spawnSync('script', ['-qec', command, '/dev/null'], { input: '', encoding: 'utf8', timeout: 20_000, env: env(w) })
}

function makeKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  const fingerprint = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
  return { pem, fingerprint, privateKey }
}

const mode = (p: string) => fs.statSync(p).mode & 0o777
const lexists = (p: string) => { try { fs.lstatSync(p); return true } catch { return false } }
const tmpNames = (dir: string) => fs.readdirSync(dir).filter((n) => n.startsWith('.tmp'))

/** A box with a working key already installed: what a refused key must leave exactly as it is. */
function workingBox() {
  const w = world()
  fs.mkdirSync(path.join(w.etc, 'apns'), { mode: 0o750 })
  fs.writeFileSync(path.join(w.etc, 'apns', 'AuthKey_OLDKEY0000.p8'), 'old working key', { mode: 0o600 })
  return w
}

function expectUnchanged(w: ReturnType<typeof world>) {
  expect(fs.readFileSync(path.join(w.etc, 'walnut.env'), 'utf8')).toBe(OLD_ENV)
  expect(fs.readdirSync(path.join(w.etc, 'apns'))).toEqual(['AuthKey_OLDKEY0000.p8'])
  expect(fs.readFileSync(path.join(w.etc, 'apns', 'AuthKey_OLDKEY0000.p8'), 'utf8')).toBe('old working key')
  expect(calls(w)).toEqual([])
  expect(tmpNames(w.etc)).toEqual([])
}

describe('install-apns-key.sh', () => {
  it('installs the key for the service, rewrites only the APNs lines, restarts, then removes the old key, prints the fingerprint only', () => {
    const w = workingBox()
    const key = makeKey()
    const r = run(w, ['ABCDE12345', 'TEAMID1234', 'production'], key.pem)
    expect(r.status, r.stderr).toBe(0)
    const keyFile = path.join(w.etc, 'apns', 'AuthKey_ABCDE12345.p8')
    expect(fs.readFileSync(keyFile, 'utf8')).toBe(key.pem)
    expect(mode(keyFile)).toBe(0o600)
    expect(mode(path.join(w.etc, 'apns'))).toBe(0o750)
    expect(fs.readdirSync(path.join(w.etc, 'apns'))).toEqual(['AuthKey_ABCDE12345.p8'])
    const envFile = path.join(w.etc, 'walnut.env')
    expect(fs.readFileSync(envFile, 'utf8')).toBe(
      `OTHER_SECRET=keep-me\nWALNUT_APNS_KEY_ID=ABCDE12345\nWALNUT_APNS_TEAM_ID=TEAMID1234\nWALNUT_APNS_KEY_PATH=${keyFile}\nWALNUT_APNS_ENV=production\n`,
    )
    expect(mode(envFile)).toBe(0o600)
    expect(r.calls).toEqual(['restart walnut'])
    // At the restart, walnut.env already named the new key and the old key was still there.
    const seen = fs.readFileSync(path.join(w.bin, 'seen'), 'utf8')
    expect(seen).toContain('AuthKey_ABCDE12345.p8')
    expect(seen).toContain('AuthKey_OLDKEY0000.p8')
    expect(seen).toContain('WALNUT_APNS_KEY_ID=ABCDE12345')
    expect(r.stdout).toContain(`Public key SHA-256: ${key.fingerprint}`)
    const body = key.pem.split('\n').filter((l) => l && !l.startsWith('-----')).join('')
    for (const out of [r.stdout, r.stderr]) {
      expect(out).not.toContain('PRIVATE KEY')
      expect(out).not.toContain(body.slice(0, 24))
    }
    expect(tmpNames(w.etc)).toEqual([])
  })

  it('a failed restart keeps the old key, with words that say so', () => {
    const w = world(OLD_ENV, { restartFails: true })
    fs.mkdirSync(path.join(w.etc, 'apns'), { mode: 0o750 })
    fs.writeFileSync(path.join(w.etc, 'apns', 'AuthKey_OLDKEY0000.p8'), 'old working key', { mode: 0o600 })
    const r = run(w, ['ABCDE12345', 'TEAMID1234'], makeKey().pem)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('restarting walnut failed, so older keys were kept')
    expect(fs.readdirSync(path.join(w.etc, 'apns')).sort()).toEqual(['AuthKey_ABCDE12345.p8', 'AuthKey_OLDKEY0000.p8'])
    expect(fs.readFileSync(path.join(w.etc, 'walnut.env'), 'utf8')).toContain('WALNUT_APNS_KEY_ID=ABCDE12345\n')
  })

  it('run again: still one set of APNs lines', () => {
    const w = world()
    const key = makeKey()
    expect(run(w, ['ABCDE12345', 'TEAMID1234'], key.pem).status).toBe(0)
    expect(run(w, ['ABCDE12345', 'TEAMID1234', 'sandbox'], key.pem).status).toBe(0)
    const text = fs.readFileSync(path.join(w.etc, 'walnut.env'), 'utf8')
    expect(text.match(/^WALNUT_APNS_KEY_ID=/gm)).toHaveLength(1)
    expect(text).toContain('WALNUT_APNS_ENV=sandbox\n')
    expect(text.startsWith('OTHER_SECRET=keep-me\n')).toBe(true)
  })

  it('bad arguments, or a stdin that is not a private key, change nothing', () => {
    const w = world()
    expect(run(w, ['short', 'TEAMID1234'], makeKey().pem).status).toBe(2)
    expect(run(w, ['ABCDE12345', 'TEAMID1234', 'staging'], makeKey().pem).status).toBe(2)
    const notKey = run(w, ['ABCDE12345', 'TEAMID1234'], '-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----\n')
    expect(notKey.status).toBe(1)
    expect(notKey.stderr).toContain('not a PEM private key')
    expect(notKey.stderr).toContain('no key and no setting was changed')
    expect(run(w, ['ABCDE12345', 'TEAMID1234'], '').status).toBe(1)
    expect(fs.readFileSync(path.join(w.etc, 'walnut.env'), 'utf8')).toBe(OLD_ENV)
    // Checked before the key's directory is even made.
    expect(lexists(path.join(w.etc, 'apns'))).toBe(false)
    expect(calls(w)).toEqual([])
    expect(tmpNames(w.etc)).toEqual([])
  })

  it('refuses a key that is not EC P-256, and the working key stays', () => {
    const w = workingBox()
    const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    for (const pem of [rsa, p384]) {
      const r = run(w, ['ABCDE12345', 'TEAMID1234'], pem)
      expect(r.status).toBe(1)
      expect(r.stderr).toContain('not an EC P-256 key')
      expect(r.stderr).toContain('no key and no setting was changed')
    }
    expectUnchanged(w)
  })

  it('refuses an encrypted key at once, never asking for a pass phrase', () => {
    const w = workingBox()
    const encrypted = makeKey().privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'made-up-phrase' }) as string
    const r = run(w, ['ABCDE12345', 'TEAMID1234'], encrypted)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('encrypted')
    expectUnchanged(w)
  })

  it.skipIf(!HAS_PTY)('an encrypted key with a terminal at hand: still no pass phrase prompt', () => {
    const w = workingBox()
    const keyPath = path.join(w.bin, 'encrypted.p8')
    fs.writeFileSync(keyPath, makeKey().privateKey.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase: 'made-up-phrase' }) as string)
    const r = runInPty(w, `bash '${SCRIPT}' ABCDE12345 TEAMID1234 < '${keyPath}'`)
    expect(r.status, r.stdout).toBe(1)
    expect(r.stdout).toContain('encrypted')
    expect(r.stdout).not.toMatch(/pass ?phrase for/i)
    expectUnchanged(w)
  })

  it.skipIf(!HAS_PTY)('a terminal on stdin (a forgotten `< file`) gets the usage at once, not a wait', () => {
    const w = workingBox()
    const r = runInPty(w, `bash '${SCRIPT}' ABCDE12345 TEAMID1234`)
    expect(r.status, r.stdout).toBe(2)
    expect(r.stdout).toContain('usage: install-apns-key.sh')
    expectUnchanged(w)
  })

  it('without openssl: its own words, nothing changed', () => {
    const w = workingBox()
    const r = run(w, ['ABCDE12345', 'TEAMID1234'], makeKey().pem, { OPENSSL: path.join(w.bin, 'no-openssl-here') })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('is not installed')
    expectUnchanged(w)
  })

  describe('an older box: /etc/walnut taken back first, as setup.sh does', () => {
    it('a walnut.env link is removed unread: what it points at never reaches the service\'s env', () => {
      const w = world()
      const victim = path.join(w.bin, 'root-only-secrets')
      fs.writeFileSync(victim, 'ROOT_ONLY_SECRET=never-for-the-service\n', { mode: 0o600 })
      fs.rmSync(path.join(w.etc, 'walnut.env'))
      fs.symlinkSync(victim, path.join(w.etc, 'walnut.env'))
      const r = run(w, ['ABCDE12345', 'TEAMID1234'], makeKey().pem)
      expect(r.status, r.stderr).toBe(0)
      expect(r.stdout).toContain('not a plain file')
      const envFile = path.join(w.etc, 'walnut.env')
      expect(fs.lstatSync(envFile).isFile()).toBe(true)
      expect(mode(envFile)).toBe(0o600)
      const text = fs.readFileSync(envFile, 'utf8')
      expect(text).not.toContain('ROOT_ONLY_SECRET')
      expect(text).toContain('WALNUT_APNS_KEY_ID=ABCDE12345\n')
      expect(fs.readFileSync(victim, 'utf8')).toBe('ROOT_ONLY_SECRET=never-for-the-service\n')
    })

    it('an apns link is replaced by root\'s own dir, never written through', () => {
      const w = world()
      const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-key-elsewhere-'))
      dirs.push(elsewhere)
      fs.symlinkSync(elsewhere, path.join(w.etc, 'apns'))
      const r = run(w, ['ABCDE12345', 'TEAMID1234'], makeKey().pem)
      expect(r.status, r.stderr).toBe(0)
      expect(fs.lstatSync(path.join(w.etc, 'apns')).isDirectory()).toBe(true)
      expect(fs.readdirSync(path.join(w.etc, 'apns'))).toEqual(['AuthKey_ABCDE12345.p8'])
      expect(fs.readdirSync(elsewhere)).toEqual([])
    })

    it('a dir the service user owns is given to root before any file is written in it', () => {
      // Not root here, so chown only records its argv; root and the service user get different names.
      const w = world()
      const chownLog = path.join(w.bin, 'chown.log')
      fs.writeFileSync(path.join(w.bin, 'chown'), `#!/bin/sh\necho "$*" >> '${chownLog}'\n`, { mode: 0o755 })
      const r = run(w, ['ABCDE12345', 'TEAMID1234'], makeKey().pem, {
        PATH: `${w.bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, ROOT_USER: 'root-stand-in', WALNUT_USER: 'walnut-stand-in',
      })
      expect(r.status, r.stderr).toBe(0)
      const lines = fs.readFileSync(chownLog, 'utf8').split('\n').filter(Boolean)
      expect(lines[0]).toBe(`-h root-stand-in:${myGroup} ${w.etc}`)
      expect(lines[1]).toBe(`-h root-stand-in:${myGroup} ${path.join(w.etc, 'apns')}`)
      expect(lines[2]).toMatch(new RegExp(`^-h walnut-stand-in:${myGroup} ${w.etc}/\\.tmp\\.`))
      expect(lines).toHaveLength(3)
    })
  })
})
