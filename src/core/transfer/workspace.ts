/**
 * Moving a task's workspace to another host: pack it where it is, put the pack
 * on the target, decide where the work lives there. The new session applies
 * the pack itself (clone, apply the patch, unpack untracked files, install what
 * is missing): an agent handles authentication, a missing tool or a conflict
 * far better than a fixed script, and every step it takes is visible.
 *
 * The files travel host to host when the target can reach the source over its
 * own SSH (the daemon there pulls them with scp); otherwise this server relays
 * them in chunks. Whichever worked is remembered in the target's profile, so
 * the next transfer between the same two hosts tries the route that works first.
 */
import path from 'node:path';
import { log } from '../../logging/index.js';
import { interruptedByShutdown } from '../server-stopping.js';
import type { PackMeta, PackReply } from './daemon-transfer-client.js';
import { LOCAL_HOST } from './planner.js';
import { WALNUT_HOME } from '../../constants.js';
import { readHostProfile, recordReach, repoKey, type HostProfile } from '../hosts/host-profile.js';

/**
 * Where a host keeps transfer files: beside this server's own data dir here (an
 * isolated server never writes into another's), `~/.open-walnut-transfers`
 * elsewhere. Outside the data dir on purpose: git-sync never carries packed code
 * to the companion, and the daemon refuses file writes under its own runtime
 * root (`~/.open-walnut/tmp`, where the session streams live), so a transfer
 * file there could never be copied (2026-10-21: clouddev to Mac failed with
 * "fs.copy refused: path outside the mutation floor").
 */
export function transfersDir(host: string): string {
  return host === LOCAL_HOST ? `${WALNUT_HOME.replace(/\/+$/, '')}-transfers` : '~/.open-walnut-transfers';
}

const KEEP_TRANSFER_FILES_MS = 7 * 24 * 3600_000;

/** A transfer folder's name: a transfer's `xf-<uuid>` or a start placement's
 *  `xf-place-<task id head>-<base36 time>` (start-placement.ts). */
export const TRANSFER_ENTRY = /^xf-(?:[0-9a-f-]+|place-[0-9a-z-]+)$/;

/** Remove this machine's transfer files older than a week (the new session has
 *  long applied them). Only transfer entries (TRANSFER_ENTRY), never anything else
 *  in the folder, and never a private transcript stage (an `.attempt` inside): a
 *  transfer that did not finish keeps its stage until someone decides about it.
 *  Runs with every task-dir sweep (task-dir-sweep.ts), not only when a transfer
 *  starts: 2026-11-14 the Mac held 14.8 GB of them, placement packs never swept. */
export async function pruneLocalTransfers(now = Date.now()): Promise<number> {
  const fsp = await import('node:fs/promises');
  const dir = transfersDir(LOCAL_HOST);
  const names = await fsp.readdir(dir).catch(() => [] as string[]);
  let removed = 0;
  for (const name of names) {
    if (!TRANSFER_ENTRY.test(name)) continue;
    const stat = await fsp.stat(path.join(dir, name)).catch(() => null);
    if (!stat || now - stat.mtimeMs < KEEP_TRANSFER_FILES_MS) continue;
    if (await fsp.lstat(path.join(dir, name, '.attempt')).then(() => true, (e: NodeJS.ErrnoException) => e.code !== 'ENOENT')) continue;
    await fsp.rm(path.join(dir, name), { recursive: true, force: true }).catch(() => {});
    removed++;
  }
  return removed;
}

export interface MovedWorkspace {
  meta: PackMeta;
  /** Directory on the target host holding the pack files. */
  bundleDir: string;
  files: string[];
  route: 'direct' | 'relay';
  /** Bytes moved. */
  bytes: number;
}

interface SshTarget { host: string; user?: string; port?: number }

/** How the target host would address the source over its own SSH (none for this Mac). */
async function sshTargetOf(sourceHost: string): Promise<SshTarget | null> {
  if (sourceHost === LOCAL_HOST) return null;
  const { getConfig } = await import('../config-manager.js');
  const def = (await getConfig()).hosts?.[sourceHost] as { hostname?: string; user?: string; port?: number; transport?: 'ssh' | 'net' | 'door'; cloud_box?: boolean } | undefined;
  // No SSH door (the host network, the cloud box): the copy goes through the links (relayFile).
  const { hostHasSshRoute } = await import('../hosts/host-status.js');
  if (def && !hostHasSshRoute(def)) return null;
  const hostname = def?.hostname || sourceHost;
  if (!/^[A-Za-z0-9._-]+$/.test(hostname)) return null;
  return { host: hostname, ...(def?.user ? { user: def.user } : {}), ...(def?.port ? { port: def.port } : {}) };
}

export async function moveWorkspace(opts: {
  transferId: string;
  sourceHost: string;
  sourceCwd: string;
  targetHost: string;
}): Promise<MovedWorkspace> {
  const client = await import('./daemon-transfer-client.js');
  const { withLinkWait, MOVE_LINK_WAIT_MS } = await import('./link-wait.js');
  const sourceDir = `${transfersDir(opts.sourceHost)}/${opts.transferId}/pack`;
  // A link that drops while the workspace is copied is waited for (link-wait.ts).
  return withLinkWait(MOVE_LINK_WAIT_MS, async () => {
    const pack: PackReply = await client.packWorkspace(opts.sourceHost, { cwd: opts.sourceCwd, outDir: sourceDir });
    // Nothing reads this source copy once the target holds it (transfer.ts reads `moved` only).
    return copyPack(pack, { sourceHost: opts.sourceHost, targetHost: opts.targetHost, bundleDir: `${transfersDir(opts.targetHost)}/${opts.transferId}/pack`, dropSource: true });
  });
}

/**
 * Put a pack made on `sourceHost` into `bundleDir` on `targetHost`: host to host
 * over the target's own SSH when it reaches the source, else relayed through
 * this server in chunks. Each file is checked against its sha256.
 */
export async function copyPack(pack: PackReply, opts: { sourceHost: string; targetHost: string; bundleDir: string; dropSource?: boolean }): Promise<MovedWorkspace> {
  const client = await import('./daemon-transfer-client.js');
  const bundleDir = opts.bundleDir;
  const bytes = pack.files.reduce((n, f) => n + f.size, 0);

  const ssh = await sshTargetOf(opts.sourceHost);
  const profile = await readHostProfile(opts.targetHost).catch(() => null);
  const knownBad = ssh && profile?.observed.reaches[opts.sourceHost]?.ok === false
    && Date.now() - Date.parse(profile.observed.reaches[opts.sourceHost].at) < 24 * 3600_000;
  if (ssh && !knownBad) {
    try {
      const reach = await client.reachHost(opts.targetHost, ssh);
      if (reach.reachable) {
        const fetched = await client.fetchFromHost(opts.targetHost, {
          ...ssh,
          files: pack.files.map((f) => ({
            remotePath: `${pack.outDir}/${f.name}`, localPath: `${bundleDir}/${f.name}`, size: f.size, sha256: f.sha256,
          })),
        });
        if (fetched.ok) {
          await recordReach(opts.targetHost, opts.sourceHost, true);
          if (opts.dropSource) void dropSourcePack(pack.outDir, opts);
          return { meta: pack.meta, bundleDir, files: pack.files.map((f) => f.name), route: 'direct', bytes };
        }
        const why = fetched.results.find((r) => !r.ok)?.error ?? 'copy failed';
        await recordReach(opts.targetHost, opts.sourceHost, false, why);
      } else {
        await recordReach(opts.targetHost, opts.sourceHost, false, reach.error);
      }
    } catch (err) {
      // This server is stopping: no relay either, and the direct route is not judged on it.
      if (interruptedByShutdown(err)) throw err;
      log.session.info('transfer: direct host-to-host copy unavailable, relaying', {
        from: opts.sourceHost, to: opts.targetHost, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  for (const f of pack.files) {
    await client.relayFile(opts.sourceHost, `${pack.outDir}/${f.name}`, opts.targetHost, `${bundleDir}/${f.name}`, { size: f.size, sha256: f.sha256 });
  }
  if (opts.dropSource) void dropSourcePack(pack.outDir, opts);
  return { meta: pack.meta, bundleDir, files: pack.files.map((f) => f.name), route: 'relay', bytes };
}

/** The source host's pack folder: `<transfers dir>/<entry>/pack` or `<entry>/<n>/pack`,
 *  or a resent pack's `…/pack-again-<n>` (transfer-errors.ts). */
const SOURCE_PACK = /-transfers\/xf-[^/]+\/(?:\d+\/)?pack(?:-again-\d+)?$/;

/**
 * Once every file of a pack sits on another host, checked by its sha256, the
 * source's copy is only a copy of a workspace that is still there: remove it
 * now instead of keeping it a week (2026-11-14: 293 such packs, 9.4 GB, filled
 * the Mac while the copies on the target were long applied). Only a caller that
 * never reads the source pack again asks for it (copyPack's dropSource): a task
 * move (task-work.ts) keeps its packs as the backup clearMovedCopies restores
 * from. Same host, or the same folder: the pack is the one the target applies,
 * so it stays. Best effort: a miss waits for pruneLocalTransfers on this machine.
 */
export async function dropSourcePack(outDir: string, opts: { sourceHost: string; targetHost: string; bundleDir?: string }): Promise<boolean> {
  if (opts.sourceHost === opts.targetHost || outDir === opts.bundleDir || !SOURCE_PACK.test(outDir)) return false;
  try {
    const { DaemonFileReader } = await import('../daemon-file-reader.js');
    await new DaemonFileReader(opts.sourceHost).removePath(outDir, true, 60_000);
    return true;
  } catch (err) {
    // A stopping server leaves it to the sweep too, without a line that reads like a host fault.
    if (interruptedByShutdown(err)) return false;
    log.session.info('transfer: the source copy of a moved pack stays until the transfers prune', {
      host: opts.sourceHost, dir: outDir, error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** The folder a repository goes to on a host that has not seen it. */
export function defaultWorkRoot(profile: HostProfile | null): string {
  const home = profile?.probed?.home;
  return `${home || '~'}/walnut-work`;
}

/**
 * Where the work lives on the target: a path the target already knows for
 * this repository, else a fresh folder under walnut-work named after it.
 * Returns the directory the session starts in (the repo root plus the source's
 * subdirectory) and whether the repository is expected to exist there already.
 */
export function chooseTargetCwd(meta: PackMeta | null, sourceCwd: string, profile: HostProfile | null): {
  cwd: string; repoRoot: string; known: boolean; key: string;
} {
  const folder = path.posix.basename(meta?.root || sourceCwd) || 'workspace';
  const key = repoKey(meta?.remotes?.[0]?.url, folder);
  const knownPath = profile?.observed.repoPaths[key]?.path;
  const repoRoot = knownPath || `${defaultWorkRoot(profile)}/${folder}`;
  const rel = meta?.relCwd ?? '';
  // A repository the host does not have yet starts in its (empty) root, so the
  // session can clone into it; a subdirectory there would make the root non-empty.
  return { cwd: rel && knownPath ? `${repoRoot}/${rel}` : repoRoot, repoRoot, known: !!knownPath, key };
}

/** One shell word: single-quoted unless it is plain. */
function shWord(v: string): string {
  return /^[A-Za-z0-9@._+-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`;
}

/** The `git config` line that gives a new clone the source repository's commit identity. */
function identityCommand(identity: PackMeta['identity']): { who: string; command: string } | null {
  const name = identity?.name?.trim();
  const email = identity?.email?.trim();
  if (!name && !email) return null;
  const parts: string[] = [];
  if (name) parts.push(`git config user.name ${shWord(name)}`);
  if (email) parts.push(`git config user.email ${shWord(email)}`);
  return { who: [name, email && `<${email}>`].filter(Boolean).join(' '), command: parts.join(' && ') };
}

/** Steps for the new session to set the workspace up from the pack. */
export function workspaceInstructions(moved: MovedWorkspace, target: { repoRoot: string; known: boolean }): string {
  const m = moved.meta;
  const lines: string[] = [];
  const has = (name: string) => moved.files.includes(name);
  lines.push(`The workspace was packed on the old host and copied here (${moved.route === 'direct' ? 'host to host' : 'through Walnut'}) into ${moved.bundleDir}: ${moved.files.join(', ')}. meta.json there describes it.`);
  if (m.kind === 'git') {
    // Only a URL another host can clone from: a remote that is a folder on the old host is not one.
    const url = m.upstreamUrl ?? m.remotes?.find((r) => !/^(\/|~\/|file:\/\/)/.test(r.url))?.url;
    const remote = m.remotes?.find((r) => r.url === url) ?? (url ? { name: 'origin', url } : undefined);
    lines.push(`It is a git repository${remote ? ` (remote ${remote.name}: ${remote.url})` : ' with no remote another host can clone from'}, branch ${m.branch ?? '(detached)'} at ${m.head ?? 'no commit yet'}.`);
    if (target.known) {
      lines.push(`This host already has it at ${target.repoRoot}. Keep any local changes there: fetch, then check out the branch above (create it at the commit if needed).`);
    } else {
      lines.push(`Set it up at ${target.repoRoot}${remote ? `: clone ${remote.url} into it (\`mkdir -p ${target.repoRoot} && git -C ${target.repoRoot} clone ${remote.url} .\`), then check out ${m.branch ?? m.head}` : ` (\`mkdir -p ${target.repoRoot} && git -C ${target.repoRoot} init\` first)`}.`);
    }
    const id = identityCommand(m.identity);
    if (id) {
      lines.push(target.known
        ? `The old host's repository commits as ${id.who}, an identity of its own. If this checkout commits as the machine does (\`git config user.email\` here prints the same as \`git -C / config user.email\`), set it the same way: \`${id.command}\`.`
        : `A clone copies no git config, so give it the identity the old host's repository sets for itself (${id.who}): \`${id.command}\`.`);
    }
    if (has('repo.bundle')) lines.push(`The commits that are not on the remote are in repo.bundle${m.bundle?.base ? ` (based on ${m.bundle.base})` : ' (a full bundle)'}: \`git fetch <bundle> ${m.branch ?? 'HEAD'}\` and move the branch to it.`);
    if (has('changes.patch')) lines.push('Then apply the uncommitted changes, leaving them uncommitted and unstaged as they were: `git apply changes.patch` (use --3way if it does not apply cleanly).');
    if (has('untracked.tgz')) lines.push('Unpack untracked.tgz at the repository root for the files git does not track.');
    if (!target.known && m.relCwd) lines.push(`The work was in ${m.relCwd} inside the repository: continue there once it is set up.`);
    if (m.untracked?.skipped?.length) lines.push(`Left out (too large to move): ${m.untracked.skipped.slice(0, 20).join(', ')}${m.untracked.skipped.length > 20 ? ', …' : ''}.`);
  } else {
    lines.push(m.tooLarge
      ? 'It was not a git repository and was too large to move; recreate what you need from the conversation.'
      : `It was not a git repository: unpack workspace.tgz into ${target.repoRoot}.`);
  }
  return lines.join('\n');
}
