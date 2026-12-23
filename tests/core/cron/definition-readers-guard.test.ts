/**
 * cron-jobs.json alone is up to half an hour old while the engine runs: the changes since wait beside it
 * (src/core/cron/definition-steps-file.ts). A file under src/ that reads it by itself misses triggers, and one
 * that writes it by itself loses them. Every file that names it is here with why; one that touches it goes
 * through the shared module.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const SHARED = ['src/core/cron/definition-steps-file.ts', 'src/core/cron/definition-steps.ts']

/** `shared`: reads or writes it through the module. `names`: only names it, in a list or a path it hands on. */
const NAMING: Record<string, 'shared' | 'names'> = {
  'src/constants.ts': 'names', // CRON_FILE
  'src/web/server.ts': 'names', // the engine's storePath
  'src/core/boot-policy.ts': 'names', // words of a table
  'src/core/first-run.ts': 'names', // a marker: does it exist
  'src/core/home-manifest/home-entries.ts': 'names',
  'src/core/hosts/user-data-copy.ts': 'names',
  'src/core/leader/switch/home-path-rules.ts': 'names', // promote.ts takes the steps in before the rewrite
  'src/core/replication/kinds/routines.ts': 'shared',
  'src/core/replication/kinds/routines-follower.ts': 'shared',
  'src/core/hosts/found-hosts-store.ts': 'shared',
  'src/core/leader/switch/check-hosts.ts': 'shared',
  'src/core/leader/switch/promote.ts': 'shared',
  'src/core/leader/switch/records.ts': 'shared',
  'src/commands/ephemeral-snapshot.ts': 'shared',
  'src/integrations/git-sync.ts': 'shared',
}

function sources(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`
    return e.isDirectory() ? sources(rel) : /\.(ts|tsx|mts|js|mjs)$/.test(e.name) ? [rel] : []
  })
}
/** The source without its comments: a block one only where it starts a line (a glob string holds its opening), a line one after a space (a URL). */
const codeOf = (text: string): string => text.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, '').replace(/(^|\s)\/\/.*$/gm, '$1')
// '.claude/scheduled_tasks.json' has a CRON_FILE of its own (transfer/engine-records.ts).
const names = (code: string): boolean => /cron-jobs\.(json|steps)|\bCRON_JOBS_FILE\b|\bCRON_STEPS_FILE\b/.test(code)
  || (/\bCRON_FILE\b/.test(code) && /\bCRON_FILE\b[^;]*from '[./]*constants\.js'/.test(code))

describe('every use of cron-jobs.json under src/', () => {
  const found = sources('src').filter((f) => !SHARED.includes(f)).map((f) => ({ f, code: codeOf(fs.readFileSync(path.join(ROOT, f), 'utf8')) })).filter(({ code }) => names(code))

  it('is listed here: a new one reads and writes through core/cron/definition-steps.ts', () => {
    expect(found.map(({ f }) => f).sort()).toEqual(Object.keys(NAMING).sort())
  })

  it('goes through the shared module when it touches the file', () => {
    for (const { f, code } of found) {
      if (NAMING[f] !== 'shared') continue
      expect(/from '[./\w-]*definition-steps(-file)?\.js'/.test(code), f).toBe(true)
      // No read or write of its own on a path made from the file's name.
      expect(code, f).not.toMatch(/(readFile|readFileSync|writeFile|writeFileSync|writeJsonFile|readJson\w*|JSON\.parse)\b[^\n]*(cron-jobs\.json|CRON_FILE|CRON_JOBS_FILE)/)
    }
  })
})
