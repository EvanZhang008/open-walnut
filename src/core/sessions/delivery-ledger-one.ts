/**
 * One message's trail from the delivery ledger (sessions/delivery-ledger.ts owns the format), read
 * without parsing the rest: the ledger is up to 15 days of about 1 MB, and a lookup by id parsed all
 * of it (2026-12-23: a script asked for 119 messages in 17 seconds, and the server grew from 2.9 GB
 * to 5.0 GB). The files are searched as bytes, a chunk at a time, and only the lines that can bear on
 * the message are parsed.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { log } from '../../logging/index.js';
import { lineUuidFor } from '../../providers/batch-uuid.js';
import { DELIVERY_KEEP_DAYS, DELIVERY_LEDGER_DIR, START_LINE_PREFIX, recordDelivery, trailsOf, type DeliveryLine, type DeliveryTrail } from './delivery-ledger.js';

/** Bytes read at a time: one such buffer is all a lookup holds, however big the ledger is (a longer line grows it). */
const CHUNK_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;

/** One day's lines that hold one of these values as a whole JSON string, in file order. Answers the buffer, for the next file. */
async function linesHolding(file: string, needles: readonly Buffer[], out: DeliveryLine[], buf: Buffer): Promise<Buffer> {
  const fh = await fsp.open(file, 'r').catch(() => null);
  if (!fh) return buf;
  try {
    let kept = 0;
    for (;;) {
      if (kept === buf.length) buf = Buffer.concat([buf, Buffer.allocUnsafe(buf.length)]);
      const { bytesRead } = await fh.read(buf, kept, buf.length - kept);
      const have = kept + bytesRead;
      // Whole lines only; at the end of the file, what is left too (a torn last line does not parse).
      const end = bytesRead ? buf.subarray(0, have).lastIndexOf(NEWLINE) + 1 : have;
      const whole = buf.subarray(0, end);
      const starts = new Map<number, number>();
      for (const needle of needles) {
        for (let at = whole.indexOf(needle); at >= 0;) {
          const stop = whole.indexOf(NEWLINE, at);
          const to = stop < 0 ? end : stop;
          starts.set(whole.lastIndexOf(NEWLINE, at) + 1, to);
          at = to >= end ? -1 : whole.indexOf(needle, to);
        }
      }
      for (const [from, to] of [...starts].sort((a, b) => a[0] - b[0])) {
        try { out.push(JSON.parse(whole.toString('utf-8', from, to)) as DeliveryLine); } catch { /* a torn line */ }
      }
      if (!bytesRead) return buf;
      buf.copyWithin(0, end, have);
      kept = have - end;
    }
  } finally { await fh.close(); }
}

/**
 * What else bears on this message, from the lines read so far: the queue row that carried it (where
 * that row is, the message is), and for a session's first line (no row names it) its session and the
 * uuid it was read under, which is how trailsOf finds its read and its turn's end; a message sent while this server was away has that uuid too.
 */
function alsoNeeded(id: string, lines: readonly DeliveryLine[]): string[] {
  const carrier = lines.filter((l) => l.step === 'carried' && l.id && l.ids?.includes(id)).at(-1)?.id;
  const ids = carrier ? [id, carrier] : [id];
  const own = lines.filter((l) => l.step !== 'read' && l.id && ids.includes(l.id));
  return [...ids, ...own.flatMap((l) => [l.step === 'written' && l.id!.startsWith(START_LINE_PREFIX) ? l.sessionId : undefined, l.lineUuid])].filter((v): v is string => !!v);
}

/** The trail `trailsOf` gives this message over every kept day, or null when the ledger has none. */
export async function deliveryTrailOf(id: string, nowMs = Date.now()): Promise<DeliveryTrail | null> {
  let values = new Set([id]);
  let buf: Buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  for (;;) {
    const needles = [...values].map((v) => Buffer.from(JSON.stringify(v)));
    const lines: DeliveryLine[] = [];
    for (let i = DELIVERY_KEEP_DAYS - 1; i >= 0; i--) {
      const day = new Date(nowMs - i * 24 * 3600_000).toISOString().slice(0, 10);
      buf = await linesHolding(path.join(DELIVERY_LEDGER_DIR(), `${day}.ndjson`), needles, lines, buf);
    }
    const next = new Set([...values, ...alsoNeeded(id, lines)]);
    if (next.size === values.size) return trailsOf(lines, nowMs).find((t) => t.id === id) ?? null;
    values = next;
  }
}

/** How far the carrier knows a message got: into the CLI's input, into the queue of its host, or not known (a write that broke off). */
export type PersonSendReached = 'cli' | 'host-queue' | 'unsure';

/**
 * A person's message that reached its session without this leader (person-delivery.ts
 * personMessageDelivered, which every such carrier goes through), recorded when the leader hears of it:
 * who sent it, when, and which way it went (`via`). Their host reports only that the row was written and
 * read, never whose it was, so an audit that counts a person's messages by sender missed every one sent
 * while the leader was away. It went through no queue of this server, and gets the steps a message has here,
 * so whoever reads the ledger reads every message one way: `queued` when it was sent, and once in the CLI's
 * input its `written`, when no fact of the host said so (a host's direct path reports none), with the uuid of
 * its line, by which its `read` and its turn's end are its own though another machine wrote the line
 * (trailsOf). The rest of a message in its host's queue is that host's to say. Once per message: a record
 * drained again adds nothing.
 * Best effort, as every ledger write: a failure is logged and keeps nothing from the task.
 */
export async function recordPersonSentAway(m: { id: string | undefined; sessionId: string; taskId?: string; source: string; at: number; via: string; reached: PersonSendReached }): Promise<void> {
  if (!m.id) {
    log.session.warn('delivery ledger: a message delivered without the leader names no id; not recorded', { sessionId: m.sessionId, via: m.via });
    return;
  }
  try {
    const trail = await deliveryTrailOf(m.id);
    if (trail?.steps.some((s) => s.step === 'sent')) return;
    const row = { at: new Date(m.at).toISOString(), id: m.id, sessionId: m.sessionId, ...(m.taskId ? { taskId: m.taskId } : {}), via: m.via,
      ...(m.reached === 'cli' ? { lineUuid: lineUuidFor([{ id: m.id }]) } : {}) };
    await recordDelivery({ ...row, step: 'sent', from: 'person', source: m.source });
    if (m.reached === 'unsure') return;
    const has = (step: DeliveryLine['step']): boolean => trail?.steps.some((s) => s.step === step) === true;
    if (!has('queued')) await recordDelivery({ ...row, step: 'queued', source: m.source });
    if (m.reached !== 'cli') return;
    if (!has('written')) await recordDelivery({ ...row, step: 'written' });
    if (has('read')) return;
    // Best effort and never awaited: the record that told of it waits for no machine.
    const { readAwaySend } = await import('./away-send-read.js');
    void readAwaySend({ id: m.id, sessionId: m.sessionId, lineUuid: lineUuidFor([{ id: m.id }]) });
  } catch (err) {
    log.session.warn('delivery ledger: a message delivered without the leader was not recorded', { sessionId: m.sessionId, messageId: m.id, error: err instanceof Error ? err.message : String(err) });
  }
}
