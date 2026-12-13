/**
 * Source ratchet of the class "one awaited fs call per project folder, in series": no loop over a
 * listing of project folders awaits an fs call per folder, except the loops listed below with why
 * and how many each function has (a new serial loop in a listed function shows as a new count).
 *
 * 2026-12-13: fs.find, the history first screen, the changes panel, the server's own lookup, the
 * session cost, the cost state of a resume, the cron restore and the stream rotation each looked
 * for one transcript with one awaited stat, access, lstat or readdir per folder (1,910 folders:
 * 15 s on a booting host). They now go through src/providers/fs-find-core.ts (findWalk,
 * firstInOrder, firstHeldOrRestored, forEachBounded); project-folder-lookups-bounded.test.ts
 * counts their loop turns.
 *
 * The detector (tests/helpers/serial-folder-loops.ts, TypeScript AST) looks at every file under
 * src/ that names a projects root: CLAUDE_PROJECTS or another PROJECTS constant, projectsDir,
 * projectDir, projectsRoot (one or many), or a `projects` path segment in a string or template
 * literal. What it sees:
 * - loops: for-of, for-in, for await (over opendir too), indexed for, while and do-while. The
 *   items of an indexed or while loop are the arrays its condition names and its body indexes
 *   (and the directory a while condition read()s).
 * - where the items come from: the value, followed through filter, map, sort, slice and the like,
 *   `??`, `||`, a conditional, an array spread, and every declaration or assignment of a name in
 *   the function and at the top of the file. A listing is a call of readdir, opendir, listDirs,
 *   sortedNames or `.list(`, or of a function of the same file that makes one. It is of project
 *   folders when the loop's names, the names it went through, or what the listing reads (its
 *   arguments followed back the same way, and for a parameter of a function of the same file what
 *   its callers here pass) name a project, a slug, folders, dirs, a root or a claude home.
 * - the per-folder call: an awaited readdir, stat, lstat, access, opendir, readFile, open,
 *   realpath or one of the repo's wrappers of them (exists, fileExists, isFile, statFile,
 *   restoreArchivedAt), or an awaited call of a function of the same file that makes one; or a sync
 *   one (readdirSync, statSync, lstatSync, existsSync, accessSync, opendirSync, readFileSync,
 *   realpathSync, openSync), directly or through a function of the same file, which holds the
 *   loop instead.
 * What it cannot see, so a new member written that way passes here (the bounded test's table and
 * review are the guard then):
 * - a listing or a probe through a function of another file (a helper imported from elsewhere, or
 *   recursion through another module), or through more than one level of same-file functions;
 * - a list that arrives as a parameter from another file, from an RPC other than `.list(`, from a
 *   cache or a module-level store filled elsewhere, or built by push, Array.from or a Set;
 * - a probe it does not know by name (Bun.file().exists(), readlink, a callback API wrapped in a
 *   new Promise), a promise made in one statement and awaited in another, a probe awaited inside
 *   a callback, or a serial chain with no loop statement (reduce over promises, .map(async) in
 *   batches of one);
 * - a file that names its projects root with none of the words above, or a loop whose names and
 *   listing name none of the folder words.
 * Being Walnut's own folders or one session's files does not stop a loop being seen: such loops
 * are listed below with what they walk. A new site fails here: move it onto fs-find-core.ts, or
 * list it with why it must walk every folder in turn.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { PROJECTS_ROOT, serialFolderLoops } from '../helpers/serial-folder-loops.js'

const ROOT = path.resolve(__dirname, '../..')

const ONE_SESSION_SUBAGENTS = 'the files of one session\'s subagents folder (a few), not every project folder'
/** Serial per-folder loops that stay serial, by file and function: how many such loops, and why. */
const KNOWN_SERIAL: Record<string, { loops: number; why: string }> = {
  // Whole-tree passes over the CLI's project folders: nobody waits on them for one session.
  'src/core/stream-retention.ts::canonicalTranscriptNames': { loops: 1, why: 'housekeeping in the reaper: collects every transcript name, so it reads every folder; nobody waits on it' },
  'src/hooks/shared.ts::findClaudeSessionDir': { loops: 2, why: 'dead today: nothing registers the on-stop or on-compact hook that calls it (no Claude settings file, nothing in src/ or scripts/ names dist/hooks/on-stop.js), and it would run in the CLI\'s hook process, not on a Walnut loop; it looks for the newest folder, so it reads all' },
  'src/providers/claude-outside-core.ts::claudeSessionMetas': { loops: 2, why: 'the usage report\'s listing of every session (cached per file): a whole-tree pass, not a lookup of one session' },
  'src/providers/external-session-scan-core.ts::scanClaude': { loops: 2, why: 'the background import scan: every folder, with a pause between them on purpose' },
  'src/providers/external-session-scan-core.ts::locateTranscripts': { loops: 2, why: 'the background import scan\'s lookup of many ids at once, with a pause per folder on purpose' },
  'src/providers/external-session-scan-core.ts::walk': { loops: 1, why: 'the background import scan\'s walk of another engine\'s tree, with a pause per entry on purpose' },
  'src/providers/transcript-archive.ts::archiveTranscripts': { loops: 3, why: 'the background archive pass: every folder, writes, one at a time on purpose' },
  'src/providers/transcript-offload.ts::offloadArchived': { loops: 1, why: 'the background remote storage pass: every folder, uploads, one at a time on purpose' },
  'src/providers/transcript-offload.ts::remoteTierStatus': { loops: 1, why: 'the remote storage status, a whole-tree count on request of the settings page' },
  'src/providers/usage-scan-core.ts::canonicalFiles': { loops: 1, why: 'the whole-tree usage scan (the usage report and its index): every transcript, so every folder' },
  'src/core/leader/switch/session-carry.ts::walk': { loops: 1, why: 'an engine switch collects every file of the sessions it moves: a whole-tree walk, once per switch' },
  'src/core/leader/switch/session-carry.ts::placeFolder': { loops: 1, why: 'an engine switch moves the carried files of one project folder, one at a time' },
  'src/core/leader/switch/session-carry.ts::ownerWritable': { loops: 1, why: 'an engine switch\'s permission walk of its carry copy, once per switch' },
  // One session's own files, or one folder's: not a loop over the project folders.
  'src/core/team-reader.ts::findTmuxTeammateJsonl': { loops: 1, why: 'the transcripts of one project folder, read for a teammate\'s init line' },
  'src/core/team-reader.ts::findInProcessTeammateJsonl': { loops: 1, why: ONE_SESSION_SUBAGENTS },
  'src/core/team-reader.ts::buildSubagentIndex': { loops: 1, why: ONE_SESSION_SUBAGENTS },
  'src/core/team-reader.ts::findAllSubagentJsonlsForAgent': { loops: 1, why: ONE_SESSION_SUBAGENTS },
  'src/providers/claude-code-session.ts::_areTeammatesStillActive': { loops: 1, why: ONE_SESSION_SUBAGENTS },
  'src/providers/session-changes-core.ts::computeHostLocalChanges': { loops: 1, why: ONE_SESSION_SUBAGENTS + ', under the changes deadline' },
  'src/providers/transcript-archive.ts::restoreForStart': { loops: 1, why: 'the folders that keep an archive of this one session (archivedDirsOf, bounded), usually none or one: restored one at a time on purpose' },
  'src/providers/transcript-archive.ts::claudeRegistryLive': { loops: 1, why: 'the CLI\'s registry of running sessions (one small file per running CLI), not the project folders' },
  'src/core/artifacts/unify/task-homes.ts::moveHome': { loops: 1, why: 'moves one task\'s drawings inside one folder (writes, one at a time)' },
  // Other trees that a file naming a projects root also walks.
  'src/providers/session-cost-core.ts::codexRollout': { loops: 3, why: 'Codex\'s year, month and day folders, newest first, only when the day guessed from the session id misses; not the CLI\'s project folders' },
  'src/core/artifacts/node-memory.ts::nodeMemoryIds': { loops: 1, why: 'Walnut\'s own project folders of the artifact tree (tens), not the CLI\'s' },
  'src/core/project-memory.ts::walk': { loops: 1, why: 'Walnut\'s project memory tree (one MEMORY.md per Walnut project), not the CLI\'s folders' },
  'src/core/memory-dir-migration.ts::migrateProjectMemoryDirs': { loops: 1, why: 'a one-time move of Walnut\'s project memory folders' },
  'src/core/overview-log.ts::resolveProjectSkillDir': { loops: 1, why: 'Walnut\'s skill category folders (a few), not the CLI\'s project folders' },
  'src/providers/daemon-standalone.ts::repair': { loops: 1, why: 'the process manager\'s permission repair of its own storage at start, not the project folders' },
  'src/providers/daemon-standalone.ts::ensureOwnerOnlyStorage': { loops: 1, why: 'the process manager\'s permission repair of its own storage at start, not the project folders' },
  'src/providers/daemon-standalone.ts::migrateLegacyStreams': { loops: 2, why: 'a one-time move of the legacy stream files, not the project folders' },
}

const SAMPLES = path.join(__dirname, 'fixtures/serial-folder-loops')
const sample = (name: string): string => fs.readFileSync(path.join(SAMPLES, name), 'utf8')
const loopsIn = (src: string): number => Object.values(serialFolderLoops('x.ts', src)).reduce((a, b) => a + b, 0)

describe('no lookup waits on the loop once per project folder', () => {
  it('every serial per-folder loop in src/ is a listed whole-tree pass, and every listed one is still there, as many times', () => {
    const files = execFileSync('git', ['ls-files', 'src/*.ts'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
    const found: Record<string, number> = {}
    for (const f of files) {
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (!PROJECTS_ROOT.test(text)) continue
      Object.assign(found, serialFolderLoops(f, text))
    }
    expect(Object.keys(found).filter((s) => !(s in KNOWN_SERIAL)), 'a serial per-folder lookup: move it onto src/providers/fs-find-core.ts').toEqual([])
    expect(Object.entries(KNOWN_SERIAL).filter(([s, k]) => found[s] !== k.loops).map(([s, k]) => `${s}: listed ${k.loops}, found ${found[s] ?? 0}`),
      'a listed pass gained a serial loop (a lookup inside it?) or lost one: fix it, or update its count').toEqual([])
  })

  it('the detector sees the class however it is written, and not its bounded form', () => {
    const lookups: Record<string, string> = {
      access: `async function a(projectsDir, sid) { const dirs = (await fsp.readdir(projectsDir)).sort(); for (const d of dirs) { if (await fileExists(path.join(projectsDir, d, sid))) return d } }`,
      lstat: `async function b(root, sid) { for (const slug of await fs.promises.readdir(root)) { const s = await fsp.lstat(path.join(root, slug, sid)).catch(() => null); if (s) return slug } }`,
      opendir: `async function c(claudeHome) { const projects = await readdir(path.join(claudeHome, 'projects')); for (const p of projects) { const d = await opendir(p); await d.close() } }`,
      sync: `function d(projectsDir) { for (const p of fs.readdirSync(projectsDir)) { if (fs.existsSync(path.join(projectsDir, p, 'x.jsonl'))) return p } }`,
      rpc: `async function e(io, host, dir) { const folders = await io.list(host, dir); for (const f of folders ?? []) { if (await io.exists(host, f.name)) return f } }`,
      'indexed for': `async function f(projectsDir, sid) { const dirs = await fsp.readdir(projectsDir); for (let i = 0; i < dirs.length; i++) { if (await fileExists(path.join(projectsDir, dirs[i], sid))) return dirs[i] } }`,
      while: `async function g(projectsRoot, sid) { const names = await readdir(projectsRoot); let i = 0; while (i < names.length) { if (await fsp.stat(path.join(projectsRoot, names[i], sid)).catch(() => null)) return names[i]; i++ } }`,
      'do-while': `async function h(projectsRoot, sid) { const names = await readdir(projectsRoot); let i = 0; do { if (await exists(path.join(projectsRoot, names[i], sid))) return names[i] } while (++i < names.length) }`,
      'for await over opendir': `async function k(projectDir, sid) { for await (const d of await fsp.opendir(projectDir)) { if (await fsp.access(path.join(projectDir, d.name, sid)).then(() => true, () => false)) return d.name } }`,
      'listing by a same-file helper': `async function listProjects(projectsRoot) { return (await fsp.readdir(projectsRoot)).sort() }\nasync function m(projectsRoot, sid) { for (const p of await listProjects(projectsRoot)) { if (await fsp.access(path.join(projectsRoot, p, sid)).catch(() => false)) return p } }`,
      'probe by a same-file helper': `const probe = (p) => fsp.stat(p).then(() => true, () => false)\nasync function n(projectDir, sid) { const dirs = await fsp.readdir(projectDir); for (const d of dirs) { if (await probe(path.join(projectDir, d, sid))) return d } }`,
      'filter, map, sort, slice, reassignment': `async function o(sid) { const entries = await readdir(PROJECTS, { withFileTypes: true }); const folders = entries.filter((e) => e.isDirectory()); let names = folders.map((f) => f.name); names = names.sort().slice(0); for (const name of names) { if (await fsp.lstat(path.join(PROJECTS, name, sid)).catch(() => null)) return name } }`,
      'template literal root': 'async function q(home, sid) { const all = await fsp.readdir(`${home}/.claude/projects`); for (const a of all) { if (await fileExists(`${home}/.claude/projects/${a}/${sid}.jsonl`)) return a } }',
      realpathSync: `function r(projectsDir) { for (const p of fs.readdirSync(projectsDir)) fs.realpathSync(path.join(projectsDir, p)) }`,
      openSync: `function s(projectsDir) { for (const p of fs.readdirSync(projectsDir)) fs.closeSync(fs.openSync(path.join(projectsDir, p, 'x'), 'r')) }`,
      // The walk that cost 15 s (recursion through a same-file function, items from a parameter).
      'the old fs.find walk': sample('old-fs-find-walk.txt'),
      // Its listing through the file's own directories() helper.
      'the old scanCostState': sample('old-scan-cost-state.txt'),
    }
    for (const [how, src] of Object.entries(lookups)) expect(loopsIn(src), how).toBe(1)
    // Each root name a file may use lets the file in.
    for (const root of ['projectsDir', 'projectDir', 'projectsRoot', 'CLAUDE_PROJECTS_DIRS', 'PROJECTS', 'const P = `${home}/projects`', "join(home, 'projects')", '.claude/projects']) {
      expect(PROJECTS_ROOT.test(root), root).toBe(true)
    }
    // Loops are counted per function, so a second serial loop in a listed pass shows.
    const two = `async function t(projectsDir) { const dirs = await fsp.readdir(projectsDir); for (const d of dirs) await fsp.stat(d); for (const d of dirs) await fsp.access(d) }`
    expect(serialFolderLoops('x.ts', two)).toEqual({ 'x.ts::t': 2 })
    // A class property arrow is named by its property.
    const prop = `class C { find = async (projectsDir) => { for (const d of await fsp.readdir(projectsDir)) await fsp.stat(d) } }`
    expect(serialFolderLoops('x.ts', prop)).toEqual({ 'x.ts::find': 1 })
    const bounded = {
      firstInOrder: `async function u(projectsDir, sid) { const dirs = (await fsp.readdir(projectsDir)).sort(); return firstInOrder(dirs, async (d) => (await fileExists(path.join(projectsDir, d, sid)) ? d : null)) }`,
      // A loop over a fixed list of roots that reads each root once is not one per folder.
      roots: `async function v(projectsDirs, sid) { for (const dir of projectsDirs) { const slugs = await fsp.readdir(dir); if (slugs.includes(sid)) return dir } }`,
      // Batches of 64 at once (transcript-archive.ts archivedDirsOf).
      batches: `async function w(root, sid) { const dirs = (await fsp.readdir(root)).map((p) => path.join(root, p)); for (let i = 0; i < dirs.length; i += 64) { const batch = dirs.slice(i, i + 64); await Promise.all(batch.map(async (d) => exists(d))) } }`,
      // A loop over a listing that awaits no fs call.
      'no fs call': `async function x(projectsDir, sid) { for (const d of await fsp.readdir(projectsDir)) { if (d === sid) return d } }`,
    }
    for (const [how, src] of Object.entries(bounded)) expect(serialFolderLoops('x.ts', src), how).toEqual({})
  })
})
