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

/** Whether a file reads the plugin API's `replica` flag (`walnut.replica`, `api.replica`, a dep named `replica` fed by it). */
const readsReplica = (text: string) => /\b(?:walnut|api|pluginApi)\.replica\b/.test(text)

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
})
