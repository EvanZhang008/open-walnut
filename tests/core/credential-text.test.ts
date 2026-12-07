/**
 * The credential detector both ways: every synthetic credential shape is masked or dropped, and
 * ordinary prose a title is made of keeps its words. All values here are invented; key shapes are
 * built at run time so the file itself holds no key-shaped text.
 */
import { describe, it, expect } from 'vitest'
import { CREDENTIAL_MASK, isBareCredentialLine, maskCredentials, onlyCredentials, withoutCredentials } from '../../src/core/credential-text.js'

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
  longRun: 'qwzpxmvbnsdkfjghtryeualoic',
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
