/**
 * The page's flags into the reader of threads_ack_every_card (ack-every-card.ts). Imported by the
 * Threads card (OrgThreads.tsx), so every model that card asks reads the switch as the page has it.
 */
import { experimentalOn } from '@/hooks/useExperimental';
import { setAckEveryCard } from './ack-every-card';

setAckEveryCard(() => experimentalOn('threads_ack_every_card'));
