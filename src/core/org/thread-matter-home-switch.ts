/**
 * The server's reader of the experiment `threads_matter_home` (thread-matter-home.ts): his chat
 * message goes to the matter he is on. In effect only with threads_requests and threads_reply_tag on
 * too: the matter's thread numbers it as a new request (#n), and the reply's card line is how the
 * session moves it out when it is another matter. `now()` for the pure filing (threads-model.ts
 * fileMessage) and the merge refusal, set on every config change (user-status-sync.ts) and at boot
 * (sessions/prompt-inputs.ts); `matterHomeOn()` reads its own switch from the config now (a route, the hand-off).
 */
import { experimentCache } from '../experimental-cache.js';
import { replyTagNow } from './reply-card-switch.js';
import { threadsRequestsNow } from './thread-requests-switch.js';

const flag = experimentCache('threads_matter_home');
export const setMatterHome = flag.set;
export const forgetMatterHome = flag.forget;
/** The switch and the two it needs, as last read. */
export const matterHomeNow = (): boolean => flag.now() && threadsRequestsNow() && replyTagNow();
/**
 * The same, its own switch read from the config now. The two it needs stay as last read: reading
 * them here would also set them (experimental-cache.ts on), under every caller that set them itself.
 */
export async function matterHomeOn(): Promise<boolean> {
  return (await flag.on()) && threadsRequestsNow() && replyTagNow();
}
