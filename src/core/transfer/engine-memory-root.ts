/**
 * The folder Claude Code files a session's memory under (`projects/<that folder's name>/memory`). It is not the
 * session's own folder: "derived from the git repository, so all worktrees and subdirectories within the same repo
 * share one auto memory directory. Outside a git repo, the project root is used" (code.claude.com/docs/en/memory).
 * The transcript is filed under the session's folder, so the two part in a worktree and in a repository's subfolder:
 * looked for beside the transcript, the memory of either was not found and a move left it behind without a word.
 *
 * As measured on 2.1.358 (the memory path a session names in its prompt):
 *   repo, repo/sub/x                    -> repo
 *   a worktree of repo, a folder in it  -> repo
 *   a worktree of a bare store.git      -> store.git
 *   a submodule, a clone inside a repo  -> itself
 *   a folder in no repository           -> itself
 */
import path from 'node:path';
import type { RecordsIo } from './engine-records.js';

const up = path.posix;
/** A `.git` file, `commondir`: one short line each. */
const POINTER_MAX = 64 * 1024;

/** `dir` and every folder above it, nearest first. */
function upward(dir: string): string[] {
  const out = [dir];
  for (let d = dir; up.dirname(d) !== d;) { d = up.dirname(d); out.push(d); }
  return out;
}

/** That folder for a session that runs in `cwd` on `host`, as a real path there. */
export async function memoryRootOn(io: Pick<RecordsIo, 'realpath' | 'read' | 'exists'>, host: string, cwd: string): Promise<string> {
  const real = await io.realpath(host, cwd).catch(() => cwd);
  const line = async (p: string) => (await io.read(host, p, POINTER_MAX).catch(() => null))?.toString('utf8').trim() ?? '';
  const there = (p: string) => io.exists(host, p).catch(() => false);
  const dirs = upward(real);
  const held = await Promise.all(dirs.map((d) => there(up.join(d, '.git'))));
  const root = dirs[held.indexOf(true)];
  if (root === undefined) return real;
  // A folder: the repository itself. A file: a worktree or a submodule, and only a worktree's store names a common one.
  if (await there(up.join(root, '.git', 'HEAD'))) return root;
  const store = /^gitdir:\s*(.+)$/m.exec(await line(up.join(root, '.git')))?.[1]?.trim();
  if (!store) return root;
  const gitDir = up.resolve(root, store);
  const common = await line(up.join(gitDir, 'commondir'));
  if (!common) return root;
  const main = up.resolve(gitDir, common);
  return up.basename(main) === '.git' ? up.dirname(main) : main;
}
