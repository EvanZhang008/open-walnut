/**
 * A tool that fails because a sign-in ran out is told where the user is asked for that sign-in (the
 * open letter), never as a broken tool.
 *
 * 2026-12-24: a chat plugin's tool failed 6 times in an hour for want of a sign-in the user already
 * had a letter about, read `thrown`, and rang "A tool keeps failing" for somebody who could do
 * nothing; the sign-in lasts about 20 hours, so it would ring almost daily.
 *
 * The invariants pinned here, for any op of any owner:
 *  - whoever throws says it is a sign-in (`authKind`), and only that decides: the same words with no
 *    such word are a fault as before;
 *  - with an open letter for the machine the sign-in is of, it is nobody's failure and rings nothing;
 *  - with none (signed in again, or never asked) it is a fault under its own code, and rings.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('sign-in-out', { IS_EPHEMERAL: true }))
import { WALNUT_HOME } from '../../../src/constants.js'
import { saveConfig } from '../../../src/core/config-manager.js'
import { openLettersShared, sendLetterOnce, setArchived } from '../../../src/core/human-inbox/store.js'
import { clearRenewedSignIns } from '../../../src/core/human-inbox/sign-in-renewed.js'
import { updateLetterNotification } from '../../../src/core/notifications/store.js'
import { definePluginOp } from '../../../src/ops/registry.js'
import { refusalOfAnswer } from '../../../src/ops/own-refusal.js'
import { handleGatewayCapability } from '../../../src/core/peers/capability-router.js'
import { PeerThrottle } from '../../../src/core/peers/peer-throttle.js'
import { closeUsageWatchStore, readHours, setUsageWatchFile } from '../../../src/core/usage-watch/store.js'
import { _resetUsageRecorderForTesting, flushUsage } from '../../../src/core/usage-watch/record.js'
import { badArgsKeptSettled } from '../../../src/core/usage-watch/gateway-record.js'

const WORDS = 'The chat refused the login. Sign in again on this machine.'
const signedOut = (more: Record<string, unknown> = {}) => Object.assign(new Error(WORDS), { authKind: 'sign-in-required', ...more })

let dir: string
let thrown: () => Error
let op: { dispose(): void }

beforeEach(async () => {
  // A notification the last test's letter is still writing finishes before the wipe.
  await updateLetterNotification('lt-none', {})
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
  await saveConfig({ hosts: { cloudbox: { hostname: 'box.example.test', user: 'dev' } } } as never)
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-in-out-'))
  setUsageWatchFile(path.join(dir, 'usage-watch.sqlite'))
  _resetUsageRecorderForTesting(true)
  op = definePluginOp('acme', {
    name: 'acme_messages', title: 'Messages', description: 'Reads messages.', input: {},
    handler: async () => { throw thrown() }, tags: { readonly: true, remote: 'allow' },
  })
})
afterEach(() => {
  op.dispose()
  closeUsageWatchStore()
  setUsageWatchFile(null)
  _resetUsageRecorderForTesting(false)
  fs.rmSync(dir, { recursive: true, force: true })
})

const ask = (host: string) => sendLetterOnce({
  subject: `Sign in on ${host}`, type: 'review', markdown: 'Sign in again.',
  credentialAsk: { host, kind: 'login-cookie', expiresAt: 1000 }, sender: { sessionId: 'external', host: 'local' },
})

/** Six calls from a session on another host, as real use then counts them. */
async function sixCalls(error: () => Error) {
  thrown = error
  let message = ''
  for (let i = 0; i < 6; i++) {
    const r = await handleGatewayCapability('tools.call', 'external', { name: 'acme_messages', args: {}, client: 'cli' }, 'cloudbox', { throttle: new PeerThrottle(), cloudMode: false, taskOfCaller: async () => undefined })
    expect(r.ok).toBe(false)
    if (!r.ok) message = r.error.message
  }
  await badArgsKeptSettled()
  flushUsage()
  const hours = readHours(0, { kind: 'op', name: 'acme_messages' })
  const sum = (key: 'errors' | 'refused' | 'badArgs' | 'unreachable') => hours.reduce((n, h) => n + h.agg[key], 0)
  const codes = [...new Set(hours.flatMap((h) => Object.keys(h.agg.codes)))]
  return { message, errors: sum('errors'), callers: sum('refused') + sum('badArgs'), neither: sum('unreachable'), codes }
}

describe('a tool that fails for a sign-in that ran out', () => {
  it('names it by one code, in the words of whoever threw it', async () => {
    const r = await sixCalls(() => signedOut())
    expect(r.message).toBe(`Walnut API error (sign_in_required): ${WORDS}`)
  })

  it('counts with the open letter that asks for this machine\'s sign-in: no fault, nothing to ring', async () => {
    await ask('__local__')
    expect(await sixCalls(() => signedOut())).toMatchObject({ errors: 0, callers: 0, neither: 6, codes: ['sign_in_required'] })
  })

  it('a letter that asks for two machines covers both, and is a fault again once the user signed in and the tool still fails', async () => {
    await sendLetterOnce({
      subject: 'Sign in on two machines', type: 'review', markdown: 'Sign in again.', sender: { sessionId: 'external', host: 'local' },
      credentialAsk: { host: 'cloudbox', kind: 'login-cookie', expiresAt: 1000, also: [{ host: '__local__', kind: 'ssh-certificate', expiresAt: 1000 }] },
    })
    expect(await sixCalls(() => signedOut())).toMatchObject({ errors: 0, neither: 6 })
    // Signed in here: this machine leaves the letter, which stays open for the other one.
    await clearRenewedSignIns({ host: '__local__' })
    expect((await openLettersShared()).map((l) => l.credentialAsk?.host)).toEqual(['cloudbox'])
    expect(await sixCalls(() => signedOut())).toMatchObject({ errors: 6, neither: 6, codes: ['sign_in_required'] })
  })

  it('is a fault while nobody asks the user for it: no letter, one put away, one for another machine', async () => {
    const { letter } = await ask('__local__')
    await setArchived(letter.id, true)
    await ask('cloudbox')
    expect(await sixCalls(() => signedOut())).toMatchObject({ errors: 6, neither: 0, codes: ['sign_in_required'] })
  })

  it('is of the machine that answered, when a plugin runs on another one', async () => {
    await ask('cloudbox')
    const there = () => refusalOfAnswer({ message: `Walnut API error (sign_in_required): ${WORDS}`, status: 409, code: 'sign_in_required', signIn: 'cloudbox' })
    expect(await sixCalls(there)).toMatchObject({ message: `Walnut API error (sign_in_required): ${WORDS}`, errors: 0, neither: 6 })
  })
})

describe('a tool that is really broken rings as before, with a sign-in letter open or not', () => {
  const broken: Array<[string, () => Error]> = [
    ['the same words, with nothing that says it is a sign-in', () => new Error(WORDS)],
    ['a dropped connection', () => new Error('Not connected')],
    ['a service that is down, by its own word', () => Object.assign(new Error('down'), { authKind: 'unreachable' })],
    ['a plugin not set up, by its own word', () => Object.assign(new Error('no key'), { authKind: 'not-configured' })],
  ]
  it.each(broken)('%s', async (_name, error) => {
    await ask('__local__')
    expect(await sixCalls(error)).toMatchObject({ errors: 6, neither: 0, codes: ['thrown'] })
  })
})
