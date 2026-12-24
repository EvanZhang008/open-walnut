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
const NAME = /\bCRON_FILE\b|\bCRON_JOBS_FILE\b|\bCRON_STEPS_FILE\b|cron-jobs\.(?:json|steps)/

/** The names other modules export the file's name under: `export const X = CRON_JOBS_FILE`, `export { CRON_FILE as X }`. */
function aliasesIn(code: string): string[] {
  return [
    ...[...code.matchAll(/\bexport const (\w+)\s*(?::[^=\n]+)?=[^;\n]*(?:\bCRON_FILE\b|\bCRON_JOBS_FILE\b|cron-jobs\.json)/g)].map((m) => m[1]!),
    ...[...code.matchAll(/\bexport\s*\{([^}]*)\}/g)].flatMap((m) => [...m[1]!.matchAll(/\b(?:CRON_FILE|CRON_JOBS_FILE)\s+as\s+(\w+)/g)].map((a) => a[1]!)),
  ]
}
const anyOf = (aliases: readonly string[]): RegExp => new RegExp([NAME.source, ...aliases.map((a) => `\\b${a}\\b`)].join('|'))

/** Whether `code` names the file, however the name came in (an import of any form, a namespace, an alias). */
function names(code: string, aliases: readonly string[] = []): boolean {
  // A CRON_FILE of the file's own is another file (transfer/engine-records.ts: '.claude/scheduled_tasks.json').
  const own = /^\s*const CRON_FILE\b/m.test(code)
  return anyOf(aliases).test(own ? code.replace(/\bCRON_FILE\b/g, '') : code)
}

/** A read or write of the file by itself: an IO call whose arguments name it. */
function ownIo(code: string, aliases: readonly string[] = []): string | null {
  const io = String.raw`\b(?:readFile|readFileSync|writeFile|writeFileSync|appendFile|appendFileSync|copyFile|copyFileSync|open|openSync|createReadStream|createWriteStream|readJson\w*|writeJson\w*|updateJson\w*|writeText\w*|writeAtomic|JSON\.parse|Bun\.file|Bun\.write)`
  return new RegExp(String.raw`${io}\s*(?:<[^(]*>)?\([^)]*(?:${anyOf(aliases).source})`).exec(code)?.[0] ?? null
}

describe('every use of cron-jobs.json under src/', () => {
  const all = sources('src').filter((f) => !SHARED.includes(f)).map((f) => ({ f, code: codeOf(fs.readFileSync(path.join(ROOT, f), 'utf8')) }))
  const aliases = all.filter(({ f }) => f !== 'src/constants.ts').flatMap(({ code }) => aliasesIn(code))
  const found = all.filter(({ code }) => names(code, aliases))

  it('is listed here: a new one reads and writes through core/cron/definition-steps.ts', () => {
    expect(found.map(({ f }) => f).sort()).toEqual(Object.keys(NAMING).sort())
  })

  it('goes through the shared module when it touches the file, and no listed file reads or writes it by itself', () => {
    for (const { f, code } of found) {
      if (NAMING[f] === 'shared') expect(/from '[./\w-]*definition-steps(-file)?\.js'/.test(code), f).toBe(true)
      expect(ownIo(code, aliases), f).toBeNull()
    }
  })

  it('knows the name a module exports it under', () => {
    expect(aliases).toEqual(['CHECK_HOSTS_FILE'])
    expect(aliasesIn("export { CRON_FILE as ROUTINES_FILE, WALNUT_HOME } from './constants.js'")).toEqual(['ROUTINES_FILE'])
    expect(aliasesIn("export const jobsPath: string = path.join(home, 'cron-jobs.json')")).toEqual(['jobsPath'])
  })
})

describe('what the guard catches', () => {
  it.each([
    ['a static import', "import { CRON_FILE } from '../constants.js'"],
    ['a double-quoted import', 'import { CRON_FILE } from "../constants.js"'],
    ['an import over several lines', "import {\n  CRON_FILE,\n  WALNUT_HOME,\n} from '../constants.js'"],
    ['an import on demand', "const { CRON_FILE } = await import('../constants.js')"],
    ['an import on demand under another name', "const { CRON_FILE: file } = await import('../constants.js')"],
    ['a namespace import', "import * as c from '../constants.js'\nconst t = read(c.CRON_FILE)"],
    ['another module\'s name for it', "import { CHECK_HOSTS_FILE } from './check-hosts.js'"],
    ['the file\'s own name', "path.join(home, 'cron-jobs.json')"],
  ])('%s names it', (_how, code) => {
    expect(names(codeOf(code), ['CHECK_HOSTS_FILE'])).toBe(true)
  })

  it.each([
    ['another file under that const', "const CRON_FILE = '.claude/scheduled_tasks.json'\nconst from = join(cwd, CRON_FILE)"],
    ['a comment', "/** What cron-jobs.json holds. */\nconst a = 1 // CRON_FILE\n"],
  ])('%s does not', (_how, code) => {
    expect(names(codeOf(code), ['CHECK_HOSTS_FILE'])).toBe(false)
  })

  it.each([
    ['readFile', "const raw = JSON.parse(await fsp.readFile(CRON_FILE, 'utf8'))"],
    ['a read over two lines', "const raw = await fs.promises.readFile(\n  path.join(home, 'cron-jobs.json'),\n  'utf8',\n)"],
    ['readJsonFile with a type', 'const s = await readJsonFile<{ jobs: unknown[] }>(CRON_FILE, { jobs: [] })'],
    ['a namespace', "fs.readFileSync(c.CRON_FILE, 'utf8')"],
    ['an alias', "fs.readFileSync(path.join(home, CHECK_HOSTS_FILE), 'utf8')"],
    ['a write', 'await writeJsonFile(CRON_FILE, store)'],
  ])('its own IO: %s', (_how, code) => {
    expect(ownIo(code, ['CHECK_HOSTS_FILE'])).not.toBeNull()
  })

  it('a listed file that only hands the path on, or reads through the module, passes', () => {
    expect(ownIo("fs.readFileSync(other, 'utf8')\nstoreOf({ storePath: CRON_FILE })\nconst d = await readCronDefinitions(CRON_FILE)\nfs.readFile(x)\ncopyPath(CRON_FILE)")).toBeNull()
  })
})
