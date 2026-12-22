/**
 * An ask that the user sign in again, as one thing however it is worded. 2026-11-05: five tasks in
 * three teams each asked the user to run his login command, each in its own words and flags, while
 * he had signed in long before ("I set it up long ago, why do you keep asking me?"). The same-ask
 * fold compares words within one team, so none of them folded.
 *
 * A sign-in ask is recognised by its meaning (sign in / log in again, renew a login, an expired
 * login or credential) or by the user's own login command, read from config `ssh_login_hint`; it
 * never names a tool in code. Before it reaches the user it is checked against the live sign-in
 * state (readSignInState):
 *   - a Walnut sign-in letter is open (the sign-in alert, the certificate letter): the ask waits on
 *     that letter, the one place the user is asked;
 *   - a checker said sign-in works within SIGN_IN_OK_FRESH_MS (`local/sign-in-state.json`, written
 *     by whatever checks it, a plugin): the ask is not shown, and a write is refused saying so;
 *   - otherwise every task's sign-in ask folds into the first one asked, whatever team it is in.
 *
 * The checker's file (SignInStateFile) is also how an outside reminder owns telling the user about
 * sign-in: ownership alone never silences a reminder. A delivered certificateWarning identifies
 * the inbox letter for that exact expiry (readCertificateWarning); once sign-in is broken, only
 * the owner's own open sign-in letter holds a new letter back (readSignInOwnerLetter).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { WALNUT_HOME } from '../constants.js';

/** A checker's word counts this long. */
export const SIGN_IN_OK_FRESH_MS = 30 * 60_000;

/** Where an outside checker writes what it found (SignInStateFile), under `local/`. */
export const SIGN_IN_STATE_FILE = 'sign-in-state.json';

/**
 * What an outside checker writes, whole, every few minutes while it runs. A word older than
 * SIGN_IN_OK_FRESH_MS, dated more than a minute ahead, or without `ok` and `checkedAt`, counts for
 * nothing; the checker removes the file when it is turned off.
 */
export interface SignInStateFile {
  /** Sign-in works now (true) or fails now (false). */
  ok: boolean;
  /** When it checked, ISO 8601. */
  checkedAt: string;
  /** Who checked, a few words the user reads ("the sign-in plugin"); at most 80 characters. */
  by?: string;
  /** With ok false: its own letter asking the user to sign in; every sign-in ask waits on it. */
  letterId?: string;
  /** It can report its own delivered letters; ownership alone never suppresses a warning. */
  owns?: boolean;
  /** Delivered certificate warning, tied to this exact expiry (epoch ms), not a push notification. */
  certificateWarning?: { expiresAt: number; letterId: string };
}

/** Asking for a sign-in: do it again, renew it. */
const ASK_MEANING: RegExp[] = [
  // "Sign in again", and with the machine between: "sign in on devbox again" (2026-11-30). Only
  // "on/to/into <machine>" goes between, so prose ("the login page broke again") is no ask.
  /\b(?:sign|log)(?:ged)?[\s-]?(?:in|on)\b(?:\s+(?:on|to|into)\s+(?:the\s+)?[\w.-]+(?:\s+(?:box|host|server|machine|desktop))?)?\s+(?:again|once more)\b/i,
  /\bre-?(?:login|log[\s-]?in|sign[\s-]?in|authenticate|auth)\b/i,
  /\b(?:renew|refresh|redo)\b[^.\n]{0,40}\b(?:login|log-?in|sign-?in|credentials?|cookie|session|certificate|cert|token)s?\b/i,
  // Chinese: "sign in again", "renew the login / credential".
  /\u91cd\u65b0\u767b\u5f55|\u91cd\u65b0\u767b\u5165|\u7eed\u671f(?:\u767b\u5f55|\u51ed\u636e|\u8bc1\u4e66)/u,
];

/** Saying a sign-in ran out: an ask in a status, only news in a letter's prose (signInLineOf). */
const STATE_MEANING: RegExp[] = [
  /\b(?:login|log-?in|sign-?in|credentials?|cookie|certificate|cert|token)s?\b[^.\n]{0,30}\b(?:expired|has expired|is invalid|ran out)\b/i,
  // Chinese: "the login expired".
  /\u767b\u5f55(?:\u5df2)?(?:\u8fc7\u671f|\u5931\u6548)/u,
];

const MEANING: RegExp[] = [...ASK_MEANING, ...STATE_MEANING];

/**
 * What makes a sign-in this machine's: a host, a box, SSH, a certificate, a dev or build machine
 * (a sign-in to a bank or a website is the user's own, never folded with it). Chinese: host,
 * machine, server, certificate.
 */
const MACHINE = /\b(?:hosts?|box(?:es)?|machines?|servers?|ssh|certificates?|certs?|mac|laptop|dev|devbox|build|cloud|vm|terminal|daemon)\b|\u4e3b\u673a|\u673a\u5668|\u670d\u52a1\u5668|\u8bc1\u4e66/iu;

/** Words of a login hint that are not the command itself. */
const HINT_FRAME = new Set([
  'run', 'the', 'your', 'my', 'on', 'this', 'that', 'mac', 'machine', 'host', 'box', 'laptop', 'computer', 'in', 'a', 'an',
  'terminal', 'shell', 'then', 'and', 'again', 'to', 'renew', 'refresh', 'login', 'log', 'sign', 'credentials', 'credential',
  'command', 'please', 'with', 'from', 'here', 'there', 'it', 'or', 'type', 'enter', 'open', 'use',
]);

/**
 * The command of the user's login hint: its first word that names one ("run <command> -o on this
 * Mac" gives <command>; an argument after it, "--profile work", is never taken for it).
 */
export function loginCommandWords(hint: string | undefined | null): string[] {
  const words = (hint ?? '').toLowerCase().replace(/`/g, ' ').split(/\s+/).filter(Boolean);
  const first = words.find((w) => /^[a-z][a-z0-9_.-]{2,}$/.test(w) && !HINT_FRAME.has(w));
  return first ? [first] : [];
}

/**
 * Whether `text` asks the user to sign this machine in again: it names the user's login command
 * (`loginWords`, loginCommandWords of the hint), or it means a sign-in and names a machine.
 */
export function isSignInAsk(text: string | undefined | null, loginWords: readonly string[] = []): boolean {
  const t = (text ?? '').trim();
  if (!t) return false;
  if (namesLoginCommand(t, loginWords)) return true;
  return MEANING.some((re) => re.test(t)) && MACHINE.test(t);
}

function namesLoginCommand(text: string, loginWords: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return loginWords.some((w) => new RegExp(`(^|[^a-z0-9_.-])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9_-])`).test(lower));
}

/**
 * Words that put a step on someone: please, needs, must, can you... (Chinese: please, needs,
 * "run it first", "for you to do", "you run it once"; not "don't", "no more"; 2026-11-27: "the one
 * thing for you to do: run <command> once on <host>" was read as no ask). A line naming the login command without them ("ran <command> first, then
 * measured", "no need to run <command>") is news, not an ask.
 */
const NEED = /\b(?:please|pls|needs?|needed|requires?|required|must|have to|has to|once you|after you|you(?:'ll| will)? (?:can|could|should|need)|can you|could you|ask(?:s|ing)? (?:you|the user))\b|\u8bf7|\u9700\u8981|\u9ebb\u70e6|\u8981\u4f60\u505a|\u4f60(?:\u6765|\u53bb)?(?:\u8fd0\u884c|\u8dd1|\u6267\u884c)\u4e00(?:\u6b21|\u4e0b)|\u5148(?:\u8fd0\u884c|\u8dd1|\u6267\u884c|\u767b\u5f55)(?![\u5b8c\u4e86\u8fc7])/iu;
/** "No need", "not needed", "no longer"; Chinese: "not needed", "no need", "need not". */
const NOT_NEEDED = /\b(?:no|not|don't|doesn't|without|never)\s+(?:\w+\s+)?(?:need|needed|required|requires?)\b|\bno longer\b|\u4e0d\u9700\u8981|\u65e0\u9700|\u4e0d\u7528|\u4e0d\u5fc5|\u4e0d\u8981|\u522b\u518d/iu;

/** The sentence starts with the step itself: "Run <login command>", "Sign in again ...". */
function startsWithStep(line: string, loginWords: readonly string[]): boolean {
  const rest = /^[-*>\d.)\s]*(?:please\s+)?(.*)$/is.exec(line)?.[1] ?? line;
  const run = /^(?:run|execute|re-?run)\s+[`'"]?([a-z0-9_.-]+)/i.exec(rest);
  if (run) return loginWords.includes(run[1]!.toLowerCase());
  return /^(?:(?:sign|log)[\s-]?(?:in|on)\b|re-?auth|re-?login|renew\b|refresh\b)/i.test(rest);
}

/**
 * The sentence of a letter (its subject, then its body) that asks the user to sign in, or null.
 * It names the login command or asks to sign in again on a machine (ASK_MEANING, MACHINE), AND it
 * puts the step on someone (NEED, or it starts with the step). A sentence that only says a login
 * expired, that it ran, or that it is not needed, is news in a report. 2026-11-15: a weekly report
 * letter said "re-measuring needs <the login command> first" while another task's letter already
 * asked the user to sign in; only a decision letter's subject was checked.
 */
export function signInLineOf(subject: string | undefined | null, body: string | undefined | null, loginWords: readonly string[] = []): string | null {
  const prose = (body ?? '').replace(/<(?:br|\/p|\/li|\/div|\/h\d|\/tr)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ');
  const sentences = [subject ?? '', ...prose.split(/\n|(?<=[.!?])\s+|(?<=[\u3002\uff01\uff1f\uff1b;])/u)];
  for (const raw of sentences) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line.length < 4 || NOT_NEEDED.test(line)) continue;
    if (!NEED.test(line) && !startsWithStep(line, loginWords)) continue;
    if (namesLoginCommand(line, loginWords) || (ASK_MEANING.some((re) => re.test(line)) && MACHINE.test(line))) return line.slice(0, 300);
  }
  return null;
}

// A step comes first in its sentence or after one of its colons: an optional bullet, "please"
// (Chinese "please", "then", "again"), Chinese "on <place>", then the run verb: "- <box>: run
// <command> on <box>", "- Mac: ... also renew it: on the Mac run <command>" (Chinese).
const STEP_FIRST = /^(?:[-*\u2022]|\d+[.)])?\s*(?:(?:please|then|now)\s+)?(?:\u8bf7|\u518d|\u7136\u540e)?\s*(?:\u5728\s*[^\s\u4e0a]{1,40}\s*\u4e0a\s*)?(?:re-?run|run|execute|\u8dd1|\u8fd0\u884c|\u6267\u884c)(?![a-z])/iu;
// A conditional, a plan, someone else's run or its outcome is no step for the user now: "if it
// breaks again, run <login> on the Mac", "the nightly job will run <login> on <box>", "a rerun of
// <login> on <box> succeeded", Chinese "running <login> on <box> failed with 403" (2026-12-21 review).
const NOT_A_STEP = /\b(?:if|whenever|in case|unless|will|would|could|might|job|cron|script|scheduled|automatically|nightly|succeeded|failed|worked|errored|error)\b|\u5982\u679c|\u82e5|\u4e07\u4e00|\u81ea\u52a8|\u5b9a\u65f6|\u5c06\u4f1a|\u811a\u672c|\u62a5\u9519|\u5931\u8d25|\u6210\u529f|\u4fee\u590d/iu;
// News of a run: "ran", "was run", "already", Chinese "ran", "has run", "finished running".
const RAN_ALREADY = /\b(?:ran|has run|have run|was run|were run|already)\b|(?:\u8dd1|\u8fd0\u884c|\u6267\u884c)(?:\u4e86|\u8fc7)|\u8dd1\u5b8c\u4e86|\u5df2\u7ecf/iu;

/** A conditional, a plan or a run's outcome ("if it still fails, run ..."): no step for the user now. */
export function notAStepNow(text: string): boolean {
  return NOT_A_STEP.test(text);
}

/**
 * The step of a line that hands the user the login command to run at a named place ("on <box>",
 * Chinese "on <box>"), or null: a step even with no "please" in it, as long as it comes first in its
 * sentence or after one of its colons. 2026-12-20: a sign-in letter listed each machine's step as
 * "- <box>: run <command> on <box>", which signInLineOf reads as no ask, so the letter carried no
 * machine and the Mac certificate letter came beside it. News ("ran <command> on <box>"), "no need",
 * a conditional ("if it breaks again, run ...") and a run's outcome are not steps.
 */
export function renewalStepLineOf(subject: string | undefined | null, body: string | undefined | null, loginWords: readonly string[] = []): string | null {
  if (!loginWords.length) return null;
  const prose = (body ?? '').replace(/<(?:br|\/p|\/li|\/div|\/h\d|\/tr)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ');
  for (const raw of [subject ?? '', ...prose.split(/\n|(?<=[.!?])\s+|(?<=[\u3002\uff01\uff1f\uff1b;])/u)]) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (line.length < 4 || NOT_NEEDED.test(line)) continue;
    const parts = line.split(/[:\uff1a]/u);
    for (let i = parts.length - 1; i >= 0; i--) {
      const step = parts.slice(i).join(':').trim();
      // Its own clause only: "run <login> on <box>, then tasks will reconnect" is a step.
      const clause = step.split(/[,\uff0c;\uff1b]/u)[0]!;
      if (!STEP_FIRST.test(step) || RAN_ALREADY.test(clause) || NOT_A_STEP.test(clause)) continue;
      if (namesLoginCommand(step, loginWords) && /\bon\s+\S|\u5728\s*\S/iu.test(step)) return step.slice(0, 300);
    }
  }
  return null;
}

/** A letter's title is about signing in: it names the login command, a sign-in or a credential. */
export function subjectAsksSignIn(subject: string, loginWords: readonly string[] = []): boolean {
  return namesLoginCommand(subject, loginWords) || SIGN_IN_TITLE.test(subject);
}
/** A sign-in or a credential, named (Chinese: log in, certificate, credential). */
const SIGN_IN_TITLE = /\b(?:log-?ins?|sign-?ins?|(?:log|sign)\s(?:back\s)?in|re-?auth\w*|sso|credentials?|cookies?|certificates?|certs?)\b|\u767b\u5f55|\u767b\u5165|\u8bc1\u4e66|\u51ed\u636e|\u51ed\u8bc1/iu;

/** What Walnut knows of the user's sign-in now. */
export interface SignInState {
  /**
   * A letter asks the user to sign in now (its id), or a checker found it broken. `taskId` is the
   * task whose own letter it is, when a task asked (openTaskSignInLetter): that task may follow up.
   */
  broken?: { letterId?: string; by: string; taskId?: string };
  /** A checker found it working at `at` (ISO), within SIGN_IN_OK_FRESH_MS. */
  ok?: { at: string; by?: string };
}

async function readJson(file: string): Promise<unknown> {
  try { return JSON.parse(await fs.readFile(file, 'utf-8')); } catch { return null; }
}

/** The checker's file while its word still counts, with the time it checked, or null. */
async function freshStateFile(nowMs: number, dir: string): Promise<{ said: SignInStateFile; at: number; by?: string } | null> {
  const said = await readJson(path.join(dir, SIGN_IN_STATE_FILE)) as Partial<SignInStateFile> | null;
  const at = typeof said?.checkedAt === 'string' ? Date.parse(said.checkedAt) : NaN;
  if (!said || typeof said.ok !== 'boolean' || !Number.isFinite(at) || nowMs - at > SIGN_IN_OK_FRESH_MS || at > nowMs + 60_000) return null;
  const by = typeof said.by === 'string' && said.by.trim() ? said.by.trim().slice(0, 80) : undefined;
  return { said: said as SignInStateFile, at, ...(by ? { by } : {}) };
}

/**
 * The outside checker's ownership claim, for diagnostics only. This is not delivery evidence
 * and must never hold back a certificate or sign-in warning.
 */
export async function readSignInOwner(nowMs = Date.now(), dir = path.join(WALNUT_HOME, 'local')): Promise<{ by: string } | null> {
  const fresh = await freshStateFile(nowMs, dir);
  return fresh?.said.owns === true ? { by: fresh.by ?? 'the sign-in check' } : null;
}

/** A warning is handed off only after its inbox letter exists for this exact expiry. */
export async function readCertificateWarning(
  expiresAt: number, nowMs = Date.now(), dir = path.join(WALNUT_HOME, 'local'),
  isOpen: (letterId: string) => Promise<boolean> = (id) => letterOpen(id, 'throw'),
): Promise<{ by: string; letterId: string } | null> {
  // Delivery is a durable fact, not a live ownership lease. A stopped checker can have sent it.
  const said = await readJson(path.join(dir, SIGN_IN_STATE_FILE)) as Partial<SignInStateFile> | null;
  const warning = said?.certificateWarning;
  const letterId = typeof warning?.letterId === 'string' ? warning.letterId.trim() : '';
  if (warning?.expiresAt !== expiresAt || !letterId || !(await isOpen(letterId))) return null;
  const by = typeof said?.by === 'string' && said.by.trim() ? said.by.trim().slice(0, 80) : 'the sign-in check';
  return { by, letterId };
}

/**
 * The outside reminder that has its OWN open letter asking the user to sign in now (its file fresh,
 * `owns: true`, `ok: false`, a `letterId` still before the user), or null. Once sign-in is broken
 * (a login failure, a certificate past its expiry) only that holds Walnut's sign-in letter back:
 * owning the reminder is not telling the user. 2026-11-10: the sign-in plugin kept `owns: true`
 * fresh, pushed a heads-up two hours before the certificate expired, and wrote `ok: false` with no
 * letter after it; Walnut stepped aside, and the inbox said nothing while every host refused the
 * sign-in for half an hour.
 */
export async function readSignInOwnerLetter(
  nowMs = Date.now(), dir = path.join(WALNUT_HOME, 'local'), isOpen: (letterId: string) => Promise<boolean> = letterOpen,
): Promise<{ by: string; letterId: string } | null> {
  const fresh = await freshStateFile(nowMs, dir);
  if (fresh?.said.owns !== true || fresh.said.ok !== false) return null;
  const letterId = typeof fresh.said.letterId === 'string' ? fresh.said.letterId.trim() : '';
  if (!letterId || !(await isOpen(letterId))) return null;
  return { by: fresh.by ?? 'the sign-in check', letterId };
}

/** Whether a letter is still before the user (not archived); a letter that cannot be read counts as open. */
async function letterOpen(id: string, onError: true | 'throw' = true): Promise<boolean> {
  try {
    const { getLetter } = await import('./human-inbox/store.js');
    const letter = await getLetter(id, { deferBodies: true });
    return !!letter && !letter.archived;
  } catch (error) {
    if (onError === 'throw') throw error;
    return true;
  }
}

/** The files under `local/` the sign-in state is read from, beside the inbox. */
const SIGN_IN_FILES = [SIGN_IN_STATE_FILE, 'host-auth-alert.json', 'ssh-cert-expiry-alert.json'];

/**
 * A stamp of those files (size and mtime, or absent), three stats: a reader that keeps the state
 * for a while re-reads it when the stamp moved, so an outside checker's word (which no event
 * announces) counts the moment it is written (2026-11-20: a status kept "sign in" up to 30 s after
 * the checker said sign-in works, and a test's next case read the last one's word).
 */
export async function signInStateStamp(dir = path.join(WALNUT_HOME, 'local')): Promise<string> {
  const stamps = await Promise.all(SIGN_IN_FILES.map((f) => fs.stat(path.join(dir, f)).then((st) => `${st.size}@${st.mtimeMs}`, () => '-')));
  return stamps.join('|');
}

/**
 * The live sign-in state: Walnut's own sign-in letters still before the user, and an outside
 * checker's word; when both speak, the newer one does (a check that works after the letter went out
 * says the user signed in).
 */
export async function readSignInState(
  nowMs = Date.now(), dir = path.join(WALNUT_HOME, 'local'), isOpen: (letterId: string) => Promise<boolean> = letterOpen,
  taskLetter: () => Promise<TaskSignInLetter | null> = openTaskSignInLetter,
): Promise<SignInState> {
  let broken: { letterId?: string; by: string; since: number; taskId?: string } | null = null;
  const auth = await readJson(path.join(dir, 'host-auth-alert.json')) as { episodes?: Array<{ key?: string; letterId?: string; openedAt?: number }> } | null;
  const login = auth?.episodes?.find((e) => e.key === 'login' && e.letterId);
  if (login?.letterId && await isOpen(login.letterId)) broken = { letterId: login.letterId, by: 'the sign-in letter', since: Number(login.openedAt) || 0 };
  if (!broken) {
    const cert = await readJson(path.join(dir, 'ssh-cert-expiry-alert.json')) as { episode?: { letterId?: string; expiredTold?: boolean; expiresAt?: number } | null } | null;
    if (cert?.episode?.letterId && cert.episode.expiredTold && await isOpen(cert.episode.letterId)) {
      broken = { letterId: cert.episode.letterId, by: 'the certificate letter', since: Number(cert.episode.expiresAt) || 0 };
    }
  }
  if (!broken) {
    const own = await taskLetter().catch(() => null);
    if (own) broken = { letterId: own.letterId, by: `the letter of "${own.title}" (task ${own.taskId})`, since: own.since, taskId: own.taskId };
  }
  // A stale word counts for nothing either way: a checker that stopped says nothing of now.
  const fresh = await freshStateFile(nowMs, dir);
  if (fresh?.said.ok === true && (!broken || fresh.at > broken.since)) return { ok: { at: new Date(fresh.at).toISOString(), ...(fresh.by ? { by: fresh.by } : {}) } };
  if (broken) return { broken: { ...(broken.letterId ? { letterId: broken.letterId } : {}), by: broken.by, ...(broken.taskId ? { taskId: broken.taskId } : {}) } };
  if (fresh?.said.ok === false) {
    const letterId = typeof fresh.said.letterId === 'string' && fresh.said.letterId ? fresh.said.letterId : undefined;
    return { broken: { ...(letterId ? { letterId } : {}), by: fresh.by ?? 'the sign-in check' } };
  }
  return {};
}

/** A task's own open decision letter that asks the user to sign in. */
export interface TaskSignInLetter { letterId: string; taskId: string; title: string; since: number }

/** Per letter id and login command: whether it asks to sign in (a letter's words do not change). */
const letterAsksSignIn = new Map<string, boolean>();

/**
 * The oldest open decision letter from a task that asks the user to sign in (signInLineOf on its
 * subject and body), or null: once a task asked in its letter, that letter is the one place the
 * user is asked, and any other task's sign-in ask points at it. 2026-11-15: one task's open letter
 * asked the user to sign in, and a second task asked again in its weekly report.
 */
export async function openTaskSignInLetter(): Promise<TaskSignInLetter | null> {
  const { openLettersShared, getLetter } = await import('./human-inbox/store.js');
  const { awaitsUserDecision } = await import('./human-inbox/open-decision.js');
  const { getConfig } = await import('./config-manager.js');
  const words = loginCommandWords((await getConfig().catch(() => ({}) as { ssh_login_hint?: string })).ssh_login_hint);
  const { storedCredentialAskOf, credentialAskContext, asksMacSignIn } = await import('./human-inbox/credential-ask.js');
  const { inSignInRound } = await import('./human-inbox/sign-in-round.js');
  const { credentialScopes } = await import('./human-inbox/credential-ask.js');
  const now = Date.now();
  // A letter of an earlier round, left open, is not where he is asked now (sign-in-round.ts).
  const open = (await openLettersShared())
    .filter((l) => (l.credentialAsk ? credentialScopes(l.credentialAsk) : [undefined]).some((s) => inSignInRound(l, s, now)) && awaitsUserDecision(l) && !!l.sender?.taskId && (!l.credentialAsk || asksMacSignIn(l.credentialAsk)))
    .sort((a, b) => a.createdAt - b.createdAt);
  const context = await credentialAskContext();
  for (const l of open) {
    if (!l.credentialAsk) {
      const detail = await getLetter(l.id, { inlineMaxBytes: 64_000 });
      const scope = await storedCredentialAskOf(l, typeof detail?.body === 'string' ? detail.body : l.textPreview, context);
      if (scope && !asksMacSignIn(scope)) continue;
    }
    const key = `${l.id} ${words.join(',')}`;
    let asks = letterAsksSignIn.get(key);
    if (asks === undefined) {
      // A decision letter's subject is its ask (isSignInAsk, as refuseSameAsk reads it); its body
      // asks only in a sentence that puts the step on the user (signInLineOf).
      if (isSignInAsk(l.subject, words)) asks = true;
      else {
        const detail = await getLetter(l.id, { inlineMaxBytes: 64_000 }).catch(() => null);
        if (!detail) continue;
        asks = signInLineOf(null, typeof detail.body === 'string' ? detail.body : l.textPreview, words) !== null;
      }
      if (letterAsksSignIn.size > 2000) letterAsksSignIn.clear();
      letterAsksSignIn.set(key, asks);
    }
    if (asks) return { letterId: l.id, taskId: l.sender.taskId!, title: (l.sender.taskTitle || l.sender.taskId!).slice(0, 80), since: Number(l.createdAt) || 0 };
  }
  return null;
}

/** The time a check ran, as a status line prints it (UTC, to the minute). */
export function checkedWords(iso: string): string {
  return `${iso.slice(11, 16)} UTC`;
}

/** Its wait in words while sign-in is known: the open letter, or that it works. */
export function signInWaitWords(state: SignInState): string | null {
  if (state.broken?.letterId) return `the user's sign-in, asked once in ${state.broken.by} (${state.broken.letterId}) in their inbox`;
  if (state.ok) return `its next step: sign-in works (checked ${checkedWords(state.ok.at)}${state.ok.by ? ` by ${state.ok.by}` : ''}), so the user is not asked`;
  return null;
}

/** Why a sign-in ask is not put on the user now, for a refused write, or null to let it through. */
export function signInRefusal(state: SignInState, selfTaskId?: string): string | null {
  // The task whose own letter asks may follow it up; every other task points at that letter.
  if (state.broken?.taskId && state.broken.taskId === selfTaskId) return null;
  if (state.broken?.letterId) {
    return `Not put on the user: ${state.broken.by} (${state.broken.letterId}) already asks them to sign in, the one place they are asked. `
      + 'Do not ask again in your own words: wait for it (the hosts come back by themselves once they sign in), or name that letter. '
      + 'If yours is another sign-in (another account or site), say which in same_ask_reason.';
  }
  if (state.ok) {
    return `Not put on the user: sign-in works (checked ${checkedWords(state.ok.at)}${state.ok.by ? ` by ${state.ok.by}` : ''}). `
      + 'Retry your step; if it still fails, the cause is something else: report what failed, not a sign-in ask.';
  }
  return null;
}
