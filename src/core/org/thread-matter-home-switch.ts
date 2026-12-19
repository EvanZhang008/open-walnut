/**
 * The server's reader of the experiment `threads_matter_home` (thread-matter-home.ts): his chat
 * message goes to the matter he is on. In effect only with threads_requests, threads_reply_tag and
 * threads_apart_own_card on too: the matter's thread numbers it as a new request (#n), and the
 * reply's card line with apart= is the one way the session moves it out when it is another matter
 * (reply-card-apart.ts; review step 2a r1, M2). `now()` for the pure filing (threads-model.ts
 * fileMessage) and the merge refusal, set on every config change (user-status-sync.ts) and at boot
 * (sessions/prompt-inputs.ts); `matterHomeOn()` reads its own switch from the config now (a route, the hand-off).
 */
import { experimentCache } from '../experimental-cache.js';
import { replyTagNow } from './reply-card-switch.js';
import { threadsRequestsNow } from './thread-requests-switch.js';
import { apartOwnCardFlag, apartOwnCardNow } from './reply-card-apart-switch.js';

const flag = experimentCache('threads_matter_home', { kept: true });
export const setMatterHome = flag.set;
export const forgetMatterHome = flag.forget;
/** The switch and the three it needs, as last read. */
export const matterHomeNow = (): boolean => flag.now() && threadsRequestsNow() && replyTagNow() && apartOwnCardNow();
/**
 * The same, its own switch and the way back out (threads_apart_own_card, which its card-line paths
 * read from the config too) read now. The other two stay as last read: reading them here would also
 * set them (experimental-cache.ts on), under every caller that set them itself.
 */
export async function matterHomeOn(): Promise<boolean> {
  return (await flag.on()) && threadsRequestsNow() && replyTagNow() && (await apartOwnCardFlag.on());
}
