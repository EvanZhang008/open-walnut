/**
 * No workflow run of main is cancelled by a newer one: a new run waits its turn.
 *
 * Evan, 2026-12-07: "don't cancel previous one and run, like pipeline pile and run" (and on
 * 2026-11-26, when 24 of main's last 25 CI runs were cancelled: a new run should queue). A
 * `concurrency` block may cancel a run in progress only for a pull request, where a newer push
 * replaces the older one; a push, a schedule, a dispatch or a call always runs to its end.
 *
 * The class: any workflow under .github/workflows whose `concurrency` (top level or a job's) sets
 * `cancel-in-progress` to anything but `false` or the pull-request-only expression. A new one
 * fails here.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'

const DIR = join(__dirname, '..', '..', '.github', 'workflows')
const PR_ONLY = "${{ github.event_name == 'pull_request' }}"

type Concurrency = { group?: string; 'cancel-in-progress'?: boolean | string } | string | undefined

function cancels(c: Concurrency): boolean {
  if (!c || typeof c === 'string') return false
  const v = c['cancel-in-progress']
  return !(v === undefined || v === false || v === PR_ONLY)
}

describe('a run of main is never cancelled by a newer one', () => {
  it('every concurrency block cancels in progress only for a pull request', () => {
    const offenders: string[] = []
    for (const name of readdirSync(DIR).filter((n) => /\.ya?ml$/.test(n))) {
      const doc = parse(readFileSync(join(DIR, name), 'utf8')) as { concurrency?: Concurrency; jobs?: Record<string, { concurrency?: Concurrency }> }
      if (cancels(doc.concurrency)) offenders.push(`${name}: concurrency`)
      for (const [job, def] of Object.entries(doc.jobs ?? {})) if (cancels(def?.concurrency)) offenders.push(`${name}: jobs.${job}.concurrency`)
    }
    expect(offenders, "set cancel-in-progress: false (or the pull-request-only expression)").toEqual([])
  })

  it('tells the shapes apart', () => {
    expect(cancels({ group: 'g', 'cancel-in-progress': true })).toBe(true)
    expect(cancels({ group: 'g', 'cancel-in-progress': '${{ !inputs.publish }}' })).toBe(true)
    expect(cancels({ group: 'g', 'cancel-in-progress': false })).toBe(false)
    expect(cancels({ group: 'g', 'cancel-in-progress': PR_ONLY })).toBe(false)
    expect(cancels('a-group')).toBe(false)
  })
})
