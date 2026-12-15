/**
 * Every way a process runs Walnut's program file is listed in src/core/long-lived-program-children.ts,
 * and each one that can outlive a deploy names the code that moves it to the new build.
 *
 * 2026-12-14: a deploy replaces `<daemon dir>/bin/walnut-core`; idle sessions' `walnut mcp-server`
 * processes held 5 deleted builds on the Mac (0.76 GB) and a 2-day-old plugin worker held one on
 * clouddev, because only a turn end restarted an old server and nothing restarted an adopted job.
 * A new keyword, daemon program or mount fails here until it says how it ends or moves.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PROGRAM_CHILDREN } from '../../src/core/long-lived-program-children.js'
import { quotedStrings } from '../helpers/source-literals.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const listed = new Map(PROGRAM_CHILDREN.map((c) => [c.id, c]))

const stripComments = (text: string) => text.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n')
let srcCache: string[] | null = null
/** Every .ts file under src/, comment lines left out. */
function srcCode(): string[] {
  if (srcCache) return srcCache
  const out: string[] = []
  const walk = (dir: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.name.endsWith('.ts')) out.push(stripComments(fs.readFileSync(full, 'utf8')))
    }
  }
  walk(path.join(ROOT, 'src'))
  return (srcCache = out)
}

/** The keywords runWalnutCli dispatches on before the gateway's tools (`if (argv[0] === '<kw>')`). */
function cliKeywords(): string[] {
  const src = read('src/providers/wn-cli.ts')
  const start = src.indexOf('export async function runWalnutCli(')
  expect(start).toBeGreaterThan(0)
  const body = src.slice(start, src.indexOf('\n}\n', start))
  return [...new Set([...body.matchAll(/argv\[0\] === '([^']+)'/g)].map((m) => m[1]!))]
}

/** What a host's Walnut server starts from its own program (`walnutCliArgv.slice(1), '<arg>'...`). */
function daemonPrograms(): string[] {
  const src = read('src/providers/daemon-standalone.ts')
  return [...src.matchAll(/\.\.\.walnutCliArgv\.slice\(1\),\s*((?:'[^']+'(?:,\s*)?)+)\]/g)]
    .map((m) => quotedStrings(m[1]!).join(' '))
}

/** Functions that build a Walnut MCP mount for a Claude Code process. */
function mounts(): string[] {
  const found = new Set<string>()
  for (const rel of ['src/core/sessions/walnut-mcp-mount.ts', 'src/core/sessions/profiles.ts']) {
    const text = read(rel)
    for (const m of text.matchAll(/export function (\w+)\([^)]*\)\s*:\s*(SessionMcpServer|SessionProfile)\s*\{/g)) {
      // A mount names a command to run; a persona profile (a prompt) names none.
      const body = text.slice(m.index!, text.indexOf('\n}\n', m.index!))
      if (/\bcommand\s*:/.test(body)) found.add(m[1]!)
    }
  }
  return [...found]
}

describe('long-lived processes that run Walnut\'s program file', () => {
  it('every walnut CLI keyword is listed', () => {
    const kws = cliKeywords()
    expect(kws).toContain('mcp-server')
    expect(kws).toContain('plugin-job')
    expect(kws.filter((k) => !listed.has(`cli:${k}`))).toEqual([])
  })

  it('every program a host\'s Walnut server starts from its own file is listed', () => {
    const progs = daemonPrograms()
    expect(progs).toContain('walnut plugin-job')
    expect(progs).toContain('--wait-matcher')
    expect(progs.filter((p) => !listed.has(`program:${p}`))).toEqual([])
  })

  it('every Walnut MCP mount builder is listed', () => {
    const ms = mounts()
    expect(ms).toContain('hostWalnutMcpServer')
    expect(ms).toContain('walnutMcpProfile')
    expect(ms.filter((m) => !listed.has(`mount:${m}`))).toEqual([])
  })

  it('each one that outlives a deploy names a function defined in its file and called in src', () => {
    for (const c of PROGRAM_CHILDREN) {
      if (c.lifetime.kind === 'call') continue
      const { file, fn } = c.lifetime.movesBy
      expect(fn, c.id).toMatch(/^\w+$/)
      // Comments do not count: only code lines.
      const code = stripComments(read(file))
      expect(code, `${c.id}: ${fn} defined in ${file}`).toMatch(new RegExp(`^\\s*(?:export\\s+)?(?:async\\s+)?(?:function\\s+)?${fn}\\s*\\(`, 'm'))
      const calls = srcCode().reduce((n, text) => n + text.split(new RegExp(`\\b${fn}\\(`)).length - 1, 0)
      expect(calls, `${c.id}: ${fn} is defined and called somewhere in src/`).toBeGreaterThanOrEqual(2)
    }
  })

  it('lists nothing that is not there', () => {
    const real = new Set([...cliKeywords().map((k) => `cli:${k}`), ...daemonPrograms().map((p) => `program:${p}`), ...mounts().map((m) => `mount:${m}`)])
    expect(PROGRAM_CHILDREN.map((c) => c.id).filter((id) => !real.has(id))).toEqual([])
  })
})
