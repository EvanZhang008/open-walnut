/**
 * The routes an op reaches and what a host's follower does with each, for the decision-table
 * guards (tests/replica/away-op-decisions.test.ts, away-op-decisions-routes.test.ts).
 */
import { listOps } from '../../src/ops/index.js'
import { classify } from '../../src/replica/route-table.js'

export type Op = ReturnType<typeof listOps>[number]

/** The route-table answers a follower gives this host's own call. */
export const ANSWERED = new Set(['read', 'host-write', 'note-write'])

/**
 * Each call of an op's handler: its method and the path as written, every `${...}` read as one
 * segment `x` (a nested template included, which routesOf's pattern stops at), or null for a path
 * whose start is no literal (a variable).
 */
export function handlerCalls(op: Op): Array<[method: string, path: string | null]> {
  const src = op.handler?.toString() ?? ''
  const out: Array<[string, string | null]> = []
  for (const m of src.matchAll(/call\(\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`]\s*,\s*/g)) {
    let i = m.index! + m[0].length
    const quote = src[i]
    if (quote !== '`' && quote !== '\'' && quote !== '"') { out.push([m[1]!, null]); continue }
    let text = ''
    for (i++; i < src.length && src[i] !== quote; i++) {
      if (quote === '`' && src[i] === '$' && src[i + 1] === '{') {
        // Over the expression, its own strings and templates included, to the brace that closes it.
        let depth = 1
        for (i += 2; i < src.length && depth > 0; i++) { if (src[i] === '{') depth++; else if (src[i] === '}') depth-- }
        i--
        // A whole segment; an expression after one (`/transcript${q}`) puts on a query, no part of the path.
        if (text.endsWith('/')) text += 'x'
      } else text += src[i]
    }
    out.push([m[1]!, text.startsWith('/') ? text : null])
  }
  return out
}

/** The routes an op reaches: its binding and the literal paths its handler calls (method, path under /api). */
export function routesOf(op: Op): Array<[string, string]> {
  const out: Array<[string, string]> = []
  const full = (p: string) => (p.startsWith('/api/') ? p : `/api/v1${p.startsWith('/') ? p : `/${p}`}`).split('?')[0]!
  if (op.bind) out.push([op.bind.method, full(op.bind.path)])
  if (op.handler) {
    const re = /call\(\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`]\s*,\s*(['"`])(\/[^'"`]*)\2/g
    for (const m of op.handler.toString().matchAll(re)) out.push([m[1]!, full(m[3]!.replace(/\$\{[^}]*\}/g, 'x'))])
  }
  return out
}

/** A handler that calls a path it builds (`${path}`, a variable): its routes are not all known here. */
export function buildsPaths(op: Op): boolean {
  const calls = op.handler?.toString().match(/call\(\s*['"`](?:GET|POST|PUT|PATCH|DELETE)['"`]\s*,\s*[^)]{2}/g) ?? []
  return calls.some((c) => !/,\s*['"`]\/$/.test(c))
}

/** What the follower does with one route for this host's own call. */
export function awayOf(method: string, p: string): string {
  const d = classify(method, p) as { away: string; row?: { localAway?: string } }
  return d.row?.localAway ?? d.away
}

/** Whether the table answers the route here (not needs_leader). */
export function tableAnswers(method: string, p: string): boolean {
  const a = awayOf(method, p)
  return ANSWERED.has(a) || a.startsWith('queue:')
}
