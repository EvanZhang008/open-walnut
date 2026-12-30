/**
 * An ask of the leader's own, read and answered on the cloud companion while the leader is away.
 *
 * The leader keeps such an ask for its whole life (approval-owner.ts): only its store decides it,
 * and only that store's tokens wait on it or spend it. What this box does is what a person needs
 * who is asked and whose Mac went to sleep a moment later (2026-12-29: Approve on the phone answered
 * 503 three times, and the step went on 74 minutes later than it had to):
 *
 *   - it shows the ask, from its copy of the leader's waiting asks (replication/kinds/open-asks.ts);
 *   - it takes the person's answer and keeps it for the leader in its journal, kind
 *     `approval-answer`, one per ask: the first answer stands, as in the leader's store. The leader
 *     records it as he gave it when it drains (offline-merge/apply-approval-answer.ts), before the
 *     asker reads anything. Here the ask reads as answered from then on;
 *   - the same step asked again on this box meanwhile (supersedes.ts), with a proof that holds, is
 *     the one its command waits on: it is listed in place of the leader's, and his answer to the
 *     leader's is its answer too, given before (answerToCarry) or after (answerMacAsk) it was
 *     asked, so one tap decides the step once. The leader hears the answer all the same: its
 *     command may never have heard of the new ask, and a yes both have is used once (supersedes.ts).
 *
 * It never reads an ask for an asker: a wait, a consume and a withdrawal of the leader's ask are
 * refused here as before (web/routes/approvals-led.ts). Without a copy of the ask (the switch off,
 * the ask made too late to be copied, an older leader) every route answers as before too. Nothing
 * here runs on the leader or on a host.
 */
import { log } from '../../logging/index.js'
import { bus } from '../event-bus.js'
import { appendForMac, companionJournalRecords } from '../companion-journal.js'
import { openAsksHere, type OpenAskRow } from '../replication/kinds/open-asks.js'
import { ownerOfApprovalId } from './approval-owner.js'
import { APPROVAL_CHANGED, answerApproval, ApprovalError, asksAsStored, type AnswerInput } from './store.js'
import { claimProblemOf, type SupersedesClaim, type SupersedingAsk } from './supersedes.js'
import { isTerminal, type ApprovalAnswer, type ApprovalRecord, type ApprovalView } from './types.js'

/** The journal kind that carries his answer to the leader. */
export const MAC_ASK_ANSWER_KIND = 'approval-answer'

/** One answer as the journal carries it. */
export interface MacAskAnswer { askId: string; decision: AnswerInput['decision']; digest: string; device: AnswerInput['device']; madeAt: number }

/** Answers the leader took, shown until a round of the copy from after that says what the ask is now. */
const taken = new Map<string, { answer: MacAskAnswer; at: number }>()

const answersWaiting = (): MacAskAnswer[] => companionJournalRecords()
  .filter((r) => r.kind === MAC_ASK_ANSWER_KIND && typeof r.askId === 'string') as unknown as MacAskAnswer[]

/** The leader acked these records (companion-journal.ts ackCompanionJournal). */
export function macAskAnswersAcked(records: readonly Record<string, unknown>[], now = Date.now()): void {
  for (const r of records) if (typeof r.askId === 'string') taken.set(r.askId, { answer: r as unknown as MacAskAnswer, at: now })
}

/** The ask asked again on this box for `row`'s, its claim proven, that still stands for the step; the newest. */
function askedAgainHere(row: OpenAskRow, led: readonly ApprovalRecord[]): ApprovalRecord | undefined {
  return led.filter((y) => y.owner && y.supersedes === row.ask.id && y.supersedesProof && (y.status === 'pending' || y.status === 'approved' || y.status === 'denied')
    && claimProblemOf(row.ask, row.proofs, { id: y.supersedes, proof: y.supersedesProof }, y) === null).at(-1)
}

interface Kept { view: ApprovalView; again?: ApprovalRecord }

/** Every ask of the leader's this box can show now, with what became of it here. */
async function kept(): Promise<Kept[]> {
  const { rows, heardAt } = await openAsksHere()
  for (const [id, t] of taken) if (heardAt > t.at || !rows.some((r) => r.ask.id === id)) taken.delete(id)
  if (!rows.length) return []
  const answers = new Map<string, MacAskAnswer>([...[...taken].map(([id, t]) => [id, t.answer] as const), ...answersWaiting().map((a) => [a.askId, a] as const)])
  const led = await asksAsStored()
  const now = Date.now()
  return rows.map((row) => {
    const a = answers.get(row.ask.id)
    const again = askedAgainHere(row, led)
    const answer: ApprovalAnswer | undefined = a ? { decision: a.decision, at: new Date(a.madeAt).toISOString(), mode: 'tap', device: a.device } : again?.answer
    if (answer) return { view: { ...row.ask, status: answer.decision === 'approve' ? 'approved' : 'denied', answer }, ...(again ? { again } : {}) }
    if (Date.parse(row.ask.expiresAt) <= now) return { view: { ...row.ask, status: 'expired' } }
    return { view: row.ask, ...(again ? { again } : {}) }
  })
}

/** The leader's ask `id` as this box can show it; undefined when it holds no copy of it. */
export async function macAskHere(id: string): Promise<ApprovalView | undefined> {
  if (ownerOfApprovalId(id) !== 'mac') return undefined
  return (await kept()).find((k) => k.view.id === id)?.view
}

/** The leader's asks for the person's list here. One asked again on this box is listed as that ask alone. */
export async function macAsksHere(opts: { status?: 'pending' | 'all'; viewer?: string } = {}): Promise<ApprovalView[]> {
  // The copy holds the person's own asks only: a test run sees none of them.
  if (opts.viewer) return []
  return (await kept()).filter((k) => !k.again && (opts.status === 'all' || k.view.status === 'pending')).map((k) => k.view)
}

/**
 * The answer an ask made here now is made with (store.ts CreateInput answered): he answered the
 * leader's ask of the same step on this box a moment ago, and its command, which could not hear
 * that, asks the step again. Only for a claim that holds, only while the leader has not taken the
 * answer (it could have let the step through already), and a yes only once: a later run of the
 * command is a new step, and he is asked.
 */
export async function answerToCarry(claim: SupersedesClaim, by: Omit<SupersedingAsk, 'id' | 'detail'>, detail: string | undefined): Promise<Pick<AnswerInput, 'decision' | 'device'> | undefined> {
  const a = answersWaiting().find((x) => x.askId === claim.id)
  if (!a) return undefined
  const row = (await openAsksHere()).rows.find((r) => r.ask.id === claim.id)
  if (!row || claimProblemOf(row.ask, row.proofs, claim, { ...by, id: '' }, detail)) return undefined
  if ((await asksAsStored()).some((y) => y.supersedes === claim.id && y.answer)) return undefined
  log.web.info('approvals: the person answered the leader\'s ask of this step here already; the ask asked again has that answer', { approvalId: claim.id, decision: a.decision })
  return { decision: a.decision, device: a.device }
}

/**
 * The person's answer to the leader's ask `id`, from the route that let only a person through.
 * Undefined when this box cannot take it (no copy of the ask, or a leader that would not take the
 * record): the caller answers as before. Refused as the leader refuses: an ask already answered, a
 * request that is not the one the device showed, a yes that needs the leader's own Passwords.
 */
export async function answerMacAsk(id: string, input: AnswerInput): Promise<ApprovalView | undefined> {
  if (input.decision !== 'approve' && input.decision !== 'deny') throw new ApprovalError(400, 'bad_request', 'decision is approve or deny.')
  if (ownerOfApprovalId(id) !== 'mac') return undefined
  const ask = (await kept()).find((k) => k.view.id === id)
  if (!ask) return undefined
  const { view, again } = ask
  if (input.digest !== undefined && input.digest !== view.digest) throw new ApprovalError(409, 'changed', 'This approval is not the one your device showed; reload it.')
  if (isTerminal(view.status)) throw new ApprovalError(409, `already_${view.status}`, `This approval is already ${view.status}.`)
  if (input.decision === 'approve' && view.needsPasswords) {
    throw new ApprovalError(401, 'master_password_needed', 'Approving this needs your Passwords master password, which only your Mac can check: approve it there once it is back. You can deny it from here.')
  }
  if (again) {
    // Its command waits on this box's ask of the same step: that one is decided first.
    await answerApproval(again.id, { decision: input.decision, digest: again.digest, device: input.device })
    log.web.info('approvals: an answer to an ask of the leader\'s was given to the same step asked again here', { approvalId: id, askedAgainAs: again.id, decision: input.decision })
  }
  // For the leader, also when that one was decided: its command may never have heard of it, and then waits on the leader's.
  const r = appendForMac({ kind: 'approval-answer', askId: id, decision: input.decision, digest: view.digest, device: input.device, madeAt: Date.now() }, { opId: `aa-${id}`, limit: true })
  if (!again) {
    if (!r) return undefined
    if (!r.ok) {
      log.web.error('approvals: an answer to an ask of the leader\'s could not be kept', { approvalId: id, code: r.code, why: r.why, error: r.message })
      throw new ApprovalError(503, 'answer_not_kept', 'Your answer could not be kept here while your Mac is away. Nothing was decided: try again in a moment.')
    }
    // Two devices at once: the first answer is in the journal, and this one was not taken.
    if (r.duplicate) {
      const first = (await macAskHere(id))?.status ?? 'approved'
      throw new ApprovalError(409, `already_${first}`, `This approval is already ${first}.`)
    }
    log.web.info('approvals: the person\'s answer to an ask of the leader\'s is kept for it', { approvalId: id, decision: input.decision, device: input.device.name, seq: r.seq })
  }
  const done = await macAskHere(id) ?? view
  // The screens only: the ask is the leader's, and nothing here rings or tells its session.
  bus.emit(APPROVAL_CHANGED, { id, status: done.status, approval: done }, ['web-ui'], { source: 'approvals' })
  return done
}

/** Tests only. */
export function _resetMacAsksAwayForTesting(): void {
  taken.clear()
}
