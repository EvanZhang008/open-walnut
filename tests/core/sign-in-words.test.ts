/**
 * A sign-in letter of Walnut's own reads as a person would say it, and stays true as time passes
 * (walnut-letters/sign-in-words.ts, sign-in-refresh.ts). 2026-12-23, on the user's own inbox: a letter
 * for two machines said "(first runs out 2026-12-23 10:25 UTC)", kept that title after both ran out,
 * put the config's English step inside a Chinese sentence, and gave the second machine's step only in a
 * later message.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('sign-in-words', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../src/constants.js'
import { saveConfig } from '../../src/core/config-manager.js'
import { sendLetterOnce, getLetter, listLetters, narrowSignIn, setLetterState } from '../../src/core/human-inbox/store.js'
import { refreshSignInLetter, refreshSignInLetters } from '../../src/core/human-inbox/sign-in-refresh.js'
import { SSH_CERT_EXPIRY, sshCertExpiredTurn } from '../../src/core/human-inbox/walnut-letters/ssh-cert-expiry.js'
import { HOST_SIGN_IN } from '../../src/core/human-inbox/walnut-letters/host-sign-in.js'
import { hintStep, SIGN_IN_CARD_DONE, SIGN_IN_CARD_OFF, signInCardLabel, signInCardWords, signInSteps, signInTitle, stepIn, whenWords } from '../../src/core/human-inbox/walnut-letters/sign-in-words.js'
import { signInMachines } from '../../src/core/human-inbox/sign-in-round.js'
import { latestFits } from '../../src/lib/thread-latest.js'
import { sshCertificateExpiry } from '../../src/providers/ssh-credential-evidence.js'

const HOUR = 3_600_000
/** The server writes in its own zone: the user's. */
const ZONE_WAS = process.env.TZ
beforeAll(() => { process.env.TZ = 'America/Los_Angeles' })
afterAll(() => { process.env.TZ = ZONE_WAS })
/** 2:25 at night, and 18:00 the evening before, on that clock. */
const NIGHT = Date.UTC(2026, 11, 23, 10, 25, 19)
const EVENING = Date.UTC(2026, 11, 23, 2, 0)
const HINT = 'run acmelogin on the Mac'

describe('only a certificate runs out', () => {
  // 2026-12-24: signed in at 22:11, asked again at 7:11 for the certificate that lasts 12 hours.
  const SIGNED = Date.UTC(2026, 11, 25, 6, 11, 28)
  const RUNS_OUT = SIGNED + 12 * HOUR
  const MORNING = { now: RUNS_OUT - 3 * HOUR }
  const mac = (kind: 'ssh-certificate' | 'login', signed?: number) => [{ name: 'your Mac', own: true, step: { command: 'acmelogin' }, runsOut: [{ kind, at: RUNS_OUT, ...(signed ? { signed } : {}) }] }]

  it('says it is the certificate alone, that the last sign-in worked, and what stops', () => {
    const cert = mac('ssh-certificate', SIGNED)
    expect(signInTitle('en', cert, MORNING)).toBe('SSH certificate runs out today at 10:11 AM: sign in again on your Mac')
    const card = signInCardWords('en', cert, MORNING)
    expect(card).toMatch(/^What stops without it: new SSH connections, git over SSH, .+ until you sign in again\.$/m)
    const why = 'This is only about the SSH certificate running out. The certificate on your Mac was signed yesterday at 10:11 PM and lasts 12 hours, so the sign-in then did work.'
    expect(card).toContain(why)
    expect(signInSteps('en', cert, MORNING)).toContain(why)
    // "This is only about the SSH certificate" and "yesterday 22:11 ... 12 hours".
    const zhCard = signInCardWords('zh', [{ ...cert[0]!, name: '\u4f60\u7684 Mac' }], MORNING)
    expect(zhCard).toContain('\u8fd9\u6b21\u63d0\u9192\u7684\u53ea\u662f SSH \u8bc1\u4e66\u5230\u671f\u3002')
    expect(zhCard).toMatch(/\u6628\u5929 22:11 .+ 12 \u5c0f\u65f6/)
  })
  it('claims no more than it read: no signing time, one that ran out, another kind', () => {
    expect(signInCardWords('en', mac('ssh-certificate'), MORNING)).not.toMatch(/was signed/)
    // An expiry nobody named may be past already.
    expect(signInCardWords('en', [{ name: 'Dev box', runsOut: [{ kind: 'ssh-certificate' }] }], MORNING)).not.toMatch(/only about/)
    const after = signInCardWords('en', mac('ssh-certificate', SIGNED), { now: RUNS_OUT + 12 * HOUR })
    expect(after).toMatch(/^Stopped now: new SSH connections/)
    expect(after).not.toMatch(/only about/)
    const login = mac('login', SIGNED)
    expect(signInTitle('en', login, MORNING)).toMatch(/^Sign-in runs out/)
    expect(signInCardWords('en', login, MORNING)).not.toMatch(/SSH|was signed/)
  })
  it('the signing time comes from the certificate the watch reads', async () => {
    const local = (ms: number) => { const d = new Date(ms); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` }
    const run = async (cmd: string) => ({ code: 0, stderr: '', stdout: cmd === 'ssh' ? 'certificatefile /keys/a-cert.pub\n' : `        Valid: from ${local(SIGNED)} to ${local(RUNS_OUT)}\n` })
    expect(await sshCertificateExpiry('box', { env: { HOME: '/home/x' }, run, readFile: async () => 'ecdsa-sha2-nistp256-cert-v01@openssh.com AAAA x' })).toBe(RUNS_OUT)
    const ask = { host: '__local__', kind: 'ssh-certificate' as const, expiresAt: RUNS_OUT }
    expect(signInMachines('en', ask, (h) => h)[0]!.runsOut).toEqual([{ kind: 'ssh-certificate', at: RUNS_OUT, signed: SIGNED }])
    // The letter says it as it is first sent.
    expect(SSH_CERT_EXPIRY.render('en', { hosts: ['Dev box'], expiresAt: RUNS_OUT, ...MORNING, hint: HINT }).markdown).toContain('was signed yesterday at 10:11 PM')
    // Another machine's certificate is not the one read here.
    expect(signInMachines('en', { ...ask, host: 'cloudbox' }, (h) => h)[0]!.runsOut).toEqual([{ kind: 'ssh-certificate', at: RUNS_OUT }])
  })
})

describe('the time on the user\'s clock', () => {
  it('says it as a person would, whatever day it is read', () => {
    const at = (now: number) => [whenWords('en', NIGHT, { now }), whenWords('zh', NIGHT, { now })]
    expect(at(EVENING)).toEqual(['tomorrow at 2:25 AM', '\u660e\u5929\u51cc\u6668 2:25'])
    expect(at(NIGHT - HOUR)).toEqual(['today at 2:25 AM', '\u4eca\u5929\u51cc\u6668 2:25'])
    expect(at(NIGHT + 24 * HOUR)).toEqual(['yesterday at 2:25 AM', '\u6628\u5929\u51cc\u6668 2:25'])
    expect(at(NIGHT + 72 * HOUR)).toEqual(['on Dec 23 at 2:25 AM', '12 \u6708 23 \u65e5 2:25'])
    expect(whenWords('zh', Date.UTC(2026, 11, 23, 23, 5), { now: EVENING })).toBe('\u660e\u5929 15:05')
  })
  it('the next morning is never "tonight": a card written at 18:33 for 5:33 the next day', () => {
    const [sent, cert, cookie] = [Date.UTC(2026, 11, 26, 2, 33), Date.UTC(2026, 11, 26, 5, 33), Date.UTC(2026, 11, 26, 13, 33)]
    expect(whenWords('zh', cookie, { now: sent })).toBe('\u660e\u5929\u51cc\u6668 5:33')
    const all = [{ name: 'your Mac', runsOut: [{ kind: 'ssh-certificate' as const, at: cert }, { kind: 'login-cookie' as const, at: cookie }] }]
    expect(signInCardWords('en', all, { now: sent })).toContain('SSH certificate runs out tonight at 9:33 PM, login cookie runs out tomorrow at 5:33 AM')
  })
  it('a card\'s line and description: they fit, say the date, and follow what ran out', () => {
    const m = (name: string, at: number) => ({ name, runsOut: [{ kind: 'login' as const, at }] })
    const two = [m('your Mac', NIGHT), m('Dev box', NIGHT + HOUR)]
    expect(signInCardLabel('en', two, { now: EVENING }).tldr).toBe('Sign in on 2 machines; first runs out Dec 23, 2:25 AM')
    expect(signInCardLabel('en', two, { now: NIGHT }).tldr).toBe('Sign in on 2 machines; 1 ran out already')
    expect(signInCardLabel('en', [two[0]!], { now: EVENING })).toMatchObject({ tldr: 'Sign in once; runs out Dec 23, 2:25 AM', description: expect.stringMatching(/^The sign-in on your Mac lasts [\s\S]+\nDone when: /) })
    const many = Array.from({ length: 32 }, (_, i) => m(`Build machine ${i}`, NIGHT + i * HOUR))
    const lines = (['en', 'zh'] as const).flatMap((l) => [two, [two[0]!], many].flatMap((ms) => [EVENING, NIGHT, NIGHT + 90 * HOUR].map((now) => signInCardLabel(l, ms, { now }).tldr)))
    const last = [SIGN_IN_CARD_DONE, SIGN_IN_CARD_OFF].flatMap((w) => [w.en.tldr, w.zh.tldr])
    expect([...lines, ...last].filter((x) => !latestFits(x))).toEqual([])
  })
  it('the title: ahead, for bed time, run out on one machine, on all', () => {
    const m = (name: string, at?: number) => ({ name, runsOut: [{ kind: 'login' as const, ...(at ? { at } : {}) }] })
    const t = (ms: Array<ReturnType<typeof m>>, now: number) => signInTitle('en', ms, { now })
    expect(t([m('your Mac', NIGHT), m('Dev box', NIGHT + 10_000)], EVENING)).toBe('Sign-in runs out tomorrow at 2:25 AM: sign in again on your Mac and Dev box before bed')
    expect(t([m('your Mac', NIGHT), m('Dev box', NIGHT + HOUR)], EVENING)).toMatch(/^Sign-in runs out as early as tomorrow at 2:25 AM/)
    expect(t([m('your Mac', EVENING + HOUR)], EVENING)).toBe('Sign-in runs out tonight at 7:00 PM: sign in again on your Mac')
    expect(t([m('your Mac', NIGHT), m('Dev box', NIGHT + HOUR)], NIGHT)).toBe('Sign-in ran out on your Mac: sign in again on your Mac and Dev box')
    expect(t([m('your Mac', NIGHT), m('Dev box', NIGHT)], NIGHT)).toBe('Sign-in ran out: sign in again on your Mac and Dev box')
    expect(t([m('Dev box')], NIGHT)).toBe('Sign in again on Dev box')
    // Still up after midnight: before bed holds until the morning.
    expect(t([m('your Mac', NIGHT)], NIGHT - HOUR)).toBe('Sign-in runs out today at 2:25 AM: sign in again on your Mac before bed')
    // A caller's nanoseconds are no time to name.
    expect(t([m('Dev box', 1.8e18)], NIGHT)).toBe('Sign in again on Dev box')
    expect(t(['a', 'b', 'c', 'd'].map((n) => m(n)), NIGHT)).toBe('Sign in again on a, b, c and 1 more')
  })
})

describe('the step', () => {
  it('is the command of the hint, or the hint as written', () => {
    expect(hintStep(HINT)).toEqual({ command: 'acmelogin' })
    expect(hintStep('Run `acmelogin -o -s` on this Mac.')).toEqual({ command: 'acmelogin -o -s' })
    expect(hintStep('run acmelogin and touch your key')).toEqual({ words: 'run acmelogin and touch your key' })
    expect(hintStep('run acmelogin on cloudbox')).toEqual({ words: 'run acmelogin on cloudbox' })
    expect(hintStep('run your login command')).toEqual({ words: 'run your login command' })
    expect(hintStep('open the badge app and tap Renew')).toEqual({ words: 'open the badge app and tap Renew' })
    expect(hintStep(' ')).toBeUndefined()
  })
  it('of another machine is read from its sender\'s own line, never another machine\'s', () => {
    const text = '- cloudbox: run `acmelogin -o -s` on cloudbox.\n- Mac: on the Mac run `acmelogin`.'
    expect(stepIn(text, ['cloudbox'], ['Mac'], ['acmelogin'])).toEqual({ command: 'acmelogin -o -s' })
    expect(stepIn(text, ['Mac'], ['cloudbox'], ['acmelogin'])).toEqual({ command: 'acmelogin' })
    // Any doubt is no step: the letter then points at the message.
    for (const line of ['Tasks on cloudbox cannot push: run `acmelogin` on your Mac.', 'cloudbox runs out: on the Mac run `acmelogin`, then on cloudbox run `acmelogin -o -s`.',
      '- cloudbox: plain `acmelogin` is not enough, run `acmelogin -o -s`']) expect(stepIn(line, ['cloudbox'], ['Mac'], ['acmelogin']), line).toBeUndefined()
    for (const line of ['cloudbox: run `acmelogin` on your laptop.', 'cloudbox: run `acmelogin` locally.', 'cloudbox: run `acmelogin` (on your computer).', '\u5728 cloudbox \u7684\u4eba\uff1a\u5728\u672c\u673a\u8dd1 `acmelogin`',
      'On cloudbox `acmelogin` alone is not enough, add the -o flag', '`acmelogin` failed on cloudbox', 'cloudbox: do not run `acmelogin`', 'I ran `acmelogin` on cloudbox', 'cloudbox: run `acmelogin` on devbox2'])
      expect(stepIn(line, ['cloudbox'], ['Mac'], ['acmelogin']), line).toBeUndefined()
    // The forms senders use, the Chinese one as a real letter had it.
    for (const line of ['1. **cloudbox**: run `acmelogin -o` once.', 'On cloudbox, run `acmelogin -o` (touch your key).', 'Please run `acmelogin -o` on cloudbox.',
      '- cloudbox\uff1a\u5728 cloudbox \u4e0a\u8dd1\u4e00\u6b21 `acmelogin -o`\uff08PIN\uff09\uff0ccookie \u4e00\u8d77\u7eed\u4e0a\u3002'])
      expect(stepIn(line, ['cloudbox'], ['Mac'], ['acmelogin']), line).toEqual({ command: 'acmelogin -o' })
    expect(stepIn('- cloudbox: run `rm x`', ['cloudbox'], [], ['acmelogin'])).toBeUndefined()
  })
})

describe('guard: no sign-in letter of Walnut\'s own shows UTC or the hint\'s English in a Chinese letter', () => {
  const mac = { hosts: ['Dev box'], owner: 'your Mac', expiresAt: NIGHT, now: EVENING, hint: HINT }
  const all = () => [
    ...[SSH_CERT_EXPIRY.render('zh', mac), SSH_CERT_EXPIRY.render('zh', { ...mac, expired: true, error: 'Permission denied' }),
      HOST_SIGN_IN.render('zh', { hosts: [{ label: 'Dev box' }], hint: HINT })].map((l) => `${l.subject}\n${l.markdown}`),
    sshCertExpiredTurn('zh', { hosts: ['Dev box'], owner: 'your Mac', expiresAt: NIGHT, hint: HINT }),
  ]
  it('in any of its texts', () => {
    for (const text of all()) {
      expect(text).toContain('acmelogin')
      expect(text).not.toMatch(/\bUTC\b|\brun acmelogin\b|on the Mac/)
    }
  })
  it('and the certificate check writes the open ones again', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/core/hosts/ssh-cert-expiry-alert.ts'), 'utf-8')
    expect(src).toMatch(/refreshLetters: async \(\) => \(await import\('\.\.\/human-inbox\/sign-in-refresh\.js'\)\)\.refreshSignInLetters\(\)/)
  })
  it('and every kind about a sign-in takes its words from the shared module', () => {
    const dir = path.resolve(__dirname, '../../src/core/human-inbox/walnut-letters')
    const kinds = fs.readdirSync(dir).filter((f) => /matter: \{ signIn:/.test(fs.readFileSync(path.join(dir, f), 'utf-8')))
    expect(kinds).toEqual(expect.arrayContaining(['host-sign-in.ts', 'ssh-cert-expiry.ts']))
    for (const f of kinds) {
      const src = fs.readFileSync(path.join(dir, f), 'utf-8')
      expect(src, `${f}: word the step with sign-in-words.ts`).toMatch(/from '\.\/sign-in-words\.js'/)
      expect(src, `${f}: a time goes through whenWords or fixedTimeWords`).not.toMatch(/toISOString|UTC`/)
    }
  })
})

describe('an open letter is written again for what it asks now', () => {
  beforeEach(async () => {
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await saveConfig({ ssh_login_hint: HINT, session: { reply_language: 'Talk to the user in Chinese.' }, hosts: { cloudbox: { hostname: 'box.example.test', label: 'Cloud workstation', user: 'dev' } } } as never)
  })
  const sendMac = (expiresAt: number, now: number) => sendLetterOnce({
    ...SSH_CERT_EXPIRY.render('en', { hosts: ['Cloud workstation'], owner: 'your Mac', expiresAt, now, hint: HINT }), type: 'review',
    credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt }, sender: { sessionId: 'external', host: 'local' },
  }, { opKey: `ssh-cert-expiry:${expiresAt}`, quiet: true })
  const joinBox = (expiresAt: number) => sendLetterOnce({ subject: 'cloudbox runs out tonight', type: 'review',
    markdown: 'Checked.\n\n- cloudbox: on cloudbox run `acmelogin -o -s` once.\n- Mac: on the Mac run acmelogin.',
    credentialAsk: { host: 'cloudbox', kind: 'login-cookie', expiresAt, also: [{ host: '__local__', kind: 'ssh-certificate' }] }, sender: { sessionId: 'external' } }, { quiet: true })

  it('a second machine joins: the document starts with both steps; once run out, it says so; nothing goes unread or gains a turn', async () => {
    const soon = Date.now() + 3 * HOUR
    const { letter } = await sendMac(soon, Date.now())
    expect((await joinBox(soon + 1000)).letter.id).toBe(letter.id)
    const both = (await getLetter(letter.id))!
    const top = both.body!.split('\n\n---\n\n')[0]!
    expect(top).toMatch(/1\. \*\*.+\*\*.+`acmelogin`/)
    expect(top).toMatch(/2\. \*\*Cloud workstation\*\*.+`acmelogin -o -s`/)
    expect(both.textPreview).toMatch(/each machine|\u6bcf\u53f0\u673a\u5668/)
    await setLetterState(letter.id, 'read', true)

    const clock = { now: soon + 60_000 }
    await refreshSignInLetters(clock)
    const out = (await getLetter(letter.id))!
    expect(out.subject).toMatch(/^Sign-in ran out: |^\u767b\u5f55\u5df2\u8fc7\u671f/)
    expect(out.body!.match(/\n\n---\n\n/g)).toHaveLength(1)
    expect(out.bodyBytes).toBe(Buffer.byteLength(out.body!))
    expect(out.read).toBe(true)
    expect(out.thread).toHaveLength(both.thread.length)

    // The same words again write nothing.
    const index = path.join(WALNUT_HOME, 'human-inbox', 'index.json')
    const before = fs.readFileSync(index, 'utf-8')
    await refreshSignInLetters(clock)
    expect(fs.readFileSync(index, 'utf-8')).toBe(before)
  })
  it('a letter an older Walnut sent gets the steps on top of its own words', async () => {
    const soon = Date.now() + 3 * HOUR
    const { letter } = await sendLetterOnce({ subject: 'SSH certificate expires at 2026-12-23 10:25 UTC', type: 'review', markdown: 'Old words.',
      credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt: soon }, sender: { sessionId: 'external', host: 'local' } }, { opKey: `ssh-cert-expiry:${soon}`, quiet: true })
    expect(await refreshSignInLetter(letter.id)).not.toContain('UTC')
    expect((await getLetter(letter.id))!.body).toMatch(/`acmelogin`[\s\S]+\n\n---\n\nOld words\.$/)
  })
  it('the Mac leaves a two-machine letter: the box keeps its own command, and nothing left names the Mac\'s time', async () => {
    const soon = Date.now() + 3 * HOUR
    const { letter } = await sendMac(soon, Date.now())
    await joinBox(soon + HOUR)
    await narrowSignIn(letter.id, { host: '__local__', kinds: ['ssh-certificate'] }, () => null)
    const left = (await getLetter(letter.id))!
    expect(left.body).toMatch(/^[^\n]+\n\n\*\*Cloud workstation\*\*.+`acmelogin -o -s`/)
    expect(left.body).not.toMatch(/\d{4}-\d\d-\d\d/)
  })
  it('a failed sign-in\'s letter keeps its own title: the host that refused', async () => {
    const { subject, markdown } = HOST_SIGN_IN.render('en', { hosts: [{ label: 'Cloud workstation' }], hint: HINT })
    const { letter } = await sendLetterOnce({ subject, markdown, type: 'review', credentialAsk: { host: '__local__', kind: 'login' }, sender: { sessionId: 'external', host: 'local' } }, { opKey: 'host-sign-in:login:1', quiet: true })
    await refreshSignInLetters()
    expect((await getLetter(letter.id))).toMatchObject({ subject, body: markdown })
  })
  it('one letter with no document never keeps the next from being written', async () => {
    const soon = Date.now() + 3 * HOUR
    const old = await sendMac(soon, Date.now())
    const newer = await sendLetterOnce({ subject: 'Old title', markdown: 'Old words.', type: 'review', credentialAsk: { host: 'cloudbox', kind: 'login', expiresAt: soon }, sender: { sessionId: 'external', host: 'local' } }, { opKey: 'host-sign-in:login:2', quiet: true })
    const dir = path.join(WALNUT_HOME, 'human-inbox', 'bodies')
    await fsp.rm(path.join(dir, `${newer.letter.id}.md`))
    await refreshSignInLetters({ now: soon + HOUR })
    expect((await listLetters()).letters.find((l) => l.id === old.letter.id)?.subject).toMatch(/^SSH \u8bc1\u4e66\u5df2\u8fc7\u671f/)
  })
  it('another sender\'s letter is never written again', async () => {
    const { letter } = await joinBox(Date.now() + HOUR)
    await refreshSignInLetters({ now: Date.now() + 2 * HOUR })
    expect(await refreshSignInLetter(letter.id)).toBeNull()
    expect((await listLetters()).letters.map((l) => l.subject)).toEqual(['cloudbox runs out tonight'])
  })
})
