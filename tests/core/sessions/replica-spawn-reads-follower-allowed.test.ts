/**
 * Guard: every command a host replica's spawn sends to read its own session's files through its
 * follower link is one the process manager takes from a follower.
 *
 * 2026-12-17, clouddev after the O79 fix took: the resume probe and the stream check passed, but
 * all 11 resumes logged "restored cost state unavailable: only the leader sends usage.costState":
 * the read went by the host's own name, through the follower link, whose gate takes only the
 * commands it lists (daemon-standalone.ts FOLLOWER_ALLOWED_COMMANDS, plus follower-reads-core.ts
 * COMMANDS). A new read the spawn makes through spawnReadHost must be listed there too.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

/** The string literals of the array or Set literal that starts at `marker` in `text`. */
function literalsAfter(text: string, marker: string): string[] {
  const at = text.indexOf(marker)
  expect(at, `${marker} not found`).toBeGreaterThan(-1)
  const end = text.indexOf(']', at)
  return [...text.slice(at, end).matchAll(/'([a-zA-Z.]+)'/g)].map((m) => m[1]!)
}

/** The body of `async <name>(` in a class file: up to the next member at the same indent. */
function methodBody(text: string, name: string): string {
  const at = text.indexOf(`\n  async ${name}(`)
  expect(at, `method ${name} not found`).toBeGreaterThan(-1)
  const next = text.slice(at + 1).search(/\n {2}(?:async |private |public |static |get |set |[a-zA-Z]+\()/)
  return next === -1 ? text.slice(at) : text.slice(at, at + 1 + next)
}

const sendsIn = (body: string) => [...body.matchAll(/\.send\('([a-zA-Z.]+)'/g)].map((m) => m[1]!)

describe("a host replica's spawn reads only what a follower may send", () => {
  const spawn = read('src/providers/claude-code-session.ts')
  const reader = read('src/core/daemon-file-reader.ts')
  const lookup = read('src/core/transcript-lookup.ts')
  const allowed = new Set([
    ...literalsAfter(read('src/providers/daemon-standalone.ts'), 'const FOLLOWER_ALLOWED_COMMANDS = new Set(['),
    ...literalsAfter(read('src/providers/follower-reads-core.ts'), 'const COMMANDS = ['),
  ])

  // The methods the spawn calls on a reader it built by the host's own read name.
  const readerNames = new Set<string>()
  for (const m of spawn.matchAll(/const (\w+) = new DaemonFileReader\((?:spawnReadHost\([^)]*\)|readHost)\)/g)) readerNames.add(m[1]!)
  const methods = new Set<string>()
  for (const m of spawn.matchAll(/new DaemonFileReader\(spawnReadHost\([^)]*\)\)\.(\w+)\(/g)) methods.add(m[1]!)
  for (const name of readerNames) for (const m of spawn.matchAll(new RegExp(`\\b${name}\\.(\\w+)\\(`, 'g'))) methods.add(m[1]!)

  it('finds the spawn reads it judges', () => {
    expect([...methods].sort()).toEqual(expect.arrayContaining(['probeSessionPath', 'readCostState', 'streamHeldConversation']))
  })

  it('each of their commands passes the follower gate', () => {
    const commands = new Set<string>()
    for (const name of methods) {
      const body = methodBody(reader, name)
      for (const c of sendsIn(body)) commands.add(c)
      // The transcript lookup (the probe's own module) sends on the link it is given.
      if (/transcript-lookup|lookupTranscript|transcriptLookup/.test(body)) for (const c of sendsIn(lookup)) commands.add(c)
    }
    expect(commands.size).toBeGreaterThan(0)
    expect([...commands].filter((c) => !allowed.has(c))).toEqual([])
  })
})
