/**
 * Who the old leader's console may act for (src/web/middleware/this-machine.ts isPersonAtLeaderConsole,
 * docs/reference/leader-switch-console.md "Who the console is to the new leader"). After a leader switch the old
 * leader's window reaches the new leader as a device, and only the leader switch's own keys take that device as the
 * person at a machine: the approved design names them (option 1, note 11). Every other route keeps it a device like
 * any other. This lists every caller of the console predicates, and every setup route that lets the console in, so a
 * new one is a deliberate change: add it here with the design's reason.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const SRC = path.join(ROOT, 'src')
const PREDICATE = /\b(?:isOnLeaderMachine|isPersonAtLeaderMachine|isPersonAtLeaderConsole)\(/g

/** Every file that calls a console predicate: how many calls, and which keys of the design they guard. */
const CALLERS: Record<string, { calls: number; why: string }> = {
  'src/web/routes/leader-hosts.ts': { calls: 2, why: 'canAct in GET /api/leader-hosts, and POST /check (the readiness check)' },
  'src/web/routes/leader-hosts-switch.ts': { calls: 2, why: 'POST /switch, /switch/resume and /switch/cancel (one gate)' },
  'src/web/routes/leader-hosts-setup.ts': { calls: 2, why: 'the gate and the person check, used with { console: true } by the routes listed below only' },
  'src/web/routes/config.ts': { calls: 1, why: 'PUT /api/config leader_switch only' },
  'src/web/routes/host-servers.ts': { calls: 3, why: 'PUT /:hostKey and its two retries (option 1, note 11: which hosts run a Walnut)' },
}

/**
 * The setup routes the console may use: the automatic takeover's settings (turned off, its wait and copy limit while it
 * is on: option 1's "This window can change them now"; never turned on) and the standby stop.
 */
const SETUP_CONSOLE_ROUTES = ['/stop', '/takeover-limits', '/takeover-off']

/** A file's code without its comments. */
function code(file: string): string {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line)).join('\n')
}

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? walk(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
}

describe('the old leader\'s console acts only for the leader switch\'s own keys', () => {
  it('every caller of the console predicates is listed', () => {
    const found: Record<string, number> = {}
    for (const file of walk(SRC)) {
      const rel = path.relative(ROOT, file)
      if (rel === 'src/web/middleware/this-machine.ts') continue
      const calls = (code(file).match(PREDICATE) ?? []).length
      if (calls) found[rel] = calls
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(CALLERS).map(([f, c]) => [f, c.calls])))
  })

  it('only the takeover\'s settings and the standby stop let the console into the setup routes', () => {
    const src = code(path.join(SRC, 'web/routes/leader-hosts-setup.ts'))
    const routes = [...src.matchAll(/leaderHostsSetupRouter\.post\('([^']+)'/g)]
    expect(routes.length).toBeGreaterThan(SETUP_CONSOLE_ROUTES.length)
    const withConsole = routes.filter((m, i) => {
      const body = src.slice(m.index, routes[i + 1]?.index ?? src.length)
      return /console:\s*true/.test(body)
    }).map((m) => m[1]).sort()
    expect(withConsole).toEqual(SETUP_CONSOLE_ROUTES)
  })
})
