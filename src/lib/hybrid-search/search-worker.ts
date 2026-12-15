/**
 * The search worker thread's entry (search-worker-core.ts serves it, search-reader.ts starts it).
 *
 * A worker loads its code from a file of its own, so this file is an entry of every build: tsup
 * writes dist/lib/hybrid-search/search-worker.js, and the compiled Walnut file carries it as a
 * second entry (scripts/build-binary.mjs), as it does src/providers/history-ready-worker.ts. Run
 * from source, it is this file.
 *
 * In the compiled file `import.meta.url` of every module reads a global the main thread set
 * (scripts/build-binary.mjs), which a worker thread does not share: the starter passes it, and it
 * is set here before the modules that read it at load (src/lib/sqlite.ts) are imported.
 */
import { parentPort, workerData } from 'node:worker_threads';

const data = workerData as { file?: string; bundleUrl?: string; drop?: SharedArrayBuffer } | null;
const scope = globalThis as Record<string, unknown>;
if (data?.bundleUrl && scope.__WALNUT_BUNDLE_URL__ === undefined) scope.__WALNUT_BUNDLE_URL__ = data.bundleUrl;
if (parentPort && data?.file) {
  const { serveSearchWorker } = await import('./search-worker-core.js');
  serveSearchWorker(parentPort, data.file, data.drop);
}
