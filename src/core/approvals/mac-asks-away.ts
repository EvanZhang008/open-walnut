/**
 * An ask of the leader's own, read and answered on the cloud companion while the leader is away.
 *
 * The leader keeps such an ask for its whole life (approval-owner.ts): only its store decides it,
 * and only that store's tokens wait on it or spend it. What this box does is what a person needs
 * whose Mac went to sleep a moment after it asked: the push is on the phone, and nothing but this
 * box answers it.
 *
 *   - it shows the ask, from its copy of the leader's waiting asks (replication/kinds/open-asks.ts);
 *   - it takes the person's answer and keeps it for the leader in its journal, kind
 *     `approval-answer`: the first answer stands, as in the leader's store, but for a yes he changes
 *     to a no before the leader took it (takeYesBack). The leader
 *     records it when it drains (offline-merge/apply-approval-answer.ts), before the
 *     asker reads anything. Here the ask reads as answered from then on;
 *   - the same step asked again on this box meanwhile (supersedes.ts), with a proof that holds, is
 *     the one its command waits on: it is listed in place of the leader's, and his answer to the
 *     leader's is its answer too, given before (askWithHisAnswer) or after (answerMacAsk) it was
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
import type { AppendResult } from '../../providers/offline-journal-core.js'
import { appendForMac, companionJournalRecords } from '../companion-journal.js'
import { openAsksHere, type OpenAskRow } from '../replication/kinds/open-asks.js'
import { ownerOfApprovalId } from './approval-owner.js'
import { APPROVAL_CHANGED, answerApproval, ApprovalError, asksAsStored, cancelInternal, type AnswerInput } from './store.js'
import { claimProblemOf, type SupersedesClaim, type SupersedingAsk } from './supersedes.js'
import { isTerminal, type ApprovalAnswer, type ApprovalRecord, type ApprovalView } from './types.js'

/** The journal kind that carries his answer to the leader. */
export const MAC_ASK_ANSWER_KIND = 'approval-answer'

/** One answer as the journal carries it. */
export interface MacAskAnswer { approvalId: string; decision: AnswerInput['decision']; digest: string; device: AnswerInput['device']; madeAt: number
  /** A no given after his own yes that the leader had not taken: it takes that yes back (store.ts AnswerInput changesYes). */
  changesYes?: true
}

/** Answers the leader took, shown until a round of the copy from after that says what the ask is now. */
const taken = new Map<string, { answer: MacAskAnswer; at: number }>()

const answersWaiting = (records: readonly object[] = companionJournalRecords()): MacAskAnswer[] => (records as Array<Record<string, unknown>>)
  .filter((r) => r.kind === MAC_ASK_ANSWER_KIND && typeof r.approvalId === 'string') as unknown as MacAskAnswer[]

/** What he says of each ask now: his newest answer. An earlier yes he took back is still in the journal (a drain may have handed it out). */
const newestAnswers = (all = answersWaiting()): Map<string, MacAskAnswer> => new Map(all.map((a) => [a.approvalId, a] as const))

/**
 * The records a drain hands out, with each yes he took back marked `withdrawn`: the leader applies
 * them one by one, and a command that waits there would go on by the yes before the no behind it is
 * read. The journal's own record stays as it is. `waiting`: every record the journal holds. Pure.
 */
export function markWithdrawnYes<T extends object>(records: T[], waiting: readonly object[]): T[] {
  const newest = newestAnswers(answersWaiting(waiting))
  return records.map((r) => {
    const a = r as unknown as MacAskAnswer & { kind?: unknown }
    return a.kind === MAC_ASK_ANSWER_KIND && a.decision === 'approve' && newest.get(a.approvalId)?.decision === 'deny' ? { ...r, withdrawn: true } : r
  })
}

/** The leader acked these records (companion-journal.ts ackCompanionJournal). */
export function macAskAnswersAcked(records: readonly Record<string, unknown>[], now = Date.now()): void {
  for (const r of records) if (typeof r.approvalId === 'string') taken.set(r.approvalId, { answer: r as unknown as MacAskAnswer, at: now })
}

/** The ask asked again on this box for `row`'s, its claim proven, that still stands for the step; the newest. */
function askedAgainHere(row: OpenAskRow, led: readonly ApprovalRecord[]): ApprovalRecord | undefined {
  return led.filter((y) => y.owner && y.supersedes === row.ask.id && y.supersedesProof && (y.status === 'pending' || y.status === 'approved' || y.status === 'denied')
    && claimProblemOf(row.ask, row.proofs, { id: y.supersedes, proof: y.supersedesProof }, y) === null).at(-1)
}

/**
 * What an answered ask says on the phone while its command waits for the leader. The installed app
 * writes "Approved on <device>" and nothing else, which reads as done: so the words go behind the
 * device's name, in this view only (the record kept for the leader has the plain name). Any other
 * screen reads `waitsForMac`.
 */
export const RUNS_WHEN_BACK = 'It runs when your Mac is back'
const shownWaiting = (a: ApprovalAnswer): ApprovalAnswer => (a.decision === 'approve' && a.device.kind === 'iphone'
  ? { ...a, device: { ...a.device, name: `${a.device.name}. ${RUNS_WHEN_BACK}` } } : a)

interface Kept { view: ApprovalView; again?: ApprovalRecord }

/** Every ask of the leader's this box can show now, with what became of it here. */
async function kept(): Promise<Kept[]> {
  const { rows, heardAt } = await openAsksHere()
  for (const [id, t] of taken) if (heardAt > t.at || !rows.some((r) => r.ask.id === id)) taken.delete(id)
  if (!rows.length) return []
  const waiting = newestAnswers()
  const answers = new Map<string, MacAskAnswer>([...[...taken].map(([id, t]) => [id, t.answer] as const), ...waiting])
  const led = await asksAsStored()
  const now = Date.now()
  return rows.map((row) => {
    const a = answers.get(row.ask.id)
    const again = askedAgainHere(row, led)
    const answer: ApprovalAnswer | undefined = a ? { decision: a.decision, at: new Date(a.madeAt).toISOString(), mode: 'tap', device: a.device } : again?.answer
    if (answer) {
      // Asked again here, its command may go on by that ask at once: only without one does his answer wait for the leader.
      const waits = !again && waiting.has(row.ask.id)
      return {
        view: { ...row.ask, status: answer.decision === 'approve' ? 'approved' : 'denied', answer: waits ? shownWaiting(answer) : answer, ...(waits ? { waitsForMac: true as const } : {}) },
        ...(again ? { again } : {}),
      }
    }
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

/** One at a time: his tap on an ask and the same step asked again for it never pass each other, whichever came first. */
let line: Promise<unknown> = Promise.resolve()
function oneAtATime<T>(work: () => Promise<T>): Promise<T> {
  const run = line.then(work)
  line = run.catch(() => undefined)
  return run
}

/** His answer to the leader's ask, kept for it. Null: this leader does not take one (an older one). Each accepted answer has an id of its own: the leader could have given an earlier one up. */
function keepForLeader(view: ApprovalView, input: Pick<AnswerInput, 'decision' | 'device'>, changesYes = false): AppendResult | null {
  const madeAt = Date.now()
  const r = appendForMac({ kind: 'approval-answer', approvalId: view.id, decision: input.decision, digest: view.digest, device: input.device, madeAt, ...(changesYes ? { changesYes: true } : {}) }, { opId: `aa-${view.id}-${madeAt}`, coalesce: false, limit: true })
  if (r?.ok) log.web.info('approvals: the person\'s answer to an ask of the leader\'s is kept for it', { approvalId: view.id, decision: input.decision, device: input.device.name, seq: r.seq })
  else if (r) log.web.error('approvals: an answer to an ask of the leader\'s could not be kept', { approvalId: view.id, code: r.code, why: r.why, error: r.message })
  return r
}

/**
 * The answer an ask made here now is made with (store.ts CreateInput answered): he answered the
 * leader's ask of the same step on this box a moment ago, and its command, which could not hear
 * that, asks the step again. Only for a claim that holds, only while the leader has not taken the
 * answer (it could have let the step through already), and only once: a later run of the command is
 * a new step, and he is asked.
 */
async function answerToCarry(claim: SupersedesClaim, by: Omit<SupersedingAsk, 'id' | 'detail'>, detail: string | undefined): Promise<Pick<AnswerInput, 'decision' | 'device' | 'tappedAt'> | undefined> {
  const a = newestAnswers().get(claim.id)
  if (!a) return undefined
  const row = (await openAsksHere()).rows.find((r) => r.ask.id === claim.id)
  if (!row || claimProblemOf(row.ask, row.proofs, claim, { ...by, id: '' }, detail)) return undefined
  // (An ask withdrawn because he took his yes back answers nothing: his no is given to the next one.)
  if ((await asksAsStored()).some((y) => y.supersedes === claim.id && y.answer && !(a.decision === 'deny' && y.status === 'canceled'))) return undefined
  log.web.info('approvals: the person answered the leader\'s ask of this step here already; the ask asked again has that answer', { approvalId: claim.id, decision: a.decision })
  return { decision: a.decision, device: a.device, tappedAt: a.madeAt }
}

/** A step asked again here for the leader's ask `claim.id`: `make` makes the ask, with the answer he gave to that one already, if he did. */
export function askWithHisAnswer<T>(claim: SupersedesClaim, by: Omit<SupersedingAsk, 'id' | 'detail'>, detail: string | undefined, make: (answered?: Pick<AnswerInput, 'decision' | 'device' | 'tappedAt'>) => Promise<T>): Promise<T> {
  return oneAtATime(async () => make(await answerToCarry(claim, by, detail)))
}

/**
 * He answered `againId`, an ask of this box's. Asked again for one of the leader's and not heard of
 * by its command yet, it may never be: the command then waits on the leader's, which gets the same
 * answer. Nothing for any other ask.
 */
export function askedAgainAnswered(againId: string): Promise<void> {
  return oneAtATime(async () => {
    const y = (await asksAsStored()).find((a) => a.id === againId)
    if (!y?.supersedes || !y.answer || y.askerWaitedAt || answersWaiting().some((a) => a.approvalId === y.supersedes)) return
    const ask = (await kept()).find((k) => k.again?.id === againId)
    if (ask) keepForLeader(ask.view, y.answer)
  }).catch((err) => { log.web.warn('approvals: an answer was not kept for the leader\'s ask of the same step', { approvalId: againId, error: err instanceof Error ? err.message : String(err) }) })
}

/**
 * The person's answer to the leader's ask `id`, from the route that let only a person through.
 * Undefined when this box cannot take it (no copy of the ask, or a leader that would not take the
 * record): the caller answers as before. Refused as the leader refuses: an ask already answered, a
 * request that is not the one the device showed, a yes that needs the leader's own Passwords. One
 * answer can still be changed: a yes that waits for the leader, into a no. Nothing has run by it, and
 * it could be days before it would; a step that ran cannot be taken back, a step refused can be asked again.
 * `waitsForMac`: nothing goes on by it until the leader is back.
 */
export function answerMacAsk(id: string, input: AnswerInput): Promise<{ approval: ApprovalView; waitsForMac?: true } | undefined> {
  return oneAtATime(async () => {
    if (input.decision !== 'approve' && input.decision !== 'deny') throw new ApprovalError(400, 'bad_request', 'decision is approve or deny.')
    if (ownerOfApprovalId(id) !== 'mac') return undefined
    const ask = (await kept()).find((k) => k.view.id === id)
    if (!ask) return undefined
    const { view, again } = ask
    if (input.digest !== undefined && input.digest !== view.digest) throw new ApprovalError(409, 'changed', 'This approval is not the one your device showed; reload it.')
    if (input.decision === 'deny' && view.status === 'approved' && newestAnswers().get(id)?.decision === 'approve') return { approval: await takeYesBack(view, again, input), waitsForMac: true as const }
    if (isTerminal(view.status)) throw new ApprovalError(409, `already_${view.status}`, `This approval is already ${view.status}.`)
    if (input.decision === 'approve' && view.needsPasswords) {
      throw new ApprovalError(401, 'master_password_needed', 'Approving this needs your Passwords master password, which only your Mac can check: approve it there once it is back. You can deny it from here.')
    }
    if (again) {
      // Its command waits on this box's ask of the same step: that one is decided first.
      await answerApproval(again.id, { decision: input.decision, digest: again.digest, device: input.device })
      log.web.info('approvals: an answer to an ask of the leader\'s was given to the same step asked again here', { approvalId: id, askedAgainAs: again.id, decision: input.decision })
      // For the leader too unless its command took the new one: it may never have heard of it, and then waits on the leader's.
      if (!again.askerWaitedAt) keepForLeader(view, input)
    } else {
      const r = keepForLeader(view, input)
      if (!r) return undefined
      if (!r.ok) throw new ApprovalError(503, 'answer_not_kept', 'Your answer could not be kept here while your Mac is away. Nothing was decided: try again in a moment.')
    }
    return { approval: await shown(view), ...(again ? {} : { waitsForMac: true as const }) }
  })
}

/** The ask as it reads now, told to the screens only: it is the leader's, and nothing here rings or tells its session. */
async function shown(view: ApprovalView): Promise<ApprovalView> {
  const approval = await macAskHere(view.id) ?? view
  bus.emit(APPROVAL_CHANGED, { id: view.id, status: approval.status, approval }, ['web-ui'], { source: 'approvals' })
  return approval
}

/**
 * His no after his yes, kept behind it for the leader. The same step asked again here got that yes
 * too: it goes first, unless its command took it (it may have run the step already).
 */
async function takeYesBack(view: ApprovalView, again: ApprovalRecord | undefined, input: AnswerInput): Promise<ApprovalView> {
  if (again) {
    const gone = await cancelInternal(again.id, 'Denied after it was approved, before its command took the approval', view.id, {
      marks: ['earlierStands', 'deniedElsewhere'], unspentYes: true,
      refuse: (rec) => (rec.askerWaitedAt || rec.consumedAt ? new ApprovalError(409, 'already_approved', 'This approval is already approved, and its command has taken it.') : null),
    })
    if (gone.status !== 'canceled') throw new ApprovalError(409, `already_${gone.status}`, `This approval is already ${gone.status}.`)
  }
  const r = keepForLeader(view, input, true)
  if (!r?.ok) throw new ApprovalError(503, 'answer_not_kept', 'Your no could not be kept here, so your earlier approval stands. Try again in a moment.')
  return shown(view)
}

/** Tests only. */
export function _resetMacAsksAwayForTesting(): void {
  taken.clear()
}
