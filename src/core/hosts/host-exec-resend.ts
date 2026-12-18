/**
 * A host_exec that names its own job_id and is refused before it got its run's answer, when that id is
 * one this server already sent to a host: the host may hold that run.
 *
 * A resend of a lost call (src/providers/lost-call-follow.ts, the daemon relay's next server run)
 * reaches a server run that remembers nothing of the first one. Every client picks a job_id for every
 * call, so the id alone says nothing: an id on record (host-exec-sent-ids.ts, written before exec.run
 * goes) was sent. execOnHost checks that record right after the grant, before the slot, the time check,
 * the dial and the wait support: such a call asks the host for the run (sameJob) and answers it, and
 * never starts a second one (a run the host says never started is none: the call runs the command, and
 * is refused from there on as a first call is). This is for what still refuses it, before that check (the grant) or in it
 * (the host cannot be reached or asked): the refusal stands with a line naming the id, so an agent never
 * reads a bare "nothing ran" for a run the host may still hold and calls again without job_id.
 *
 * A first call (an id not on record) is refused exactly as before, with no word of a job (2026-12-05
 * review: a first call to a host with no grant would have been told about a job that never existed, and
 * never of the letter waiting for the user), and no second dial or read.
 */
import { HostExecError } from './host-exec-target.js'

/** Refusals that are not a pre-run refusal of a call that may have been a resend. */
const NOT_ASKED_CODES = new Set(['bad_request', 'job_gone', 'job_id_taken'])

/** Whether `err` is a refusal that says nothing of a run the host may hold. */
export function refusedBeforeSend(err: HostExecError): boolean {
  return err.data.mayHaveStarted !== true && !NOT_ASKED_CODES.has(err.code)
}

/** The refusal, said so a reader never takes it for "this job did not start". */
export function withHeldJobLine(err: HostExecError, jobId: string, host: string): HostExecError {
  if (err.data.heldJobAsked === true) return err
  err.message += ` This call repeats an earlier one with job_id ${jobId}, and that run may still go on ${host || 'that host'}: read it with host_exec_read before running the command again (a call without job_id would run it twice).`
  err.data = { ...err.data, jobId, heldJobAsked: true }
  return err
}

/** `err` as the caller should read it, for a call known to be a resend: a refusal before the run's answer names the id. */
export function withHeldJobLineIfRefused(err: HostExecError, jobId: string, host: string): HostExecError {
  return refusedBeforeSend(err) ? withHeldJobLine(err, jobId, host) : err
}
