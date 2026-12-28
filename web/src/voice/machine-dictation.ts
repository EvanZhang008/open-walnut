/**
 * A dictation on this machine whose microphone is not this page's: the Mac app's dictation key,
 * the quick bar panel, a mic key in another window, the server's own recorder.
 *
 * The page's own dictations say so themselves (utils/dictation-live.ts). The others are heard in
 * the same room by a voice conversation open here, so their words would be sent as a message of
 * its own as well. Each of them holds a media hold on the server while its microphone is open,
 * and the server tells which are open for dictation (src/core/stt/open-mics.ts: the event
 * `stt:dictation-mics`, and GET /api/stt/media-hold for where it stands now). While there is one
 * that is not this page's, this holds the page's own dictation signal, so the conversation stands
 * aside exactly as for a mic key of the page.
 *
 * Only a page on the server's machine follows it (the GET says so): a window on another computer
 * or a phone is in another room. The phone app's own dictation is not covered.
 */
import { wsClient } from '@/api/ws';
import { isOwnMediaHold } from '@/api/media-hold';
import { holdDictationMic } from '@/utils/dictation-live';
import { log } from '@/utils/log';

const EVENT = 'stt:dictation-mics';
const ENDPOINT = '/api/stt/media-hold';

interface Answer { thisMachine?: boolean; dictating?: unknown }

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
  let here = false;
  let over = false;
  // What the last event said, and how many came: an answer asked before one is older than it.
  let last: unknown = [];
  let events = 0;

  const apply = (mics: unknown) => {
    const sources = others(mics);
    if (sources.length > 0 && !said) {
      said = holdDictationMic();
      log.info('voice', 'a dictation elsewhere on this machine has a microphone: the conversation stands aside', { sources });
    } else if (sources.length === 0 && said) {
      said();
      said = null;
      log.info('voice', 'no dictation elsewhere on this machine any more');
    }
  };
  const onEvent = (data: unknown) => {
    events++;
    last = (data as { mics?: unknown } | null)?.mics;
    if (here) apply(last);
  };
  const ask = () => {
    const asked = events;
    void fetch(ENDPOINT).then((res) => (res.ok ? res.json() as Promise<Answer> : null)).catch(() => null).then((answer) => {
      if (over || !answer) return;
      here = answer.thisMachine === true;
      apply(!here ? [] : asked === events ? answer.dictating : last);
    });
  };

  wsClient.onEvent(EVENT, onEvent);
  wsClient.onEvent('_ws:reconnected', ask);
  ask();
  return () => {
    over = true;
    wsClient.offEvent(EVENT, onEvent);
    wsClient.offEvent('_ws:reconnected', ask);
    said?.();
    said = null;
  };
}
