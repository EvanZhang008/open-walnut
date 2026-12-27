/**
 * A machine's sign-in was renewed: every open letter that asked for it stops asking.
 *
 * One letter holds a whole sign-in round, several machines from several senders (credential-ask.ts),
 * and only Walnut's alert closed it, for the one machine it watches. 2026-12-22: the user had signed in
 * again on the Mac and on the dev box, and the letter stayed open under last night's expiry. The
 * renewal closed the letter the alert held then, not the one an earlier expiry had opened; and the
 * dev box's check, whose ask had joined it, had been told the letter was not its to close, with no
 * way to say its part was done. So:
 *   - the certificate alert takes this machine's older expiries out of every open letter
 *     (clearRenewedSignIns), and closes Walnut's own sign-in letters with nothing left;
 *   - a sender says a machine it checked was renewed (reportSignInRenewed, `human_inbox_mark renewed`).
 *     A sign-in that works is no proof while the expiry the letter names is ahead: the warning comes
 *     hours before it. So such a report names the new expiry.
 * A letter that holds more than a sign-in (buttons, items, a pinned report), or whose sign-in an older
 * Walnut guessed from its words (no `credentialNamed`), is never closed here.
 */
import type { LetterAnsweredBy, LetterRecord } from './types.js';
import { CREDENTIAL_KINDS, credentialAskContext, credentialScopes, type CredentialKind, type CredentialScope, type RenewedSignIn } from './credential-ask.js';
import { LetterError, getLetter, narrowSignIn, openLettersShared, type SignInClose } from './store.js';
import { askedAt } from './sign-in-round.js';
import { kindOfLetter } from './walnut-letters/registry.js';
import { walnutLetterLanguage, type ByLang } from './walnut-letters/languages.js';
import { log } from '../../logging/index.js';

export const SIGN_IN_RENEWED_DONE: ByLang<string> = {
  en: 'Every machine this letter asked about is signed in again: nothing waits on it any more.',
  zh: '\u8fd9\u5c01\u4fe1\u91cc\u7684\u673a\u5668\u90fd\u5df2\u91cd\u65b0\u767b\u5f55\uff0c\u4e0d\u7528\u518d\u5904\u7406\u4e86\u3002',
};

/** What a report did: `kept` = nothing would be left, but the letter says more than a sign-in. */
export type RenewedOutcome = 'closed' | 'narrowed' | 'kept' | 'unchanged';

/** A sign-in letter Walnut sent itself. */
function ownSignIn(l: LetterRecord): boolean {
  const kind = kindOfLetter(l);
  return !!kind && 'signIn' in kind.matter;
}

async function takeOut(id: string, done: RenewedSignIn, close: SignInClose): Promise<RenewedOutcome> {
  const did = await narrowSignIn(id, done, close);
  if (did === 'narrowed' || did === 'kept') {
    // No event says so: the letter stays, only its part of the sign-in card goes.
    void import('./sign-in-card.js').then((m) => m.syncSignInCard()).catch(() => {});
    return did;
  }
  if (did !== 'archived' && did !== 'settled') return 'unchanged';
  // A sign-in failure the letter was told in is on its own again (host-auth-alert.ts unjoin). Not
  // awaited: the certificate alert clears letters from inside its own queue.
  void import('../hosts/host-auth-alert.js').then((m) => m.runningHostAuthAlert()?.unjoin(id, { renewed: true }))
    .catch((err) => { log.notif.warn('human-inbox: the sign-in alert was not told its letter closed', { letterId: id, error: String(err) }); });
  return 'closed';
}

interface Report { host: string; kinds?: CredentialKind[]; validUntil?: number }

/** The body of a report: `{ host, kinds?, valid_until? }`, or a 400 that says what is wrong. */
export function parseRenewed(raw: unknown): Report {
  const r = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as { host?: unknown; kinds?: unknown; valid_until?: unknown };
  const bad = (message: string) => new LetterError(message, 'invalid', 400);
  const host = typeof r.host === 'string' ? r.host.trim() : '';
  if (!host || host.length > 200) throw bad('renewed names the machine whose sign-in was renewed: { "host": "<its name in Settings>" }');
  const known = CREDENTIAL_KINDS as readonly unknown[];
  if (r.kinds !== undefined && (!Array.isArray(r.kinds) || !r.kinds.length || !r.kinds.every((k) => known.includes(k)))) {
    throw bad(`renewed.kinds is a list of ${CREDENTIAL_KINDS.join(', ')}; leave it out when the machine's whole sign-in was renewed`);
  }
  const until = typeof r.valid_until === 'string' ? Date.parse(r.valid_until) : r.valid_until;
  if (until !== undefined && (typeof until !== 'number' || !Number.isFinite(until) || until <= 0)) throw bad('renewed.valid_until is the new expiry: an ISO time or epoch milliseconds');
  return { host, ...(r.kinds ? { kinds: r.kinds as CredentialKind[] } : {}), ...(until !== undefined ? { validUntil: until as number } : {}) };
}

/** What a letter still asks, a line per machine: its key and each kind, with the expiry it names. */
function asksWords(scope: CredentialScope): string {
  const kinds = [scope, ...(scope.folded ?? [])].map((k) => `${k.kind}${k.expiresAt !== undefined ? ` (${new Date(Math.min(k.expiresAt, 8.64e15)).toISOString()})` : ''}`);
  return `${scope.host}: ${kinds.join(', ')}`;
}

/** A caller checked that a machine's sign-in was renewed: that part leaves the letter, and the last one closes it. */
export async function reportSignInRenewed(id: string, raw: unknown, by?: LetterAnsweredBy, now = Date.now()): Promise<{ letter: LetterRecord; renewed: RenewedOutcome; still_asks: string[] }> {
  const { host, kinds, validUntil } = parseRenewed(raw);
  const letter = await getLetter(id);
  if (!letter) throw new LetterError(`Letter "${id}" not found.`, 'not_found', 404);
  if (letter.archived || !letter.credentialAsk) return { letter, renewed: 'unchanged', still_asks: [] };
  // The caller may name the machine by its key, its label, or another alias of it (credential-host.ts).
  const { canonical, names } = await credentialAskContext();
  const same = (n: string) => n.toLowerCase() === host.toLowerCase();
  const labelled = names.filter((n) => n.host !== '__local__' && n.names.some(same)).map((n) => n.host);
  // A label two machines share names neither.
  const key = names.some((n) => n.host === host) || labelled.length !== 1 ? host : labelled[0]!;
  const wanted = await canonical(key);
  const reason = SIGN_IN_RENEWED_DONE[await walnutLetterLanguage()];
  const close: SignInClose = (l) => (ownSignIn(l) || (l.credentialNamed && !l.actions?.length && !l.items?.length && !l.pinned)
    ? { settle: reason, ...(by ? { by } : {}) } : null);
  let renewed: RenewedOutcome = 'unchanged';
  for (const s of credentialScopes(letter.credentialAsk)) {
    if (s.host !== key && await canonical(s.host) !== wanted) continue;
    const did = await takeOut(id, { host: s.host, ...(kinds ? { kinds } : {}), expiredBefore: Math.max(now, validUntil ?? 0), unknownToo: true }, close);
    if (did !== 'unchanged') renewed = did;
  }
  const after = (await getLetter(id)) ?? letter;
  log.notif.info('human-inbox: a sign-in was reported renewed', { letterId: id, host: wanted, kinds, validUntil, renewed, ...(by ? { by } : {}) });
  return { letter: after, renewed, still_asks: after.archived || !after.credentialAsk ? [] : credentialScopes(after.credentialAsk).map(asksWords) };
}

/**
 * `done` was seen renewed: it leaves every open letter, whoever sent it, and closes the ones Walnut
 * sent itself with nothing left. Another sender's letter is that sender's to close. `askedBefore`: only
 * letters that asked nothing since then. Returns the ids it closed.
 */
export async function clearRenewedSignIns(done: RenewedSignIn & { host: string }, opts: { askedBefore?: number } = {}): Promise<string[]> {
  const closed: string[] = [];
  const reason = SIGN_IN_RENEWED_DONE[await walnutLetterLanguage()];
  for (const l of await openLettersShared()) {
    if (!l.credentialAsk || !credentialScopes(l.credentialAsk).some((s) => s.host === done.host)) continue;
    if (opts.askedBefore !== undefined && askedAt(l) >= opts.askedBefore) continue;
    const did = await takeOut(l.id, done, (kept) => (ownSignIn(kept) ? { settle: reason } : null));
    if (did === 'closed') closed.push(l.id);
    if (did === 'closed' || did === 'narrowed') log.notif.info('human-inbox: a renewed sign-in left an open letter', { letterId: l.id, host: done.host, did });
  }
  return closed;
}
