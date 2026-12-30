/**
 * `approval-answer`: the person's answer to one of this leader's own asks, given on the cloud
 * companion while this leader was away (core/approvals/mac-asks-away.ts). It is recorded in the
 * leader's store as his answer, by the store's own rules: the first answer
 * wins, an ask withdrawn or ended meanwhile stays as it is.
 *
 * It counts from when this leader records it: its asker has the whole usual time to use a yes, since
 * nothing could read it before. When he tapped is kept beside it (types.ts ApprovalAnswer tappedAt).
 *
 * Only the companion's journal carries it: a host's word never decides an approval.
 * Idempotent: a record met again finds the ask answered and changes nothing.
 */
import { log } from '../../logging/index.js';
import { COMPANION_HANDOVER_HOST } from '../companion-journal-drain.js';
import { ownerOfApprovalId } from '../approvals/approval-owner.js';
import type { ApprovalDeviceKind } from '../approvals/types.js';
import { RefusedWrite } from './patch-check.js';
import type { V2Context, V2Record } from './apply-v2.js';

const KINDS: readonly ApprovalDeviceKind[] = ['iphone', 'mac-app', 'web'];

export async function applyApprovalAnswer(ctx: V2Context, record: V2Record): Promise<void> {
  if (ctx.hostKey !== COMPANION_HANDOVER_HOST) throw new RefusedWrite('an answer to an approval comes only from the cloud companion the person used; this record came from a host and decided nothing');
  const { askId, decision, digest, device, madeAt } = record;
  const by = device as { name?: unknown; kind?: unknown } | undefined;
  if (typeof askId !== 'string' || ownerOfApprovalId(askId) !== 'mac' || (decision !== 'approve' && decision !== 'deny') || typeof digest !== 'string' || !digest
    || typeof by?.name !== 'string' || !KINDS.includes(by.kind as ApprovalDeviceKind)) {
    throw new RefusedWrite('an answer you gave to an approval while your Mac was away could not be read; that approval is still open');
  }
  const { answerApproval, ApprovalError, getApproval } = await import('../approvals/store.js');
  const said = { host: ctx.hostKey, seq: record.seq, opId: record.opId, approvalId: askId, decision };
  // A yes that needs the master password is typed on this leader: the companion never takes one, so such a record is not his.
  if (decision === 'approve' && (await getApproval(askId))?.needsPasswords) throw new RefusedWrite('approving this needs your Passwords master password: approve it on your Mac');
  const at = typeof madeAt === 'number' && Number.isFinite(madeAt) && madeAt > 0 ? madeAt + ctx.offset : ctx.at;
  try {
    await answerApproval(askId, { decision, digest, device: { name: by.name, kind: by.kind as ApprovalDeviceKind }, tappedAt: at });
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    if (err.code.startsWith('already_')) {
      log.web.info('offline handover: an approval answered while away had ended here already', { ...said, code: err.code });
      ctx.result.skipped++;
      return;
    }
    throw new RefusedWrite(`your answer to an approval, given while your Mac was away, was not recorded: ${err.message}`);
  }
  // An ask asked again for it on the companion follows his answer, as after an answer given here (supersedes.ts).
  void (await import('../approvals/led-mirror-effects.js')).askedAgainSeenHere(askId);
  log.web.info('offline handover: an approval the person answered while away is answered here', said);
  ctx.result.replayed++;
}
