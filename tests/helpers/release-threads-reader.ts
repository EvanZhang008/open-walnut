/**
 * The newest release tag's reader of a threads file (src/core/org/threads-model.ts as that release
 * shipped it, from git show), written to a temp dir with its imports pointed at today's helpers, so a
 * test can read a file the new code wrote the way the previous release would, and back.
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
  // The newest release by its version (a release's commit need not be an ancestor of this branch).
  let tags: string[] = []
  try { tags = execFileSync('git', ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean) } catch { return null }
  const tag = tags[0]
  if (!tag) return null
  let src = ''
  try { src = execFileSync('git', ['show', `${tag}:src/core/org/threads-model.ts`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { return null }
  if (!src || src.includes(lacks)) return null
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-release-reader-'))
  const org = path.join(ROOT, 'src/core/org/')
  const core = path.join(ROOT, 'src/core/')
  const file = path.join(dir, 'threads-model.ts')
  fs.writeFileSync(file, src.replace(/from '\.\/([^']+)'/g, (_m, p: string) => `from '${org}${p}'`).replace(/from '\.\.\/([^']+)'/g, (_m, p: string) => `from '${core}${p}'`))
  return file
}
