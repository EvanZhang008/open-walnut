/**
 * A failing credential source of the remote history storage is run once per window, not once
 * per read, and every warn it causes is told once per window (credential-failure.ts,
 * outage-repeat.ts). 2026-12-20: the storage's credential command had lost its own sign-in; a
 * sweep read 130 sessions only the storage held, ran the command 130 times and logged 260 warns,
 * and the log-spike alarm on "session: JSONL read via daemon failed" rang.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/logging/logger.js', () => ({ writeLogEntry: vi.fn() }))

import { CREDENTIAL_RETRY_MS, REMOTE_CREDENTIALS_FAILED, failFastCredentials, forgetCredentialFailures, isNetworkBlip } from '../../../src/core/history-remote/credential-failure.js'
import { remoteStore, resolveRemote } from '../../../src/core/history-remote/store.js'
import { createSubsystemLogger, setLogLevelTap } from '../../../src/logging/subsystem.js'
import { writeLogEntry } from '../../../src/logging/logger.js'
import { REMOTE_STORAGE_CAUSE, releaseOutageRepeats, resetOutageRepeatsForTests } from '../../../src/logging/outage-repeat.js'

const ROOT = path.resolve(__dirname, '../../..')

describe('a credential source that fails', () => {
  it('is asked once per window; its failure keeps its class and carries the marker', async () => {
    let t = 1_000_000
    class CredentialsProviderError extends Error { name = 'CredentialsProviderError' }
    const inner = vi.fn(async () => { throw new CredentialsProviderError('Command failed: cred-helper print') })
    const p = failFastCredentials(inner, { now: () => t })
    for (let i = 0; i < 10; i++) {
      const e = await p().catch((x) => x)
      expect(e).toBeInstanceOf(CredentialsProviderError)
      expect(e.message).toBe(`${REMOTE_CREDENTIALS_FAILED}: Command failed: cred-helper print`)
    }
    expect(inner).toHaveBeenCalledTimes(1)
    t += CREDENTIAL_RETRY_MS
    await p().catch(() => {})
    expect(inner).toHaveBeenCalledTimes(2)
    // The marker is put once, however often the same error is answered.
    expect((await p().catch((x) => x)).message.split(REMOTE_CREDENTIALS_FAILED)).toHaveLength(2)
    // A person's own act (the setting's Test) asks again at once.
    forgetCredentialFailures()
    await p().catch(() => {})
    expect(inner).toHaveBeenCalledTimes(3)
  })

  it('a source that works again is used, and a success forgets the failure', async () => {
    let t = 0
    let ok = false
    const inner = vi.fn(async () => { if (!ok) throw new Error('expired'); return { accessKeyId: 'a', secretAccessKey: 'b' } })
    const onRecover = vi.fn()
    const p = failFastCredentials(inner, { now: () => t, onRecover })
    await p().catch(() => {})
    ok = true
    t += CREDENTIAL_RETRY_MS
    expect(await p()).toEqual({ accessKeyId: 'a', secretAccessKey: 'b' })
    expect(await p()).toEqual({ accessKeyId: 'a', secretAccessKey: 'b' })
    expect(onRecover).toHaveBeenCalledTimes(1)
    ok = false
    await p().catch(() => {})
    expect(inner).toHaveBeenCalledTimes(4)
  })
})

describe('a network blip on the way to the credential source', () => {
  it('is not remembered: the next call asks again', async () => {
    const inner = vi.fn(async () => { throw Object.assign(new Error('connect ETIMEDOUT 169.254.169.254:80'), { code: 'ETIMEDOUT' }) })
    const p = failFastCredentials(inner)
    for (let i = 0; i < 3; i++) await p().catch(() => {})
    expect(inner).toHaveBeenCalledTimes(3)
  })

  it('is told apart by errno only: a sign-in that says it timed out is remembered', () => {
    expect(isNetworkBlip(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true)
    expect(isNetworkBlip(new Error('socket hang up'))).toBe(true)
    expect(isNetworkBlip(new Error('Command failed: cred-helper print\nthe sign-in timed out'))).toBe(false)
  })
})

describe('the storage, with a profile whose credential_process fails', () => {
  let dir: string
  const saved: Record<string, string | undefined> = {}
  const ENV = ['AWS_CONFIG_FILE', 'AWS_SHARED_CREDENTIALS_FILE', 'AWS_PROFILE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-cred-fail-'))
    const script = path.join(dir, 'cred.sh')
    fs.writeFileSync(script, `#!/bin/sh\necho run >> "${dir}/runs"\necho "sign-in expired, run the sign-in again" >&2\nexit 1\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(dir, 'config'), `[profile walnut-cred-fail]\ncredential_process = ${script}\nregion = us-east-1\n`)
    fs.writeFileSync(path.join(dir, 'credentials'), '')
    for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k] }
    process.env.AWS_CONFIG_FILE = path.join(dir, 'config')
    process.env.AWS_SHARED_CREDENTIALS_FILE = path.join(dir, 'credentials')
  })
  afterAll(() => {
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('runs the command once for many reads, each failing with the marker', async () => {
    forgetCredentialFailures()
    const r = resolveRemote({ enabled: true, bucket: 'b', endpoint: 'http://127.0.0.1:9', region: 'us-east-1', auth: { method: 'profile', profile: 'walnut-cred-fail' } })
    const store = await remoteStore(r)
    for (let i = 0; i < 8; i++) {
      const e = await store.getBytes!(r, `k${i}.gz`, 0, 10).catch((x) => x)
      expect(String(e?.message)).toContain(REMOTE_CREDENTIALS_FAILED)
    }
    expect(fs.readFileSync(path.join(dir, 'runs'), 'utf8').trim().split('\n')).toHaveLength(1)
  }, 30_000)

  it('a read whose recorded way failed to sign in but whose second try failed otherwise carries no marker', async () => {
    process.env.AWS_ACCESS_KEY_ID = 'AKIAEXAMPLEEXAMPLE00'
    process.env.AWS_SECRET_ACCESS_KEY = 'example-secret-not-real'
    try {
      forgetCredentialFailures()
      const r = resolveRemote({ enabled: true, bucket: 'b', endpoint: 'http://127.0.0.1:9', region: 'us-east-1', auth: { method: 'aws_chain' } })
      const store = await remoteStore(r)
      // Put in another bucket, the way its upload recorded: the failing profile.
      const e = await store.getBytes!({ bucket: 'old', endpoint: 'http://127.0.0.1:9', region: 'us-east-1', auth: { method: 'profile', profile: 'walnut-cred-fail' } }, 'k.gz', 0, 10).catch((x) => x)
      expect(String(e?.message)).toContain('and the way its upload recorded failed: Command failed')
      expect(String(e?.message)).not.toContain(REMOTE_CREDENTIALS_FAILED)
    } finally {
      delete process.env.AWS_ACCESS_KEY_ID
      delete process.env.AWS_SECRET_ACCESS_KEY
    }
  }, 60_000)

  it('a person\'s Test and Set up ask the source afresh and tell its next failure', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/history-remote/store.ts'), 'utf8')
    for (const fn of ['testRemote', 'setupBucket']) {
      const body = src.slice(src.indexOf(`export async function ${fn}(`))
      expect(body.slice(0, body.indexOf('\n}\n')), fn).toMatch(/await askCredentialsAfresh\(\)/)
    }
    expect(src).toMatch(/function askCredentialsAfresh[\s\S]{0,400}forgetCredentialFailures\(\)[\s\S]{0,80}releaseOutageRepeats\(\[REMOTE_STORAGE_CAUSE\]\)/)
  })

  it('every credential source the storage builds goes through failFastCredentials', () => {
    const hdir = path.join(ROOT, 'src/core/history-remote')
    const bare: string[] = []
    for (const f of fs.readdirSync(hdir)) {
      const src = fs.readFileSync(path.join(hdir, f), 'utf8')
      for (const line of src.split('\n')) {
        if (/\b(namedProfileCredentials|fromNodeProviderChain|fromIni|fromProcess|fromSSO|fromEnv)\(/.test(line) && !/failFastCredentials\(/.test(line)) bare.push(`${f}: ${line.trim()}`)
      }
    }
    expect(bare).toEqual([])
  })
})

describe('the warns a credential failure causes', () => {
  const tapped: string[] = []
  let stderrSpy: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    resetOutageRepeatsForTests()
    vi.mocked(writeLogEntry).mockClear()
    tapped.length = 0
    setLogLevelTap((level, subsystem, message) => { if (level === 'warn') tapped.push(`${subsystem}: ${message}`) })
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  })
  afterEach(() => { setLogLevelTap(null); stderrSpy.mockRestore() })

  it('are told once per kind of line, whichever reader and process wrote them; the rest at info', () => {
    // The incident's two lines, as the server and the reader wrote them (neutral names).
    const cause = (sid: string) => `could not read walnut-history/h1/-w/${sid}.jsonl.0a1b.gz from remote storage: ${REMOTE_CREDENTIALS_FAILED}: Command failed: /opt/bin/cred-helper print --role=Admin\n2026/12/20 14:05:12 unable to retrieve credentials: Status code: 401. nonce=${sid}`
    const log = createSubsystemLogger('session')
    for (let i = 0; i < 65; i++) {
      const sid = `0000000${i}-aaaa-bbbb-cccc-dddddddddddd`
      log.warn('session history could not be read from remote storage', { sessionId: sid, rel: `${sid}.jsonl`, offset: 0, error: cause(sid) })
      log.warn('JSONL read via daemon failed', { host: '__local__', sessionId: sid, error: `fs.read transport failure: fs.read failed: ${cause(sid)}` })
      // A reader a later change adds is covered by construction.
      createSubsystemLogger('search').warn('a later reader failed', { sessionId: sid, error: cause(sid) })
    }
    expect(tapped).toEqual([
      'session: session history could not be read from remote storage',
      'session: JSONL read via daemon failed',
      'search: a later reader failed',
    ])
    const calls = vi.mocked(writeLogEntry).mock.calls.map((c) => c[0])
    expect(calls).toHaveLength(65 * 3)
    expect(calls.slice(3).every((c) => c.level === 'info' && c.outageRepeat === REMOTE_STORAGE_CAUSE)).toBe(true)
  })

  it('a failure after the storage recovered is told again at once', () => {
    const log = createSubsystemLogger('session')
    const error = `could not read k from remote storage: ${REMOTE_CREDENTIALS_FAILED}: expired`
    log.warn('JSONL read via daemon failed', { sessionId: 'a', error })
    log.warn('JSONL read via daemon failed', { sessionId: 'b', error })
    releaseOutageRepeats([REMOTE_STORAGE_CAUSE])
    log.warn('JSONL read via daemon failed', { sessionId: 'c', error })
    expect(tapped).toHaveLength(2)
  })

  it('leaves another read failure a warn every time', () => {
    const log = createSubsystemLogger('session')
    for (let i = 0; i < 3; i++) log.warn('JSONL read via daemon failed', { host: '__local__', sessionId: `s${i}`, error: 'fs.read failed: EACCES' })
    expect(tapped).toHaveLength(3)
  })
})
