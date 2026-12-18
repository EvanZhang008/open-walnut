/**
 * Ratchet for "every call at host_exec's caps waits in the line" (src/core/hosts/host-exec-line.ts;
 * 2026-12-18: whichever waiting call looked first took a freed place, and one task's subagents were
 * refused 810 times in a day). A new place in the caps of host-exec-slots.ts is taken only by
 * waitInLine. An op that shares these caps and asks placeFor or capReached itself, or writes a
 * place into `running`, would skip the line: it fails here.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const SRC = path.join(ROOT, 'src')
/** The two modules that own the places: the caps and the line. */
const OWNERS = new Set(['src/core/hosts/host-exec-slots.ts', 'src/core/hosts/host-exec-line.ts'])
/** What takes or counts a place outside the line. */
const RAW = ['placeFor', 'capReached', 'onPlaceFreed']

function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

/** The names a file imports from host-exec-slots, or null when it imports nothing from it. */
function slotImports(src: string): string[] | null {
  const names: string[] = []
  let found = false
  for (const m of src.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"][^'"]*host-exec-slots(?:\.js)?['"]/g)) {
    found = true
    names.push(...m[1].split(',').map((n) => n.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0]).filter(Boolean))
  }
  if (/import\(\s*['"][^'"]*host-exec-slots(?:\.js)?['"]\s*\)/.test(src)) found = true
  return found ? names : null
}

describe('host_exec\'s places are taken only in the line', () => {
  const users = sources(SRC)
    .map((f) => ({ rel: path.relative(ROOT, f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }))
    .filter((f) => !OWNERS.has(f.rel))
    .map((f) => ({ ...f, names: slotImports(f.src) }))
    .filter((f): f is { rel: string; src: string; names: string[] } => f.names !== null)

  it('finds the modules that use the places', () => {
    expect(users.map((u) => u.rel)).toEqual(expect.arrayContaining(['src/core/hosts/host-exec.ts']))
  })

  it.each(users.map((u) => [u.rel, u] as const))('%s never takes a place beside the line', (_rel, u) => {
    for (const name of RAW) expect(u.names, `${u.rel} imports ${name}: take a place with waitInLine (host-exec-line.ts)`).not.toContain(name)
    // `running` may be read (a look at the host's list frees what ended), never written.
    if (u.names.includes('running')) expect(u.src, `${u.rel} writes a place into running: use waitInLine, confirmPlace or adoptRun`).not.toMatch(/\brunning\.set\(/)
  })

  it('host_exec takes its places in the line', () => {
    const src = fs.readFileSync(path.join(SRC, 'core/hosts/host-exec.ts'), 'utf8')
    expect(src).toMatch(/\bwaitInLine\(/)
  })

  it('the line takes a place only after placeInLine said it is this call\'s turn', () => {
    const src = fs.readFileSync(path.join(SRC, 'core/hosts/host-exec-line.ts'), 'utf8')
    // One new place is written, in waitInLine, right after placeInLine.
    expect(src.match(/\brunning\.set\(/g)).toHaveLength(1)
    expect(src.match(/\bplaceFor\(/g)).toHaveLength(1)
    expect(src).toMatch(/const place = placeInLine\(ticket[\s\S]{0,400}running\.set\(c\.jobId/)
  })
})
