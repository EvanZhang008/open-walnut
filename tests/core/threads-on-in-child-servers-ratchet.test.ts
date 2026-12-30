/**
 * A test whose Walnut servers run as child processes started from an env of their own uses Threads
 * only after choosing them (2026-12-17: Threads became the experiment `threads`, off by default).
 *
 * The test runs stand for a Walnut with Threads on through WALNUT_EXPERIMENTS_ON=threads
 * (vitest.config.ts, vitest.e2e.config.ts, tests/e2e/browser/test-server.ts). A server in the test's
 * own process reads it, and so does a child that inherits process.env. A harness that builds its
 * child's env from an allowlist does not pass it on: its servers keep Threads off, and every Threads
 * route answers 409 threads_off. tests/e2e/replica-cluster-thread-handoff-e2e.test.ts failed so on
 * main CI (both doors), the day Threads became a switch.
 *
 *   harnesses  every helper that spawns a child with its own Walnut home (OPEN_WALNUT_HOME) is
 *              listed below: SCRUBBED (an env of its own) or INHERITS (process.env goes with it).
 *              A new one fails here until it is listed.
 *   tests      a test that reaches a SCRUBBED harness (it imports it, or a helper that does) and
 *              uses Threads (a Threads route, a thread_* tool, a task's threads_on) chooses Threads
 *              in what it hands the harness: `threads: true` (or false, for a test of Threads off)
 *              in the config it writes, `every_experiment: true`, or WALNUT_EXPERIMENTS_ON in the
 *              env. The choice may sit in the test or in a helper between it and the harness.
 *
 * A Board's threads (`/board/threads`, `<walnut-thread>`) and a letter's thread are no Threads.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { sourceFiles } from '../helpers/source-sites.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const rel = (p: string): string => path.relative(ROOT, p).split(path.sep).join('/')

/** Helpers whose spawned Walnut servers get an env of their own: the run's WALNUT_EXPERIMENTS_ON never reaches them. */
const SCRUBBED: Record<string, string> = {
  'tests/helpers/replica-cluster.ts': 'the Mac (macEnvOf), the host daemon and the follower it supervises: allowlisted envs',
  'tests/e2e/helpers/inbox-item-process-harness.ts': 'each lane\'s API child: an allowlist, "not an inherited environment"',
  'tests/helpers/witness-machines.ts': 'the host replica door (`web --replica`): an env of its own',
}

/** Helpers whose spawned Walnut servers inherit process.env, so they read the run's experiments. */
const INHERITS: Record<string, string> = {
  'tests/helpers/cloud-box-replica.ts': 'boxEnv spreads process.env',
  'tests/helpers/handover-servers.ts': 'each server\'s env spreads process.env',
  'tests/helpers/prompt-memo-interleave.ts': 'the other writer\'s env spreads process.env (it starts no server)',
  'tests/helpers/service-holder.ts': 'the holder\'s env spreads process.env',
  'tests/e2e/browser/server-restart-upload-server.ts': 'childEnv starts as a copy of process.env',
}

/** Source lines, comment lines dropped and a trailing ` // ...` cut (URLs keep their `://`). */
function code(src: string): string {
  return src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).map((l) => l.replace(/\s\/\/\s.*$/, '')).join('\n')
}

/** A Threads route (never a Board's threads), a thread_* tool (thread_keeper is a listing role), a task's threads_on. */
const USES_THREADS = /(?<!board)\/threads(?=[/'"`?])|\/thread-states\b|\/threads-kept\b|['"`]thread_(?!keeper\b)[a-z_]+['"`]|\bthreads_on\b/
/** Threads chosen in a config a harness writes (by key, or in the list a harness turns on), or the run's experiments handed to the child. */
const CHOOSES_THREADS = /\bmacExperiments\s*:\s*\[[^\]]*['"]threads['"]|\bthreads['"]?\s*:\s*(true|false)\b|\bevery_experiment['"]?\s*:\s*true\b|WALNUT_EXPERIMENTS_ON/

/** A spawned child with a Walnut home of its own: the helpers the two lists above must name. */
function spawnsWalnutHome(src: string): boolean {
  return /\b(spawn|fork|execFile)\(/.test(src) && /\bOPEN_WALNUT_HOME\s*:/.test(src)
}

const HELPER_DIRS = ['tests/helpers', 'tests/e2e/helpers', 'tests/e2e/browser']
const isTest = (f: string): boolean => /\.(test|spec)\.tsx?$/.test(f)

/** Each file's code and the repo files it imports (value imports only: `import type` starts no server). */
function importGraph(files: string[]): Map<string, { code: string; imports: string[] }> {
  const out = new Map<string, { code: string; imports: string[] }>()
  for (const f of files) {
    const src = code(fs.readFileSync(path.join(ROOT, f), 'utf8'))
    const imports: string[] = []
    for (const m of src.matchAll(/^\s*import\s+(?!type\b)[^'"]*?from\s+['"](\.[^'"]+)['"]/gm)) {
      const to = rel(path.resolve(path.dirname(path.join(ROOT, f)), m[1]!)).replace(/\.js$/, '.ts')
      imports.push(to)
    }
    for (const m of src.matchAll(/\bimport\(\s*['"](\.[^'"]+)['"]\s*\)/g)) imports.push(rel(path.resolve(path.dirname(path.join(ROOT, f)), m[1]!)).replace(/\.js$/, '.ts'))
    out.set(f, { code: src, imports })
  }
  return out
}

/** The chain of files from `from` to a SCRUBBED harness, `from` first; null when it reaches none. */
function chainToScrubbed(graph: Map<string, { code: string; imports: string[] }>, from: string, seen = new Set<string>()): string[] | null {
  if (SCRUBBED[from]) return [from]
  if (seen.has(from)) return null
  seen.add(from)
  for (const to of graph.get(from)?.imports ?? []) {
    const rest = chainToScrubbed(graph, to, seen)
    if (rest) return [from, ...rest]
  }
  return null
}

/** Every test that reaches a SCRUBBED harness and uses Threads without choosing them, with its chain. */
function threadsLeftOff(graph: Map<string, { code: string; imports: string[] }>): string[] {
  const out: string[] = []
  for (const [f, { code: src }] of graph) {
    if (!isTest(f) || !USES_THREADS.test(src)) continue
    const chain = chainToScrubbed(graph, f)
    if (!chain) continue
    if (chain.some((x) => CHOOSES_THREADS.test(graph.get(x)?.code ?? ''))) continue
    out.push(chain.join(' -> '))
  }
  return out.sort()
}

const all = sourceFiles(path.join(ROOT, 'tests')).map(rel)
const graph = importGraph(all)

describe('Threads chosen wherever a test\'s servers start from an env of their own', () => {
  it('every helper that spawns a child with its own Walnut home is listed as SCRUBBED or INHERITS', () => {
    const helpers = all.filter((f) => HELPER_DIRS.some((d) => f.startsWith(`${d}/`)) && !isTest(f))
    const spawning = helpers.filter((f) => spawnsWalnutHome(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    const unlisted = spawning.filter((f) => !SCRUBBED[f] && !INHERITS[f])
    expect(unlisted, 'list each in SCRUBBED (an env of its own) or INHERITS (it spreads process.env), with why').toEqual([])
    for (const f of [...Object.keys(SCRUBBED), ...Object.keys(INHERITS)]) expect(fs.existsSync(path.join(ROOT, f)), `${f} is gone: drop its row`).toBe(true)
  })

  it('an INHERITS helper passes process.env on; a SCRUBBED one never forwards the run\'s experiments', () => {
    for (const f of Object.keys(INHERITS)) expect(/\.\.\.process\.env\b|=\s*\{\s*\.\.\.process\.env\s*\}/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')), `${f} no longer spreads process.env: move it to SCRUBBED`).toBe(true)
    for (const f of Object.keys(SCRUBBED)) expect(/WALNUT_EXPERIMENTS_ON/.test(graph.get(f)?.code ?? ''), `${f} forwards WALNUT_EXPERIMENTS_ON now: move it to INHERITS`).toBe(false)
  })

  it('a test that uses Threads through a SCRUBBED harness turns them on (or chooses off) in what it hands the harness', () => {
    expect(threadsLeftOff(graph), 'add `threads: true` to the experimental block the test writes (e.g. startReplicaCluster macConfigExtra), or `threads: false` for a test of Threads off').toEqual([])
  })

  it('the scan sees the class: a cluster test opening a thread with no choice is caught, a Board thread is not, a choice clears it', () => {
    const cluster = 'tests/helpers/replica-cluster.ts'
    const fake = (body: string): Map<string, { code: string; imports: string[] }> => new Map([
      [cluster, graph.get(cluster)!],
      ['tests/e2e/x-helper.ts', { code: 'export const go = () => startReplicaCluster({})', imports: [cluster] }],
      ['tests/e2e/x.test.ts', { code: code(body), imports: ['tests/e2e/x-helper.ts'] }],
    ])
    const open = "await c.mac('POST', `/api/v1/tasks/${id}/threads/open`, {})"
    expect(threadsLeftOff(fake(open))).toEqual(['tests/e2e/x.test.ts -> tests/e2e/x-helper.ts -> tests/helpers/replica-cluster.ts'])
    expect(threadsLeftOff(fake("await c.mac('PATCH', `/api/v1/tasks/${id}`, { threads_on: true })"))).toHaveLength(1)
    expect(threadsLeftOff(fake("await gatewayCall(c, sid, 'thread_update', {})"))).toHaveLength(1)
    expect(threadsLeftOff(fake("await c.mac('POST', `/api/v1/tasks/${id}/board/threads/build`, {})"))).toEqual([])
    expect(threadsLeftOff(fake(`// ${open}`))).toEqual([])
    expect(threadsLeftOff(fake(`startReplicaCluster({ macConfigExtra: ['experimental:', '  threads: true'] })\n${open}`))).toEqual([])
    expect(threadsLeftOff(fake(`startReplicaCluster({ macConfigExtra: ['experimental:', '  threads: false'] })\n${open}`))).toEqual([])
  })
})
