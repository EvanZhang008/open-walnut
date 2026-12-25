/** Linux's reading of the processes in a folder: one whose folder may not be read is given back unread, never taken as gone. */
import fs from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { processesInFolders } from '../../src/lib/home-processes.js'

/** pid -> its account, its folder (an error code when it cannot be read). */
const PROCS: Record<string, { uid: number; cwd: string }> = {
  77: { uid: 501, cwd: '/home-a/work' },
  78: { uid: 501, cwd: 'EACCES' },
  80: { uid: 0, cwd: 'EACCES' },
  81: { uid: 501, cwd: 'ENOENT' },
  82: { uid: 501, cwd: '/elsewhere' },
}
const at = (p: unknown) => { const [, , pid, what] = String(p).split('/'); return { p: PROCS[pid!]!, pid, what } }

describe('processesInFolders on Linux', () => {
  afterEach(() => { vi.restoreAllMocks() })
  it('red: a process of this account whose folder is refused is unread; another account\'s and an ended one are left out', async () => {
    vi.spyOn(fs, 'readdir').mockResolvedValue([...Object.keys(PROCS), 'self'] as never)
    vi.spyOn(fs, 'stat').mockImplementation(async (p) => ({ uid: at(p).p.uid }) as never)
    vi.spyOn(fs, 'readlink').mockImplementation(async (p) => { const { cwd } = at(p).p; if (/^E/.test(cwd)) throw Object.assign(new Error(cwd), { code: cwd }); return cwd as never })
    vi.spyOn(fs, 'readFile').mockImplementation(async (p) => { const { pid, what } = at(p); return (what === 'comm' ? 'bun\n' : `bun\0${pid}.ts\0`) as never })
    expect(await processesInFolders(['/home-a'], { platform: 'linux', uid: 501 })).toEqual([
      { pid: 77, name: 'bun', cwd: '/home-a/work', args: 'bun 77.ts' },
      { pid: 78, name: 'bun', cwd: '', args: 'bun 78.ts', unread: true },
    ])
  })
})
