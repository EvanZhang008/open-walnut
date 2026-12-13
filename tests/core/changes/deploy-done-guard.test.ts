/**
 * A deploy reads as finished only through deployDone (src/core/changes/model.ts): the provider
 * says so AND every stage it lists is deployed. 2026-12-13: a provider set `done` once the LAST
 * stage it listed (a side branch) was reached while eight earlier stages still waited for a
 * time window; the pill said "Deployed", the task heard "deployed to every stage", and the
 * watcher stopped following the change. Every place that reads a deploy's `done` field directly
 * fails here, so a new reader cannot trust a provider's word alone again.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { changePillState, changeSettled, deployDone, type ChangeDeploy, type ChangeStage } from '../../../src/core/changes/model.js'
import { changeNews } from '../../../src/core/changes/cadence.js'
import { changeHeadline } from '../../../web/src/components/tasks/change-status.js'

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..')
const DIRS = ['src', 'web/src', 'packages']
// `deploy.done`, `deploy?.done`, `snap.deploy!.done`, `(x.deploy).done`, `deploy['done']`, and
// `{ done } = ...deploy`: every way this codebase reads one field off a deploy.
const DIRECT = [
  /\b[\w$]*[dD]eploy\)?[!?]?\.done\b/g,
  /\b[\w$]*[dD]eploy\)?[!?]?\.?\[\s*['"`]done['"`]\s*\]/g,
  /\{[^}]*\bdone\b[^}]*\}\s*=\s*[^;\n]*[dD]eploy\b/g,
]

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

describe('a deploy reads as finished only through deployDone', () => {
  it('no source reads a deploy\'s done field: deployDone decides from the stages', () => {
    const hits: string[] = []
    for (const dir of DIRS) {
      const abs = path.join(ROOT, dir)
      try { statSync(abs) } catch { continue }
      for (const file of files(abs)) {
        const rel = path.relative(ROOT, file)
        readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
          for (const re of DIRECT) for (const m of line.matchAll(re)) hits.push(`${rel}:${i + 1}: ${m[0]}`)
        })
      }
    }
    expect(hits).toEqual([])
    // The patterns catch what they claim to.
    const samples = ['if (deploy.done) x', 'a.deploy?.done', 'snap.deploy!.done', "deploy['done']", 'const { done, stages } = snap.deploy']
    for (const line of samples) expect(DIRECT.some((re) => new RegExp(re.source).test(line)), line).toBe(true)
  })

  // The shape of the report, with invented names: the first five waves and the side branch's last
  // stage deployed, wave 6 waiting on a time window, the rest not reached; the provider said done.
  const st = (name: string, status: ChangeStage['status']): ChangeStage => ({ name, status })
  const report: ChangeDeploy = {
    pipeline: 'marina-deployer', done: true, last: 'lagoon-2',
    stages: [
      ...Array.from({ length: 5 }, (_, i) => st(`wave-${i + 1}`, 'done')),
      { name: 'wave-6', status: 'waiting', blocker: { kind: 'window', text: 'Waits for its time window' } },
      ...Array.from({ length: 7 }, (_, i) => st(`wave-${i + 7}`, 'pending')),
      st('lagoon-1', 'pending'),
      st('lagoon-2', 'done'),
    ],
  }

  it('a provider\'s done with stages still ahead is not finished, anywhere it is read', () => {
    expect(deployDone(report)).toBe(false)
    expect(changeSettled({ deploy: report })).toBe(false)
    expect(changePillState({ provider: 'p', url: 'u', label: 'CR-1', checkedAt: 'now', review: { state: 'merged' }, deploy: report })).toEqual({ tone: 'waiting', text: 'wave-6 waiting' })
    expect(changeHeadline({ review: { state: 'merged' }, deploy: report }).title).toBe('Waiting at wave-6')
    const prev = { provider: 'p', url: 'u', label: 'CR-1', checkedAt: 'a', deploy: { ...report, done: false } }
    expect(changeNews(prev, { ...prev, checkedAt: 'b', deploy: report }).map((n) => n.kind)).not.toContain('deployed')
  })

  it('every stage deployed and the provider\'s done reads finished', () => {
    const all: ChangeDeploy = { ...report, stages: report.stages.map((s) => ({ name: s.name, status: 'done' as const })) }
    expect(deployDone(all)).toBe(true)
    expect(changeSettled({ deploy: all })).toBe(true)
    expect(changeHeadline({ review: { state: 'merged' }, deploy: all }).title).toBe('Deployed to all 15 stages')
    // The provider's own flag decides nothing either way; no stages is not finished.
    expect(deployDone({ ...all, done: false })).toBe(true)
    expect(deployDone({ ...all, stages: [] })).toBe(false)
  })
})
