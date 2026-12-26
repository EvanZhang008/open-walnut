/**
 * Class guard: every op whose answer can carry the id of a reply request it opened is in the list a
 * host's process manager reads such answers by (opened-requests-core.ts REQUEST_OPENING_OPS). One that
 * is not leaves its request unknown on the asker's host until a slice names it, and an answer given in
 * between waits for the leader (2026-12-26: two of them, 17 minutes).
 *
 * Read from both ends: the op registry (an op that sends a message or starts a task), and every place
 * in the source that can open a request, each named here with the route it answers or why its answer
 * names none.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { listOps, type WalnutOp } from '../../src/ops/index.js'
import { REQUEST_OPENING_OPS, REQUEST_OPENING_PATHS } from '../../src/providers/opened-requests-core.js'

const ROOT = path.resolve(import.meta.dirname, '../..')

/** An op whose call reaches a route that opens a request: its binding, its named routes, or its handler. */
function opensOne(op: WalnutOp): boolean {
  const routes = [...(op.bind ? [op.bind] : []), ...(op.routes ?? [])].filter((r) => r.method === 'POST').map((r) => `/api/v1${r.path}`)
  if (routes.some((r) => REQUEST_OPENING_PATHS.test(r))) return true
  const src = op.handler ? String(op.handler) : ''
  return /\bstartTask\)?\(|["'`]\/messages["'`]|\/start[`"']/.test(src)
}

describe('every op that can open a reply request is read', () => {
  it('the registry\'s ops that send or start are the list, and nothing else is on it', () => {
    const found = listOps({ includeDeprecated: true }).filter(opensOne).map((o) => o.name)
    expect(found.length).toBeGreaterThanOrEqual(6)
    // `api` calls any route: it opens one by its path alone (REQUEST_OPENING_PATHS).
    const want = [...new Set([...found, 'api'])].sort()
    expect(Object.keys(REQUEST_OPENING_OPS).sort(), 'an op that can open a reply request: add it to REQUEST_OPENING_OPS with the names of its words').toEqual(want)
  })

  it('a listed op names arguments it takes', () => {
    const byName = new Map(listOps({ includeDeprecated: true }).map((o) => [o.name, o]))
    for (const [name, words] of Object.entries(REQUEST_OPENING_OPS)) {
      if (name === 'api') continue
      expect(words.some((w) => w in byName.get(name)!.input), name).toBe(true)
    }
  })
})

/**
 * Every call that can open a request (one that does not say `expectReply: false`, nor a quiet
 * `wake: false`), by file: the route whose answer names it, or why no answer to a host's call does.
 */
const OPENERS: Record<string, { route: string } | { none: string }> = {
  'src/web/routes/messages-v1.ts': { route: '/api/v1/messages' },
  'src/web/routes/task-v1.ts': { route: '/api/v1/tasks/:id/start' },
  'src/core/sessions/session-send-core.ts': { none: 'the send itself: its callers are the places listed here' },
  'src/core/sessions/task-start.ts': { none: 'the start itself: its callers are the places listed here' },
  'src/core/sessions/task-session-claim.ts': { route: '/api/v1/tasks/:id/start' },
  'src/core/sessions/start-queue.ts': { none: 'a start that waited for a host\'s room: its caller was answered `queued` before' },
  'src/core/workspaces/manager.ts': { none: 'a start that waited for its workspace: its caller was answered `preparing` before' },
  'src/core/sessions/worker-question.ts': { none: 'a worker\'s question to its leader, answered into the session\'s own prompt, no call of a host' },
  'src/core/health-monitor/fix-task.ts': { none: 'started by Walnut itself: no session asks' },
  'src/web/routes/triage-rules-v1.ts': { none: 'a routed item starts its task with no asking session named' },
  'src/web/routes/quick-input-v1.ts': { none: 'its answer names the task and its session alone' },
  'src/commands/direct-commands.ts': { none: 'the command line on the leader\'s own machine, never relayed by a host' },
}

describe('every place that opens a reply request is accounted for', () => {
  const sites = new Map<string, number>()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { walk(p); continue }
      if (!e.name.endsWith('.ts')) continue
      const src = fs.readFileSync(p, 'utf8')
      for (const m of src.matchAll(/(?<!function )\b(?:performSessionSend|startSessionForTask|createSessionRequest)\(/g)) {
        // The call's arguments, to its closing bracket.
        let depth = 0
        let i = m.index + m[0].length - 1
        for (; i < src.length; i++) {
          if (src[i] === '(') depth++
          if (src[i] === ')' && --depth === 0) break
        }
        const args = src.slice(m.index, i)
        // Said outright, not in a branch (`... ? { wake: false } : ...`).
        if (/expectReply: false|(?<!\{ )wake: false/.test(args)) continue
        const rel = path.relative(ROOT, p)
        sites.set(rel, (sites.get(rel) ?? 0) + 1)
      }
    }
  }
  walk(path.join(ROOT, 'src'))

  it('each file with one is listed, and no listed one is stale', () => {
    expect([...sites.keys()].filter((f) => !(f in OPENERS)).sort(), 'a new place that can open a reply request: name its route here (and in REQUEST_OPENING_PATHS), or why its answer names none').toEqual([])
    expect(Object.keys(OPENERS).filter((f) => !sites.has(f)), 'a listed place that opens none any more: drop it').toEqual([])
  })

  it('each named route is read when the api op calls it', () => {
    for (const [file, o] of Object.entries(OPENERS)) {
      if ('route' in o) expect(REQUEST_OPENING_PATHS.test(o.route.replace(':id', 'mtask-0001')), file).toBe(true)
      else expect(o.none, file).toMatch(/\w+ \w+ \w+/)
    }
  })
})
