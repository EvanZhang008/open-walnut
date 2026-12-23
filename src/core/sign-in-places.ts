/**
 * Where the user is already asked to sign a machine in, whatever the place: a decision letter, a
 * task's own Needs you, or a card waiting on him on any node's Threads (2026-11-30: clouddev's
 * sign-in expired and he was asked three times with three different commands: a task's letter, a
 * task's thread card and another task's card; only letters were told apart by machine
 * (credential-ask.ts), so a card or a status never met a letter about the same machine, and the
 * machine-blind sign-in state named the Mac's certificate letter as the place for clouddev's).
 *
 * A sign-in ask is matched by the MACHINE that holds the credential (credentialAskOf: the box the
 * command runs on), never by its words: "run <login> -o", "<login> -s" and "sign in on clouddev
 * again" are one sign-in of one machine. An ask that names no machine meets every place (one
 * sign-in is the likely reading, as before machines were told apart).
 *
 * same-ask-tree.ts refuseSignInAsk is the only caller; the pure part is exported for tests.
 */
import { tasksByIdOf } from './task-tree-index.js';
import type { Task } from './types.js';
import type { AskOutlet } from './same-ask.js';
import { hostWords } from './own-machine.js';

export type SignInPlaceKind = 'letter' | 'status' | 'thread';

export interface SignInPlace {
  kind: SignInPlaceKind;
  /** The machine it signs in (credential-host canonical), or null when its words name none. */
  host: string | null;
  /** The task that asks there (a letter's sender, the task, a card's writer). */
  taskId?: string;
  /** The task's title, or the card's. */
  title: string;
  /** The words that ask it, for the refusal. */
  words: string;
  letterId?: string;
  threadId?: string;
  /** The node whose Threads hold the card. */
  node?: string;
  /** When it was put before him (ISO): the first one holds the sign-in. */
  at?: string;
}

/** One machine: both name the same one, or either names none. */
export function sameSignInMachine(a: string | null, b: string | null): boolean {
  return !a || !b || a === b;
}

/**
 * The place that already asks the user to sign `host` in, oldest first, or null. Never the writer's
 * own place (it may restate or follow up its own ask; a card another task wrote on the writer's own
 * Threads still counts). With `foldsIntoLetters` (a letter the store folds by machine:
 * credential-ask.ts findCredentialLetter), never a letter of that same machine: it becomes a turn of
 * that one; a letter naming no machine is not folded, so it still counts. Pure.
 */
export function findSignInPlace(
  host: string | null, places: readonly SignInPlace[],
  self: { taskId?: string; outlet: AskOutlet; foldsIntoLetters?: boolean },
): SignInPlace | null {
  const hits = places.filter((p) => (!self.taskId || p.taskId !== self.taskId)
    && !(self.foldsIntoLetters && host && p.kind === 'letter' && p.host === host) && sameSignInMachine(host, p.host));
  // Oldest first; a place with no time last.
  return hits.sort((a, b) => (a.at ?? '\uffff').localeCompare(b.at ?? '\uffff'))[0] ?? null;
}

/** The refusal's words: which place asks it, and what to do instead. */
export function signInPlaceMessage(p: SignInPlace, host: string | null, verb: string): string {
  // The server's own machine by its platform (own-machine.ts), another by its name.
  const named = host ?? p.host;
  const machine = named ? hostWords(named) : 'this machine';
  const title = p.title.replace(/\s+/g, ' ').slice(0, 100);
  const where = p.kind === 'letter' ? `the letter ${p.letterId} of "${title}"${p.taskId ? ` (task ${p.taskId})` : ''}`
    : p.kind === 'status' ? `"${title}" (task ${p.taskId}), on its Needs you`
    : `the card "${title}" (thread ${p.threadId}) on the Threads of ${p.node}`;
  return `${verb}: ${where} already asks the user to sign ${machine} in: "${p.words.replace(/\s+/g, ' ').slice(0, 200)}". `
    + 'One machine\'s sign-in is asked of the user once, whatever the command or the words. Do not ask it again: wait for that one '
    + '(your work can go on once he signs in), and tell that task what you need if anything (task_send). '
    + 'If yours is another sign-in (another machine or another account), say which in same_ask_reason.';
}

/** Every place that asks the user to sign a machine in now. Reads the inbox, the tasks and every node's Threads; never throws. */
export async function readSignInPlaces(everything: readonly Task[]): Promise<SignInPlace[]> {
  const { isSignInAsk, signInLineOf, loginCommandWords } = await import('./sign-in-ask.js');
  const { getConfig } = await import('./config-manager.js');
  const { credentialAskOf, credentialAskContext, storedCredentialAskOf, credentialScopes } = await import('./human-inbox/credential-ask.js');
  const words = loginCommandWords((await Promise.resolve().then(getConfig).catch(() => ({}) as { ssh_login_hint?: string })).ssh_login_hint);
  const ctx = await credentialAskContext().catch(() => null);
  const hostOf = async (text: string): Promise<string | null> => {
    if (!ctx) return null;
    return (await credentialAskOf({ subject: '', markdown: text }, ctx).catch(() => undefined))?.host ?? null;
  };
  const open = (t: Task) => t.phase !== 'COMPLETE' && t.status !== 'done';
  const byId = tasksByIdOf(everything);
  const out: SignInPlace[] = [];

  // Letters: open and unanswered, that ask to sign in (their credential scope, or their words).
  try {
    const { listLetters, getLetter } = await import('./human-inbox/store.js');
    const { inSignInRound } = await import('./human-inbox/sign-in-round.js');
    const now = Date.now();
    for (const l of (await listLetters({ archived: false })).letters) {
      if (l.answered) continue;
      const legacyCert = /^ssh-cert-expiry:/.test(l.createdByOp ?? '');
      if (!l.credentialAsk && !legacyCert && !signInLineOf(l.subject, l.textPreview, words)) continue;
      const detail = await getLetter(l.id, { inlineMaxBytes: 64_000 }).catch(() => null);
      const body = typeof detail?.body === 'string' ? detail.body : l.textPreview ?? '';
      const line = signInLineOf(l.subject, body, words);
      if (!line && !l.credentialAsk && !legacyCert) continue;
      const scope = ctx ? await storedCredentialAskOf(l, body, ctx).catch(() => undefined) : undefined;
      // A letter that asks for several machines' sign-in (credentialAsk.also) is the place of each.
      for (const part of scope ? credentialScopes(scope) : [undefined]) {
        // One of an earlier round, left open, holds back no ask of now (sign-in-round.ts).
        if (!inSignInRound(l, part, now)) continue;
        const host = part?.host ?? null;
        out.push({
          kind: 'letter', host, ...(l.sender?.taskId ? { taskId: l.sender.taskId } : {}),
          title: (l.sender?.taskId && byId.get(l.sender.taskId)?.title) || l.subject, words: line ?? l.subject, letterId: l.id,
          ...(Number.isFinite(l.createdAt) ? { at: new Date(l.createdAt).toISOString() } : {}),
        });
      }
    }
  } catch { /* the other places alone */ }

  // A task's own ask on its Needs you (a task with Threads on keeps it on its card: read below).
  for (const t of everything) {
    const s = t.user_status;
    if (!open(t) || s?.state !== 'needs' || s.source !== 'session' || !s.ask || !isSignInAsk(s.ask, words)) continue;
    out.push({ kind: 'status', host: await hostOf(s.ask), taskId: t.id, title: t.title, words: s.ask, ...(s.at ? { at: s.at } : {}) });
  }

  // Cards waiting on him on any node's Threads. One that holds a letter, a task's report ask or
  // points at a task's ask is that place, listed above.
  try {
    const { threadTaskIds, readThreads } = await import('./org/threads-store.js');
    const { snoozedNow } = await import('./org/thread-view.js');
    for (const node of await threadTaskIds()) {
      const file = await readThreads(node).catch(() => null);
      for (const th of file?.threads ?? []) {
        if (th.state !== 'needs' || th.closed || th.letter || th.reportAsk || th.askOwner || snoozedNow(th as never)) continue;
        // The card's ask is an ask; its title, opener and reply only where a line asks it (signInLineOf:
        // "I ran <login> and the deploy finished" or "no need to <login>" is no ask).
        const asked = (typeof th.ask === 'string' && isSignInAsk(th.ask, words) ? th.ask : null)
          ?? signInLineOf(th.title, [th.opener?.text ?? '', th.reply ?? ''].join('\n'), words);
        if (!asked) continue;
        const writer = typeof th.by === 'string' && th.by.startsWith('task:') ? th.by.slice(5) : node;
        const host = await hostOf([th.title, th.ask, th.opener?.text, th.reply].filter(Boolean).join('\n'));
        out.push({
          kind: 'thread', host, taskId: writer, title: th.title, words: asked, threadId: th.id, node,
          ...((th.needsAt ?? th.createdAt) ? { at: th.needsAt ?? th.createdAt } : {}),
        });
      }
    }
  } catch { /* the other places alone */ }
  return out;
}
