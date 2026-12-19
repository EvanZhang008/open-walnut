/**
 * What every transfer shares: the result type of a transfer (TransferResult) and
 * the small helpers around it (a host's label, a home-relative path on a host, a
 * file written onto a host, a daemon refusal as its HTTP answer). The transfer
 * itself runs in the same task, in in-task.ts.
 */
import os from 'node:os';
import { thisMachine } from '../own-machine.js';
import { LOCAL_HOST, TransferError } from './planner.js';
import { hostDisplayName } from '../hosts/host-display-name.js';
import type { HostProfile } from '../hosts/host-profile.js';

export interface TransferResult {
  taskId: string;
  title: string;
  sessionId?: string;
  sourceTaskId: string;
  sourceCompleted: boolean;
  /** The work stayed in the same task (in-task.ts, every transfer since 2026-12-18): `taskId` is the source's own. */
  sameTask?: true;
  /** In the task: the switch's state (`pending` while the running turn ends first) and id. The answer's own
   *  `state` stays the job's ("done"), as /api/v1 always had it. */
  switchState?: 'pending' | 'switching' | 'done';
  switchId?: string;
  /** brief: the new session started from a handoff brief; carried: the conversation went to the new session as
   *  context; resumed: the task's earlier session on that engine took it back; live: the running session took
   *  the new model, effort or mode. */
  history?: 'brief' | 'carried' | 'resumed' | 'live';
  /** A move: what of the work came along, one line per piece. */
  moved?: string[];
  /** `cwd` is left out while a transfer in the task waits for the running turn (state pending). */
  target: { engine: string; host: string; cwd?: string; model?: string; effort?: string; permissionMode?: string };
  transcriptPath?: string;
}

export function hostLabel(host: string): string {
  return host === LOCAL_HOST ? thisMachine() : hostDisplayName(host);
}

export function expandHome(p: string, host: string, profile: HostProfile | null): string {
  if (!p.startsWith('~')) return p;
  const home = host === LOCAL_HOST ? os.homedir() : profile?.probed?.home;
  if (!home) throw new TransferError(`Walnut does not know the home directory on ${host} yet; pass an absolute cwd`, 409, 'unknown_home');
  return p.replace(/^~/, () => home);
}

/**
 * A file this server made (a transcript), written onto `host`. Inside a link wait (a task move,
 * link-wait.ts) it goes in parts that wait out a dropped link (part-retry.ts); a daemon without
 * fs.writePart takes a small file whole. Outside a wait: whole up to 4 MB, else in parts, one try each.
 */
export async function writeTargetFile(host: string, filePath: string, content: string): Promise<void> {
  const bytes = Buffer.from(content, 'utf8');
  const { currentLinkWait } = await import('./link-wait.js');
  const { writeFileInParts } = await import('./daemon-transfer-client.js');
  const big = bytes.length > 4 * 1024 * 1024;
  if (currentLinkWait()) {
    try {
      await writeFileInParts(host, filePath, bytes);
      return;
    } catch (err) {
      const { DaemonNeedsUpgradeError } = await import('../daemon-file-reader.js');
      if (!(err instanceof DaemonNeedsUpgradeError) || big) throw err;
    }
  }
  if (big) {
    // One try per part, as before link waits.
    await writeFileInParts(host, filePath, bytes, { retries: 1 });
    return;
  }
  const { DaemonFileReader } = await import('../daemon-file-reader.js');
  await new DaemonFileReader(host).writeFile(filePath, content);
}

/** A daemon refusal as the HTTP answer it is (an old daemon, an absent host); also the host profile's refresh (routes/transfer-v1.ts). */
export async function hostFailure(err: unknown): Promise<unknown> {
  const { DaemonNeedsUpgradeError } = await import('../daemon-file-reader.js');
  const { TransferHostOfflineError, TransferServerStoppingError } = await import('./daemon-transfer-client.js');
  if (err instanceof DaemonNeedsUpgradeError) return new TransferError(err.message, 409, 'daemon_upgrade_required');
  if (err instanceof TransferHostOfflineError) return new TransferError(err.message, 502, 'host_offline');
  // This server's own stop closed the link: the host is fine, and the transfer can be asked again once Walnut is back.
  if (err instanceof TransferServerStoppingError) return new TransferError(`${err.message} The transfer stopped with it; ask for it again once Walnut is back.`, 503, 'server_restarting');
  return err;
}
