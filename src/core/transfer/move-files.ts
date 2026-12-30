/**
 * What of a task's files a move carries and what stays, as records (`MoveFiles`) and in plain words.
 * One source for both: the look before a move (work-look.ts), the outcome on the task
 * (Task.engine_switch.files) and the lines the new session reads (describePiece).
 */
import type { PackMeta } from './daemon-transfer-client.js';
import type { Stay } from '../../providers/transfer-stays-core.js';
import type { SetUpRefs } from '../../providers/transfer-refs-core.js';

/** `again`: made again on the new host by an install or a build. */
export interface FileGoes { code: 'repository' | 'folder' | 'files'; words: string; names?: string[]; count?: number; bytes?: number }
export interface FileStays {
  /** The pack's reasons (transfer-stays-core.ts), then the plan's: another writer's changes, a shared checkout, a folder that never rides. */
  code: Stay['why'] | 'others' | 'shared' | 'folder';
  words: string; names?: string[]; count?: number; bytes?: number; why: string; again?: true;
}
export interface MoveFiles { goes: FileGoes[]; stays: FileStays[] }

export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export function size(bytes: number): string {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return bytes < 1024 ** 3 ? `${Math.round(bytes / 1024 ** 2)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}
const some = (names: readonly string[], n: number, total = names.length): string => `${names.slice(0, n).join(', ')}${total > n ? `, and ${total - Math.min(n, names.length)} more` : ''}`;

/** To the new session, which alone can tell: a script's output is in no record of what a session changed. */
export const FETCH_OWN = 'If a command of this task made one of them, copy it from there.';

/** Files changed in a checkout others share that are not known to be the task's. */
export const OTHERS_WHY = 'the task\'s record does not name them, so another session or person may have changed them';

const WHY: Record<Stay['why'], { why: string; say: string }> = {
  secret: { why: 'keys and sign-ins never move', say: 'Keys and sign-ins never move; set them up on the new host' },
  ignored: { why: 'git ignores it', say: 'Git ignores these, so they stayed on the old host; copy what is needed' },
  rebuild: { why: 'an install or a build makes it again', say: 'Not carried, an install or a build makes them again' },
  large: { why: 'past the size limit', say: 'Past the size limit, so they stayed on the old host' },
  failed: { why: 'it could not be packed', say: 'Could not be packed, so they stayed on the old host' },
};

/** The branches and stashes of a worktree's repository, which it shares with the others there. */
function sharedWords(s: NonNullable<PackMeta['sharedRefs']>): string {
  return [...(s.branches ? [count(s.branches, 'other branch', 'other branches')] : []), ...(s.stashes ? [count(s.stashes, 'stash', 'stashes')] : [])].join(' and ');
}

/** What one pack says of itself. `source`: the folder it was packed from. */
export function packFiles(source: string, meta: PackMeta): MoveFiles {
  const out: MoveFiles = { goes: [], stays: [] };
  if (meta.kind === 'git') {
    const what = [
      ...(meta.ahead ? [`${count(meta.ahead, 'commit')} no remote has`] : []),
      ...(meta.changedFiles ? [`${count(meta.changedFiles.count, 'changed file')}`] : []),
      ...(meta.untracked?.count ? [`${count(meta.untracked.count, 'new file')}`] : []),
      ...(meta.refs?.branches.length ? [count(meta.refs.branches.length, 'other branch', 'other branches')] : []),
      ...(meta.refs?.stashes.length ? [count(meta.refs.stashes.length, 'stash', 'stashes')] : []),
    ];
    out.goes.push({ code: 'repository', words: `${source}${meta.branch ? ` on ${meta.branch}` : ''}${what.length ? `: ${what.join(', ')}` : ''}`, names: [source], ...(meta.untracked?.bytes ? { bytes: meta.untracked.bytes } : {}) });
  } else if (!meta.tooLarge) {
    const n = meta.folder?.count ?? meta.own?.length;
    if (n !== 0) out.goes.push({ code: meta.own ? 'files' : 'folder', words: n === undefined ? source : `${source}: ${count(n, 'file')}`, names: meta.own?.slice(0, 8) ?? [source], ...(n !== undefined ? { count: n } : {}), ...(meta.folder ? { bytes: meta.folder.bytes } : {}) });
  }
  for (const s of meta.stays ?? []) {
    out.stays.push({
      code: s.why, words: `${source}: ${some(s.sample, 5, s.count)}`, names: s.sample, count: s.count, ...(s.bytes ? { bytes: s.bytes } : {}),
      why: s.note ? `${WHY[s.why].why}: ${s.note}` : WHY[s.why].why, ...(s.why === 'rebuild' ? { again: true as const } : {}),
    });
  }
  if (meta.limited && meta.limited.leftOutTracked + meta.limited.leftOutUntracked > 0) {
    const n = meta.limited.leftOutTracked + meta.limited.leftOutUntracked;
    out.stays.push({ code: 'others', words: `${source}: ${some(meta.limited.leftOut, 5, n)}`, names: meta.limited.leftOut.slice(0, 8), count: n, why: OTHERS_WHY });
  }
  if (meta.sharedRefs) out.stays.push({ code: 'shared', words: `${sharedWords(meta.sharedRefs)} of ${meta.sharedRefs.of}`, why: 'its worktrees share them' });
  return out;
}

/** The lines under a piece: what of it stayed and why, and what came beside the checkout. */
export function describeStays(meta: Pick<PackMeta, 'stays' | 'sharedRefs'> | undefined, refs?: SetUpRefs): string[] {
  const lines: string[] = [];
  if (refs) {
    const came = [...(refs.branches.length ? [`branch ${refs.branches.join(', ')}`] : []), ...(refs.stashes ? [count(refs.stashes, 'stash', 'stashes')] : [])];
    if (came.length) lines.push(`  Also came: ${came.join('; ')}.`);
    if (refs.beside.length) lines.push(`  ${refs.beside.join(', ')}: the moved branch, beside the one of that name here, which went elsewhere.`);
    if (refs.failed) lines.push(`  Did not come, still on the old host: ${refs.failed}.`);
  }
  for (const s of meta?.stays ?? []) lines.push(`  ${WHY[s.why].say}: ${some(s.sample, 8, s.count)}${s.bytes ? ` (${size(s.bytes)})` : ''}${s.note ? ` (${s.note})` : ''}.`);
  if (meta?.sharedRefs) lines.push(`  ${sharedWords(meta.sharedRefs)} of ${meta.sharedRefs.of} stayed: its worktrees share them.`);
  return lines;
}
