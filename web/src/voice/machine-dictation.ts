/**
 * A dictation on this machine whose microphone is not this page's: the Mac app's dictation key,
 * the quick bar panel, a mic key in another window, the server's own recorder.
 *
 * The page's own dictations say so themselves (utils/dictation-live.ts). The others are heard in
 * the same room by a voice conversation open here, so their words would be sent as a message of
 * its own as well. Each of them holds a media hold on the server while its microphone is open,
 * and the server knows which are open for dictation (src/core/stt/open-mics.ts). The event
 * `stt:dictation-mics` says that the list changed; this then reads it (GET /api/stt/media-hold),
 * and while it holds one that is not this page's, this holds the page's own dictation signal, so
 * the conversation stands aside exactly as for a mic key of the page.
 *
 * It fails towards standing aside:
 *   - Only the newest question's answer counts, so an older one that arrives late changes nothing.
 *   - A question that fails is asked again (after 1, 2, 5, then every 10 s) and said in the log;
 *     a signal already held stays held meanwhile.
 *   - A server that restarted knows no microphone until each says so again with its next renewal
 *     (every 15 s). Its empty list lets a held signal go only once it has listened for SETTLED_MS.
 *
 * Limits. Only a page the server takes for one of its own machine follows it (the GET says so):
 * a window on another computer or a phone is in another room. So a conversation opened through
 * the machine's name on the network, or on the companion, follows nothing, and on a Mac that
 * handed its leader over the Mac's dictation key is another device's to the leader. The phone
 * app's own dictation is not covered. A release that never arrives keeps the conversation aside
 * until the hold's TTL (90 s). A conversation opened within a renewal period of a restart, while a
 * dictation elsewhere goes on, listens until that dictation's next renewal.
 */
import { wsClient } from '@/api/ws';
import { isOwnMediaHold } from '@/api/media-hold';
import { holdDictationMic } from '@/utils/dictation-live';
import { log } from '@/utils/log';

const EVENT = 'stt:dictation-mics';
const ENDPOINT = '/api/stt/media-hold';
/** One renewal period of a hold (api/media-hold.ts RENEW_MS; the Mac app's helper renews as often) and a little more. */
export const SETTLED_MS = 20_000;
/** The waits before a failed question is asked again; the last one repeats. */
export const RETRY_MS = [1_000, 2_000, 5_000, 10_000];

interface Answer { thisMachine?: boolean; dictating?: unknown; micsKnownMs?: unknown }

function others(mics: unknown): string[] {
  if (!Array.isArray(mics)) return [];
  return mics
    .filter((m): m is { id: string; source?: unknown } => !!m && typeof (m as { id?: unknown }).id === 'string')
    .filter((m) => !isOwnMediaHold(m.id))
    .map((m) => String(m.source ?? ''));
}

/** Follow the dictations of this machine while a voice conversation is open; the returned function ends it. */
export function watchMachineDictation(): () => void {
  let said: (() => void) | null = null;
  let over = false;
  /** What the server last said of this page: on its machine or not; null before its first answer. */
  let here: boolean | null = null;
  /** The newest question's number: only its answer counts. */
  let asks = 0;
  let failures = 0;
  /** The next question on a timer: a failed one again, or the look once the server has listened long enough. */
  let timer: ReturnType<typeof setTimeout> | undefined;

  const later = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(ask, ms);
  };
  const apply = (answer: Answer) => {
    here = answer.thisMachine === true;
    const sources = here ? others(answer.dictating) : [];
    if (sources.length > 0) {
      if (said) return;
      said = holdDictationMic();
      log.info('voice', 'a dictation elsewhere on this machine has a microphone: the conversation stands aside', { sources });
      return;
    }
    if (!said) return;
    // A server that just started has not heard every renewal yet: its empty list is believed once it has.
    const unsettled = here && typeof answer.micsKnownMs === 'number' ? SETTLED_MS - answer.micsKnownMs : 0;
    if (unsettled > 0) {
      log.info('voice', 'the server restarted while a dictation elsewhere had a microphone: standing aside until it has heard every renewal', { ms: unsettled });
      later(unsettled);
      return;
    }
    said();
    said = null;
    log.info('voice', 'no dictation elsewhere on this machine any more');
  };
  function ask(): void {
    if (over) return;
    clearTimeout(timer);
    timer = undefined;
    const mine = ++asks;
    void fetch(ENDPOINT)
      .then((res) => (res.ok ? res.json() as Promise<Answer> : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((answer) => {
        if (over || mine !== asks) return;
        failures = 0;
        apply(answer ?? {});
      }, (error: unknown) => {
        if (over || mine !== asks) return;
        const wait = RETRY_MS[Math.min(failures, RETRY_MS.length - 1)];
        // Said once for a run of failures: voice mode does not know of a dictation elsewhere until one answers.
        if (failures++ === 0) log.warn('voice', 'could not read which microphones are open for dictation on this machine; asking again', { error: error instanceof Error ? error.message : String(error), retryMs: wait, standingAside: !!said });
        later(wait);
      });
  }
  // The list changed. A page the server took for another machine's has nothing to read.
  const changed = () => { if (here !== false) ask(); };

  wsClient.onEvent(EVENT, changed);
  wsClient.onEvent('_ws:reconnected', ask);
  ask();
  return () => {
    over = true;
    clearTimeout(timer);
    wsClient.offEvent(EVENT, changed);
    wsClient.offEvent('_ws:reconnected', ask);
    said?.();
    said = null;
  };
}
