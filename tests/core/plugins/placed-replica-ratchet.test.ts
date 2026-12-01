/**
 * A plugin's backend that runs on another machine (the experiment plugin_backend_on_host) is the one runner
 * of the plugin: the handover gate (plugins/backend-handover-gate.ts) lets only that one machine run it, and
 * the leader holds its copy. So the `walnut.replica` it reads is false there ("this box owns the outside
 * account"), exactly as on the leader. Left true, a plugin that reads it (mail) stays inert on the machine
 * that runs it: no polling, no filters, write routes refused.
 *
 * Two guards, both read from the source:
 *   - the loader gives a plugin it loads for a placed backend `replica: false` (server-api.ts `placedBackend`);
 *   - every built-in plugin that can be placed and reads `walnut.replica` is classified here with what it does
 *     when it is the one runner, so a new reader (or a new placeable plugin that reads it) fails until someone
 *     says what it means there. Fake data only.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { PLACED_SENDS } from '../../../src/core/plugins/placed-sends.js'

const SRC = path.resolve(__dirname, '../../../src')

/** Built-in plugins that read the replica flag, each with what that means when it runs placed (replica false). */
const READS_REPLICA: Record<string, string> = {
  mail: 'polls, runs its filters and sweeps, takes write routes and registers its topic transport: it is the primary of its account on the machine that runs it',
}

function filesOf(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesOf(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []))
}

/**
 * Whether a file reads the plugin API's `replica` flag: `walnut.replica` (or `api.`, `pluginApi.`), a destructure
 * (`const { replica } = walnut`), or an alias of the API (`const w = walnut; w.replica`).
 */
export function readsReplica(text: string): boolean {
  if (/\b(?:walnut|api|pluginApi)\.replica\b/.test(text)) return true
  if (/\{[^}]*\breplica\b[^}]*\}\s*=\s*(?:walnut|api|pluginApi)\b/.test(text)) return true
  for (const m of text.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*(?:walnut|api|pluginApi)\s*[;\n]/g)) {
    if (new RegExp(`\\b${m[1]}\\.replica\\b`).test(text)) return true
  }
  return false
}

/** Whether a file asks the server role itself (a replica is "not the primary" there, a placed plugin's server included). */
export const asksServerRole = (text: string): boolean => /\b(?:isFollower|followerKind|isCompanion)\s*\(/.test(text)

/**
 * Core files that serve a placeable plugin and ask the server role directly, with what that means on the machine that
 * runs the plugin placed (a replica server there). A new file that asks fails until someone says what it means.
 */
const CORE_ROLE_READS: Record<string, string> = {
  'core/calendar/sources/eventkit.ts': 'a replica that runs Calendar as its placed backend is that Mac\'s own Calendar: it asks runsAsPlacedBackend (plugins/placed-here.ts) too',
  'core/topics/topics-store.ts': 'topics are kept on the primary: a replica holds none, whichever plugin it runs',
  'core/topics/topics-runtime.ts': 'topics run on the primary only: Mail placed elsewhere reaches them through the leader (topic-mail-port.ts)',
  'core/topics/topic-mail.ts': 'topic mail is the primary\'s: while Mail runs on another machine it waits and says so (placedWhy)',
}

describe('a plugin that runs as a placed backend is not a replica', () => {
  it('the loader tells the plugin API when it loads a placed backend, and the API then reports replica false', () => {
    const api = fs.readFileSync(path.join(SRC, 'core/plugins/server-api.ts'), 'utf8')
    const loader = fs.readFileSync(path.join(SRC, 'core/integration-loader.ts'), 'utf8')
    expect(api).toMatch(/replica: options\.placedBackend \? false : isFollower\(\)/)
    expect(loader).toMatch(/placedBackend: /)
  })

  it('every placeable built-in plugin that reads walnut.replica is classified, and no classified one is gone', () => {
    const readers = new Set<string>()
    for (const id of Object.keys(PLACED_SENDS)) {
      const dir = path.join(SRC, 'integrations', id)
      if (!fs.existsSync(dir)) continue
      if (filesOf(dir).some((f) => readsReplica(fs.readFileSync(f, 'utf8')))) readers.add(id)
    }
    expect([...readers].sort(), 'a placeable plugin reads walnut.replica: say what it means when it is the one runner (READS_REPLICA)').toEqual(Object.keys(READS_REPLICA).sort())
  })

  it('no placeable built-in plugin asks the server role directly: it reads walnut.replica, which is false when placed', () => {
    const asking: string[] = []
    for (const id of Object.keys(PLACED_SENDS)) {
      const dir = path.join(SRC, 'integrations', id)
      if (!fs.existsSync(dir)) continue
      for (const f of filesOf(dir)) if (asksServerRole(fs.readFileSync(f, 'utf8'))) asking.push(path.relative(SRC, f))
    }
    expect(asking, 'a plugin that calls isFollower() stays inert on the machine that runs it: read walnut.replica').toEqual([])
  })

  it('every core file that serves a placeable plugin and asks the server role is classified, and no classified one is gone', () => {
    const asking: string[] = []
    for (const dir of ['core/calendar', 'core/topics']) {
      for (const f of filesOf(path.join(SRC, dir))) if (asksServerRole(fs.readFileSync(f, 'utf8'))) asking.push(path.relative(SRC, f))
    }
    expect(asking.sort(), 'a core file asks isFollower(): say what it means on a machine that runs the plugin placed (CORE_ROLE_READS)').toEqual(Object.keys(CORE_ROLE_READS).sort())
  })

  it('the reader detection sees a destructure, an alias and a direct read, and not a mere word', () => {
    expect(readsReplica('if (walnut.replica) return')).toBe(true)
    expect(readsReplica('const { replica } = walnut')).toBe(true)
    expect(readsReplica('const { id, replica: isReplica } = api')).toBe(true)
    expect(readsReplica('const w = walnut\nif (w.replica) return')).toBe(true)
    expect(readsReplica('// a replica sends nothing')).toBe(false)
    expect(readsReplica('const other = walnut\nother.log()')).toBe(false)
    expect(asksServerRole('if (isFollower()) return')).toBe(true)
    expect(asksServerRole('const followerName = 1')).toBe(false)
  })
})
