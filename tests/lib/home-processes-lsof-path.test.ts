/** The Mac's reading of the processes in a folder finds lsof by its path: run 3c7e5e's switch back ran with a search path that had no /usr/sbin. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ran: { cmd: string; args: string[] }[] = []
let fail = false
vi.mock('../../src/lib/spawn-off-thread.js', async (orig) => ({
  ...(await orig<object>()),
  execFile: (cmd: string, args: string[], _o: object, done: (e: Error | null, out: string) => void) => {
    ran.push({ cmd, args })
    if (fail) return done(Object.assign(new Error('lsof was not found'), { code: 'ENOENT' }), '')
    done(null, args.includes('cwd') ? 'p77\ncbun\nn/home-a/work\np78\nczsh\nn/elsewhere\n' : '   77 bun x.ts\n')
  },
}))
const { processesInFolders } = await import('../../src/lib/home-processes.js')

describe('processesInFolders as a Mac reads them', () => {
  beforeEach(() => { ran.length = 0; fail = false; vi.stubEnv('WALNUT_LSOF_PROGRAM', undefined as unknown as string) })
  afterEach(() => { vi.unstubAllEnvs() })
  it('red: runs /usr/sbin/lsof whatever the PATH, and names the process under the folder', async () => {
    expect(await processesInFolders(['/home-a'], { platform: 'darwin', uid: 501 })).toEqual([{ pid: 77, name: 'bun', cwd: '/home-a/work', args: 'bun x.ts' }])
    expect(ran[0]!.cmd).toBe('/usr/sbin/lsof')
  })
  it('a rehearsal\'s stand-in for a Mac reads them the same way, with the lsof it names', async () => {
    vi.stubEnv('WALNUT_LSOF_PROGRAM', '/r/psbin/lsof')
    expect(await processesInFolders(['/home-a'])).toHaveLength(1)
    expect(ran[0]!.cmd).toBe('/r/psbin/lsof')
  })
  it('an lsof that could not run is no list: it throws, so the switch stops', async () => {
    fail = true
    await expect(processesInFolders(['/home-a'], { platform: 'darwin', uid: 501 })).rejects.toThrow(/lsof could not list/)
  })
})
