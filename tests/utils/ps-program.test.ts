import { describe, expect, it } from 'vitest'
import { psFolderFirst, psProgram, psProgramOr } from '../../src/utils/ps-program.js'
import { processStart } from '../../src/providers/detached-registry.js'
import fs from 'node:fs'
import path from 'node:path'

describe('psProgram', () => {
  it('is /bin/ps unless WALNUT_PS_PROGRAM names an absolute path', () => {
    expect(psProgram({})).toBe('/bin/ps')
    expect(psProgram({ WALNUT_PS_PROGRAM: '' })).toBe('/bin/ps')
    expect(psProgram({ WALNUT_PS_PROGRAM: 'ps' })).toBe('/bin/ps')
    expect(psProgram({ WALNUT_PS_PROGRAM: '/private/tmp/wrb-1/bin/ps' })).toBe('/private/tmp/wrb-1/bin/ps')
  })
  it('psFolderFirst puts the override\'s folder first on a PATH, once, and changes nothing without it', () => {
    expect(psFolderFirst('/usr/local/bin:/usr/bin:/bin', {})).toBe('/usr/local/bin:/usr/bin:/bin')
    expect(psFolderFirst('/usr/bin:/r/psbin:/bin', { WALNUT_PS_PROGRAM: '/r/psbin/ps' })).toBe('/r/psbin:/usr/bin:/bin')
    expect(psFolderFirst('', { WALNUT_PS_PROGRAM: '/r/psbin/ps' })).toBe('/r/psbin')
  })
})

describe('psProgramOr: a caller that ran a bare ps keeps it while WALNUT_PS_PROGRAM is unset', () => {
  it('is the fallback exactly, or the override', () => {
    expect(psProgramOr('ps', {})).toBe('ps')
    expect(psProgramOr('ps', { WALNUT_PS_PROGRAM: 'rel/ps' })).toBe('ps')
    expect(psProgramOr('ps', { WALNUT_PS_PROGRAM: '/r/psbin/ps' })).toBe('/r/psbin/ps')
  })
  it('detached-registry processStart runs the bare ps on PATH=/bin:/usr/bin, as before, when it is unset', async () => {
    const saved = process.env.WALNUT_PS_PROGRAM
    delete process.env.WALNUT_PS_PROGRAM
    try {
      let file = ''
      let env: NodeJS.ProcessEnv | undefined
      await processStart(4242, { execFile: ((f: string, _a: string[], o: { env?: NodeJS.ProcessEnv }, cb: (e: null, out: string) => void) => { file = f; env = o.env; cb(null, 'Sat Dec  6 01:02:03 2026\n') }) as never })
      expect(file).toBe('ps')
      expect(env?.PATH).toBe('/bin:/usr/bin')
    } finally { if (saved === undefined) delete process.env.WALNUT_PS_PROGRAM; else process.env.WALNUT_PS_PROGRAM = saved }
  })
  it('host-exec-group spawns the same bare ps as before when it is unset (its group read)', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/providers/host-exec-group.ts'), 'utf8')
    expect(src).toContain("o.spawn(psProgramOr('ps'), ['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'lstart=', '-o', 'command='], { stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: '/bin:/usr/bin', LC_ALL: 'C' } })")
  })
})
