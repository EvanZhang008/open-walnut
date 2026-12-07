/**
 * The credential detector both ways: every synthetic credential shape is masked or dropped, and
 * ordinary prose a title is made of keeps its words. All values here are invented; key shapes are
 * built at run time so the file itself holds no key-shaped text.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { growth } from '../helpers/wall-clock-cures.js'
import { CREDENTIAL_MASK, CREDENTIAL_STAND_IN, credentialValuesIn, isBareCredentialLine, maskCredentials, onlyCredentials, withoutCredentials, writtenTitleWithoutCredentials } from '../../src/core/credential-text.js'

// Chinese test data as escapes: "verification code is", "password", "valid for 5 minutes", "please look at this bug".
const ZH_CODE_IS = '验证码是'
const ZH_PASSWORD = '密码'
const ZH_VALID = '，5分钟内有效'
const ZH_BUG = '请看一下这个 bug'

// A token value, built at run time like the keys below.
const TOKEN_VALUE = ['AbCd1234', 'EfGh5678', 'IjKl'].join('')
const filler = (n: number): string => 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'.repeat(3).slice(0, n)
const KEYS = {
  anthropic: ['sk', 'ant', 'api03', filler(22)].join('-'),
  openai: ['sk', 'proj', filler(20)].join('-'),
  github: ['gh', 'p_', filler(36)].join(''),
  cloud: ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join(''),
  jwt: ['ey', 'JhbGciOiJIUzI1NiJ9.ey', 'JzdWIiOiIxMjM0NTY3ODkwIn0.', filler(30)].join(''),
  random: 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY',
  // A hardware key's one-time password: 44 letters of the modhex alphabet (the 2026-12-06 shape).
  modhex: 'cbdefghijklnrtuv'.repeat(3).slice(0, 44),
  longRun: 'qwzpxmvbnsdkfjghtryeualoic7',
}

describe('bare credential lines', () => {
  it.each([
    '482913', '4829 13', '482-913', 'G-482913', '  `482913`  ', '> 482913',
    'Xy8#kP2!q', 'Tr0ub4dor&3', 'Passw0rd99',
    ...Object.values(KEYS),
  ])('%s is a credential alone', (line) => {
    expect(isBareCredentialLine(line)).toBe(true)
  })

  it.each([
    'Fix the build', '2026', '2026-12-06', 'v2.3.1', 'notes.md', 'src/core/x.ts', 'https://example.com/a?b=1',
    'someone@example.com', 'mvil3n7t-5e42', 'th-20665f28b26e', 'a8dfb09df5', '42', '100', 'hello-world',
    '550e8400-e29b-41d4-a716-446655440000', '@someone', ZH_BUG, 'README', 'OK',
    'ABC-1234', '555-123-4567', 'task-manager.ts:3478', 'Array<Int32>', "Walnut's", "Evan's", '@someone',
  ])('%s is not', (line) => {
    expect(isBareCredentialLine(line)).toBe(false)
  })
})

describe('named values are masked, the words around them stay', () => {
  it.each([
    ['Your verification code is 482913', 'Your verification code is •••'],
    ['code: 482913', 'code: •••'],
    ['login code A7K9Q2, do not share', 'login code •••, do not share'],
    ['482913 is your verification code', '••• is your verification code'],
    ['G-482913 is your sign-in code.', '••• is your sign-in code.'],
    ['password: hunter2024', 'password: •••'],
    ['the wifi password for the office is Xy8#kP2!q', 'the wifi password for the office is •••'],
    ['pw: Xy8#kP2!q', 'pw: •••'],
    [`token=${TOKEN_VALUE}`, 'token=•••'],
    ['OTP 739201', 'OTP •••'],
    [`${ZH_CODE_IS}482913${ZH_VALID}`, `${ZH_CODE_IS}•••${ZH_VALID}`],
    [`${ZH_PASSWORD} Xy8#kP2!q`, `${ZH_PASSWORD} •••`],
    [`use key ${KEYS.openai} in the env`, `use key ${CREDENTIAL_MASK} in the env`],
    [`touch gave ${KEYS.modhex} just now`, `touch gave ${CREDENTIAL_MASK} just now`],
    // A weak value right after a word that names it (2026-12-07 review).
    ['password is hunter2', 'password is •••'],
    ['my password is sunshine', 'my password is •••'],
    ['pw: hunter2', 'pw: •••'],
    ['Your one-time password: 7d9fk2', 'Your one-time password: •••'],
    ['**Verification code**: 482913', '**Verification code**: •••'],
    // A value a few words from its name (2026-12-07: the known miss of the second pass).
    ['Use password hunter2 for the wifi', 'Use password ••• for the wifi'],
    ['Pin code for the door is 4821', 'Pin code for the door is •••'],
    ['the password for the staging box is hunter2', 'the password for the staging box is •••'],
    ['my password for the office printer: Xy8kP2qz', 'my password for the office printer: •••'],
    ['Use the passcode 482913 to enter', 'Use the passcode ••• to enter'],
    // The review of the near rule (2026-12-07): a colon on the word before, quotes, signs inside, Chinese names, one place once.
    ['The password for the guest wifi is hunter22', 'The password for the guest wifi is •••'],
    ['Pin code for the door: 4821', 'Pin code for the door: •••'],
    ['Pin code for the door is "4821"', 'Pin code for the door is "•••"'],
    [`Wifi ${ZH_PASSWORD} abcdefg1`, `Wifi ${ZH_PASSWORD} •••`],
    ['The password for staging is 7!okay', 'The password for staging is •••'],
    ['Pin code for the door is 482913 today.', 'Pin code for the door is ••• today.'],
    ['Password hunter2 for the old build was build42.', 'Password ••• for the old build was build42.'],
    // A random key in a link's query, and a code far from its name.
    [`login link https://example.com/cb?sig=${KEYS.random}`, 'login link https://example.com/cb?sig=•••'],
    // What the review of the tightened rule (2026-12-07) found it leaving: each is masked again.
    ['Pass: Xy8#kP2!q', 'Pass: •••'],
    ['the token ABCD1234EFGH5678IJKL works', 'the token ••• works'],
    ['aB3dE9fG7hIq-jK9lM2nO1pQr_S3tU8vW5xY6zA0bC1', '•••'],
    [`sign in at https://deploy:${KEYS.random}@example.com/x`, 'sign in at https://deploy:•••@example.com/x'],
    [`Docs: https://example.com/a\n${KEYS.random}`, 'Docs: https://example.com/a\n•••'],
    ['code 123456789', 'code •••'],
    ['your password reset finished; the new one-time code we sent earlier today is in the mail: 739201', 'your password reset finished; the new one-time code we sent earlier today is in the mail: •••'],
  ])('%s', (input, want) => {
    expect(maskCredentials(input)).toBe(want)
  })

  it.each([
    'Reset the password reset flow',
    'The secret santa list is ready',
    'pass 2 args to the function',
    'bypass: the cache',
    'raise max tokens to 4096',
    'exit code 137 on the runner',
    'the code in PR 1234 is slow',
    'password policy page at docs/security.md',
    'Fix the build on v2.3.1',
    'Review task mvil3n7t-5e42 and thread th-20665f28b26e',
    'password is required',
    'error code 10054 on connect',
    'exit code 12345 from the runner',
    'The secret santa 2024 list',
    // Ordinary words in a line that names a credential (2026-12-07: a task's deliverable lost "Walnut's").
    "Close the gap where Walnut's automatic title can carry a credential or verification code.",
    'password reset fails on iPhone15 for some users',
    'password policy for PR 1234 is done',
    'the password for this box is long',
    'password change in v2.3.1',
    'Rotate the API key before 2026',
    'the code for the door is in room 4021',
    'error code from the API is 10054',
    'password manager for @someone and #infra',
    'OAuth2 password flow for IPv6 hosts',
    'password field on line task-manager.ts:3478 is broken',
    "don't share the password with Evan's team",
    "The CEO's bar, relayed by the parent task fa125f9b: no title may carry a credential (a verification code, a password or a key).",
    'Review task mvil3n7t-5e42 and commit a8dfb09df5 for the password leak',
    'error  code from the API is 10054',
    'password reset for PR #1234',
    'the password manager costs $1250 a year',
    'password rotated on 2026-12-07',
    // A word after "is" or "was" that says what happened (2026-12-07: a note read "his OTP was ••• tried").
    'so his OTP was never tried',
    'the password was rotated yesterday',
    'the code is expiring soon',
    // Ids in an agent's note (2026-12-07: commits and task ids in a line naming a code were masked).
    'Round 3 (f48ad7314b, 4964497a0a) added the near rule for the verification code',
    '- fa125f9b-4618-55e3-aba3-0e612e88b4ff and mxcxnsv1-bcbf port the password rule',
    'the password is too short',
    '**Password reset** flow is done',
    // Names, ids, counts and code in a line naming a password (2026-12-07: the regeneration's read-only dry run on
    // the user's copy; every value here is invented in the same shape).
    '[ALARM] [us-west-2] AcmeOrdersService-Prod-HighErrorRate-2A',
    'stack AcmeBillingServiceStack2024 holds the password rotation',
    'password scan found 8736 titles, 837 changed, port 3456, 2026-12',
    'the password test ran at 18:30:00Z and 2026-12-07T18:30:00.000Z',
    'password reset mail to someone42@example.com from task:f48ad7314b',
    'set PASSWORD_MIN_LENGTH=12 and call check(4821) for Evan-2026\'s box',
    'password manager: switch to 1Password, keys Ctrl+Shift',
    'password rule in credential-text.ts:120-180 and Map<String, Int>[0]',
    'code review RV-123456789 is about the password field',
    'password docs at https://example.com/doc/AbCdEfGh1234IjKlMnOp5678#temp:C:QrStUvWx9012YzAbCdEf',
    'password field: getUserByIdV2FromCacheAndStoreItBack',
    'token budget for `ACMEX-AB12CDE3-1` is 4096',
    'password role 123456789012-AdminRole in Acme-Prod-Ops2 and ab12-cd-ef:Gh',
    'password run 20261207T183000Z-task-abcdefgh-a123-12345 is done',
    'PASS: test-1 ok, Pass: Cmd+K opens it, 4/4 green',
    `I do not know the ${ZH_PASSWORD}\uff1aWalnut Passwords has none`,
    'password: Apple Keychain holds it',
    ZH_BUG,
  ])('%s is left as it is', (input) => {
    expect(maskCredentials(input)).toBe(input)
  })
})

describe('withoutCredentials and onlyCredentials', () => {
  it('drops a code on the first line so the next line names the message', () => {
    const text = '482913\nhere is the sign-in code for the dashboard'
    expect(withoutCredentials(text).split('\n').find(Boolean)).toBe('here is the sign-in code for the dashboard')
    expect(onlyCredentials(text)).toBe(false)
  })

  it('a message that is only a credential has nothing left to title', () => {
    expect(onlyCredentials('482913')).toBe(true)
    expect(onlyCredentials('Xy8#kP2!q\n\n739201')).toBe(true)
    expect(onlyCredentials('')).toBe(false)
    expect(onlyCredentials('Fix the build')).toBe(false)
  })

  it('never leaves a synthetic value anywhere in the output', () => {
    const values = ['482913', 'Xy8#kP2!q', 'A7K9Q2', TOKEN_VALUE]
    const text = `482913\nlogin code A7K9Q2\npassword Xy8#kP2!q\ntoken: ${TOKEN_VALUE}\nthanks`
    const out = withoutCredentials(text)
    for (const v of values) expect(out).not.toContain(v)
    expect(out).toContain('thanks')
  })
})

describe('a second pass changes nothing and a search cut knows every value', () => {
  it.each([
    'Password hunter2 for the old build was build42.', 'Pin code for the door is 482913 today.',
    'The password for the guest wifi is hunter22', 'password: hunter2, code 482913',
  ])('%s', (text) => {
    const once = withoutCredentials(text)
    expect(withoutCredentials(once)).toBe(once)
    // The values a search snippet masks (search.ts extractSnippet) are the ones the full rule masks.
    for (const v of credentialValuesIn(text)) expect(once).not.toContain(v)
    expect(credentialValuesIn(text).length).toBeGreaterThan(0)
  })
})

describe('a title someone wrote keeps its words', () => {
  it.each(['ABC-1234', '555-123-4567', '12000', 'task-manager.ts:3478', 'Array<Int32>', 'iPhone15 layout', 'Fix login bug in v2'])('%s stays', (title) => {
    expect(writtenTitleWithoutCredentials(title)).toBe(title)
  })

  it('a key, a hardware key password or a six-digit code alone still goes', () => {
    expect(writtenTitleWithoutCredentials(KEYS.modhex)).toBe(CREDENTIAL_STAND_IN)
    expect(writtenTitleWithoutCredentials('739204')).toBe(CREDENTIAL_STAND_IN)
    expect(writtenTitleWithoutCredentials(KEYS.github)).toBe(CREDENTIAL_STAND_IN)
    expect(writtenTitleWithoutCredentials('Reset password: hunter2')).toBe('Reset password: •••')
  })
})

describe('the rule stays linear on long text (it runs on whole messages)', () => {
  // growth: one input 10x long against ten 1x long, timed on the same machine (tests/helpers/wall-clock-cures.ts).
  it.each([
    ['digits with spaces', (n: number) => Array.from({ length: n }, () => '1').join(' ')],
    ['one long digit run', (n: number) => '7'.repeat(n)],
    ['a long run of letters and plus signs', (n: number) => 'a+'.repeat(n)],
    ['"is your" again and again', (n: number) => '1234 is your '.repeat(n)],
    ['a long modhex run', (n: number) => 'cbdefghijklnrtuv'.repeat(n)],
    ['a password named again and again', (n: number) => 'password: hunter2 '.repeat(n)],
    ['a value a few words from its name again and again', (n: number) => 'password for the x is hunter2; '.repeat(n)],
    ['long random runs on one line with no space', (n: number) => `${KEYS.random}!`.repeat(n)],
  ])('%s', async (_name, input) => {
    expect(await growth(input, (text) => withoutCredentials(text), 400)).toBeLessThan(3)
  })
})

// The case file the Swift port reads too (ios-native): both rules answer it the same.
describe('the cross-language case file still matches this rule', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/credential-text-cases.json'), 'utf8')) as {
    bareCredentialLine: Array<{ line: string; bare: boolean }>
    maskCredentials: Array<{ text: string; want: string }>
    withoutCredentials: Array<{ text: string; want: string }>
    writtenTitle: Array<{ text: string; want: string }>
  }
  it('bare lines', () => { for (const c of cases.bareCredentialLine) expect(isBareCredentialLine(c.line), c.line).toBe(c.bare) })
  it('masked texts', () => { for (const c of cases.maskCredentials) expect(maskCredentials(c.text), c.text).toBe(c.want) })
  it('texts without credentials', () => { for (const c of cases.withoutCredentials) expect(withoutCredentials(c.text)).toBe(c.want) })
  it('written titles', () => { for (const c of cases.writtenTitle) expect(writtenTitleWithoutCredentials(c.text), c.text).toBe(c.want) })
})
