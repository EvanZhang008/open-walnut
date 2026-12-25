/** The Mac's reading of the processes in a folder finds lsof by its path: run 3c7e5e's switch back ran with a search path that had no /usr/sbin. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ran: { cmd: string; args: string[] }[] = []
const ME = `p${process.pid}\ncbun\nn/elsewhere\n`
const FOUND = 'p77\ncbun\nn/home-a/work\np78\nczsh\nn/home-a (stat: Operation not permitted)\np79\nczsh\nn/elsewhere\n'
let lsof: { code: number | null; out: string } = { code: 0, out: ME + FOUND }
let ps: { code: number | null; out: string } = { code: 0, out: '' }
vi.mock('../../src/lib/spawn-off-thread.js', async (orig) => ({
  ...(await orig<object>()),
  execFile: (cmd: string, args: string[], _o: object, done: (e: Error | null, out: string) => void) => {
    ran.push({ cmd, args })
    const a = args.includes('cwd') ? lsof : ps
    done(a.code === 0 ? null : Object.assign(new Error('lsof was not found'), { code: a.code ?? 'ENOENT' }), a.out)
  },
}))
const { processesInFolders } = await import('../../src/lib/home-processes.js')
const asMac = () => processesInFolders(['/home-a'], { platform: 'darwin', uid: 501 })
const BOTH = [{ pid: 77, name: 'bun', cwd: '/home-a/work', args: 'bun x.ts' }, { pid: 78, name: 'zsh', cwd: '/home-a', args: '-zsh' }]

describe('processesInFolders as a Mac reads them', () => {
  beforeEach(() => { ran.length = 0; lsof = { code: 0, out: ME + FOUND }; ps = { code: 0, out: '   77 bun x.ts\n   78 -zsh\n' }; for (const k of ['WALNUT_LSOF_PROGRAM', 'WALNUT_PS_PROGRAM', 'WALNUT_REHEARSAL_OFFLINE']) vi.stubEnv(k, undefined as unknown as string) })
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
  it('red: runs /usr/sbin/lsof and /bin/ps whatever the search path, and names each process under the folder, one lsof could not stat too', async () => {
    expect(await asMac()).toEqual(BOTH)
    expect(ran.map((r) => r.cmd)).toEqual(['/usr/sbin/lsof', '/bin/ps'])
  })
  it('red: lsof exiting 1 with its list is that list (it exits 1 for a file it could not look at, as under a sandbox)', async () => {
    lsof.code = 1
    expect(await asMac()).toEqual(BOTH)
    lsof.out = ME
    expect(await asMac()).toEqual([])
  })
  it('red: an answer without this process itself is no list, whatever the exit code: it throws, so the switch stops', async () => {
    for (const bad of [{ code: 0, out: '' }, { code: 1, out: '' }, { code: 0, out: FOUND }, { code: 1, out: FOUND }]) { lsof = bad; await expect(asMac(), JSON.stringify(bad)).rejects.toThrow(/lsof could not list .*this process is not in its list/) }
    lsof = { code: null, out: ME + FOUND }
    await expect(asMac(), 'cut off by its time limit, or never ran').rejects.toThrow(/lsof could not list/)
  })
  it('red: a process ps does not name that still runs is unknown, so it throws; one that ended is fine', async () => {
    ps = { code: 1, out: '   77 bun x.ts\n' }
    vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }) })
    expect((await asMac()).map((p) => p.args)).toEqual(['bun x.ts', ''])
    vi.spyOn(process, 'kill').mockImplementation(() => true)
    await expect(asMac()).rejects.toThrow(/ps named no command line of 78 \(zsh\)/)
  })
  it('a rehearsal\'s stand-in for a Mac reads them the same way, with the programs it names; outside a rehearsal the names change nothing', async () => {
    vi.stubEnv('WALNUT_LSOF_PROGRAM', '/r/psbin/lsof'); vi.stubEnv('WALNUT_PS_PROGRAM', '/r/psbin/ps'); vi.stubEnv('WALNUT_REHEARSAL_OFFLINE', '1')
    expect(await processesInFolders(['/home-a'])).toHaveLength(2)
    expect(ran.map((r) => r.cmd)).toEqual(['/r/psbin/lsof', '/r/psbin/ps'])
    vi.stubEnv('WALNUT_REHEARSAL_OFFLINE', undefined as unknown as string)
    expect(await asMac()).toHaveLength(2)
    expect(ran[2]!.cmd).toBe('/usr/sbin/lsof')
  })
})
