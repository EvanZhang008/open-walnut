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
import fs from 'node:fs';
import path from 'node:path';
import type { RecordsIo } from './engine-records.js';
import { TransferCommandError } from './transfer-errors.js';

const up = path.posix;
/** A `.git` file, `commondir`: one short line each. */
const POINTER_MAX = 64 * 1024;

/** `dir` and every folder above it, nearest first. */
function upward(dir: string): string[] {
  const out = [dir];
  for (let d = dir; up.dirname(d) !== d;) { d = up.dirname(d); out.push(d); }
  return out;
}

/** The real path of `cwd` on `host`: of a folder deleted since, by the nearest one above it that is there (a home is often a link). */
export async function realDirOn(io: Pick<RecordsIo, 'realpath'>, host: string, cwd: string): Promise<string> {
  try { return await io.realpath(host, cwd); } catch (e) {
    if (e instanceof TransferCommandError || (e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      const above = up.dirname(cwd);
      return above === cwd || above === '.' ? cwd : up.join(await realDirOn(io, host, above), up.basename(cwd));
    }
    throw e;
  }
}

/**
 * That folder for a session that runs in `cwd` on `host`, as a real path there. Throws when the host does not
 * answer: a guess would put the memory where no session reads it, and call it placed.
 */
export async function memoryRootOn(io: Pick<RecordsIo, 'realpath' | 'read' | 'exists'>, host: string, cwd: string): Promise<string> {
  const real = await realDirOn(io, host, cwd);
  const line = async (p: string) => {
    const b = await io.read(host, p, POINTER_MAX).catch((e: unknown) => {
      // A `.git` folder that holds no repository names no other store.
      if (/\bEISDIR\b/.test(String((e as Error)?.message))) return null;
      throw e;
    });
    return b?.toString('utf8').trim() ?? '';
  };
  const there = (p: string) => io.exists(host, p);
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

/** This machine's files, read directly (the standby batch runs beside them). */
export const localFiles: Pick<RecordsIo, 'realpath' | 'read' | 'exists'> = {
  realpath: (_host, p) => fs.promises.realpath(p),
  read: async (_host, p, max) => {
    const st = await fs.promises.stat(p).catch(() => null);
    return st && st.size <= max ? fs.promises.readFile(p) : null;
  },
  exists: (_host, p) => fs.promises.access(p).then(() => true, () => false),
};
