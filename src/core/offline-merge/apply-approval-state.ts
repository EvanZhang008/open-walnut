/**
 * `approval-state`: one state of an ask the cloud companion keeps for a host it led
 * (core/approvals/led-asks.ts), written into its journal on every change (approvals/led-state.ts).
 * This Mac keeps it as a read-only mirror (approvals/led-mirrors.ts): the ask stays the
 * companion's, and nothing here answers, spends or withdraws it.
 *
 * Idempotent by the ask's id and its rev: a record met again (a drain that stopped halfway and
 * repeats), or one older than what the mirror holds, is a no-op. The records of one ask are not
 * folded in the journal; the newest rev wins here, in whatever order they arrive.
 *
 * Only the companion's journal carries the kind: a host keeps no approvals, so one from a host's
 * journal is refused (lettered, never applied). The kind is named in a drain only while the
 * experiment is on in this Mac's settings (apply-v2.ts SWITCHED_V2_KINDS), so with it off no such
 * record is handed out at all.
 */
import { log } from '../../logging/index.js';
import { COMPANION_HANDOVER_HOST } from '../companion-journal-drain.js';
import { RefusedWrite } from './patch-check.js';
import type { V2Context, V2Record } from './apply-v2.js';

export async function applyApprovalState(ctx: V2Context, record: V2Record): Promise<void> {
  if (ctx.hostKey !== COMPANION_HANDOVER_HOST) throw new RefusedWrite('the state of an approval comes only from the cloud companion that keeps it; this record came from a host and was not applied');
  const { importLedAskState, readLedAskState } = await import('../approvals/led-mirrors.js');
  const state = readLedAskState(record);
  if (!state) throw new RefusedWrite('this record is not the state of an approval the cloud companion keeps; it was not applied');
  const out = await importLedAskState(state);
  if (!out.applied) {
    ctx.result.skipped++;
    return;
  }
  ctx.result.replayed++;
  log.session.info('offline handover: a led ask\'s state is mirrored here', { host: ctx.hostKey, seq: record.seq, approvalId: state.id, status: state.view.status, rev: state.rev });
  // What follows (a held ask freed, the asking session told, a copy asked here withdrawn there) never holds the drain.
  void import('../approvals/led-mirror-effects.js').then((m) => m.afterLedAskState(out.mirror, out.before)).catch(() => undefined);
}
