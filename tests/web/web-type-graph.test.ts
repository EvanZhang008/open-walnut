/**
 * Guard: the web console's type check reads only the server files it needs.
 *
 * `tsc -p web/tsconfig.json` checks every file web/src reaches, type imports too: `import type` and
 * `import('./x.js').Name` are erased from the page but not from the check. When such an import in a
 * shared file (src/core/types.ts, user-status.ts, org/*) leads to a module that runs the server, each
 * web check reads thousands of server files and takes minutes; with those types in leaf files it
 * reads a few hundred. One import of a server module from a shared file brings all of it back.
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const ROOT = resolve(__dirname, '../..')
const WEB = join(ROOT, 'web')
/** The most server files the check may reach. Raise it only for files the console really shares, such as thread-said.ts (the shared card view asks it), core/pods/types.ts and pods/protocol.ts (a task's row, the settings and the pods API use their types). */
const CEILING = 361 // Includes lib/room-wait-words.ts: a task's status, its queue and the tools that sent a message say in the same words why it waits for room. Includes org/ack-of-answered.ts: the page and the server ask one judge whether a question has his answer before an Acknowledge of it goes. Includes pressed-button.ts: the page marks the options he ticked together by the server's own reading of them. Includes org/kept-served.ts: the parts of a Request ask the core what the store keeps of its answers. Includes report-written.ts: when each sentence of a report was written, for every page and tool that shows a status. Includes answer-tag.ts: the page, the server and the agent's instructions share one mark of an answer. Includes send-retry.ts: what one send tried twice is, in one place for letters, answers and asks. Includes card-react.ts and history-reactions.ts: a live reply puts its emoji on the user's row by the history's own rule. Includes org/decision-ack.ts and card-answer.ts: the page and the server recognize an Acknowledge by the same text.
/** Shared files that import a server builtin and cannot be split, with why. Empty: none is needed. */
const ALLOWED: Record<string, string> = {}

const FIX = "move the type (or plain constant) it needs to a leaf file with no server import, such as src/core/sessions/task-record-types.ts, re-export it from the module it came from, and import the leaf here"
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(['"])([^'"\n]+)\1/gm
const BUILTIN = /^(?:node:|bun:)?(?:fs|fs\/promises|child_process|net|http|https|worker_threads|sqlite)$/

const aliases: Record<string, string[]> = JSON.parse(readFileSync(join(WEB, 'tsconfig.json'), 'utf8')).compilerOptions.paths

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules') return []
    if (e.isDirectory()) return sources(join(dir, e.name))
    return /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []
  })
}

const found = new Map<string, string | null>()
/** The source file a specifier names, by web/tsconfig.json's paths; null for a package or an asset. */
function target(from: string, spec: string): string | null {
  const base = spec.startsWith('.') ? resolve(dirname(from), spec)
    : aliases[spec] ? resolve(WEB, aliases[spec][0]!)
      : spec.startsWith('@/') ? join(WEB, 'src', spec.slice(2)) : null
  if (base === null) return null
  if (!found.has(base)) {
    const stem = base.replace(/\.jsx?$/, '')
    const names = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.d.ts`, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]
    found.set(base, names.find((f) => /\.tsx?$/.test(f) && existsSync(f)) ?? null)
  }
  return found.get(base)!
}

const name = (file: string) => relative(ROOT, file).split('\\').join('/')
const isServer = (file: string) => name(file).startsWith('src/')

/** Every file the check reads, nearest first, each with the file that first led to it. */
function walk(): { from: Map<string, string | null>; builtins: Map<string, string> } {
  const from = new Map<string, string | null>(sources(join(WEB, 'src')).map((f) => [f, null]))
  const builtins = new Map<string, string>()
  // A Map walks the keys added while it is walked: breadth first, so `from` holds shortest paths.
  for (const file of from.keys()) {
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) {
      if (BUILTIN.test(m[2]!) && isServer(file)) builtins.set(file, m[2]!)
      const next = target(file, m[2]!)
      if (next && !from.has(next)) from.set(next, file)
    }
  }
  return { from, builtins }
}

function pathTo(file: string, from: Map<string, string | null>): string {
  const steps: string[] = []
  for (let f: string | null = file; f; f = from.get(f) ?? null) steps.unshift(name(f))
  return steps.join('\n    -> ')
}

/** The smallest branch of the walk that holds `size` server files, else the largest: where they came in. */
function branchOf(size: number, from: Map<string, string | null>): string {
  const held = new Map<string, number>()
  for (const file of [...from.keys()].reverse()) {
    const own = (held.get(file) ?? 0) + (isServer(file) ? 1 : 0)
    held.set(file, own)
    const parent = from.get(file)
    if (parent) held.set(parent, (held.get(parent) ?? 0) + own)
  }
  const branches = [...held].filter(([f]) => isServer(f)).sort((a, b) => a[1] - b[1])
  const [file, count] = branches.find(([, n]) => n >= size) ?? branches.at(-1)!
  return `${pathTo(file, from)}  (${count} files)`
}

describe('the web type check stays off the server', () => {
  const { from, builtins } = walk()
  const server = [...from.keys()].filter(isServer)

  it('the walk follows aliases, type imports and inline import types', () => {
    expect(server.map(name)).toEqual(expect.arrayContaining([
      'src/core/types.ts', // an alias of web/tsconfig.json
      'src/core/sessions/status-thread-types.ts', // `import type` in user-status.ts
      'src/core/sessions/task-record-types.ts', // only `import('...').Name` in types.ts
    ]))
  })

  it('no server file it reaches imports a server builtin', () => {
    const bad = [...builtins].filter(([f]) => !(name(f) in ALLOWED))
      .map(([f, builtin]) => `web/ type-checks ${name(f)}, which imports ${builtin}:\n    ${pathTo(f, from)}`)
    // The nearest few name the import to fix: the rest came in behind them.
    expect(bad.slice(0, 3), `${bad.length} server modules in the web type check. At the last shared file of the path, ${FIX}.`).toEqual([])
    expect(Object.keys(ALLOWED).filter((f) => !builtins.has(join(ROOT, f))), 'no longer reached, or imports none: take it off ALLOWED').toEqual([])
  })

  it(`it reaches at most ${CEILING} server files`, () => {
    const over = server.length - CEILING
    expect(server.length, over > 0 ? `${over} server files too many in the web type check. Most came in through:\n    ${branchOf(over, from)}\nWhere it needs only a type, ${FIX}.` : '').toBeLessThanOrEqual(CEILING)
  })
})
