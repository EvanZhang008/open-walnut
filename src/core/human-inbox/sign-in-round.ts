/**
 * One round of sign-in, one letter: which open letter is still this round's, and what its title says.
 *
 * 2026-12-22: the warning that the Mac's certificate ran out in three hours went as a turn into a
 * two-month-old open letter of a task that had once asked for a sign-in on the Mac, under a title
 * about something else, so the user was not warned. The same morning a dev box's ask went into last
 * night's Mac certificate letter, whose title still said the Mac's certificate, long renewed, ran
 * out. An open letter is not proof that its round goes on: letters stay open for weeks.
 */
import type { LetterRecord } from './types.js';
import type { CredentialAsk, CredentialKind, CredentialScope } from './credential-ask.js';
import { sameSender } from './joined-letter.js';
import { machineLabel, type SignInMachine, type SignInStep, type SignInTogether } from './walnut-letters/sign-in-words.js';
import type { LetterLang } from './walnut-letters/languages.js';
import { isOwnMachineHost, yourMachine } from '../own-machine.js';
import { certSignedAt } from '../../providers/ssh-credential-evidence.js';

/** An ask older than this is of an earlier round: about one short-lived certificate's life. */
export const SIGN_IN_ROUND_MS = 12 * 3_600_000;

/** What a scope's kinds run out at, its folded kinds included. */
function expiries(scope: CredentialScope): Array<{ kind: CredentialKind; at: number }> {
  return [scope, ...(scope.folded ?? [])].flatMap((k) => (k.expiresAt === undefined ? [] : [{ kind: k.kind, at: k.expiresAt }]));
}

/**
 * The letter's sender asked within the round: the letter itself, or a later turn of that same sender.
 * Another sender's turn, one a fold put there, never keeps an old letter alive.
 */
function askedLately(letter: Pick<LetterRecord, 'createdAt' | 'sender' | 'thread'>, now: number): boolean {
  const said = [Number(letter.createdAt) || 0, ...(letter.thread ?? []).filter((t) => t.from === 'agent' && sameSender(letter.sender, t.sender)).map((t) => t.at)];
  return now - Math.max(...said) <= SIGN_IN_ROUND_MS;
}

/** When the letter last asked: sent, a later turn of a sender, or brought back to the inbox. */
export function askedAt(l: Pick<LetterRecord, 'createdAt' | 'archivedAt' | 'thread'>): number {
  return Math.max(l.createdAt, l.archivedAt ?? 0, ...(l.thread ?? []).filter((t) => t.from === 'agent').map((t) => t.at));
}

/** Walnut's own alerts about this machine's sign-in: each closes its letter once the sign-in works. */
const OWN_ALERT = /^(?:ssh-cert-expiry|host-sign-in):/;

/**
 * The open letter still asks `scope`'s sign-in now: asked within the round; or Walnut's own alert for
 * this machine, which stays open only while its sign-in is owed; or what it names has not run out
 * yet. With `asked`, only an expiry of that same kind counts: ahead, or the very one asked, sent again
 * (a cookie good for a month keeps no old letter in the way of a certificate that runs out tonight).
 */
export function inSignInRound(letter: Pick<LetterRecord, 'createdAt' | 'sender' | 'thread' | 'createdByOp'>, scope: CredentialScope | undefined, now: number, asked?: CredentialScope): boolean {
  if (askedLately(letter, now)) return true;
  if (OWN_ALERT.test(letter.createdByOp ?? '') && (!scope || isOwnMachineHost(scope.host))) return true;
  return !!scope && expiries(scope).some((e) => (!asked || e.kind === asked.kind) && (e.at > now || e.at === asked?.expiresAt));
}

/**
 * The machines a sign-in letter asks for now, by the names the user sees, each with what runs out there
 * and its step: the one `stepOf` knows, else the command its ask gives (`run`). `togetherOf`: the one command that renews it with others (sign-in-together.ts).
 */
export function signInMachines(lang: LetterLang, ask: CredentialAsk, nameOf: (host: string) => string, stepOf?: (host: string) => SignInStep | undefined, togetherOf?: (host: string) => SignInTogether | undefined): SignInMachine[] {
  const { also, ...first } = ask;
  return [first, ...(also ?? [])].map((s) => {
    const own = isOwnMachineHost(s.host);
    // Two asks of one machine may each have a command of its own: he runs both, in one line.
    const run = [...new Set([s, ...(s.folded ?? [])].flatMap((k) => (k.run ? [k.run] : [])))].join(' && ');
    const step = stepOf?.(s.host) ?? (run ? { command: run } : undefined);
    const together = togetherOf?.(s.host);
    return {
      name: machineLabel(lang, own ? yourMachine() : nameOf(s.host)),
      ...(own ? { own } : {}),
      runsOut: [s, ...(s.folded ?? [])].map((k) => {
        const signed = own && k.kind === 'ssh-certificate' && k.expiresAt !== undefined ? certSignedAt(k.expiresAt) : undefined;
        return { kind: k.kind, ...(k.expiresAt !== undefined ? { at: k.expiresAt } : {}), ...(k.stops ? { stops: k.stops } : {}), ...(signed !== undefined ? { signed } : {}) };
      }),
      ...(step ? { step } : {}),
      ...(together ? { together } : {}),
    };
  });
}
