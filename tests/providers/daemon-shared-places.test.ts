/**
 * The machine-wide shared places are the account's own daemon's only (daemon-shared-places.ts):
 * the pure rules, with made-up homes. The daemon booted for real under a faked HOME:
 * tests/providers/daemon-fallback-dir-twins-e2e.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { DAEMON_DIR_IN_HOME, defaultDaemonDir, sharedPlacesAreOurs } from '../../src/providers/daemon-shared-places.js'

const same = (p: string): string => p
/** Where the account's server looks for its daemon (lib/daemon-dir.ts chooseLocalDaemonDir). */
const ACCOUNT_DIR = '/home/marina/.cache/open-walnut'

describe('sharedPlacesAreOurs', () => {
  it('only a HOME that is the passwd home, links resolved', () => {
    expect(sharedPlacesAreOurs({ home: '/home/marina', accountHome: '/home/marina', real: same })).toBe(true)
    expect(sharedPlacesAreOurs({ home: '/tmp/x/home', accountHome: '/home/marina', real: same })).toBe(false)
    expect(sharedPlacesAreOurs({ home: '/home/marina', accountHome: null, real: same })).toBe(false)
    const real = (p: string): string => (p === '/local/home/marina' ? '/home/marina' : p)
    expect(sharedPlacesAreOurs({ home: '/local/home/marina', accountHome: '/home/marina', real })).toBe(true)
  })
})

describe('defaultDaemonDir: the dir of a daemon no env names one for', () => {
  const io = (home: string | undefined, accountHome: string | null | undefined, uid: number | null = 1234) => {
    const asked: number[] = []
    return { asked, io: { home, uid, accountDir: () => ACCOUNT_DIR, real: same, accountHome: () => { asked.push(1); return accountHome } } }
  }

  it('the account own daemon goes where its server looks for it', () => {
    expect(defaultDaemonDir(io('/home/marina', '/home/marina').io)).toEqual({ dir: ACCOUNT_DIR, why: null })
  })

  it('a faked HOME keeps its files in that HOME, and says why', () => {
    expect(defaultDaemonDir(io('/tmp/walnut-x/home', '/home/marina').io)).toEqual({ dir: '/tmp/walnut-x/home/.cache/open-walnut', why: DAEMON_DIR_IN_HOME })
    expect(defaultDaemonDir(io('/tmp/walnut-x/home/', '/home/marina').io).dir).toBe('/tmp/walnut-x/home/.cache/open-walnut')
  })

  it('no entry for the uid: not ours, the HOME dir (still a production dir)', () => {
    expect(defaultDaemonDir(io('/home/marina', null).io)).toEqual({ dir: '/home/marina/.cache/open-walnut', why: DAEMON_DIR_IN_HOME })
  })

  it('a lookup that could not run counts as the account\'s, whose server waits there', () => {
    expect(defaultDaemonDir(io('/home/marina', undefined).io)).toEqual({ dir: ACCOUNT_DIR, why: null })
  })

  it('a home override must be the account home too; the dir goes in the faked one', () => {
    expect(defaultDaemonDir({ ...io('/home/marina', '/home/marina').io, otherHome: '/tmp/x/home' })).toEqual({ dir: '/tmp/x/home/.cache/open-walnut', why: DAEMON_DIR_IN_HOME })
    expect(defaultDaemonDir({ ...io('/tmp/x/home', '/home/marina').io, otherHome: '/home/marina' }).dir).toBe('/tmp/x/home/.cache/open-walnut')
    expect(defaultDaemonDir({ ...io('/home/marina', '/home/marina').io, otherHome: '/home/marina' }).dir).toBe(ACCOUNT_DIR)
  })

  it('root, no uid and no HOME go where the server looks too, without a lookup', () => {
    for (const c of [io('/root', '/home/marina', 0), io('/home/marina', '/x', null), io(undefined, '/x'), io('relative/home', '/x')]) {
      expect(defaultDaemonDir(c.io)).toEqual({ dir: ACCOUNT_DIR, why: null })
      expect(c.asked).toEqual([])
    }
  })
})
