/**
 * The web's reader of threads_reply_is_card for a message filed as reading nothing
 * (core/org/reads-nothing.ts): the page's experiment flags, the one rule the server asks too
 * (replyIsCardWith). Imported by every web file that draws or counts threads (thread-badge.ts,
 * useOrgThreads.ts, top-thread-model.ts), so a follow-up's mark reads as the server's does.
 */
import { replyIsCardWith, setReadsNothingRead } from '@open-walnut/thread-view';
import { experimentalOn } from '@/hooks/useExperimental';

setReadsNothingRead(() => replyIsCardWith((id) => experimentalOn(id)));
