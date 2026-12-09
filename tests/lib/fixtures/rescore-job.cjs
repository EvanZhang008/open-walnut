/**
 * The rescore job of the embed-worker protocol (embed-worker.ts), for the
 * fixture workers: the same read and math as the real worker
 * (src/lib/hybrid-search/doc-vec-cosine.ts) on a readonly connection to the
 * host's index file, or the file the job names (an index borrowing this
 * embedder, borrowed-embedder.ts). Returns a promise of the reply to send: a
 * recall job (`rescore.recall`) runs the real worker's first-passage read until
 * its stop time.
 */
const path = require('node:path');

const SRC = path.join(__dirname, '../../../src/lib');

async function rescoreReply(msg, workerData) {
  const { id, rescore } = msg;
  try {
    const dbPath = rescore.dbPath || (workerData && workerData.dbPath);
    if (!dbPath) return { id, error: 'no index db for the rescore' };
    // The real worker opens SQLite through src/lib/sqlite.ts (bun:sqlite).
    const Database = require(path.join(SRC, 'sqlite.ts')).default;
    const { readMaxCosines, readRecallCosines } = require(path.join(SRC, 'hybrid-search', 'doc-vec-cosine.ts'));
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      if (rescore.recall) {
        const read = await readRecallCosines(db, new Int8Array(rescore.vec), rescore.ids, rescore.recall.stopAt);
        return { id, rescore: { ids: [...read.best.keys()], cos: [...read.best.values()], partial: read.partial } };
      }
      const best = readMaxCosines(db, new Int8Array(rescore.vec), rescore.ids);
      return { id, rescore: { ids: [...best.keys()], cos: [...best.values()] } };
    } finally {
      db.close();
    }
  } catch (err) {
    return { id, error: String((err && err.message) || err) };
  }
}

module.exports = { rescoreReply };
