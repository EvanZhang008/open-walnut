/**
 * The delivery ledger read again and again (sessions/delivery-ledger.ts owns the format: one
 * append-only file per UTC day under DELIVERY_LEDGER_DIR).
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DELIVERY_KEEP_DAYS, DELIVERY_LEDGER_DIR, type DeliveryLine } from './delivery-ledger.js';

/**
 * A reader of the ledger's last days that keeps only the lines `keep` takes and, on each later read,
 * parses only what was appended since (the ledger is append-only per day; a file that shrank or is
 * gone is read again from its start). For a caller that reads the same days every few minutes (the
 * thread reply sweep, 2026-11-29 review: a claim that stands reread up to 15 MB every 5 minutes).
 */
export function deliveryLineTail(keep: (l: DeliveryLine) => boolean): { read(days: number, nowMs?: number): Promise<DeliveryLine[]> } {
  const files = new Map<string, { offset: number; lines: DeliveryLine[] }>();
  // One read at a time: two at once would both take the same new bytes and move the offset twice,
  // past lines nobody read.
  let last: Promise<unknown> = Promise.resolve();
  return {
    read(days, nowMs = Date.now()) {
      const run = last.then(() => readNow(days, nowMs));
      last = run.catch(() => {});
      return run;
    },
  };

  async function readNow(days: number, nowMs: number): Promise<DeliveryLine[]> {
    const out: DeliveryLine[] = [];
    const seen = new Set<string>();
    for (let i = Math.min(days, DELIVERY_KEEP_DAYS) - 1; i >= 0; i--) {
      const name = `${new Date(nowMs - i * 24 * 3600_000).toISOString().slice(0, 10)}.ndjson`;
      seen.add(name);
      const p = path.join(DELIVERY_LEDGER_DIR(), name);
      const size = (await fsp.stat(p).catch(() => null))?.size;
      if (size === undefined) { files.delete(name); continue; }
      let f = files.get(name);
      if (!f || size < f.offset) f = { offset: 0, lines: [] };
      if (size > f.offset) {
        const fh = await fsp.open(p, 'r');
        try {
          const buf = Buffer.alloc(size - f.offset);
          const { bytesRead } = await fh.read(buf, 0, buf.length, f.offset);
          // Whole lines only: a line still being written is read next time.
          const end = buf.subarray(0, bytesRead).lastIndexOf(0x0a);
          if (end >= 0) {
            let n = 0;
            for (const t of buf.subarray(0, end).toString('utf-8').split('\n')) {
              if (!t.trim()) continue;
              try { const l = JSON.parse(t) as DeliveryLine; if (keep(l)) f.lines.push(l); } catch { /* a torn line */ }
              if (++n % 500 === 0) await new Promise((r) => setImmediate(r));
            }
            f.offset += end + 1;
          }
        } finally { await fh.close(); }
      }
      files.set(name, f);
      out.push(...f.lines);
    }
    for (const k of [...files.keys()]) if (!seen.has(k)) files.delete(k);
    return out;
  }
}
