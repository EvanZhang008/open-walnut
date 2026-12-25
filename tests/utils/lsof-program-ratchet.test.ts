/**
 * Every `lsof` that src runs is asked for by lsofProgram (src/utils/lsof-program.ts): on a Mac it is /usr/sbin/lsof, and a server's PATH
 * need not hold /usr/sbin (leader switch run 3c7e5e on a Mac: the switch back found no `lsof` and refused).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { lsofProgram } from '../../src/utils/lsof-program.js'
import { createPortScanner, type PortScanIo } from '../../src/providers/port-scan-core.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const files = (dir: string): string[] => fs.readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : files(path.join(dir, e.name))) : /\.(ts|mts|mjs)$/.test(e.name) && !/\.test\./.test(e.name) ? [path.join(dir, e.name)] : []))
/** A bare name as a call's program (its first argument, or an argument list's first word), or kept in a constant. */
const BARE = /(?:\(|\bconst\s+\w+\s*=)\s*['"`]lsof['"`]\s*(?:,|;|$)|\[\s*['"`]lsof['"`]\s*,\s*(?:['"`]-|\.\.\.)/m
/** Lines of shell text that run it with no /usr/sbin on that line or the two before it (a PATH that adds it). */
const inShell = (text: string): string[] => {
  const lines = text.split('\n')
  return lines.filter((l, i) => /\blsof -[-A-Za-z]/.test(l) && !/^\s*(?:\*|\/\/|\/\*)/.test(l) && !lines.slice(Math.max(0, i - 2), i + 1).some((x) => x.includes('/usr/sbin'))).map((l) => l.trim().slice(0, 120))
}
/** Words that name the command to a person or an agent; nothing runs them. */
const WORDS_ONLY = ['src/ops/host-exec-answers.ts', 'src/providers/pattern-kill-guard-hook.ts']

describe('lsof is named by its path on a Mac', () => {
  it('red: no call in src or packages names a bare lsof', () => {
    for (const x of ["run('lsof', ['-a'])", "Bun.spawn(['lsof', '-a'])", "const LSOF = 'lsof'\n"]) expect(BARE.test(x), x).toBe(true)
    for (const x of ["{ source: 'lsof' }", "['lsof', 'proc'].includes(x)"]) expect(BARE.test(x), x).toBe(false)
    expect([...files('src'), ...files('packages')].filter((f) => BARE.test(fs.readFileSync(path.join(REPO, f), 'utf8')))).toEqual([])
  })
  it('red: shell text that runs it puts /usr/sbin on its PATH', () => {
    expect(inShell("x = 'd=$(lsof -a -p 1)'")).toHaveLength(1)
    const found = [...files('src'), ...files('packages')].filter((f) => !WORDS_ONLY.includes(f)).flatMap((f) => inShell(fs.readFileSync(path.join(REPO, f), 'utf8')).map((l) => `${f}: ${l}`))
    expect(found).toEqual([])
  })
  it('is /usr/sbin/lsof on a Mac, the bare name elsewhere, and the rehearsal\'s own when it names one by an absolute path', () => {
    expect(lsofProgram({}, 'darwin')).toBe('/usr/sbin/lsof')
    expect(lsofProgram({}, 'linux')).toBe('lsof')
    expect(lsofProgram({ WALNUT_LSOF_PROGRAM: '/r/psbin/lsof' }, 'darwin')).toBe('/r/psbin/lsof')
    expect(lsofProgram({ WALNUT_LSOF_PROGRAM: 'lsof' }, 'darwin')).toBe('/usr/sbin/lsof')
  })
  it('the port scan, which imports nothing of Walnut, names the same one', async () => {
    const ran: string[] = []
    const io = { platform: 'darwin', now: () => 0, run: async (cmd: string) => { ran.push(cmd); return '' }, readFile: async () => null, readdir: async () => null, readlink: async () => null, probe: async () => 'unknown' } as unknown as PortScanIo
    await createPortScanner(io).scan({} as never).catch(() => null)
    expect(ran).toContain('/usr/sbin/lsof')
  })
})
