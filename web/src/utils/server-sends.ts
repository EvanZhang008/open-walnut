/**
 * What the server this tab talks to understands in a send (/api/config `sendCapabilities`, the
 * server's src/web/routes/config.ts): a send only such a server reads right goes only to it. First
 * `thread-box-v1`, a Follow up from one box of a thread card (threads_box_input): a server without it
 * would read it as a card-level Follow up, the whole card read. A tab kept open across a deploy or a
 * rollback can run another build than its server, which is fine as long as the server says it takes
 * what the tab sends. Unsure is no: after every reconnect (a restart, a swapped web build) it asks the
 * server once and keeps the answer until the next one; a failed ask is asked again at the next send.
 */
import { log } from '@/utils/log';
import { THREAD_BRANCH_CAP } from '../../../src/core/org/box-ref';

/**
 * The names the server says (src/core/org/box-ref.ts, browser-safe, the one place they are defined):
 * THREAD_BOX_CAP, the box of a thread card a Follow up was typed in; THREAD_BRANCH_CAP, a Branch out
 * (a request whole as a sub-thread, or a card's words as one).
 */
export { THREAD_BOX_CAP, THREAD_BRANCH_CAP } from '../../../src/core/org/box-ref';

/** The one config read of a send's check (`GET /api/config`): what the server takes in a send, and its switches. Throws on a failed or late read. */
async function readSendConfig(): Promise<{ caps: string[]; experimental: Record<string, unknown> }> {
  const { apiGet } = await import('@/api/client');
  const res = await apiGet<{ sendCapabilities?: unknown; experimentalEffective?: Record<string, unknown> }>('/api/config', undefined, { timeoutMs: 8_000 });
  const caps = Array.isArray(res?.sendCapabilities) ? res.sendCapabilities.filter((c): c is string => typeof c === 'string') : [];
  return { caps, experimental: res?.experimentalEffective ?? {} };
}

/** What the "Not sent" line says when the server does not take a box yet. */
export const SERVER_UPDATING = 'Not sent: Walnut is updating. Try again in a minute.';

let known: readonly string[] | null = null;
let asking: Promise<readonly string[] | null> | null = null;

/** A reconnect or a swapped web build: the server may be another build now. */
function forget(): void { known = null; asking = null; }

void import('@/api/ws').then(({ wsClient }) => {
  wsClient.onEvent('_ws:reconnected', forget);
  wsClient.onEvent('web:bundle', forget);
}).catch(() => { /* no socket (a test): every ask goes to the server */ });

/** The server says it takes `cap` in a send (see the head of this file); false when unsure. Never throws. */
export async function serverTakes(cap: string): Promise<boolean> {
  if (known) return known.includes(cap);
  asking ??= (async () => {
    try {
      const { caps } = await readSendConfig();
      known = caps;
      return caps;
    } catch {
      return null;
    } finally {
      asking = null;
    }
  })();
  const caps = await asking;
  if (!caps?.includes(cap)) log.warn('send', 'the server does not say it takes this in a send: held back', { cap, known: caps !== null });
  return !!caps?.includes(cap);
}

/** What a Branch out says when the server cannot make the sub-thread: nothing was sent or moved. */
export const BRANCH_SERVER_OLD = 'Not branched out: Walnut is updating. Try again in a minute.';
export const BRANCH_LAYERS_OFF = 'Not branched out: sub-threads are off now in this Walnut\'s config.yaml. Nothing was moved.';
/** A config read that failed or timed out (a busy Mac, a dropped link): nothing is known, so nothing was sent. */
export const BRANCH_UNCHECKED = 'Not branched out: Walnut could not be reached to check. Nothing was moved. Try again.';

/**
 * Why a Branch out must not be sent now, or null when it may: the server says it takes a Branch out
 * (an older one would split one message, or file a plain Reply), and sub-threads are on there (with
 * them off it refuses). Read fresh at each press, the switch can change without a reconnect; unsure
 * is no, said as such (BRANCH_UNCHECKED), never as an update. Never throws.
 */
export async function branchOutRefusal(): Promise<string | null> {
  try {
    const { caps, experimental } = await readSendConfig();
    if (!caps.includes(THREAD_BRANCH_CAP)) return BRANCH_SERVER_OLD;
    return experimental.threads_layers === true ? null : BRANCH_LAYERS_OFF;
  } catch {
    return BRANCH_UNCHECKED;
  }
}

/** Tests only: forget what was known. */
export function _forgetServerSends(): void { forget(); }
