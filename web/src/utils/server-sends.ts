/**
 * What the server this tab talks to understands in a send (/api/config `sendCapabilities`, the
 * server's src/web/routes/config.ts): a send only such a server reads right goes only to it. First
 * `thread-box-v1`, a Follow up from one box of a thread card (threads_box_input): a server without it
 * would read it as a card-level Follow up, the whole card read. A tab kept open across a deploy or a
 * rollback can run another build than its server, which is fine as long as the server says it takes
 * what the tab sends. Unsure is no answer: the send is kept and it is asked again (api/kept-writes.ts `needs`). After every reconnect (a restart, a swapped web build) it asks the
 * server once and keeps the answer until the next one; a failed ask is asked again at the next send.
 */
import { log } from '@/utils/log';

/**
 * The names the server says (src/core/org/box-ref.ts, browser-safe, the one place they are defined):
 * THREAD_BOX_CAP, the box of a thread card a Follow up was typed in; THREAD_BOX_BELOW_CAP, the same on a card of a task below.
 */
export { THREAD_BOX_BELOW_CAP, THREAD_BOX_CAP } from '../../../src/core/org/box-ref';

/** The one config read of a send's check (`GET /api/config`): what the server takes in a send. Throws on a failed or late read. */
async function readSendConfig(): Promise<{ caps: string[] }> {
  const { apiGet } = await import('@/api/client');
  const res = await apiGet<{ sendCapabilities?: unknown }>('/api/config', undefined, { timeoutMs: 8_000 });
  const caps = Array.isArray(res?.sendCapabilities) ? res.sendCapabilities.filter((c): c is string => typeof c === 'string') : [];
  return { caps };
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

/** The server says it takes `cap` in a send (see the head of this file); null when it could not be asked. Never throws. */
export async function serverSays(cap: string): Promise<boolean | null> {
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
  return caps ? caps.includes(cap) : null;
}

/** What the server said of `cap` when last asked, at once; null when it was not asked since it came back: the kept send asks (`needs`). */
export const serverSaid = (cap: string): boolean | null => (known ? known.includes(cap) : null);

/** Tests only: forget what was known. */
export function _forgetServerSends(): void { forget(); }
