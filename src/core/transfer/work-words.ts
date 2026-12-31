/** A move's refusal, and which repository a remote URL names (task-work.ts, work-plan.ts). */
import type { PackMeta } from './daemon-transfer-client.js';

export class TaskWorkError extends Error {
  constructor(message: string, readonly status: number, readonly code: string) {
    super(message);
    this.name = 'TaskWorkError';
  }
}

/** Two remote URLs of one repository (ssh and https spellings, `.git`, credentials). */
export function sameRepoUrl(a: string | undefined, b: string | undefined): boolean {
  const norm = (u: string | undefined): string => {
    if (!u) return '';
    let s = u.trim().toLowerCase().replace(/^[a-z+]+:\/\//, '').replace(/^[^@/]+@/, '').replace(/\.git$/, '').replace(/\/+$/, '');
    // scp-like `host:owner/repo`
    s = s.replace(/^([^/:]+):(?!\d)/, '$1/');
    return s;
  };
  const x = norm(a);
  return !!x && x === norm(b);
}

/** The URL another host clones this repository from: the one its pack was measured against, else (an older server) the first remote that is not a local folder. */
export function cloneUrlOf(meta: PackMeta): string | undefined {
  if (meta.upstreamUrl) return meta.upstreamUrl;
  return meta.remotes?.find((r) => !/^(\/|~\/|file:\/\/)/.test(r.url))?.url;
}
