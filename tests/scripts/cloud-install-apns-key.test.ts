/**
 * The companion's own APNs key (scripts/cloud/install-apns-key.sh): run here with ETC_WALNUT in a
 * temp dir, this user as the service user and root, and a stub systemctl. A key made in the test,
 * never a real one.
 *
 * Pinned: the key file is the service user's 0600 in a 0750 directory, renamed in; walnut.env
 * keeps its other lines and gets the four WALNUT_APNS_* lines once, at 0600; a key of another id
 * that it replaces is removed; the service restarts; the output names the public key's SHA-256
 * and never the key; bad arguments and a stdin that is not a private key change nothing.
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

function world(envText = 'OTHER_SECRET=keep-me\nWALNUT_APNS_KEY_ID=OLDKEY0000\nWALNUT_APNS_ENV=sandbox\n') {
  const etc = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-key-'))
  dirs.push(etc)
  fs.chmodSync(etc, 0o750)
  fs.writeFileSync(path.join(etc, 'walnut.env'), envText, { mode: 0o600 })
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'apns-key-bin-'))
  dirs.push(bin)
  const systemctl = path.join(bin, 'systemctl')
  fs.writeFileSync(systemctl, `#!/usr/bin/env bash\necho "$*" >> "${bin}/calls"\n`, { mode: 0o755 })
  return { etc, bin, systemctl }
}

function run(w: ReturnType<typeof world>, args: string[], stdin: string) {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    input: stdin, encoding: 'utf8',
    env: { ...process.env, ETC_WALNUT: w.etc, ROOT_USER: me, WALNUT_USER: me, WALNUT_GROUP: myGroup, SYSTEMCTL: w.systemctl },
  })
  const calls = fs.existsSync(path.join(w.bin, 'calls')) ? fs.readFileSync(path.join(w.bin, 'calls'), 'utf8').trim().split('\n') : []
  return { ...r, calls }
}

function makeKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
  const fingerprint = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
  return { pem, fingerprint }
}

const mode = (p: string) => fs.statSync(p).mode & 0o777

describe('install-apns-key.sh', () => {
  it('installs the key for the service, rewrites only the APNs lines, restarts, prints the fingerprint only', () => {
    const w = world()
    fs.mkdirSync(path.join(w.etc, 'apns'), { mode: 0o750 })
    fs.writeFileSync(path.join(w.etc, 'apns', 'AuthKey_OLDKEY0000.p8'), 'old', { mode: 0o600 })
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
    expect(r.stdout).toContain(`Public key SHA-256: ${key.fingerprint}`)
    const body = key.pem.split('\n').filter((l) => l && !l.startsWith('-----')).join('')
    for (const out of [r.stdout, r.stderr]) {
      expect(out).not.toContain('PRIVATE KEY')
      expect(out).not.toContain(body.slice(0, 24))
    }
    expect(fs.readdirSync(w.etc).filter((n) => n.startsWith('.tmp'))).toEqual([])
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
    const before = fs.readFileSync(path.join(w.etc, 'walnut.env'), 'utf8')
    expect(run(w, ['short', 'TEAMID1234'], makeKey().pem).status).toBe(2)
    expect(run(w, ['ABCDE12345', 'TEAMID1234', 'staging'], makeKey().pem).status).toBe(2)
    const notKey = run(w, ['ABCDE12345', 'TEAMID1234'], '-----BEGIN PRIVATE KEY-----\nnot a key\n-----END PRIVATE KEY-----\n')
    expect(notKey.status).toBe(1)
    expect(notKey.stderr).toContain('not a PEM private key')
    expect(run(w, ['ABCDE12345', 'TEAMID1234'], '').status).toBe(1)
    expect(fs.readFileSync(path.join(w.etc, 'walnut.env'), 'utf8')).toBe(before)
    expect(fs.existsSync(path.join(w.etc, 'apns', 'AuthKey_ABCDE12345.p8'))).toBe(false)
    expect(fs.readdirSync(path.join(w.etc, 'apns'))).toEqual([])
  })
})
