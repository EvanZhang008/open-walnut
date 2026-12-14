/**
 * The switch of the experiment `threads_holding_ack` (experimental.ts): holding words he can read
 * (thread-answer-facts.ts readableWords) are read like an answer, with their own Acknowledge. In
 * force only while threads_card_boxes is on and the reply is the card (reply-is-card-switch.ts
 * replyIsCardNow): the boxes draw it, and only the reply as the card writes holding words.
 *
 * The moment it came on for this install is recorded in config.yaml beside the switch
 * (`experimental_on.threads_holding_ack`, an ISO time): written by the status sync on the config read
 * that finds it in force with no moment (the write that turned it on, or a server that starts with it
 * on and none recorded), taken off when it is no longer in force, so turning it off and on again
 * moves the moment forward. It lives in the config, so it survives a restart and syncs with the
 * setting; readers ask the value the sync keeps in memory, never the file. Holding words filed before
 * it read as read (thread-answer-facts.ts heldBeforeSwitch). No store import here.
 *
 * Beside it, the moment holding words with real words are read only by his own act from
 * (`experimental_on.threads_held_read_by_him`, thread-answer-facts.ts heldReadMoment): written once, in
 * the same write, the first time the switch is read in force with none recorded, and never taken off.
 */
import { switchesMoved } from '../switch-epoch.js';
import { experimentCache } from '../experimental-cache.js';
import { replyIsCardNow, replyIsCardOn } from './reply-is-card-switch.js';
import { HELD_READ_BY_HIM_KEY, heldReadMoment, setHeldReadRecorded, setHoldingAckRead } from './thread-answer-facts.js';

export { HELD_READ_BY_HIM_KEY };

/** The experiment's id, the key of its moment in config.yaml `experimental_on`. */
export const HOLDING_ACK_ID = 'threads_holding_ack';

const flag = experimentCache(HOLDING_ACK_ID);
const boxes = experimentCache('threads_card_boxes');
let since: string | undefined;
/** The recorded moment of HELD_READ_BY_HIM_KEY as last read from the config (undefined: none recorded). */
let heldRecorded: string | undefined;

/** threads_card_boxes as the status sync last set it (setHoldingAck): a box his choice left unread lists its card only with the boxes (choice-reads-switch.ts). */
export const cardBoxesNow = (): boolean => boxes.now();

/** In force, as last read: the experiment, the boxes, and the reply as the card. */
export const holdingAckNow = (): boolean => flag.now() && boxes.now() && replyIsCardNow();

/**
 * The moment to keep, and what config.yaml should say, from the switch as now read (`inForce`) and the
 * moment recorded there: a recorded moment while in force stays (`write` undefined); in force with none
 * (or one that does not parse) records `now`; not in force with one recorded takes it off (`write`
 * null). Pure.
 */
export function holdingAckMoment(inForce: boolean, recorded: unknown, now: string): { since: string | undefined; write?: string | null } {
  if (!inForce) return recorded !== undefined ? { since: undefined, write: null } : { since: undefined };
  // Only a string is a moment (the page reads only a string: useExperimental.ts experimentOnAt).
  if (typeof recorded === 'string' && Number.isFinite(Date.parse(recorded))) return { since: recorded };
  return { since: now, write: now };
}

/**
 * What config.yaml should get for HELD_READ_BY_HIM_KEY: the first record (heldReadMoment) while the
 * switch is in force (`since`) and none that parses is recorded; else nothing (undefined). Never a
 * removal: the moment stays when the switch goes off. Pure.
 */
export function heldReadWrite(since: string | undefined, recorded: unknown): string | undefined {
  if (since === undefined || heldReadMoment(recorded, undefined) !== undefined) return undefined;
  return heldReadMoment(undefined, since);
}

/** The recorded moment of HELD_READ_BY_HIM_KEY, as the config last read says (a value that is no time reads as none). */
export function setHeldReadFrom(recorded: unknown): void {
  const next = heldReadMoment(recorded, undefined);
  if (next !== heldRecorded) switchesMoved();
  heldRecorded = next;
}
setHeldReadRecorded(() => heldRecorded);

/** One clock-slack minute: a moment a client sends may be this far ahead of this server's clock. */
export const MOMENT_SLACK_MS = 60_000;

/**
 * Why a client's `experimental_on` cannot be stored (PUT /api/config), or null when it can: a map
 * whose every value is null (removes it) or a string that parses as an instant not in the future
 * (MOMENT_SLACK_MS of slack). The server records the moment itself; a client may set one, such as
 * the operator in the write that turns the switch on. Pure.
 */
export function clientMomentRefusal(sent: unknown, now: number = Date.now()): string | null {
  if (sent === undefined) return null;
  if (!sent || typeof sent !== 'object' || Array.isArray(sent)) return 'experimental_on must be an object of experiment ids to ISO times';
  for (const [id, v] of Object.entries(sent)) {
    if (v === null) continue;
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isFinite(t) || t > now + MOMENT_SLACK_MS) return `experimental_on.${id} must be an ISO time that is not in the future, or null to remove it`;
  }
  return null;
}

/** Both experiments as the status sync read them, and the moment it keeps (holdingAckMoment). */
export function setHoldingAck(on: boolean, boxed: boolean, moment?: string): void {
  flag.set(on);
  boxes.set(boxed);
  const next = holdingAckNow() ? moment : undefined;
  if (next !== since) switchesMoved();
  since = next;
}

/** The moment the switch came on, while it is in force (thread-answer-facts.ts holdingAckRead). */
export const holdingAckSince = (): string | undefined => (holdingAckNow() ? since : undefined);
setHoldingAckRead(holdingAckSince);

/**
 * The switch and its moment read from the config now, read only (no write: only the leader's status
 * sync records a moment, user-status-sync.ts syncHoldingAck): at boot, before the server answers a
 * route (web/server.ts), and on every config change where the status sync does not run (a replica, a
 * leader with it off: followHoldingAck), so the server's readers agree with its pages. A fallback
 * config is no reading: nothing changes. In force with none recorded, the moment kept in memory
 * stays (else now). True when what is in force or the moment moved.
 */
export async function readHoldingAck(readConfig: () => Promise<{ experimental_on?: Record<string, unknown> }>, isFallback: (c: object) => boolean = () => false): Promise<boolean> {
  const config = await readConfig();
  if (isFallback(config)) return false;
  const was = holdingAckSince();
  const [on, boxed] = await Promise.all([flag.on(), boxes.on(), replyIsCardOn()]);
  setHoldingAck(on, boxed);
  const recorded = config.experimental_on?.[HOLDING_ACK_ID];
  setHoldingAck(on, boxed, holdingAckMoment(holdingAckNow(), recorded === undefined ? was : recorded, new Date().toISOString()).since);
  const heldWas = heldRecorded;
  setHeldReadFrom(config.experimental_on?.[HELD_READ_BY_HIM_KEY]);
  return was !== holdingAckSince() || heldWas !== heldRecorded;
}

/**
 * Read again (readHoldingAck, one at a time) each time `onChange` says the config changed; `moved`
 * when what is in force or the moment moved. Returns the reads still running (tests).
 */
export function followHoldingAck(onChange: (fn: () => void) => void, read: () => Promise<boolean>, moved: () => void): () => Promise<void> {
  let chain: Promise<void> = Promise.resolve();
  onChange(() => { chain = chain.then(read).then((m) => { if (m) moved(); }).catch(() => {}); });
  return () => chain;
}

/** Tests only: back to the boot state. */
export function forgetHoldingAck(): void {
  flag.forget();
  boxes.forget();
  since = undefined;
  heldRecorded = undefined;
}
