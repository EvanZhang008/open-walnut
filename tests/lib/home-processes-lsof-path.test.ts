/** The Mac's reading of the processes in a folder finds lsof by its path: run 3c7e5e's switch back ran with a search path that had no /usr/sbin. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ran: { cmd: string; args: string[]; timeout: number }[] = []
/** How long each read takes, by the fake clock. */
let takes = 0
const ME = `p${process.pid}\ncbun\nn/elsewhere\n`
const FOUND = 'p77\ncbun\nn/home-a/work\np78\nczsh\nn/home-a (stat: Operation not permitted)\np79\nczsh\nn/elsewhere\n'
const PS = `${process.pid} 501 S bun me\n   77 501 S+ bun x.ts\n   78 501 Ss -zsh\n   79 501 S -zsh\n   80 0 Ss root's\n   81 501 Z <defunct>\n`
let lsof: { code: number | null; out: string }
let ps: { code: number | null; out: string }
let later: string | undefined
vi.mock('../../src/lib/spawn-off-thread.js', async (orig) => ({
  ...(await orig<object>()),
  execFile: (cmd: string, args: string[], o: { timeout: number }, done: (e: Error | null, out: string) => void) => {
    ran.push({ cmd, args, timeout: o.timeout }); if (takes) vi.setSystemTime(Date.now() + takes)
    const a = args.includes('cwd') ? lsof : later !== undefined && ran.some((r) => r.args.includes('cwd')) ? { code: 0, out: later } : ps
    done(a.code === 0 ? null : Object.assign(new Error('it was not found'), { code: a.code ?? 'ENOENT' }), a.out)
  },
}))
const { processesInFolders } = await import('../../src/lib/home-processes.js')
const asMac = (home = '/home-a') => processesInFolders([home], { platform: 'darwin', uid: 501 })
const BOTH = [{ pid: 77, name: 'bun', cwd: '/home-a/work', args: 'bun x.ts' }, { pid: 78, name: 'zsh', cwd: '/home-a', args: '-zsh' }]

describe('processesInFolders as a Mac reads them', () => {
  beforeEach(() => {
    ran.length = 0; lsof = { code: 0, out: ME + FOUND }; ps = { code: 0, out: PS }; later = undefined
    for (const k of ['WALNUT_LSOF_PROGRAM', 'WALNUT_PS_PROGRAM', 'WALNUT_REHEARSAL_OFFLINE']) vi.stubEnv(k, undefined as unknown as string)
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
  it('red: runs /usr/sbin/lsof and /bin/ps whatever the search path, and names each process under the folder', async () => {
    expect(await asMac()).toEqual(BOTH)
    expect(ran.map((r) => r.cmd)).toEqual(['/bin/ps', '/usr/sbin/lsof', '/bin/ps'])
  })
  it('red: lsof exiting 1 with its list is that list', async () => {
    lsof.code = 1
    expect(await asMac()).toEqual(BOTH)
  })
  it.each([
    ['an error where its folder goes', FOUND.replace('n/home-a/work', 'ncwd|rtd info error: Operation not permitted')],
    ['no line of its own', FOUND.replace('p77\ncbun\nn/home-a/work\n', '')],
  ])('red: a process lsof was refused (%s) is given back unread, never left out, whatever the exit code', async (_w, out) => {
    for (const code of [0, 1]) {
      lsof = { code, out: ME + out }
      expect(await asMac()).toEqual([{ pid: 77, name: 'bun', cwd: '', args: 'bun x.ts', unread: true }, BOTH[1]])
    }
    for (const gone of [PS.replace(/.* bun x\.ts\n/, ''), PS.replace('77 501 S+', '77 501 Z')]) { ran.length = 0; later = gone; expect(await asMac(), 'it ended meanwhile, or is ending').toEqual([BOTH[1]]) }
  })
  it('a process that ended before the second ps is not in the folder any more: the lsof that looked is one, started in the server\'s own folder', async () => {
    lsof.out = `${ME}${FOUND}p90\nclsof\nn/home-a\n`
    expect(await asMac()).toEqual(BOTH)
  })
  it('red: one that started after ps first looked and lsof was refused is unread too', async () => {
    ps.out = PS.replace(/.* bun x\.ts\n/, ''); later = PS
    lsof.out = ME + FOUND.replace('n/home-a/work', 'ncwd|rtd info error: Operation not permitted')
    expect(await asMac()).toEqual([{ pid: 77, name: 'bun', cwd: '', args: 'bun x.ts', unread: true }, BOTH[1]])
  })
  it('red: the whole scan has one time limit, so three slow reads never add up', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); takes = 20_000
    try { await asMac() } finally { takes = 0; vi.useRealTimers() }
    expect(ran.map((r) => r.timeout)).toEqual([60_000, 40_000, 20_000])
  })
  it('red: an answer without this process\'s own folder is no list, whatever the exit code: it throws, so the switch stops', async () => {
    const mute = ME.replace('n/elsewhere', 'ncwd|rtd info error: Operation not permitted')
    for (const bad of [{ code: 0, out: '' }, { code: 1, out: '' }, { code: 0, out: FOUND }, { code: 1, out: mute + FOUND }]) { lsof = bad; await expect(asMac(), JSON.stringify(bad)).rejects.toThrow(/lsof could not list .*this process is not in its list/) }
    lsof = { code: null, out: ME + FOUND }
    await expect(asMac(), 'cut off by its time limit, or never ran').rejects.toThrow(/lsof could not list/)
  })
  it('red: a ps that lists nothing, or not this process, is no list either', async () => {
    for (const bad of [{ code: 1, out: '' }, { code: 0, out: '   77 501 S bun x.ts\n' }, { code: null, out: PS }]) { ps = bad; await expect(asMac(), JSON.stringify(bad)).rejects.toThrow(/ps could not list the processes/) }
  })
  it('a folder lsof prints with escapes is that folder, and one whose name only looks like lsof\'s note is another', async () => {
    lsof.out = `${ME}p77\ncbun\nn/caf\\xc3\\xa9/a\\nb\\x5cc\n`
    expect((await asMac('/caf\u00e9')).filter((p) => !p.unread).map((p) => p.cwd)).toEqual(['/caf\u00e9/a\nb\\c'])
    lsof.out = `${ME}p77\ncbun\nn/home-a (old: copy)\n`
    expect((await asMac()).filter((p) => !p.unread)).toEqual([])
  })
  it('a rehearsal\'s stand-in for a Mac reads them the same way, with the programs it names; outside a rehearsal the lsof it names is ignored', async () => {
    vi.stubEnv('WALNUT_LSOF_PROGRAM', '/r/psbin/lsof'); vi.stubEnv('WALNUT_PS_PROGRAM', '/r/psbin/ps'); vi.stubEnv('WALNUT_REHEARSAL_OFFLINE', '1')
    expect(await processesInFolders(['/home-a'], { uid: 501 })).toEqual(BOTH)
    expect(ran.map((r) => r.cmd)).toEqual(['/r/psbin/ps', '/r/psbin/lsof', '/r/psbin/ps'])
    vi.stubEnv('WALNUT_REHEARSAL_OFFLINE', undefined as unknown as string)
    expect(await asMac()).toEqual(BOTH)
    expect(ran[4]!.cmd).toBe('/usr/sbin/lsof')
  })
})
