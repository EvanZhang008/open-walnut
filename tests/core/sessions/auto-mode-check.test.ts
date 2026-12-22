import { describe, expect, it } from 'vitest'
import { AUTO_SERVER_CHECK_VERSION, AUTO_SERVER_ONLY_AT, autoLimitOf, autoStartsOn } from '../../../src/core/sessions/auto-mode-check.js'
import { AUTO_CHECK_VERSION, autoLimitOutcome, autoLimitWords } from '../../../web/src/utils/auto-limit-words'

const before = AUTO_SERVER_ONLY_AT - 1
const after = AUTO_SERVER_ONLY_AT

describe('where Auto\'s check runs once it is the server\'s alone (2027-02-16 18:00 UTC)', () => {
  it('the moment is the announced one', () => expect(new Date(AUTO_SERVER_ONLY_AT).toISOString()).toBe('2027-02-16T18:00:00.000Z'))

  it('an old Claude Code stops at that moment, a new one never does', () => {
    expect(autoLimitOf({ version: '2.1.344', now: before })).toEqual({ reason: 'cli_too_old', version: '2.1.344', active: false })
    expect(autoLimitOf({ version: '2.1.344', now: after })).toEqual({ reason: 'cli_too_old', version: '2.1.344', active: true })
    for (const version of [AUTO_SERVER_CHECK_VERSION, '2.1.355', '2.2.0']) expect(autoLimitOf({ version, now: after }), version).toBeNull()
    // Not known is not judged: the caller has its own rule for it.
    expect(autoLimitOf({ now: after })).toBeNull()
  })

  it('another maker\'s model stops too; a Claude model, no model and a gateway\'s own name do not', () => {
    for (const model of ['gpt-6.2-sol', 'gpt-6.2-astra[1m]', 'gemini-4-pro']) {
      expect(autoLimitOf({ version: '2.1.355', model, now: after }), model).toEqual({ reason: 'other_model', active: true })
      expect(autoLimitOf({ version: '2.1.355', model, now: before })?.active, model).toBe(false)
    }
    for (const model of [undefined, '', 'default', 'opus', 'sonnet[1m]', 'global.anthropic.claude-sonnet-5-6', 'team-coding-model']) {
      expect(autoLimitOf({ version: '2.1.355', model, now: after }), String(model)).toBeNull()
    }
  })

  it('Auto never starts on a version nobody verified', () => {
    expect(autoStartsOn('2.1.199')).toBe(true)
    for (const v of [undefined, '', '1.0.1', '2.1.198']) expect(autoStartsOn(v), String(v)).toBe(false)
  })

  it('the words name the version, the machine\'s own, and the day only while it is ahead', () => {
    expect(AUTO_CHECK_VERSION).toBe(AUTO_SERVER_CHECK_VERSION)
    expect(autoLimitWords({ reason: 'cli_too_old', version: '2.1.330', active: false }))
      .toBe('From February 16, 2027, Auto mode needs Claude Code 2.1.345 or later. This machine has 2.1.330.')
    expect(autoLimitWords({ reason: 'cli_too_old', version: '2.1.330', active: true })).toBe('Auto mode needs Claude Code 2.1.345 or later. This machine has 2.1.330.')
    expect(autoLimitWords({ reason: 'other_model', active: true })).toBe('Auto mode works on Claude models only.')
    // Another machine is named: "This machine" is the local one in the same Settings row.
    const far = { reason: 'cli_too_old', version: '2.1.330', active: true, host: 'marina' } as const
    expect(autoLimitWords(far)).toBe('Auto mode needs Claude Code 2.1.345 or later. marina has 2.1.330.')
    expect(autoLimitOutcome(far, false)).toBe('New sessions ask first until it is updated.')
    expect(autoLimitOutcome({ ...far, active: false }, true)).toBe('Claude Code will refuse actions it cannot check until it is updated.')
    expect(autoLimitOutcome({ reason: 'other_model', active: false }, false)).toBe('New sessions will ask first on other models.')
  })
})
