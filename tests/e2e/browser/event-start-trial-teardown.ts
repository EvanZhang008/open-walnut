/** Fails a run with PW_EVENT_START_TRIAL set, at its end (event-start-trial.ts). */
import { trialVerdict } from './event-start-trial'

export default function teardown(): void {
  throw new Error(trialVerdict())
}
