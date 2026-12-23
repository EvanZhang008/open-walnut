/**
 * Which routes refuse on every replica in their own handler, read from the code: the route table
 * answers them here (`read`), and the handler then says it cannot (`primary_only`, `needs_leader`,
 * ...). 2026-12: a session's thread_get read "answered on this host's copies" in the decision table
 * while its handler refused every one, because the guard looked at the table's rows alone.
 *
 * A handler refuses when it tests isFollower() and answers a refusal there, on that line or in the
 * block the line opens, or calls (or is given, as a middleware) a function of its own file that does;
 * a `router.use` that does refuses every route of its file. A handler that answers part of its calls and refuses the rest
 * counts too: that part has to be stated.
 */
import fs from 'node:fs'
import path from 'node:path'
import { patternMatches } from '../../src/replica/route-table.js'

const ROUTES = path.resolve(import.meta.dirname, '../../src/web/routes')
/** A router web/server.ts mounts under no path of its own that this reads: the v1 surface, or /api itself. */
const DEFAULT_MOUNTS = ['/api/v1', '/api']

/** Where web/server.ts mounts the routers of one route file, by the names the file exports. */
function mountsOf(server: string, src: string): string[] {
  const names = [...src.matchAll(/export (?:const|function|async function) (\w+)/g)].map((m) => m[1]!)
  const own = [...server.matchAll(/app\.use\('(\/api\/[^']*)',([^\n]*)/g)]
    .filter((m) => names.some((n) => new RegExp(`\\b${n}\\b`).test(m[2]!))).map((m) => m[1]!)
  return own.length ? [...new Set(own)] : DEFAULT_MOUNTS
}

/** A refusal, as a route writes one: its code, its helper, or its status. */
const REFUSAL = String.raw`(?:primaryOnly\(|'primary_only'|'needs_leader'|NeedsLeaderError\(|'not_supported_cloud'|'vault_not_here'|'leader_only'|'not_here'|status\(50[13]\)|\(res, 50[13],)`
/** One line that asks the role and refuses. */
const REFUSES = new RegExp(String.raw`isFollower\(\)\)\s*(?:\{|return|throw)[^\n]*${REFUSAL}`)
/** A line that asks the role and opens a block: the refusal may stand on any line of it. */
const ASKS_ROLE = /^([ \t]*)if \((?![^\n]*!isFollower\(\))[^\n]*\bisFollower\(\)[^\n]*\) *\{[ \t]*$/gm

export interface RefusingRoute { method: string; patterns: string[]; file: string }

/** The text of a declaration that starts at `from`, to the line that closes it at the same indent. */
function blockAt(src: string, from: number, close: string): string {
  const indent = /[ \t]*$/.exec(src.slice(src.lastIndexOf('\n', from) + 1, from))![0]
  const end = src.indexOf(`\n${indent}${close}`, from)
  return src.slice(from, end < 0 ? undefined : end)
}

/** Whether this code refuses a replica. */
function refuses(code: string): boolean {
  if (REFUSES.test(code)) return true
  return [...code.matchAll(ASKS_ROLE)].some((m) => new RegExp(REFUSAL).test(blockAt(code, m.index! + m[1]!.length, '}')))
}

/** The refusing routes one file declares. */
export function refusingRoutesOf(src: string, file: string, mounts: readonly string[] = DEFAULT_MOUNTS): RefusingRoute[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  const helpers = [...code.matchAll(/(?:async )?function (\w+)\(/g)]
    .filter((m) => refuses(blockAt(code, m.index!, '}'))).map((m) => m[1]!)
  const calls = helpers.length ? new RegExp(`(?<!function )\\b(?:${helpers.join('|')})(?:\\(|, )`) : null
  const everyRoute = [...code.matchAll(/\b\w+\.use\((?!\s*')/g)].some((m) => refuses(blockAt(code, m.index!, '})')))
  const out: RefusingRoute[] = []
  for (const m of code.matchAll(/\b\w+\.(get|post|put|patch|delete)\(\s*'(\/[^']*)'/g)) {
    const body = blockAt(code, m.index!, '})')
    if (everyRoute || refuses(body) || calls?.test(body)) out.push({ method: m[1]!.toUpperCase(), patterns: mounts.map((mount) => `${mount}${m[2] === '/' ? '' : m[2]}`), file })
  }
  return out
}

/** Every route of src/web/routes that refuses on a replica. */
export function refusingRoutes(): RefusingRoute[] {
  const server = fs.readFileSync(path.join(ROUTES, '..', 'server.ts'), 'utf8')
  return fs.readdirSync(ROUTES).filter((f) => f.endsWith('.ts')).sort().flatMap((f) => {
    const src = fs.readFileSync(path.join(ROUTES, f), 'utf8')
    return refusingRoutesOf(src, `src/web/routes/${f}`, mountsOf(server, src))
  })
}

/** The refusing route a request lands on, or undefined. */
export function refusedBy(routes: readonly RefusingRoute[], method: string, p: string): RefusingRoute | undefined {
  return routes.find((r) => r.method === method && r.patterns.some((pattern) => patternMatches(pattern, p)))
}
