/**
 * Cloud companion: what a held phone message waits on, in the words the phone and the web show.
 *
 * The code that holds a message knows why and writes it on the row (`heldBy`); the sentence is made
 * from that and from what is linked right now. A message that goes within seconds (its session is
 * starting, a relay is out, the next pass takes it) waits on nobody worth naming: `heldBy` is null
 * and nothing is said. The Mac is named only when the Mac is what holds it: never because the
 * message may once have passed it, nor by the engine or the host of its session.
 */

/**
 *  - `host`      its host was not linked, or did not answer (a ping, a read, a picture save);
 *  - `refused`   its host answered and could not take it yet (a session it could not start);
 *  - `turn`      its session is in a turn that takes no words: it goes in when that ends;
 *  - `mac-starts` its host wrote nothing, and only the Mac can start the session or put it right;
 *  - `mac-copy`  it was handed to the Mac, whose yes is out or lost: the Mac takes it within
 *                seconds, or is proven gone and passed by within the minute (leader/mac-heard.ts
 *                macCannotTake). Said only once it took longer than SOON_MS;
 *  - `mac`       only the Mac's own word frees it: a stop asked there, a task it is moving, a copy
 *                it holds and a person may have taken back;
 *  - `mac-link`  its host takes it only from the Mac, or the Mac holds it, and the two are not linked.
 */
export type HeldBy = 'host' | 'refused' | 'turn' | 'mac-starts' | 'mac-copy' | 'mac' | 'mac-link';

/** `waitingFor` is the alias in v1 terms ("" = the Mac). */
export interface HeldFor { waitingFor: string; waitingForName: string; heldNote: string }

/** The bridge alias of the Mac's own server (v1 calls it ""). */
export const MAC_ALIAS = '__local__';

export interface HeldRow { host: string; hostName?: string; heldBy?: HeldBy; at: string; acceptedAt?: number }

/** A wait that usually ends by then is not said before it. Past the send's own answer deadline (8 s). */
export const SOON_MS = 10_000;

const acceptedAt = (row: HeldRow): number => typeof row.acceptedAt === 'number' ? row.acceptedAt : Date.parse(row.at);

/** What a held row waits on now, or null: it goes within seconds. */
export async function waitOf(row: HeldRow, now = Date.now()): Promise<HeldFor | null> {
  const onMac = row.host === MAC_ALIAS;
  const name = onMac ? 'your Mac' : row.hostName ?? row.host;
  const host = (heldNote: string): HeldFor => ({ waitingFor: onMac ? '' : row.host, waitingForName: name, heldNote });
  if (!(await linked(row.host))) return host(`Can't reach ${name} right now.`);
  switch (row.heldBy) {
    case undefined:
      return null;
    case 'host':
      return host(`Can't reach ${name} right now.`);
    case 'refused':
      return host(`${sentenceStart(name)} could not take it yet. Walnut keeps trying.`);
    case 'turn':
      return host('A turn is running in this session. Your message goes in when it ends.');
    case 'mac-starts':
      return { waitingFor: '', waitingForName: 'your Mac', heldNote: `Only your Mac can start this session again${await macLinked() ? '' : ", and it isn't connected right now"}.` };
    case 'mac-copy':
    case 'mac':
    case 'mac-link': {
      const soon = now - acceptedAt(row) < SOON_MS;
      if (row.heldBy === 'mac-copy' && soon) return null;
      const mac = (heldNote: string): HeldFor => ({ waitingFor: '', waitingForName: 'your Mac', heldNote });
      if (!(await macLinked())) return mac("Your Mac isn't connected right now.");
      // It answers: its word usually comes with the next pass.
      if (row.heldBy === 'mac') return soon ? null : mac('Your Mac has not answered for it yet.');
      if (row.heldBy === 'mac-copy' || onMac) return mac('Your Mac has not taken it yet.');
      // The host's own server just came back and dropped every link: the wait is for the host.
      if (await hostCameBackAfter(row)) return host(`${name} is reconnecting.`);
      return mac(`Your Mac can't reach ${name} right now.`);
    }
    default: {
      const never: never = row.heldBy;
      void never;
      return null;
    }
  }
}

/** How a direct delivery that sent nothing leaves its message. `mayPass`: its host can start and write the session without the Mac. */
export function heldByDirect(
  outcome: { kind: 'refused' } | { kind: 'transport'; offline: boolean; notSent?: true; sessionOnly?: true; notOwner?: true; hostJudged?: true; macStarts?: true; inTurn?: true },
  mayPass: boolean,
): HeldBy | null {
  if (outcome.kind === 'refused') return mayPass ? 'refused' : 'mac-link';
  if (outcome.notOwner) return 'mac-link';
  // Its host's own server takes it, and is not linked here now.
  if (outcome.hostJudged) return 'host';
  // Its task is moving to another session, which the Mac does.
  if (outcome.offline) return outcome.sessionOnly ? 'mac' : 'host';
  if (!outcome.notSent) return null;
  if (outcome.macStarts) return 'mac-starts';
  if (!mayPass) return 'mac-link';
  if (outcome.inTurn) return 'turn';
  return outcome.sessionOnly ? 'refused' : 'host';
}

/** Linked, and not known to sleep. Asks nothing: a held answer has a deadline. */
async function macLinked(): Promise<boolean> {
  const { macKnownSilent } = await import('./leader/mac-heard.js');
  return await linked(MAC_ALIAS) && !(await macKnownSilent());
}

async function linked(host: string): Promise<boolean> {
  try {
    const { bridgeForHost } = await import('../web/ws/bridge-registry.js');
    return bridgeForHost(host).connected;
  } catch {
    return false;
  }
}

/** How long a host's fresh link explains a Mac link that is still down. */
const HOST_BACK_GRACE_MS = 60_000;

/** The host's link to the companion came up after this row was held, within the grace. */
async function hostCameBackAfter(row: HeldRow): Promise<boolean> {
  const accepted = acceptedAt(row);
  try {
    const { bridgeHosts } = await import('../web/ws/bridge-registry.js');
    const since = bridgeHosts().find((h) => h.hostAlias === row.host)?.since;
    return typeof since === 'number' && Number.isFinite(accepted) && since > accepted
      && Date.now() - since < HOST_BACK_GRACE_MS;
  } catch {
    return false;
  }
}

const sentenceStart = (name: string): string => name === 'your Mac' ? 'Your Mac' : name;
