/**
 * What a push round of a host's copy allocates when nothing the copy holds changed
 * (src/core/host-slice.ts buildChangedHostSlice): measured in a child with the collector off, so
 * the child's growth is every byte the round allocated, garbage included
 * (tests/helpers/host-slice-round-allocation-proc.ts).
 *
 * 2026-12-14, the Mac: task churn ran a round about every 3 s, and every round built every
 * connected host's copy whole: 11.4 MB allocated for this machine's copy, 17.6 MB for a dev
 * host's, about 4 MB a second of garbage, and ~95% of the copies were thrown away for an
 * unchanged hash. The largest steady allocator found in the server's memory bursts.
 */
import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const CHILD = path.join(ROOT, 'tests/helpers/host-slice-round-allocation-proc.ts');
const MB = 1024 * 1024;

interface Got { sessions: number; tasks: number; json: number; noWrite: number; otherTask: number; otherTaskWithIndex: number; whole: number; diag: unknown }

function runChild(home: string): Promise<Got> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CHILD], {
      cwd: ROOT,
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      env: {
        ...process.env,
        HOME: home,
        OPEN_WALNUT_HOME: path.join(home, 'walnut'),
        WALNUT_DAEMON_DIR: path.join(home, 'daemon'),
        // The collector off: growth is allocation (a Bun option, as BUN_JSC_verboseDiskCache in src/binary/selftest.ts).
        BUN_JSC_useGC: '0',
      },
    }, (err, stdout, stderr) => {
      const last = stdout.trim().split('\n').pop() ?? '';
      if (err || !last.startsWith('{')) { reject(new Error(`child failed: ${err?.message ?? ''}\n${stderr.slice(-2000)}`)); return; }
      resolve(JSON.parse(last));
    });
  });
}

describe('a host copy push round', () => {
  it.skipIf(!process.versions.bun)('allocates under 1 MB when nothing the copy holds changed, a whole build several', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'host-slice-round-alloc-'));
    try {
      const got = await runChild(home);
      const mb = (n: number) => `${(n / MB).toFixed(2)} MB`;
      const said = `no write ${mb(got.noWrite)}, another task written ${mb(got.otherTask)} (${mb(got.otherTaskWithIndex)} with the store's index of the new list), whole build ${mb(got.whole)} (copy ${mb(got.json)} of JSON) ${JSON.stringify(got.diag)}`;
      // The fixture is a copy of the Mac's size: 150 sessions, 500 tasks, about 1 MB of JSON.
      expect(got.sessions, said).toBe(150);
      expect(got.tasks, said).toBe(500);
      expect(got.json, said).toBeGreaterThan(0.5 * MB);
      expect(got.noWrite, said).toBeLessThan(1 * MB);
      // A write to a task no copy holds: the round reads the rows again, writes none (the store's own
      // index of the new list is made once per change for all its readers, and is left out here).
      // About 0.7 MB of JS heap a round, and the process grows 1.0 to 1.1 MB at the median on a Linux
      // test host (2026-12-14, the heap steady, the growth by whole blocks): 2 MB keeps the cut from the
      // whole build's 13 MB in sight without failing on how pages are touched.
      expect(got.otherTask, said).toBeLessThan(2 * MB);
      // What the round used to cost: the bound above is a real cut, not the fixture being small.
      expect(got.whole, said).toBeGreaterThan(3 * MB);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 180_000);
});
