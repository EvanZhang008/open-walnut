/**
 * A session panel tells the page of its voice conversation while it is open (voice/voice-elsewhere.ts),
 * so the other pages can show that voice is on (components/sessions/VoiceElsewhereCard.tsx).
 *
 * It reads no context and no store, and sets no state: it never draws the panel. The panel hands
 * over what it already holds: its conversation, its page's signal and the title its header shows,
 * and puts the ref this returns on its composer's voice control, so the store knows whether those
 * keys are what the person sees (voice/voice-keys-seen.ts: watched only while a conversation or its
 * greyed card is there).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { RouteShownSignal } from '@/contexts/RouteShownContext';
import { voiceStatusWord, type VoiceStatusOf } from '@/components/sessions/VoiceConversationBar';
import { yieldFullscreen } from '@/hooks/useFullscreen';
import { voiceElsewhere } from '@/voice/voice-elsewhere';
import { watchVoiceKeys } from '@/voice/voice-keys-seen';
import type { VoiceConversation } from './useVoiceConversation';

export interface VoiceElsewhereAbout {
  sessionId: string;
  taskId?: string | null;
  /** The title the panel's header shows. */
  title: string | null;
  /** The panel is a column of Home's strip. */
  inColumn: boolean;
  /** The panel's own element: a full-screen sheet that holds it stays when "Back to session" asks the others to give way. */
  panel?: RefObject<HTMLElement | null>;
  /** The panel's own Show chat, for a chat hidden beside a file view, the changes or the board. */
  showChat?: () => void;
}

export function useVoiceElsewhere(
  voice: Pick<VoiceConversation, 'open' | 'stop' | 'asides'> & Omit<VoiceStatusOf, 'unheard'>,
  /** The panel's page: Home's signal, or null for a panel that is not in Home. */
  pageShown: RouteShownSignal | null,
  about: VoiceElsewhereAbout,
): (el: HTMLElement | null) => void {
  const [id] = useState(voiceElsewhere.newId);
  // Made without a listener or an observer (a draw may be thrown away): those start when it is armed.
  const [keys] = useState(() => watchVoiceKeys((seen, underNotice) => voiceElsewhere.keys(id, seen, underNotice)));
  const { open, stop } = voice;
  const phase = voice.state?.phase ?? null;
  const word = open ? voiceStatusWord(voice) : '';
  // (A line about a sound nobody was heard talking in is no sentence of theirs.)
  const unsent = voice.asides.filter((line) => !line.passing).length;
  const { sessionId, title, inColumn } = about;
  const taskId = about.taskId ?? null;
  /** What "Back to session" needs of the panel, as last drawn (read at the press, never an effect's reason to run). */
  const way = useRef(about);
  way.current = about;
  /** The session voice opened in. */
  const openedIn = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      openedIn.current = null;
      voiceElsewhere.closed(id);
      return;
    }
    openedIn.current ??= sessionId;
    // A conversation never outlives its session: useVoiceConversation closes it in the commit that
    // brings another one, and that commit still reads it open. It is not told as the new session's.
    if (openedIn.current !== sessionId) {
      voiceElsewhere.closed(id);
      return;
    }
    // Whether the keys are seen first, so a conversation opened in front never shows a card.
    keys.arm(true);
    voiceElsewhere.open(id, {
      sessionId, taskId, title, word, unsent, inColumn, stop,
      paused: phase === 'paused',
      micOn: phase !== null && phase !== 'paused',
      focusKeys: keys.focusClose,
      released: () => keys.arm(false),
      forget: keys.forget,
      panel: () => way.current.panel?.current ?? null,
      bring: () => {
        way.current.showChat?.();
        // Opening a column asks every sheet to give way itself (utils/open-session.ts). Here only
        // the sheets that do not hold this panel: dropping the one it stands in (a full-screen
        // Board's card) would close that view and end the conversation with it.
        if (!way.current.inColumn) yieldFullscreen('voice-card-back', way.current.panel?.current);
      },
    }, pageShown);
  }, [id, keys, open, stop, phase, word, unsent, sessionId, taskId, title, inColumn, pageShown]);
  useEffect(() => () => { keys.arm(false); voiceElsewhere.gone(id); }, [id, keys]);
  return keys.ref;
}

/**
 * Voice conversation ends when its experiment is switched off (Settings) while it is open: the
 * composer draws no voice keys from then on, so nothing in the panel could close it. The composer's
 * own close key, so the words of a take under way go to the input box.
 */
export function useVoiceEndsWithExperiment(on: boolean, voice: Pick<VoiceConversation, 'open' | 'stop'>): void {
  const { open, stop } = voice;
  useEffect(() => {
    if (!on && open) stop();
  }, [on, open, stop]);
}
