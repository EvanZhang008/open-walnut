/**
 * A test copy of Walnut reads the Mac but never changes it by itself (2026-11-01: a test
 * copy started during the person's own focus block took that block's Do Not Disturb as its
 * own and would have turned it off at the copied block's end).
 */
import { describe, expect, it } from 'vitest'
import { REAL_MAC_ENV, accountHomeDir, homeOfUid, testCopyReason } from '../../../plugin-store/walnut-rhythm/src/server/test-copy'

const TMP = ['/tmp', '/var/folders/xy/T']
const ME = { accountHome: '/Users/me' }

describe('testCopyReason', () => {
  it('the real Walnut, its data in the home folder, changes the Mac', () => {
    expect(testCopyReason({ dataDir: '/Users/me/.open-walnut/plugin-data/walnut-rhythm', argv: ['walnut', 'web'], env: { HOME: '/Users/me' }, tmpRoots: TMP, ...ME })).toBeNull()
  })

  it('an ephemeral server, a test run, or data in the temp folder leaves it alone', () => {
    expect(testCopyReason({ dataDir: '/Users/me/.open-walnut/x', argv: ['walnut', 'web', '--_ephemeral-child'], env: { HOME: '/Users/me' }, tmpRoots: TMP, ...ME })).toBe('an ephemeral test server')
    expect(testCopyReason({ dataDir: '/Users/me/.open-walnut/x', argv: [], env: { VITEST: 'true' }, tmpRoots: TMP, ...ME })).toBe('a test run')
    expect(testCopyReason({ dataDir: '/var/folders/xy/T/open-walnut-1/plugin-data/walnut-rhythm', argv: [], env: { HOME: '/Users/me' }, tmpRoots: TMP, ...ME })).toBe('a Walnut with its data in the temp folder')
    expect(testCopyReason({ dataDir: '/tmp/rh/home/plugin-data/walnut-rhythm', argv: [], env: { HOME: '/Users/me' }, tmpRoots: TMP, ...ME })).not.toBeNull()
    // A folder whose name only starts like the temp folder is not inside it.
    expect(testCopyReason({ dataDir: '/tmpdata/walnut', argv: [], env: { HOME: '/Users/me' }, tmpRoots: TMP, ...ME })).toBeNull()
  })

  it('a Walnut in a task folder, or with a stand-in HOME, is a test copy too', () => {
    expect(testCopyReason({ dataDir: '/Users/me/.local/state/open-walnut/tasks/abc/rh/home', argv: [], env: { HOME: '/Users/me' }, tmpRoots: TMP, ...ME })).toBe('a Walnut with its data in a task folder')
    expect(testCopyReason({ dataDir: '/work/state/open-walnut/tasks/abc/home', argv: [], env: { HOME: '/Users/me', XDG_STATE_HOME: '/work/state' }, tmpRoots: TMP, ...ME })).toBe('a Walnut with its data in a task folder')
    expect(testCopyReason({ dataDir: '/srv/x/home', argv: [], env: { HOME: '/srv/x', WALNUT_TASK_DIR: '/srv/x' }, tmpRoots: TMP, ...ME })).toBe('a Walnut with its data in a task folder')
    expect(testCopyReason({ dataDir: '/srv/fake/.open-walnut', argv: [], env: { HOME: '/srv/fake' }, tmpRoots: TMP, ...ME })).toBe('a Walnut with a stand-in home folder')
  })

  it(`a test that drives the Mac on purpose sets ${REAL_MAC_ENV}=1`, () => {
    expect(testCopyReason({ dataDir: '/tmp/x', argv: ['--_ephemeral-child'], env: { [REAL_MAC_ENV]: '1', VITEST: 'true' }, tmpRoots: TMP, accountHome: null })).toBeNull()
  })

  // 2026-12-16: the account's home was bun's os.userInfo() home, which answers $HOME, so a stand-in
  // home never showed. It comes from the user database (made-up entries below).
  it('the account home is read from the user database, never from $HOME, off the event loop', async () => {
    const passwd = 'root:x:0:0:root:/root:/bin/bash\nmarina:x:1234:1234:Marina: Ops:/home/marina:/bin/zsh\n'
    expect(homeOfUid(passwd, 1234)).toBe('/home/marina')
    expect(homeOfUid(passwd, 99)).toBeNull()
    // macOS's id -P: class, change and expire before the full name, which may hold a colon.
    expect(homeOfUid('marina:********:501:20::0:0:Marina: Ops:/Users/marina:/bin/zsh\n', 501)).toBe('/Users/marina')
    const asked: string[] = []
    const io = (platform: string) => ({
      platform, uid: 501,
      run: async (file: string, args: string[]) => { asked.push([file, ...args].join(' ')); return 'marina:********:501:20::0:0:Marina:/Users/marina:/bin/zsh' },
      read: async (file: string) => { asked.push(file); return 'marina:x:501:20:Marina:/home/marina:/bin/sh' },
    })
    expect(await accountHomeDir(io('darwin'))).toBe('/Users/marina')
    expect(await accountHomeDir(io('linux'))).toBe('/home/marina')
    expect(asked).toEqual(['/usr/bin/id -P', '/etc/passwd'])
    expect(await accountHomeDir({ ...io('linux'), uid: null })).toBeNull()
    expect(await accountHomeDir({ ...io('darwin'), run: async () => null })).toBeNull()
    // With the entry read, a stand-in HOME shows.
    expect(testCopyReason({ dataDir: '/srv/fake/.open-walnut', argv: [], env: { HOME: '/srv/fake' }, tmpRoots: TMP, accountHome: await accountHomeDir(io('darwin')) })).toBe('a Walnut with a stand-in home folder')
  })
})
