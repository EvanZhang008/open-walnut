/**
 * The person gate (src/core/router/person-gate.ts): a router letter never repeats a mail the person
 * already has. Until 2026-11-21 the router sent a row of "For you:" letters for a bill, a form, a beta
 * invitation, a password reset and two login codes, all of them already in the person's mailbox, so
 * the letters added nothing.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { personLetterVerdict, validDeadline, PERSON_DEADLINE_MAX_DAYS } from '../../src/core/router/person-gate.js'

const NOW = Date.parse('2026-11-21T12:00:00Z')
const CARD = {
  ask: 'Sign the dock lease forms before the policy renews?',
  deadline: '2026-11-25',
  onlyPerson: 'The policy is in the person\'s own name; the harbour office needs their signature.',
  options: [{ label: 'I will sign it today' }, { label: 'Not renewing' }],
}

describe('a letter is a whole question card', () => {
  it('passes with a deadline, why only the person, one question and two to four options', () => {
    const verdict = personLetterVerdict(CARD, NOW)
    expect(verdict).toEqual({ send: true, card: { ...CARD } })
  })

  it('a short reason and a long question, in any language, are filled fields: the card goes', () => {
    const onlyPerson = '\u53ea\u6709\u4ed6\u80fd\u7b7e' // "only he can sign"
    const ask = `Paint the fence green and move the bench? ${'x'.repeat(200)}`
    expect(personLetterVerdict({ ...CARD, onlyPerson, ask }, NOW)).toMatchObject({ send: true, card: { onlyPerson, ask } })
  })

  it.each([
    ['no deadline', { deadline: undefined }],
    ['a deadline in the past', { deadline: '2026-11-01' }],
    ['a deadline too far ahead', { deadline: '2027-06-01' }],
    ['a date that is no date', { deadline: 'Friday' }],
    ['no reason only the person can act', { onlyPerson: ' ' }],
    ['no question', { ask: '' }],
    ['no option', { options: [] }],
    ['five options', { options: ['a', 'b', 'c', 'd', 'e'].map((label) => ({ label })) }],
  ])('is left in Mail with %s', (_name, change) => {
    expect(personLetterVerdict({ ...CARD, ...change }, NOW)).toMatchObject({ send: false })
  })

  it('takes deadlines from today to the cap', () => {
    expect(validDeadline('2026-11-21', NOW)).toBe('2026-11-21')
    const last = new Date(NOW + (PERSON_DEADLINE_MAX_DAYS - 1) * 86400000).toISOString().slice(0, 10)
    expect(validDeadline(last, NOW)).toBe(last)
  })
})

/**
 * Every place under the router and the mail integrations that sends the person a letter. A new one
 * fails here until it is listed with why it is not a forward of a mail the person already has; the
 * router's own letter is checked to go only through the gate.
 */
describe('source ratchet: every letter path of the router and the mail intake', () => {
  const root = path.resolve(import.meta.dirname, '../..')
  const LETTER_SEND = /\b(sendLetterOnce|sendLetter|sendWalnutLetter)\s*\(|human_inbox_send|letters\.send\s*\(/
  const ALLOWED: Record<string, string> = {
    'src/core/router/service.ts': 'the router\'s question card, sent only with a card the person gate made',
    'src/core/router/account-intake.ts': 'Walnut\'s own notice that a mailbox has no router (no mail in it)',
    'src/integrations/mail/approvals.ts': 'an agent asks to send mail in the person\'s name (an outward send)',
    'src/integrations/mail/digest.ts': 'the daily digest the person turned on',
    'src/integrations/mail/unsubscribe.ts': 'an agent asks to unsubscribe in the person\'s name',
  }
  const walk = (dir: string): string[] => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) return walk(rel)
    return /\.(ts|tsx|mjs|js)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [rel] : []
  })
  const dirs = ['src/core/router', 'src/integrations/mail', 'src/integrations/mail-imap'].filter((dir) => fs.existsSync(path.join(root, dir)))

  it('no file sends a letter unless it is listed with its reason', () => {
    const senders = dirs.flatMap(walk).filter((file) => LETTER_SEND.test(fs.readFileSync(path.join(root, file), 'utf8')))
    expect(senders.filter((file) => !ALLOWED[file])).toEqual([])
    // A listed file that stopped sending leaves the list.
    expect(Object.keys(ALLOWED).filter((file) => !senders.includes(file))).toEqual([])
  })

  it('the router sends its letter only with the gate\'s card, and the gate runs before any claim', () => {
    const src = fs.readFileSync(path.join(root, 'src/core/router/service.ts'), 'utf8')
    const calls = [...src.matchAll(/\(deps\.letter \?\? routerLetter\)\(([^)]*)\)/g)].map((m) => m[1]!)
    expect(calls.length).toBeGreaterThan(0)
    for (const args of calls) expect(args.trim().endsWith(', card')).toBe(true)
    // Each send sits behind a test that the card exists.
    expect(src).toMatch(/if \(previous && !input\.retry && card && previous\.letterPending\)/)
    expect(src).toMatch(/if \(!\(claimed\.fresh && card\)\)/)
    // The card is made only by the gate.
    expect([...src.matchAll(/\bcard = /g)]).toHaveLength(1)
    expect(src).toMatch(/if \(verdict\.send\) card = verdict\.card;/)
    expect(src.indexOf('personLetterVerdict(')).toBeLessThan(src.indexOf('store.claim('))
  })
})
