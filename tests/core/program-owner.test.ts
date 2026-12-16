/**
 * An outside program owns the tasks it created with its sender key (src/core/program-owner.ts):
 * the key's shape, the host an origin names, and the match a send must pass. Pure.
 */
import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { holdRelayProgram, localProgramCallerOf, ownerOf, ownerStamp, ownerThrottleKey, ownsTask, programCallerFor, programLabel, relayedProgramOf, releaseRelayProgram, storedProgramCaller } from '../../src/core/program-owner.js'
import { cliOpCaller, envSenderKey, senderKeyOf } from '../../src/lib/cli-sender.js'
import { senderArg } from '../../src/providers/wn-cli.js'

const KEY = 'k3y_' + 'A1b2C3d4'.repeat(5)
const hash = (s: string) => createHash('sha256').update(s).digest('hex')

describe('a sender key', () => {
  it('is 32 to 256 of [A-Za-z0-9_-]; anything else is no key', () => {
    expect(senderKeyOf(KEY)).toBe(KEY)
    expect(senderKeyOf(`  ${KEY}\n`)).toBe(KEY)
    for (const bad of ['', 'short', 'a'.repeat(31), 'a'.repeat(257), `${KEY}!`, `${KEY} x`, 42, undefined, null, ['a'.repeat(40)]]) {
      expect(senderKeyOf(bad), String(bad)).toBeUndefined()
    }
  })

  it('the CLI reads it from WALNUT_SENDER_KEY, and a key makes the call a program\'s even at a terminal', () => {
    expect(envSenderKey({ WALNUT_SENDER_KEY: KEY })).toBe(KEY)
    expect(envSenderKey({ WALNUT_SENDER_KEY: 'weak' })).toBeUndefined()
    expect(cliOpCaller({ WALNUT_SENDER: 'team-runner', WALNUT_SENDER_KEY: KEY }, [false, false, false])).toEqual({ sender: 'team-runner', senderKey: KEY })
    expect(cliOpCaller({ WALNUT_SENDER_KEY: KEY }, [true, true, true])).toEqual({ sender: 'script', senderKey: KEY })
    // A session's own call never carries a key: it is the session.
    expect(cliOpCaller({ WALNUT_SESSION_ID: 'sid-1', WALNUT_SENDER_KEY: KEY }, [false, false, false])).toEqual({ callerSid: 'sid-1' })
    expect(cliOpCaller({}, [true, false, false])).toEqual({ callerMode: 'human' })
    // WALNUT_SENDER=person keeps it the person's, and sends no key.
    expect(cliOpCaller({ WALNUT_SENDER: 'person', WALNUT_SENDER_KEY: KEY }, [true, false, false])).toEqual({ callerMode: 'human' })
  })

  it('a host\'s CLI puts the label and key on its gateway payload, never a malformed key', () => {
    expect(senderArg({ WALNUT_SENDER: 'team-runner', WALNUT_SENDER_KEY: KEY })).toEqual({ sender: 'team-runner', senderKey: KEY })
    expect(senderArg({ WALNUT_SENDER_KEY: 'weak' })).toEqual({})
    expect(senderArg({})).toEqual({})
    expect(senderArg({ WALNUT_SENDER: 'person', WALNUT_SENDER_KEY: KEY })).toEqual({})
  })
})

describe('the program a request names', () => {
  it('a raw key counts only from this machine\'s own trusted origin, as this machine', () => {
    expect(localProgramCallerOf(KEY, 'team-runner', '__local__')).toEqual({ label: 'team-runner', host: '__local__', keyHash: hash(KEY) })
    expect(localProgramCallerOf(KEY, undefined, '__local__')).toEqual({ label: 'script', host: '__local__', keyHash: hash(KEY) })
    // A loopback caller that names a host's origin, a paired device, an unknown origin: nothing.
    for (const o of ['host:newdev', 'remote-http', 'unknown', '', undefined]) expect(localProgramCallerOf(KEY, 'team-runner', o), String(o)).toBeUndefined()
    expect(localProgramCallerOf('weak', 'team-runner', '__local__')).toBeUndefined()
  })

  it('a relayed program is named only by the token the relay held, on a call through its own host\'s link', () => {
    const token = holdRelayProgram(programCallerFor(KEY, 'team-runner', 'newdev'))!
    expect(relayedProgramOf(token, 'host:newdev')).toEqual({ label: 'team-runner', host: 'newdev', keyHash: hash(KEY) })
    expect(relayedProgramOf(token, 'host:olddev')).toBeUndefined()
    expect(relayedProgramOf(token, '__local__')).toBeUndefined()
    expect(relayedProgramOf('a'.repeat(48), 'host:newdev')).toBeUndefined()
    expect(relayedProgramOf(KEY, 'host:newdev')).toBeUndefined()
    releaseRelayProgram(token)
    expect(relayedProgramOf(token, 'host:newdev')).toBeUndefined()
  })

  it('a reserved name is no program\'s: it would read as Walnut or the person', () => {
    for (const name of ['Walnut', 'walnut-core', 'person', 'User', 'system', 'your user', '_Walnut', '.walnut', 'Main', 'CEO']) expect(programLabel(name), name).toBe('program')
    expect(programLabel('team-runner')).toBe('team-runner')
    expect(programLabel(undefined)).toBe('script')
  })
})

describe('owning a task', () => {
  const me = programCallerFor(KEY, 'team-runner', 'clouddev')!
  const task = { program_owner: ownerStamp(me, new Date('2026-12-16T00:00:00Z')) }
  /** Two host aliases of one daemon count as one host (session-host-origin.ts oneHost); here only identical names. */
  const same = async (a: string, b: string) => a === b

  it('the stamp keeps the label, host and the key\'s hash, never the key', () => {
    expect(task.program_owner).toEqual({ label: 'team-runner', host: 'clouddev', key_hash: hash(KEY), at: '2026-12-16T00:00:00.000Z' })
    expect(JSON.stringify(task)).not.toContain(KEY)
  })

  it('is the same key from the same host, and nothing else', async () => {
    expect(await ownsTask(task, me, same)).toBe(true)
    // Another key, the same key from another host, a task with no owner, no caller.
    expect(await ownsTask(task, programCallerFor(`${KEY}x`, 'team-runner', 'clouddev'), same)).toBe(false)
    expect(await ownsTask(task, programCallerFor(KEY, 'team-runner', 'olddev'), same)).toBe(false)
    expect(await ownsTask(task, programCallerFor(KEY, 'team-runner', '__local__'), same)).toBe(false)
    expect(await ownsTask({}, me, same)).toBe(false)
    // Another alias of the same daemon is the same host.
    expect(await ownsTask(task, programCallerFor(KEY, 'team-runner', 'newdev'), async (a, b) => new Set([a, b]).size === 1 || (a === 'newdev' && b === 'clouddev'))).toBe(true)
    expect(await ownsTask(null, me, same)).toBe(false)
    expect(await ownsTask(task, undefined, same)).toBe(false)
    // The label is the caller's own word: another label with the right key still owns it, named by the stamp.
    expect((await ownerOf(task, programCallerFor(KEY, 'Walnut', 'clouddev'), same))?.label).toBe('team-runner')
  })

  it('the stored hash, presented as a key, opens nothing', async () => {
    const fromHash = programCallerFor(task.program_owner.key_hash, 'team-runner', 'clouddev')
    expect(fromHash).toBeDefined()
    expect(await ownsTask(task, fromHash, same)).toBe(false)
  })

  it('a deferred start keeps the key\'s hash only, and a malformed one names nobody', () => {
    expect(storedProgramCaller({ label: 'team-runner', host: 'clouddev', key_hash: hash(KEY) })).toEqual(me)
    expect(storedProgramCaller({ label: 'Walnut', host: 'clouddev', key_hash: hash(KEY) })?.label).toBe('program')
    for (const bad of [null, {}, { host: 'clouddev', key_hash: 'zz' }, { host: '', key_hash: hash(KEY) }]) expect(storedProgramCaller(bad)).toBeUndefined()
  })

  it('its throttle bucket is its key and host, never its label', () => {
    expect(ownerThrottleKey(me)).toBe(ownerThrottleKey(programCallerFor(KEY, 'renamed', 'clouddev')!))
    expect(ownerThrottleKey(me)).not.toBe(ownerThrottleKey(programCallerFor(KEY, 'team-runner', 'olddev')!))
    expect(ownerThrottleKey(me)).not.toContain('team-runner')
  })
})
