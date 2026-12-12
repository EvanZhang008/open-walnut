/**
 * What an older-history read allocates per byte of transcript it reads (session-history.ts
 * readSessionHistoryRange over jsonl-window.ts): measured in a child with the collector off, so
 * the child's growth is every byte the read allocated, garbage included
 * (tests/helpers/window-read-allocation-proc.ts).
 *
 * 2026-12-12, the Mac: the thread answer reader's first read of a long chat after a restart paged
 * back eight pages, 27 windows of 4 MB, and the server grew by 648 MB in 499 ms (its collector
 * runs late in a 1.8 GB heap). Nothing kept that memory: every byte was copied about eight times on
 * its way to a row (the chunk joined to the one before, a string per line, the window's text joined
 * from them, Walnut's own lines merged into a third copy, then the parse). The class this holds
 * down is any such copy of a window's text: the fixture's lines hold non-Latin-1 text, as real
 * transcripts do, so one more copy of it costs two bytes per byte and puts a read over the bound
 * (a copy of the raw bytes alone adds one, and stays under it).
 * Measured with this fixture: 7.1 bytes allocated per byte read before, 4.0 after.
 */
import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const CHILD = path.join(ROOT, 'tests/helpers/window-read-allocation-proc.ts');
/** Bytes allocated per byte read, at most: the read buffer, the decoded lines, the parse and its rows. */
const MAX_PER_BYTE = 5.5;

function runChild(home: string): Promise<{ bytesRead: number; grewBytes: number; messages: number }> {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [CHILD], {
      cwd: ROOT,
      timeout: 90_000,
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

describe('an older-history read', () => {
  it.skipIf(!process.versions.bun)('allocates at most a few times the transcript bytes it reads', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'window-read-alloc-'));
    try {
      const got = await runChild(home);
      expect(got.messages).toBeGreaterThan(100);
      const perByte = got.grewBytes / got.bytesRead;
      expect(perByte, `allocated ${(got.grewBytes / 1048576).toFixed(0)} MB to read ${(got.bytesRead / 1048576).toFixed(0)} MB`).toBeLessThan(MAX_PER_BYTE);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 120_000);
});
