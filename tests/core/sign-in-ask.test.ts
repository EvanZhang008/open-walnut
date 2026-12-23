/**
 * What Walnut knows of the user's sign-in now (src/core/sign-in-ask.ts), read from the checker's file.
 * The login command is invented; it comes from config ssh_login_hint.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loginCommandWords, readSignInOwner, readSignInOwnerLetter, readSignInWorks, signInWorksRefusal, SIGN_IN_OK_FRESH_MS } from '../../src/core/sign-in-ask.js'
import { certLetterHandedOff } from '../../src/core/hosts/ssh-cert-expiry-alert.js'

it('loginCommandWords reads the command out of the login hint, never its frame', () => {
  expect(loginCommandWords('run acmelogin -o on this Mac')).toEqual(['acmelogin'])
  expect(loginCommandWords('renew your login credentials')).toEqual([])
  expect(loginCommandWords(undefined)).toEqual([])
  // An argument after the command is never taken for it.
  expect(loginCommandWords('run cloudctl login --profile work on this Mac')).toEqual(['cloudctl'])
})

describe('readSignInWorks', () => {
  let dir: string
  const write = (name: string, v: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(v))
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-sign-in-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  it("a checker's working word counts while it is fresh; a broken one or none says nothing works", async () => {
    const now = Date.now()
    expect(await readSignInWorks(now, dir)).toBeNull()
    write('sign-in-state.json', { ok: true, checkedAt: new Date(now - 60_000).toISOString(), by: 'a plugin' })
    const works = await readSignInWorks(now, dir)
    expect(works?.by).toBe('a plugin')
    expect(signInWorksRefusal(works!)).toContain('by a plugin')
    expect(await readSignInWorks(now + SIGN_IN_OK_FRESH_MS, dir)).toBeNull()
    write('sign-in-state.json', { ok: false, checkedAt: new Date(now).toISOString(), letterId: 'lt-p' })
    expect(await readSignInWorks(now, dir)).toBeNull()
  })

  it('a file without ok or a time, or dated ahead, counts for nothing', async () => {
    const now = Date.now()
    for (const bad of [{ checkedAt: new Date(now).toISOString(), owns: true }, { ok: true, owns: true }, { ok: 'yes', checkedAt: new Date(now).toISOString() }, { ok: true, checkedAt: new Date(now + 5 * 60_000).toISOString(), owns: true }]) {
      write('sign-in-state.json', bad)
      expect(await readSignInWorks(now, dir)).toBeNull()
      expect(await readSignInOwner(now, dir)).toBeNull()
    }
  })
})

describe('an outside reminder owns sign-in only while it runs (readSignInOwner, certLetterHandedOff)', () => {
  let dir: string
  const write = (v: unknown) => fs.writeFileSync(path.join(dir, 'sign-in-state.json'), JSON.stringify(v))
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-sign-in-owner-')) })
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

  it('fresh with owns: true it owns, whatever it found; without owns, stale or removed, Walnut speaks', async () => {
    const now = Date.now()
    expect(await readSignInOwner(now, dir)).toBeNull()
    expect(await certLetterHandedOff(undefined, now, dir)).toBe(false)
    write({ ok: false, checkedAt: new Date(now - 60_000).toISOString(), by: 'the sign-in plugin', owns: true })
    expect(await readSignInOwner(now, dir)).toEqual({ by: 'the sign-in plugin' })
    expect(await certLetterHandedOff(undefined, now, dir)).toBe(false)
    write({ ok: true, checkedAt: new Date(now - 60_000).toISOString() })
    expect(await readSignInOwner(now, dir)).toBeNull()
    write({ ok: true, checkedAt: new Date(now - 60_000).toISOString(), owns: true })
    expect(await readSignInOwner(now + SIGN_IN_OK_FRESH_MS, dir)).toBeNull()
    expect(await certLetterHandedOff(undefined, now + SIGN_IN_OK_FRESH_MS, dir)).toBe(false)
    fs.rmSync(path.join(dir, 'sign-in-state.json'))
    expect(await readSignInOwner(now, dir)).toBeNull()
    // The config switch hands it off with no owner at all.
    expect(await certLetterHandedOff(false, now, dir)).toBe(true)
  })

  it('once sign-in is broken, only the owner\'s own open letter holds Walnut\'s (readSignInOwnerLetter)', async () => {
    const now = Date.now()
    const open = async (id: string) => id === 'lt-open'
    const at = new Date(now - 60_000).toISOString()
    // The 2026-11-10 file: owns, broken, no letter of its own.
    write({ ok: false, checkedAt: at, by: 'the sign-in plugin', owns: true, producer: 'p' })
    expect(await readSignInOwnerLetter(now, dir, open)).toBeNull()
    expect(await certLetterHandedOff(undefined, now, dir, 'ahead', open)).toBe(false)
    expect(await certLetterHandedOff(undefined, now, dir, 'expired', open)).toBe(false)
    write({ ok: false, checkedAt: at, by: 'the sign-in plugin', owns: true, letterId: 'lt-gone' })
    expect(await readSignInOwnerLetter(now, dir, open)).toBeNull()
    write({ ok: true, checkedAt: at, owns: true, letterId: 'lt-open' })
    expect(await readSignInOwnerLetter(now, dir, open)).toBeNull()
    write({ ok: false, checkedAt: at, by: 'the sign-in plugin', owns: true, letterId: 'lt-open' })
    expect(await readSignInOwnerLetter(now, dir, open)).toEqual({ by: 'the sign-in plugin', letterId: 'lt-open' })
    expect(await certLetterHandedOff(undefined, now, dir, 'expired', open)).toBe(true)
    expect(await readSignInOwnerLetter(now + SIGN_IN_OK_FRESH_MS, dir, open)).toBeNull()
    expect(await certLetterHandedOff(false, now, dir, 'expired', open)).toBe(true)
  })
})

describe('askIsPartOf: one part of an answered ask, never a new decision', () => {
  it('a part in its own words and order is a part; another direction, target or order is not', async () => {
    const { askIsPartOf, answerHolds } = await import('../../src/core/same-ask.js')
    const SIX = 'Decide for the review: the launch month, the owner team, the budget line and the rollback owner'
    expect(askIsPartOf('Decide the launch month for the review', SIX)).toBe(true)
    expect(askIsPartOf('Decide the launch month and the pricing', SIX)).toBe(false)
    expect(askIsPartOf('Approve migrating account records from production to staging', 'Approve migrating account records from staging to production')).toBe(false)
    expect(askIsPartOf('Approve deleting production database 1', 'Approve deleting staging database 1 and production database 2')).toBe(false)
    const answer = { key: 'k', ask: 'Approve migrating account records from staging to production', text: 'Yes', by: 'lead', byTitle: 'Lead', at: new Date().toISOString() }
    expect(answerHolds(answer, 'Approve migrating account records from production to staging')).toBe(false)
    expect(answerHolds(answer, 'Please approve migrating the account records from staging to production now')).toBe(true)
  })
})
