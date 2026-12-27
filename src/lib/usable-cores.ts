/**
 * How many cores this process may really use: the size of a local model's thread pool.
 *
 * In a container `os.cpus()` lists every core of the machine, and `os.availableParallelism()` knows
 * the pinned cores (a cpuset, taskset) but not the CPU quota (`docker --cpus 2`, a Kubernetes limit,
 * systemd's CPUQuota): on a 48-core box with a 2-core quota both say 48 (Node 22 and Bun 1.4,
 * cgroup v1, 2026-12-27). Model threads wait for each other by spinning, so 48 of them on 2 cores
 * spend the quota on waiting, and the kernel then stops the whole group until its next period.
 *
 * So: the pinned cores, cut to the tightest quota of the process's cgroup and the groups above it.
 * A quota of 2.5 cores is 2 threads, never less than 1. Without a quota, and off Linux, the answer is
 * `os.availableParallelism()`. A quota set above the container (a whole pod's), or a host's cgroup
 * tree mounted over the container's own, cannot be read from inside.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface UsableCoresDeps {
  platform?: NodeJS.Platform;
  /** The cores this process may be scheduled on. */
  parallelism?: () => number;
  /** A small kernel file, or null when it is not there. */
  read?: (file: string) => string | null;
}

/** A read of /proc or /sys is served from kernel memory: no disk, so it does not hold the loop. */
function readKernelFile(file: string): string | null {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

export function usableCores(deps: UsableCoresDeps = {}): number {
  const cores = Math.max(1, (deps.parallelism ?? os.availableParallelism)());
  if ((deps.platform ?? process.platform) !== 'linux') return cores;
  const quota = cgroupCpuQuota(deps.read ?? readKernelFile);
  return quota === null ? cores : Math.max(1, Math.min(cores, Math.floor(quota)));
}

interface CgroupMount { v2: boolean; root: string; dir: string }

/** Where the cgroup trees that can hold a CPU quota are mounted (/proc/self/mountinfo). */
function cpuMounts(mountinfo: string): CgroupMount[] {
  const mounts: CgroupMount[] = [];
  for (const line of mountinfo.split('\n')) {
    const [left, right] = line.split(' - ');
    if (!right) continue;
    const [fsType, , superOptions = ''] = right.split(' ');
    const [, , , root, dir] = left.split(' ');
    if (fsType === 'cgroup2') mounts.push({ v2: true, root, dir });
    else if (fsType === 'cgroup' && superOptions.split(',').includes('cpu')) mounts.push({ v2: false, root, dir });
  }
  return mounts;
}

/** This process's group in the v2 tree, or in the v1 tree of the cpu controller (/proc/self/cgroup). */
function groupPath(cgroups: string, v2: boolean): string | null {
  for (const line of cgroups.split('\n')) {
    const [, id, controllers, group] = /^(\d+):([^:]*):(.*)$/.exec(line) ?? [];
    if (group !== undefined && (v2 ? id === '0' && !controllers : controllers.split(',').includes('cpu'))) return group;
  }
  return null;
}

/** The quota one group sets, in cores; null when it sets none. */
function quotaOf(dir: string, v2: boolean, read: (file: string) => string | null): number | null {
  const [quota, period] = v2
    ? (read(path.join(dir, 'cpu.max')) ?? '').trim().split(/\s+/).map(Number)
    : ['cpu.cfs_quota_us', 'cpu.cfs_period_us'].map((name) => Number(read(path.join(dir, name)) ?? NaN));
  // v2 writes `max`, v1 writes -1, for no limit.
  return quota > 0 && period > 0 ? quota / period : null;
}

/** The tightest CPU quota over this process, in cores, or null when nothing limits it. */
function cgroupCpuQuota(read: (file: string) => string | null): number | null {
  const cgroups = read('/proc/self/cgroup') ?? '';
  let tightest: number | null = null;
  for (const { v2, root, dir } of cpuMounts(read('/proc/self/mountinfo') ?? '')) {
    const group = groupPath(cgroups, v2);
    if (group === null) continue;
    // A container sees its own group as the mount itself, so its path is not below the mount's root.
    const below = path.relative(root, group);
    let at = below.startsWith('..') ? dir : path.join(dir, below);
    for (;;) {
      const quota = quotaOf(at, v2, read);
      if (quota !== null && (tightest === null || quota < tightest)) tightest = quota;
      if (at === dir || at === path.dirname(at)) break;
      at = path.dirname(at);
    }
  }
  return tightest;
}
