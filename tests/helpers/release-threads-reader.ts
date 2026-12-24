/**
 * The newest release tag's reader of a threads file (src/core/org/threads-model.ts as that release
 * shipped it, from git show), written to a temp dir with its imports pointed at today's helpers, so a
 * test can read a file the new code wrote the way the previous release would, and back. The same for
 * another module of src/core/org/ (releaseModule), at the release or at another build.
 *
 * `lacks`: a word the release's model must not hold yet (the new field under test); when it already
 * does, the release is not the one before the change and the answer is null, as it is in a clone
 * with no release tag. Callers skip their round trips on null (it.skipIf).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')

/** The path of the release's threads model, ready to import, or null (no tag, or the release already knows `lacks`). */
export function releaseThreadsReader(lacks: string): string | null {
  return releaseModule('src/core/org/threads-model.ts', lacks)
}

/**
 * Any module under src/core/org/ as an earlier build shipped it, ready to import, or null (no such
 * build here, or it already knows `lacks`). `ref`: the build, the newest release tag by default; a
 * ref such as refs/trunk/main reads the build production ran before the change (absent in a clone
 * without it: null). `siblings`: modules of the same folder it imports that are read from that build
 * too (a rule list the reader checks against), the rest pointed at today's. A module that build
 * imports and today's tree no longer has comes from that build as well, with what it imports.
 */
export function releaseModule(file: string, lacks: string, ref?: string, siblings: readonly string[] = []): string | null {
  let at = ref
  if (!at) {
    // The newest release by its version (a release's commit need not be an ancestor of this branch).
    let tags: string[] = []
    try { tags = execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean) } catch { return null }
    at = tags[0]
    if (!at) return null
  }
  const show = (f: string): string => { try { return execFileSync('git', ['show', `${at}:${f}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return '' } }
  const src = show(file)
  if (!src || src.includes(lacks)) return null
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-release-reader-'))
  const org = path.join(ROOT, 'src/core/org/')
  const core = path.join(ROOT, 'src/core/')
  const kept = new Set(siblings.map((f) => path.basename(f).replace(/\.ts$/, '.js')))
  const point = (text: string): string => text
    .replace(/from '\.\/([^']+)'/g, (m, p: string) => (kept.has(p) || gone(p) ? m : `from '${org}${p}'`))
    .replace(/from '\.\.\/([^']+)'/g, (_m, p: string) => `from '${core}${p}'`)
  // A module deleted since that build: written beside the reader once, its own imports pointed the same way.
  function gone(p: string): boolean {
    const name = p.replace(/\.js$/, '.ts')
    if (fs.existsSync(path.join(org, name))) return false
    const text = show(`src/core/org/${name}`)
    if (!text) return false
    kept.add(p)
    fs.writeFileSync(path.join(dir, name), point(text))
    return true
  }
  for (const f of siblings) {
    // A sibling that build did not have yet: it imports none.
    const text = show(f)
    if (!text) continue
    fs.writeFileSync(path.join(dir, path.basename(f)), point(text))
  }
  const out = path.join(dir, path.basename(file))
  fs.writeFileSync(out, point(src))
  return out
}
