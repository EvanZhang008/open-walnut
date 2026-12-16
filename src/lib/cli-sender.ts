/**
 * Who stands behind a `walnut tools call` made outside every Walnut session.
 *
 * With no session id the server took such a call for the user: on 2026-10-28 a
 * LaunchAgent (the Mac load watchdog) sent task_send notes that four tasks read as
 * the user talking to them. The rule: a person types `walnut` in a terminal, so a
 * call with a terminal on stdin, stdout or stderr is the person; a call with none
 * (a LaunchAgent, cron, a script piping output) is an automation, named by
 * `WALNUT_SENDER` (default "script"). `WALNUT_SENDER=person` keeps a person's own
 * pipeline theirs. Older servers ignore the headers this sets, older CLIs send none:
 * both read as before.
 */

export const CALLER_KIND_HEADER = 'x-walnut-caller-kind';
export const SENDER_LABEL_HEADER = 'x-walnut-sender';
/**
 * The sender key an outside program names in `WALNUT_SENDER_KEY` (core/program-owner.ts): the tasks
 * it creates are its own, and its later messages into them read as its instructions. A secret: it
 * rides only this header (or the gateway payload's `senderKey`), never an op's arguments or a log.
 */
export const SENDER_KEY_HEADER = 'x-walnut-sender-key';
/** A relayed program's held token on the server's own self-calls (core/program-owner.ts), never its key. */
export const CALLER_PROGRAM_HEADER = 'x-walnut-caller-program';

/** A key as a program holds it: long and random. Shorter or other characters are no key. */
export const SENDER_KEY_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

/** A raw key, if it is one (trimmed); anything else is no key. The CLI and the server read it alike. */
export function senderKeyOf(raw: unknown): string | undefined {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return SENDER_KEY_PATTERN.test(v) ? v : undefined;
}

/** The env's sender key when it is one; else none. */
export function envSenderKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return senderKeyOf(env.WALNUT_SENDER_KEY);
}

/**
 * A program's label and key as they ride a gateway call (wn-cli.ts senderArg writes them, the relay in
 * core/peers/capability-router.ts reads them): a well-formed key only, and no label for the person.
 */
export function senderFields(raw: { sender?: unknown; senderKey?: unknown }): { sender?: string; senderKey?: string } {
  const named = typeof raw.sender === 'string' ? raw.sender.trim() : '';
  // The person named: theirs, with no program behind it (as cliOpCaller reads it on the Mac).
  if (named && PERSON.has(named.toLowerCase())) return {};
  const senderKey = senderKeyOf(raw.senderKey);
  const sender = named ? senderLabel(named) : undefined;
  return { ...(sender ? { sender } : {}), ...(senderKey ? { senderKey } : {}) };
}

const PERSON = new Set(['person', 'user', 'me', 'human']);

/** A short plain label, safe in a header and an envelope attribute. */
export function senderLabel(raw: string | undefined): string {
  const label = (raw ?? '').replace(/[^A-Za-z0-9 ._:/-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return label || 'script';
}

/**
 * The automation's label, or undefined when the caller is a session (it says so itself)
 * or a person. `ttys` is injectable for tests.
 */
export function cliAutomationSender(
  env: NodeJS.ProcessEnv = process.env,
  ttys: readonly boolean[] = [!!process.stdin.isTTY, !!process.stdout.isTTY, !!process.stderr.isTTY],
): string | undefined {
  if ((env.WALNUT_SESSION_ID ?? '').trim()) return undefined;
  const named = (env.WALNUT_SENDER ?? '').trim();
  if (named) return PERSON.has(named.toLowerCase()) ? undefined : senderLabel(named);
  return ttys.some(Boolean) ? undefined : 'script';
}

/** The explicit caller every CLI `executeOp` passes: a session, an automation, or the person. */
export type CliOpCaller = { callerSid: string } | { sender: string; senderKey?: string } | { callerMode: 'human' };

/**
 * The executor no longer reads WALNUT_SESSION_ID itself (a server's own env must never name
 * the caller), so a CLI command states who it is: the session it runs in, else the automation
 * label, else the person at the terminal. `ttys` is injectable for tests.
 */
export function cliOpCaller(
  env: NodeJS.ProcessEnv = process.env,
  ttys: readonly boolean[] = [!!process.stdin.isTTY, !!process.stdout.isTTY, !!process.stderr.isTTY],
): CliOpCaller {
  const sid = (env.WALNUT_SESSION_ID ?? '').trim();
  if (sid) return { callerSid: sid };
  // A sender key makes the call a program's even from a terminal (a person never needs one), unless
  // WALNUT_SENDER=person says the person runs it: then it is theirs, and the key is not sent.
  const personNamed = PERSON.has((env.WALNUT_SENDER ?? '').trim().toLowerCase());
  const senderKey = personNamed ? undefined : envSenderKey(env);
  const sender = cliAutomationSender(env, ttys) ?? (senderKey ? 'script' : undefined);
  if (sender) return { sender, ...(senderKey ? { senderKey } : {}) };
  return { callerMode: 'human' as const };
}
