/**
 * tests/helpers/fake-mac-stand-in.ts: whether the sandbox stand-in can run is proven by a bind mount inside `unshare -r -m`, not by
 * unshare starting (a GitHub ubuntu-24.04 runner starts it and then refuses the mount), and where a failure is a skip.
 */
import { describe, expect, it } from 'vitest'
import { standInKnownMissing, standInSupport, type ProbeRun } from '../helpers/fake-mac-stand-in.js'

const linux = { platform: 'linux' as const, exists: () => true }

describe('standInSupport', () => {
  it('says it cannot run when unshare starts but the bind mount inside it fails (AppArmor\'s restricted user namespace)', () => {
    const calls: string[][] = []
    const run: ProbeRun = (file, args) => {
      calls.push([file, ...args])
      if (args.includes('-c')) throw Object.assign(new Error('exit 32'), { stderr: 'mount: /tmp/x/target: permission denied.' })
    }
    const s = standInSupport({ ...linux, run })
    expect(s.ok).toBe(false)
    expect(!s.ok && s.why).toMatch(/bind mount inside it fails.*permission denied/)
    expect(calls).toHaveLength(2)
    expect(calls[1]!.slice(0, 5)).toEqual(['unshare', '-r', '-m', '/bin/sh', '-c'])
  })
  it('says it cannot run when unshare itself is refused (a container\'s seccomp), and never tries the mount', () => {
    const calls: string[][] = []
    const s = standInSupport({ ...linux, run: (file, args) => { calls.push([file, ...args]); throw Object.assign(new Error('exit 1'), { stderr: 'unshare: unshare failed: Operation not permitted' }) } })
    expect(!s.ok && s.why).toMatch(/no unprivileged user and mount namespaces.*Operation not permitted/)
    expect(calls).toHaveLength(1)
  })
  it('can run when both the namespace and the bind mount work', () => {
    expect(standInSupport({ ...linux, run: () => {} })).toEqual({ ok: true })
  })
  it('knows a walnut-dev run container and CI as places where it does not run, nowhere else', () => {
    expect(standInKnownMissing({ WALNUT_DEV: '1' })).toBe(true)
    expect(standInKnownMissing({ CI: 'true' })).toBe(true)
    expect(standInKnownMissing({ CI: '1' })).toBe(true)
    expect(standInKnownMissing({ CI: 'false' })).toBe(false)
    expect(standInKnownMissing({})).toBe(false)
  })
})
