/**
 * One command that signs in to several machines (config `sign_in_together`): the letters and the card ask
 * for that one step first and keep each machine's own step as the backup. 2026-12-26: the letter asked for
 * two sign-ins on two machines, while one command on his Mac renewed both.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { wipeInbox } from '../helpers/wipe-inbox.js'
vi.mock('../../src/constants.js', () => createMockConstants('sign-in-together', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { getLetter, sendLetterOnce } from '../../src/core/human-inbox/store.js'
import { togetherReader } from '../../src/core/human-inbox/walnut-letters/sign-in-together.js'
import { signInMachines } from '../../src/core/human-inbox/sign-in-round.js'
import { signInCardLabel, signInCardWords, signInSteps, signInTitle, STEPS_END, type SignInStep } from '../../src/core/human-inbox/walnut-letters/sign-in-words.js'
import { SSH_CERT_EXPIRY, sshCertExpiredTurn } from '../../src/core/human-inbox/walnut-letters/ssh-cert-expiry.js'
import { HOST_SIGN_IN } from '../../src/core/human-inbox/walnut-letters/host-sign-in.js'
import { latestFits } from '../../src/lib/thread-latest.js'
import type { Config } from '../../src/core/types.js'
import type { CredentialAsk } from '../../src/core/human-inbox/credential-ask.js'

const ZONE_WAS = process.env.TZ
beforeAll(() => { process.env.TZ = 'America/Los_Angeles' })
afterAll(() => { process.env.TZ = ZONE_WAS })

const HOSTS = { cloudbox: { hostname: 'box.example.test', label: 'Cloud workstation', user: 'dev' }, gpu: { hostname: 'gpu.example.test', label: 'GPU box', user: 'dev' } }
const GROUP = { machines: ['__local__', 'Cloud Workstation'], run: 'acmelogin-all', steps: ['Touch the key at `key:`.', 'Press Enter at `old:`.'], note: 'The PIN is typed for you.' }
const conf = (sign_in_together?: unknown) => ({ hosts: HOSTS, ...(sign_in_together !== undefined ? { sign_in_together } : {}) }) as unknown as Config
const NOW = Date.UTC(2026, 11, 27, 4, 20)
const AT = Date.UTC(2026, 11, 27, 9, 40)
const both: CredentialAsk = { host: 'cloudbox', kind: 'ssh-certificate', expiresAt: AT, also: [{ host: '__local__', kind: 'ssh-certificate', expiresAt: AT }] }
const step = (host: string): SignInStep => ({ command: host === '__local__' ? 'acmelogin' : 'acmelogin -o -s' })
const nameOf = (h: string) => (HOSTS as Record<string, { label: string }>)[h]?.label ?? h
const machines = async (ask: CredentialAsk, group: unknown = [GROUP], lang: 'en' | 'zh' = 'en') => signInMachines(lang, ask, nameOf, step, await togetherReader(conf(group), lang))
const clock = { now: NOW }

describe('one command for several machines', () => {
  it('the letter and the card ask it first, with its steps, and keep each machine\'s own step as the backup', async () => {
    for (const lang of ['en', 'zh'] as const) {
      const m = await machines(both, [GROUP], lang)
      for (const text of [signInSteps(lang, m, clock), signInCardWords(lang, m, clock)]) {
        const at = ['`acmelogin-all`', '1. Touch the key at `key:`.', '2. Press Enter at `old:`.', 'The PIN is typed for you.', '- **Cloud workstation**', '`acmelogin -o -s`', '`acmelogin`'].map((w) => text.indexOf(w))
        expect(at.every((i) => i >= 0)).toBe(true)
        expect([...at].sort((a, b) => a - b)).toEqual(at)
        expect(text).not.toContain(STEPS_END)
        // The standing "one sign-in does not update another" is untrue here.
        expect(text).not.toMatch(/does not update another|\u4e0d\u4f1a\u66f4\u65b0\u53e6\u4e00\u53f0/)
      }
      expect(signInTitle(lang, m, clock)).toMatch(/acmelogin-all.*Cloud workstation/)
      expect(latestFits(signInCardLabel(lang, m, clock).tldr)).toBe(true)
    }
    expect(signInTitle('en', await machines(both), clock)).toMatch(/^SSH certificate runs out tomorrow at 1:40 AM: run acmelogin-all once on .+ to renew Cloud workstation and .+ before bed$/)
    expect(signInCardLabel('en', await machines(both), clock).tldr).toMatch(/^One sign-in, 2 machines; /)
  })
  it('only one of them asked: the same one step, and no machine named as renewed that nobody asked about in the title', async () => {
    const m = await machines({ host: 'cloudbox', kind: 'login-cookie', expiresAt: AT })
    expect(signInTitle('en', m, clock)).not.toContain('Cloud workstation')
    expect(signInSteps('en', m, clock)).toContain('`acmelogin-all`')
    expect(signInSteps('en', m, clock).match(/^- \*\*/gm)).toHaveLength(1)
  })
  it('a machine the command does not renew is asked on its own beside it', async () => {
    const m = await machines({ ...both, also: [...both.also!, { host: 'gpu', kind: 'login' }] })
    expect(signInTitle('en', m, clock)).toMatch(/, then sign in again on GPU box/)
    expect(signInSteps('en', m, clock)).toMatch(/Sign in on its own as well:\n- \*\*GPU box\*\*[\s\S]+Backup/)
    expect(signInCardLabel('en', m, clock).tldr).toMatch(/^2 sign-ins, 3 machines/)
    // The longest line still fits: thirty-two machines, times apart, a two-digit date and hour.
    const many = Array.from({ length: 32 }, (_, i) => ({ ...m[i % 3]!, runsOut: [{ kind: 'login' as const, at: AT + i * 60_000 + 40 * 3_600_000 }] }))
    for (const lang of ['en', 'zh'] as const) expect(latestFits(signInCardLabel(lang, many, clock).tldr)).toBe(true)
    // None of the command's machines asked: as if nothing were set.
    const other: CredentialAsk = { host: 'gpu', kind: 'login' }
    expect(signInSteps('en', await machines(other), clock)).toBe(signInSteps('en', await machines(other, null), clock))
  })
  it('a label shared by two machines names neither, and a long command is never cut', async () => {
    const run = `acmelogin-all ${'--machine cloudbox '.repeat(20)}`.trim()
    const config = { hosts: { ...HOSTS, twin: { ...HOSTS.gpu }, five: { hostname: 'five.example.test', label: 5090 } }, sign_in_together: [{ machines: ['GPU box', 'cloudbox'], run }] } as unknown as Config
    const read = await togetherReader(config, 'en')
    expect([read('gpu'), read('twin')]).toEqual([undefined, undefined])
    expect(read('cloudbox')!.run).toBe(run)
  })
  it('nothing set, or an entry that says too little, changes no word', async () => {
    const plain = signInMachines('en', both, nameOf, step)
    for (const bad of [undefined, null, 'acmelogin-all', [], [null], [{ machines: ['cloudbox'] }], [{ machines: [], run: 'x' }], [{ run: 'x' }], [{ machines: 'cloudbox', run: 'x' }]]) {
      expect(signInMachines('en', both, nameOf, step, await togetherReader(conf(bad), 'en'))).toEqual(plain)
    }
  })
  it('the user\'s words stay one line each, so they end no part of the letter', async () => {
    const g = (await togetherReader(conf([{ ...GROUP, run: '`acmelogin-all`', on: 'gpu', steps: ['a\n\n---\n\nb', 7, '  '] }]), 'en'))('local')!
    expect(g).toMatchObject({ run: 'acmelogin-all', on: 'GPU box', steps: ['a --- b'] })
  })
  it('the message that it ran out, and a refused sign-in\'s letter, give the same one step', async () => {
    const together = (await togetherReader(conf([GROUP]), 'en'))('__local__')!
    const turn = sshCertExpiredTurn('en', { hosts: ['GPU box'], expiresAt: AT, hint: 'run acmelogin on the Mac', together })
    expect(turn).toContain('Backup, for this one only: run acmelogin on')
    expect(turn).toMatch(/Please run acmelogin-all on .+\n\n1\. Touch the key at key:\./)
    const refused = HOST_SIGN_IN.render('en', { hosts: [{ label: 'GPU box' }], hint: 'run acmelogin on the Mac', together })
    expect(refused.subject).toContain('run acmelogin-all on')
    expect(refused.markdown).toContain('Backup, for this machine only: run `acmelogin` on')
    expect(refused.markdown).toContain('1. Touch the key at `key:`.')
    // A key the host refuses is no login: its step stays about the key.
    expect(HOST_SIGN_IN.render('en', { hosts: [{ label: 'GPU box' }], together, key: {} }).markdown).not.toContain('acmelogin-all')
  })
})

describe('an open letter', () => {
  beforeEach(async () => {
    await wipeInbox(WALNUT_HOME)
    await saveConfig({ ssh_login_hint: 'run acmelogin on the Mac', session: { reply_language: 'Talk to the user in English.' }, hosts: HOSTS, sign_in_together: [GROUP] } as never)
  })
  it('is written again with the one step as the other machine joins, each machine\'s step read from its sender', async () => {
    const soon = Date.now() + 3 * 3_600_000
    const { letter } = await sendLetterOnce({ ...SSH_CERT_EXPIRY.render('en', { hosts: ['GPU box'], expiresAt: soon, now: Date.now() }), type: 'review',
      credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt: soon }, sender: { sessionId: 'external', host: 'local' } }, { opKey: `ssh-cert-expiry:${soon}`, quiet: true })
    const joined = await sendLetterOnce({ subject: 'cloudbox', type: 'review', markdown: '- cloudbox: run `acmelogin -o -s`', sender: { sessionId: 'external' },
      credentialAsk: { host: 'cloudbox', kind: 'login-cookie', expiresAt: soon, also: [{ host: '__local__', kind: 'ssh-certificate' }] } }, { quiet: true })
    const after = (await getLetter(joined.letter.id))!
    expect(after.id).toBe(letter.id)
    expect(after.subject).toContain('acmelogin-all')
    expect(after.body!.split(STEPS_END)[0]).toMatch(/`acmelogin-all`[\s\S]+Backup[\s\S]+`acmelogin -o -s`/)
  })
})
