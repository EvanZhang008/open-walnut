/**
 * Which files a session changed, as its record tells: its edit tools (Edit, Write, MultiEdit) and the
 * plain file commands Walnut reads in its shell lines (cp, mv, a redirect). A change any other command
 * made (codegen, a script) is not in it, so a caller says so where it matters (task-work.ts names what
 * else changed there).
 */
import type { SessionRecord } from '../types.js';
import { log } from '../../logging/index.js';
import { engineCaps } from '../agents/engine-registry.js';
import { LOCAL_HOST } from './planner.js';
import { interruptedByShutdown } from '../server-stopping.js';

const CHANGES_DEADLINE_MS = 60_000;

/** The files a session changed under one root (a repository, or the plain folder it ran in). */
export interface OwnGroup {
  root: string;
  /** Relative to `root`. */
  paths: string[];
  /** The old names of renamed files, which only a repository's patch needs: of a file that came from outside
   *  `root` it is the bare name, which may be another writer's file here. */
  renamedFrom: string[];
  /**
   * For each file whose whole history the session's record holds, the sha256 of the file when the
   * session first touched it: the clear after a move takes a file back only when that equals HEAD,
   * so no other writer's edit sits under the session's.
   */
  before(): Promise<Record<string, string>>;
}

const trim = (p: string) => p.replace(/\/+$/, '') || '/';

/**
 * Every group of files the session changed on `host`; null when the list could not be read (it may be the
 * next time). `noRecord`: nothing says what it changed and nothing will: its transcript is gone, or it is
 * another engine's, whose edits Walnut does not read.
 */
export async function ownGroups(session: SessionRecord, host: string): Promise<{ groups: OwnGroup[]; noRecord?: true } | null> {
  try {
    const { computeSessionChanges } = await import('../session-changes.js');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const res = await Promise.race([
      computeSessionChanges(session.claudeSessionId, session.cwd ?? undefined, host === LOCAL_HOST ? undefined : host, session.outputFile ?? undefined),
      new Promise<null>((r) => { timer = setTimeout(() => r(null), CHANGES_DEADLINE_MS); timer.unref?.(); }),
    ]);
    if (timer) clearTimeout(timer);
    if (!res) return null;
    const noRecord = !res.groups.length && (!!res.noRecord || (!!session.engine && engineCaps(session.engine).historySource !== 'provider-jsonl'));
    return { ...(noRecord ? { noRecord: true as const } : {}), groups: res.groups.map((g) => ({
      root: trim(g.repoRoot),
      paths: [...new Set(g.files.map((f) => f.relPath).filter(Boolean))],
      renamedFrom: [...new Set(g.files.flatMap((f) => (f.oldRelPath ? [f.oldRelPath] : [])))],
      before: async () => {
        const before: Record<string, string> = {};
        const { createHash } = await import('node:crypto');
        const sha = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
        const until = Date.now() + CHANGES_DEADLINE_MS;
        for (const f of g.files) {
          // A rename, or a record that could not be rebuilt whole, never clears.
          if (!f.relPath || f.oldRelPath || f.status === 'renamed') continue;
          let full: { before: string; partial: boolean } | null = res.light ? null : f;
          if (!full && f.filePath && Date.now() < until && Object.keys(before).length < 200) {
            const { fetchSessionFileChangeViaDaemon } = await import('../session-changes.js');
            full = (await fetchSessionFileChangeViaDaemon(session.claudeSessionId, session.cwd ?? undefined, host === LOCAL_HOST ? undefined : host, f.filePath).catch(() => null))?.file ?? null;
          }
          if (full && !full.partial && typeof full.before === 'string') before[f.relPath] = sha(full.before);
        }
        return before;
      },
    })) };
  } catch (err) {
    // This server is stopping: the move pauses (an unknown list would carry only the committed state).
    if (interruptedByShutdown(err)) throw err;
    log.session.info('task move: the session\'s own changes could not be read', { sessionId: session.claudeSessionId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Files the session changed under `repoRoot`, repo-relative, with their `before` (OwnGroup). null when the list is unknown.
 *  `alias`: the session's own name for that folder, when a link leads there. */
export async function ownFiles(session: SessionRecord, repoRoot: string, host: string, alias = repoRoot): Promise<{ paths: string[]; before: Record<string, string>; noRecord?: true } | null> {
  const known = await ownGroups(session, host);
  if (!known) return null;
  const mine = known.groups.filter((g) => g.root === trim(repoRoot) || g.root === trim(alias));
  return { ...(known.noRecord ? { noRecord: true as const } : {}), paths: [...new Set(mine.flatMap((g) => [...g.paths, ...g.renamedFrom]))], before: Object.assign({}, ...await Promise.all(mine.map((g) => g.before()))) as Record<string, string> };
}
