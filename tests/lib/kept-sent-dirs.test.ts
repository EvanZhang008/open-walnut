/**
 * Where the bytes of what a person sent are (src/lib/kept-sent-dirs.ts): not in a temp dir a
 * reboot empties, unless this server is isolated or has no home to keep them in. The pictures and
 * the pastes go through one chooser, shared with the kept logs (src/lib/kept-state-dir.ts).
 */
import os from 'node:os'
import { describe, expect, it } from 'vitest'
import { accountKeptSentDir, chooseKeptSentDir, SENT_KINDS } from '../../src/lib/kept-sent-dirs.js'
import { accountKeptDir, chooseKeptDir } from '../../src/lib/kept-state-dir.js'
import { accountKeptLogDir, chooseKeptLogDir } from '../../src/lib/kept-log-dir.js'
import type { LogDirLocalChoice } from '../../src/lib/daemon-dir.js'

const shared: LogDirLocalChoice = { dir: '/tmp/open-walnut', explicit: false, fallback: false }
const isolated: LogDirLocalChoice = { dir: '/tmp/iso-1', explicit: true, fallback: false }
const inHome: LogDirLocalChoice = { dir: '/home/dev/.cache/open-walnut', explicit: false, fallback: true }
const TEMP_ROOTS = ['/tmp', '/var/tmp', '/private/tmp', '/dev/shm', '/run', os.tmpdir()]
const underTemp = (p: string) => TEMP_ROOTS.some((t) => p === t || p.startsWith(t + '/'))

describe.each(SENT_KINDS)('chooseKeptSentDir(%s)', (kind) => {
  it('is the XDG state dir, beside the kept logs, for a server with no overrides', () => {
    expect(chooseKeptSentDir({ HOME: '/home/dev' }, shared, kind)).toBe(`/home/dev/.local/state/open-walnut/${kind}`)
    expect(chooseKeptSentDir({ HOME: '/home/dev', XDG_STATE_HOME: '/srv/state' }, shared, kind)).toBe(`/srv/state/open-walnut/${kind}`)
  })

  it('ignores a relative XDG_STATE_HOME, as the spec says', () => {
    expect(accountKeptSentDir({ HOME: '/home/dev', XDG_STATE_HOME: 'rel/state' }, kind)).toBe(`/home/dev/.local/state/open-walnut/${kind}`)
  })

  it('never puts a non-isolated server\'s files under a temp dir when it has a home', () => {
    for (const env of [{ HOME: '/home/dev' }, { HOME: '/root' }, { HOME: '/Users/dev', XDG_STATE_HOME: '/Users/dev/.state' }]) {
      expect(underTemp(chooseKeptSentDir(env, shared, kind)), JSON.stringify(env)).toBe(false)
    }
  })

  it('stays in the log dir of an isolated server, of a server already in the home dir, and without a home', () => {
    expect(chooseKeptSentDir({ HOME: '/home/dev' }, isolated, kind)).toBe(`/tmp/iso-1/${kind}`)
    expect(chooseKeptSentDir({ HOME: '/home/dev' }, inHome, kind)).toBe(`/home/dev/.cache/open-walnut/${kind}`)
    expect(chooseKeptSentDir({}, shared, kind)).toBe(`/tmp/open-walnut/${kind}`)
    expect(chooseKeptSentDir({ HOME: 'relative' }, shared, kind)).toBe(`/tmp/open-walnut/${kind}`)
  })

  it('its own env var names the dir outright, when it is absolute', () => {
    const name = `WALNUT_KEPT_${kind.toUpperCase()}_DIR`
    expect(chooseKeptSentDir({ HOME: '/home/dev', [name]: '/srv/kept' }, isolated, kind)).toBe('/srv/kept')
    expect(chooseKeptSentDir({ HOME: '/home/dev', [name]: 'kept' }, shared, kind)).toBe(`/home/dev/.local/state/open-walnut/${kind}`)
  })
})

describe('one chooser behind every kept dir', () => {
  it('the pictures, the pastes and the logs are siblings in the state dir', () => {
    const env = { HOME: '/home/dev', XDG_STATE_HOME: '/srv/state' }
    expect(accountKeptDir(env, 'images')).toBe('/srv/state/open-walnut/images')
    expect(accountKeptLogDir(env)).toBe('/srv/state/open-walnut/logs')
    expect(accountKeptSentDir(env, 'pastes')).toBe('/srv/state/open-walnut/pastes')
  })

  it('the kept log dir is the shared chooser with the log dir as its scratch', () => {
    expect(chooseKeptLogDir({ HOME: '/home/dev' }, shared)).toBe(chooseKeptDir({ HOME: '/home/dev' }, { name: 'logs', scratch: '/tmp/open-walnut', stayInScratch: false }))
    expect(chooseKeptLogDir({ HOME: '/home/dev' }, isolated)).toBe('/tmp/iso-1')
  })

  it('an env var that is not absolute is ignored, and no env var is read when none is named', () => {
    expect(chooseKeptDir({ HOME: '/h', X: 'rel' }, { name: 'a', scratch: '/s', stayInScratch: false, override: 'X' })).toBe('/h/.local/state/open-walnut/a')
    expect(chooseKeptDir({ HOME: '/h', X: '/abs' }, { name: 'a', scratch: '/s', stayInScratch: false })).toBe('/h/.local/state/open-walnut/a')
  })
})
