/**
 * A host_exec that names its own job_id and is refused before it sent anything: the host may hold
 * that run already.
 *
 * A resend of a lost call (src/providers/lost-call-follow.ts, the daemon relay's next server run)
 * reaches a server run that remembers nothing of the first one, so its in-memory run table says
 * nothing. The first run may still go on the host, and every refusal on the way to the send (the
 * grant, a slot, too little time left, a dial, a wait_for the host cannot do) says "nothing ran":
 * an agent that reads that calls again without job_id and the command runs twice. So such a
 * refusal first asks the host for the id (the same read a repeated id gets after the send): its
 * run is the answer. A host that says it holds no such job leaves the refusal as it was; a host
 * that cannot be asked gets the refusal with a line that names the id.
 */
import { HostExecError } from './host-exec-target.js'

/** Refusals that are not a pre-send refusal of a call that may have been a resend. */
const NOT_ASKED_CODES = new Set(['bad_request', 'job_gone', 'job_id_taken'])

/** Whether `err` is a refusal the host's own answer for the job id could replace. */
export function refusedBeforeSend(err: HostExecError): boolean {
  return err.data.mayHaveStarted !== true && !NOT_ASKED_CODES.has(err.code)
}

/** The refusal, said so a reader never takes it for "this job did not start". */
export function withHeldJobLine(err: HostExecError, jobId: string, host: string): HostExecError {
  if (err.data.heldJobAsked === true) return err
  err.message += ` If this call repeats an earlier one with job_id ${jobId}, that run may still go on ${host || 'that host'}: read it with host_exec_read before running the command again (a call without job_id would run it twice).`
  err.data = { ...err.data, jobId, heldJobAsked: true }
  return err
}

/**
 * `err` stands in for a call with job `jobId`; `probe` answers the run the host holds under that id
 * (the same-job read), and throws job_id_taken when the host holds none.
 */
export async function heldRunOrRefusal(err: HostExecError, jobId: string, host: string, probe: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
  if (!refusedBeforeSend(err)) throw err
  try {
    return await probe()
  } catch (probeErr) {
    // The host holds no such job: the refusal is the truth.
    if (probeErr instanceof HostExecError && probeErr.code === 'job_id_taken') throw err
    // A refusal that names this job (its run ended and the host forgot it, or a revoked grant stops the read
    // while the run goes on): it already says what holds, and that nothing ran again.
    if (probeErr instanceof HostExecError && probeErr.data.jobId === jobId) throw probeErr
    // The host could not be asked.
    throw withHeldJobLine(err, jobId, host)
  }
}
