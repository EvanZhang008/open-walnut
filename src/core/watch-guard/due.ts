/**
 * Whether a watch kept its word: what it said it must tell by a time (providers/trigger-due-core.ts)
 * against what Walnut itself saw go out. The watch's own belief that it told is never asked: on
 * 2026-12-22 that belief was the bug (an open letter about another sign-in taken for its own).
 */
import type { CronJob } from '../cron/types.js';
import type { CheckDue } from '../../providers/trigger-due-core.js';
import { credentialScopes, type CredentialAsk } from '../human-inbox/credential-ask.js';

/** Past the time itself and one of the watch's own periods, this much more: a check's run, a delivery. */
export const DUE_GRACE_MS = 2 * 60_000;
/** Two readings of one expiry may differ by this. */
const SAME_EXPIRY_MS = 5 * 60_000;

/** What a letter asks the user to renew. */
export interface AskedSignIn { credentialAsk?: CredentialAsk }

/** Whether a letter asks for this machine's sign-in up to this expiry. One whose expiry is unknown or older is about another sign-in. */
export function signInAsked(due: NonNullable<CheckDue['signIn']>, letters: readonly AskedSignIn[], sameHost: (a: string, b: string) => boolean): boolean {
  return letters.some((l) => l.credentialAsk && credentialScopes(l.credentialAsk).some((s) => sameHost(s.host, due.host)
    && [s, ...(s.folded ?? [])].some((k) => k.expiresAt !== undefined && k.expiresAt >= due.expiresMs - SAME_EXPIRY_MS)));
}

/** What `job` said it must have told by now and that never went out. */
export function missedDue(job: Pick<CronJob, 'schedule' | 'state'>, letters: readonly AskedSignIn[], now: number, sameHost: (a: string, b: string) => boolean = (a, b) => a === b): CheckDue[] {
  const every = job.schedule.kind === 'every' ? job.schedule.everyMs : 0;
  const fired = new Set(job.state.dueFired ?? []);
  return (job.state.due ?? []).filter((d) => now >= d.atMs + every + DUE_GRACE_MS
    && !fired.has(d.id) && !(d.signIn && signInAsked(d.signIn, letters, sameHost)));
}
