/**
 * JSX-spread key ratchet: no value spread into a JSX element carries a `key`.
 *
 * React reads `key` before props, so a spread that holds one is a key React
 * cannot see, and the dev build warns on every render ("A props object
 * containing a "key" prop is being spread into JSX"). SessionMessage spread a
 * history system line's group member (`systemGroupMemberFromHistory`, which
 * carries the row's key for the grouped list) into SystemLineCollapsible; the
 * browser audit of tests/e2e/browser/codex-interrupt-send.spec.ts caught it on
 * the Codex thread-change notice. The unit tests compile TSX without the dev
 * JSX runtime, so only a check of the types finds the whole class.
 *
 * With the TypeScript checker over web/src (web/tsconfig.json), every
 * `{...expr}` attribute whose type has a `key` property declared in Walnut's own
 * code (not React's optional prop-type key) is flagged (tests/helpers/jsx-spread-key-scan.ts).
 * The scan runs in a worker thread under bun: it is one synchronous call of about
 * 50 s, which held this test worker's event loop past what vitest's RPC allows.
 */
import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { spreadsCarryingKey, type SpreadScan } from '../helpers/jsx-spread-key-scan.js';

const repoRoot = path.resolve(__dirname, '../..');

/** The scan, in a worker thread where the runtime runs a .ts module as one (bun), else here. */
async function scan(): Promise<SpreadScan> {
  if (!(globalThis as { Bun?: unknown }).Bun) return spreadsCarryingKey(repoRoot);
  const worker = new Worker(path.join(repoRoot, 'tests/helpers/jsx-spread-key-scan.ts'), { workerData: { jsxSpreadScan: true, repoRoot } });
  try {
    return await new Promise<SpreadScan>((resolve, reject) => {
      worker.once('message', (result: SpreadScan) => resolve(result));
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error(`the scan's worker exited with ${code} before it answered`)));
    });
  } finally {
    void worker.terminate();
  }
}

describe('JSX spreads', () => {
  it('never spread a value that carries a React key', async () => {
    const { found, files, spreads } = await scan();
    // It read web/src and met spreads: an empty answer is a finding, not a scan that read nothing.
    expect(files).toBeGreaterThan(100);
    expect(spreads).toBeGreaterThan(0);
    expect(found).toEqual([]);
  }, 120_000);
});
