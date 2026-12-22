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
import { certTimeWords } from './walnut-letters/cert-time.js';
import type { ByLang, LetterLang } from './walnut-letters/languages.js';
import { isOwnMachineHost, yourMachine } from '../own-machine.js';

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

const SUBJECT: ByLang<(machines: string[], at?: string) => string> = {
  en: (m, at) => `Sign in again on ${m.length > 1 ? `${m.slice(0, -1).join(', ')} and ${m.at(-1)}` : m[0]}${at ? ` (${m.length > 1 ? 'the first runs out' : 'it runs out'} ${at})` : ''}`,
  zh: (m, at) => `\u8bf7\u91cd\u65b0\u767b\u5f55\uff1a${m.join('\u3001')}${at ? `\uff08${m.length > 1 ? '\u6700\u65e9 ' : ''}${at} \u8fc7\u671f\uff09` : ''}`,
};
const OWN_MACHINE_ZH: Readonly<Record<string, string>> = { 'your Mac': '\u4f60\u7684 Mac', 'this computer': '\u672c\u673a' };

/** The last time a Date holds: an expiry past it (a caller's nanoseconds) is named in no title. */
const MAX_DATE_MS = 8.64e15;
/** The most machines a title names; the rest are counted. */
const NAMED_MAX = 3;

/** The title of a sign-in letter of Walnut's own for the machines it asks for now, by the names the user sees. */
export function signInSubject(lang: LetterLang, ask: CredentialAsk, nameOf: (host: string) => string, now: number): string {
  const { also, ...own } = ask;
  const scopes: CredentialScope[] = [own, ...(also ?? [])];
  const names = scopes.map((s) => {
    if (!isOwnMachineHost(s.host)) return nameOf(s.host);
    const words = yourMachine();
    return lang === 'zh' ? OWN_MACHINE_ZH[words] ?? words : words;
  });
  const shown = names.length > NAMED_MAX ? [...names.slice(0, NAMED_MAX), `+${names.length - NAMED_MAX}`] : names;
  // The time the first one runs out, unless one already has: then none is "the first" any more.
  const first = Math.min(...scopes.flatMap(expiries).map((e) => e.at));
  return SUBJECT[lang](shown, first > now && first < MAX_DATE_MS ? certTimeWords(first) : undefined);
}
