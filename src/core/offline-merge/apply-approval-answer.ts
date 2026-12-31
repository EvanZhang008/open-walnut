/**
 * `approval-answer`: the person's answer to one of this leader's own asks, given on the cloud
 * companion while this leader was away (core/approvals/mac-asks-away.ts). It is recorded in the
 * leader's store as his answer, by the store's own rules: the first answer
 * wins, an ask withdrawn or ended meanwhile stays as it is.
 *
 * A yes that lets nothing run is told him in the drain's letter, for he read "approved" on his phone:
 * the ask ran out, was withdrawn, gave way to another request of its task, is not the request he
 * saw, or was denied by him before. Not a no (nothing ran, as he wanted), not a yes the Mac has already, and not an
 * ask whose step was asked again as another one, which has his answer or waits for it itself.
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
import type { ApprovalDeviceKind, ApprovalRecord } from '../approvals/types.js';
import { RefusedWrite } from './patch-check.js';
import type { V2Context, V2Record } from './apply-v2.js';

const KINDS: readonly ApprovalDeviceKind[] = ['iphone', 'mac-app', 'web'];

/** The letter keeps 160 characters of a reason (walnut-letters/offline-conflict.ts), and why it did not run comes after the name. */
const short = (what: string): string => (what.length > 48 ? `${what.slice(0, 47)}\u2026` : what).replace(/\s+/g, ' ');

/**
 * Why his yes let nothing run, as a sentence about the ask `name`; undefined when nothing is to be
 * told. It says what that approval did, never that the step was not done: the step can have been
 * asked again on the companion, in a record of this same drain that comes after.
 */
function nothingRan(code: string, ask: ApprovalRecord | undefined): ((name: string) => string) | undefined {
  if (code === 'already_expired') return (n) => `you approved ${n}, but its time ran out before your Mac was back, so that approval let nothing run`;
  if (code === 'already_canceled' && ask?.supersededBy) return (n) => `you approved ${n}, but its task asked for something else in its place, so that approval let nothing run`;
  if (code === 'already_canceled') return (n) => `you approved ${n}, but it was withdrawn before your Mac was back, so that approval let nothing run`;
  if (code === 'already_denied') return (n) => `you approved ${n}, but you had denied it before, so that approval let nothing run`;
  if (code === 'changed') return (n) => `you approved ${n}, but it is not the request you saw, so nothing ran${ask?.status === 'pending' ? '; it still waits for you' : ''}`;
  if (code === 'not_found') return (n) => `you approved ${n}, so that approval let nothing run`;
  return undefined;
}

/** The step was asked again as another ask, proven (supersedes.ts): that one has his answer, or waits in his list. */
async function askedAgain(ask: ApprovalRecord): Promise<boolean> {
  // Withdrawn for an ask the companion keeps: only a proven claim does that (supersedes.ts). An ask of this leader's own in its place is another request.
  if (ownerOfApprovalId(ask.supersededBy) === 'companion') return true;
  const { claimProblem } = await import('../approvals/supersedes.js');
  const { ledMirrorsClaiming } = await import('../approvals/led-mirrors.js');
  return (await ledMirrorsClaiming(ask.id)).some((m) => m.supersedes && claimProblem(ask, m.supersedes, m.view) === null);
}

export async function applyApprovalAnswer(ctx: V2Context, record: V2Record): Promise<void> {
  if (ctx.hostKey !== COMPANION_HANDOVER_HOST) throw new RefusedWrite('an answer to an approval comes only from the cloud companion the person used; this record came from a host and decided nothing');
  const { approvalId, decision, digest, device, madeAt, changesYes, withdrawn } = record;
  const by = device as { name?: unknown; kind?: unknown } | undefined;
  if (typeof approvalId !== 'string' || ownerOfApprovalId(approvalId) !== 'mac' || (decision !== 'approve' && decision !== 'deny') || typeof digest !== 'string' || !digest
    || typeof by?.name !== 'string' || !KINDS.includes(by.kind as ApprovalDeviceKind)) {
    throw new RefusedWrite('an answer you gave to an approval while your Mac was away could not be read; that approval is still open');
  }
  const { answerApproval, ApprovalError, getApproval } = await import('../approvals/store.js');
  const said = { host: ctx.hostKey, seq: record.seq, opId: record.opId, approvalId, decision };
  // A yes that needs the master password is typed on this leader: the companion never takes one, so such a record is not his.
  if (decision === 'approve' && (await getApproval(approvalId))?.needsPasswords) throw new RefusedWrite('approving this needs your Passwords master password: approve it on your Mac');
  if (withdrawn === true && decision === 'approve') {
    log.web.info('offline handover: an approval he took back while away lets nothing run', said);
    ctx.result.skipped++;
    return;
  }
  const at = typeof madeAt === 'number' && Number.isFinite(madeAt) && madeAt > 0 ? madeAt + ctx.offset : ctx.at;
  try {
    await answerApproval(approvalId, { decision, digest, device: { name: by.name, kind: by.kind as ApprovalDeviceKind }, tappedAt: at, ...(decision === 'deny' && changesYes === true ? { changesYes: true } : {}) });
  } catch (err) {
    if (!(err instanceof ApprovalError)) throw err;
    const ask = await getApproval(approvalId);
    const did = decision === 'approve' && !(ask && await askedAgain(ask)) ? nothingRan(err.code, ask) : undefined;
    if (did) throw new RefusedWrite(did('an approval'), { forPerson: did(ask ? `"${short(ask.what)}"` : 'a request that is gone') });
    if (decision === 'deny' && changesYes === true && ask?.consumedAt) {
      const late = (n: string): string => `you denied ${n} after you had approved it, but your Mac had let it run by then`;
      throw new RefusedWrite(late('an approval'), { forPerson: late(`"${short(ask.what)}"`) });
    }
    if (err.code.startsWith('already_')) {
      log.web.info('offline handover: an approval answered while away had ended here already', { ...said, code: err.code });
      ctx.result.skipped++;
      return;
    }
    throw new RefusedWrite(`your answer to an approval, given while your Mac was away, was not recorded: ${err.message}`);
  }
  // An ask asked again for it on the companion follows his answer, as after an answer given here (supersedes.ts).
  void (await import('../approvals/led-mirror-effects.js')).askedAgainSeenHere(approvalId);
  log.web.info('offline handover: an approval the person answered while away is answered here', said);
  ctx.result.replayed++;
}
