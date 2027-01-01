/**
 * A plugin's long-running job on the host of a replica cluster (tests/helpers/replica-cluster.ts), driven
 * by a test: the job runs the op named in `<state dir>/cmd-<n>.json` through its own `walnut.ops.call` and
 * writes the answer to `res-<n>.json`, one after another, so every call takes the path a real plugin's
 * worker takes (the host daemon runs it and vouches for it). Read-only looks at the leader's conflict logs too.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { waitFor, type ReplicaCluster } from './replica-cluster.js'

/** The job the plugin's server module exports, as source: `jobs.worker`. */
export const JOB_WORKER_SOURCE = `
import fs from 'node:fs'
import path from 'node:path'
export const jobs = {
  async worker(walnut, signal) {
    const dir = JSON.parse(process.env.WALNUT_PLUGIN_JOB).stateDir
    fs.writeFileSync(path.join(dir, 'job-ready.json'), JSON.stringify({ pid: process.pid, dir }))
    let n = 1
    while (!signal.aborted) {
      const file = path.join(dir, 'cmd-' + n + '.json')
      if (!fs.existsSync(file)) { await new Promise((r) => setTimeout(r, 100)); continue }
      const c = JSON.parse(fs.readFileSync(file, 'utf8'))
      let out
      try { out = { ok: true, result: await walnut.ops.call(c.name, c.args) } } catch (e) { out = { ok: false, code: e.code, message: e.message, detail: e.detail, error: { ...e } } }
      fs.writeFileSync(path.join(dir, 'res-' + n + '.json'), JSON.stringify(out))
      n++
    }
  },
}
`

/** A plugin of one job on devbox that runs what the test asks (`server`: its server half, none by default). */
export function jobPlugin(o: { id: string; name: string; manifest?: Record<string, unknown>; server?: string }): { id: string; runOn: string; files: Record<string, string> } {
  return {
    id: o.id,
    runOn: 'devbox',
    files: {
      'manifest.json': JSON.stringify({ id: o.id, name: o.name, version: '1.0.0', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'dist/server.mjs', jobs: { worker: { kind: 'long-running' } }, ...o.manifest }),
      'dist/server.mjs': `${JOB_WORKER_SOURCE}${o.server ?? 'export function activate() {}'}\n`,
    },
  }
}

/** The job's state dir on the host, once its run said it is ready. */
export function jobDir(c: ReplicaCluster): string | null {
  const walk = (dir: string, depth: number): string | null => {
    let names: string[] = []
    try { names = fs.readdirSync(dir) } catch { return null }
    if (names.includes('job-ready.json')) return dir
    if (depth <= 0) return null
    for (const n of names) {
      const full = path.join(dir, n)
      try { if (!fs.statSync(full).isDirectory()) continue } catch { continue }
      const hit = walk(full, depth - 1)
      if (hit) return hit
    }
    return null
  }
  // A plain host daemon keeps it under `hd`, one under its launcher (`hostService`) under `hs`.
  return walk(path.join(c.base, 'hd'), 6) ?? walk(path.join(c.base, 'hs'), 6)
}

/** Every entry of the Mac's drain conflict logs (core/offline-merge/conflict-log.ts). */
export function macConflicts(c: ReplicaCluster): Array<Record<string, any>> {
  const dir = path.join(c.macData, 'offline-conflicts')
  const out: Array<Record<string, any>> = []
  let names: string[] = []
  try { names = fs.readdirSync(dir) } catch { return out }
  for (const n of names) {
    const text = fs.readFileSync(path.join(dir, n), 'utf8')
    if (n.endsWith('.json')) { try { out.push(...((JSON.parse(text) as { entries?: Array<Record<string, any>> }).entries ?? [])) } catch { /* partial */ } }
    else for (const line of text.split('\n')) { try { const o = JSON.parse(line) as Record<string, any>; if (o && typeof o === 'object') out.push(o) } catch { /* partial */ } }
  }
  return out
}

/** The `_call_id` a worker gives a step of its item: the same when the item comes again. */
export function stepCallId(step: string): string {
  return `oc-gdn-${createHash('sha1').update(step).digest('hex')}`
}

/** The calls of one job, numbered as it reads them: `call` runs one op and returns the job's answer. */
export function jobCaller(dir: string): (name: string, args: Record<string, unknown>) => Promise<Record<string, any>> {
  let n = 0
  return async (name, args) => {
    const at = ++n
    fs.writeFileSync(path.join(dir, `cmd-${at}.json.tmp`), JSON.stringify({ name, args }))
    fs.renameSync(path.join(dir, `cmd-${at}.json.tmp`), path.join(dir, `cmd-${at}.json`))
    const res = path.join(dir, `res-${at}.json`)
    await waitFor(() => (fs.existsSync(res) ? true : null), 180_000, `the job's answer to ${name}`)
    return JSON.parse(fs.readFileSync(res, 'utf8')) as Record<string, any>
  }
}
