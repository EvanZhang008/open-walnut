/**
 * An outside program owns the tasks it created with its sender key (src/core/program-owner.ts):
 * the key's shape, the host an origin names, and the match a send must pass. Pure.
 */
import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import { originHost, ownerStamp, ownerThrottleKey, ownsTask, programCallerOf } from '../../src/core/program-owner.js'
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
    expect(cliOpCaller({ WALNUT_SENDER: 'asf-runner', WALNUT_SENDER_KEY: KEY }, [false, false, false])).toEqual({ sender: 'asf-runner', senderKey: KEY })
    expect(cliOpCaller({ WALNUT_SENDER_KEY: KEY }, [true, true, true])).toEqual({ sender: 'script', senderKey: KEY })
    // A session's own call never carries a key: it is the session.
    expect(cliOpCaller({ WALNUT_SESSION_ID: 'sid-1', WALNUT_SENDER_KEY: KEY }, [false, false, false])).toEqual({ callerSid: 'sid-1' })
    expect(cliOpCaller({}, [true, false, false])).toEqual({ callerMode: 'human' })
  })

  it('a host\'s CLI puts the label and key on its gateway payload, never a malformed key', () => {
    expect(senderArg({ WALNUT_SENDER: 'asf-runner', WALNUT_SENDER_KEY: KEY })).toEqual({ sender: 'asf-runner', senderKey: KEY })
    expect(senderArg({ WALNUT_SENDER_KEY: 'weak' })).toEqual({})
    expect(senderArg({})).toEqual({})
  })
})

describe('the program a request names', () => {
  it('comes from this machine or a host\'s link, never a paired device or an unknown origin', () => {
    expect(originHost('__local__')).toBe('__local__')
    expect(originHost('host:clouddev')).toBe('clouddev')
    for (const o of ['remote-http', 'unknown', 'host:', '', undefined]) expect(originHost(o), String(o)).toBeUndefined()
    expect(programCallerOf(KEY, 'asf-runner', 'host:clouddev')).toEqual({ label: 'asf-runner', host: 'clouddev', keyHash: hash(KEY) })
    expect(programCallerOf(KEY, undefined, '__local__')).toEqual({ label: 'script', host: '__local__', keyHash: hash(KEY) })
    expect(programCallerOf(KEY, 'asf-runner', 'remote-http')).toBeUndefined()
    expect(programCallerOf('weak', 'asf-runner', '__local__')).toBeUndefined()
  })
})

describe('owning a task', () => {
  const me = programCallerOf(KEY, 'asf-runner', 'host:clouddev')!
  const task = { program_owner: ownerStamp(me, new Date('2026-12-16T00:00:00Z')) }

  it('the stamp keeps the label, host and the key\'s hash, never the key', () => {
    expect(task.program_owner).toEqual({ label: 'asf-runner', host: 'clouddev', key_hash: hash(KEY), at: '2026-12-16T00:00:00.000Z' })
    expect(JSON.stringify(task)).not.toContain(KEY)
  })

  it('is the same key from the same host, and nothing else', () => {
    expect(ownsTask(task, me)).toBe(true)
    // Another key, the same key from another host, a task with no owner, no caller.
    expect(ownsTask(task, programCallerOf(`${KEY}x`, 'asf-runner', 'host:clouddev'))).toBe(false)
    expect(ownsTask(task, programCallerOf(KEY, 'asf-runner', 'host:olddev'))).toBe(false)
    expect(ownsTask(task, programCallerOf(KEY, 'asf-runner', '__local__'))).toBe(false)
    expect(ownsTask({}, me)).toBe(false)
    expect(ownsTask(null, me)).toBe(false)
    expect(ownsTask(task, undefined)).toBe(false)
    // The label is the caller's own word: another label with the right key still owns it.
    expect(ownsTask(task, programCallerOf(KEY, 'renamed', 'host:clouddev'))).toBe(true)
  })

  it('the stored hash, presented as a key, opens nothing', () => {
    const fromHash = programCallerOf(task.program_owner.key_hash, 'asf-runner', 'host:clouddev')
    expect(fromHash).toBeDefined()
    expect(ownsTask(task, fromHash)).toBe(false)
  })

  it('its throttle bucket is its key and host, never its label', () => {
    expect(ownerThrottleKey(me)).toBe(ownerThrottleKey(programCallerOf(KEY, 'renamed', 'host:clouddev')!))
    expect(ownerThrottleKey(me)).not.toBe(ownerThrottleKey(programCallerOf(KEY, 'asf-runner', 'host:olddev')!))
    expect(ownerThrottleKey(me)).not.toContain('asf-runner')
  })
})
