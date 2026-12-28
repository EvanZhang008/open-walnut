/**
 * Voice conversation that is open while its composer's voice keys are not what the person sees.
 *
 * Voice keeps listening and sending whatever the page shows, and where its keys are out of sight
 * nothing said so. Each panel with voice open tells this store (hooks/useVoiceElsewhere.ts); the
 * store keeps the ones that are away, and VoiceElsewhereCard.tsx draws one notice for each in the
 * corner: that voice is on, the way back to the session, and the key that turns voice off.
 *
 * "Away" means: the conversation's own keys are not in front of the person. Either the panel's page
 * is away (Home behind another page: its RouteShownSignal, said at once), or the keys are not seen
 * where the page is in front: a press at their middle would not land on them (voice-keys-seen.ts,
 * a hit test that knows no cover by name: any full screen, a file's own, a focus cover, a phone's
 * layers, a dialog, a hidden chat, a composer that draws none). It is the keys of the one panel that
 * runs the conversation: a second panel of the same session shows nothing of it and does not count.
 *
 * Where the page is in front and only another notice of the corner lies over the keys (a card that
 * waits for an answer, a toast), the session is where the person is: the card has nowhere to go
 * back to and draws no "Back to session" (`back: 'none'`).
 *
 * When a page shows again, what was seen of its keys is from before it left (a sheet that was away
 * then may cover them now): the panel forgets it before this store decides, so the card stays until
 * a look says the keys are in front.
 *
 * Voice turned off from the card leaves the card where it stands, greyed, until the person clears
 * it or the composer's voice control is in front of them again. Voice that ends any other way (the
 * session went, the panel closed, the experiment was switched off) takes its card with it.
 *
 * No React and no DOM here. tests/web/voice/voice-elsewhere.test.ts.
 */
import { isShown, type RouteShownSignal } from '@/contexts/RouteShownContext';

/** What a panel says of its open conversation. */
export interface VoiceElsewhereFace {
  sessionId: string;
  /** The task the session works on: its avatar's colour. Null for a session with no task. */
  taskId: string | null;
  /** The title the panel's header shows (the task's, else the session's). */
  title: string | null;
  /** The composer's own word for where the conversation is (VoiceConversationBar.tsx voiceStatusWord). */
  word: string;
  /** What they said that was not sent and still stands over the composer (unsent-lines.ts). */
  unsent?: number;
  paused: boolean;
  /** The microphone is open: a phase that is not paused (it is closed while paused, and until voice has opened). */
  micOn: boolean;
  /** The panel is a column of Home's strip; else it stands somewhere else (Home's chat slot, another page). */
  inColumn: boolean;
  /** The composer's own close key (useVoiceConversation `stop`). */
  stop: () => void;
  /** Puts the focus on the keys' close key, once they are in front again after "Back to session". */
  focusKeys?: () => void;
  /** The store let go of this conversation (no card can come of it): the panel stops watching its keys. */
  released?: () => void;
  /** The panel's page shows again: what was seen of its keys is stale. Asked before the store decides. */
  forget?: () => void;
  /**
   * "Back to session": the panel brings its composer in front as far as it can by itself (its chat
   * shown again beside a file view; what is full screen over it gives way, never the sheet it stands in).
   */
  bring?: () => void;
  /** The panel's own element: a dialog that holds it stays open when "Back to session" closes the others. */
  panel?: () => Element | null;
}

/** One card: an open conversation that is away, or one the person turned off from its card. */
export interface VoiceElsewhereCard {
  id: number;
  sessionId: string;
  taskId: string | null;
  title: string | null;
  word: string;
  unsent: number;
  /** on: listening, sending, working or speaking. paused: open, the microphone closed. off: turned off from this card. */
  state: 'on' | 'paused' | 'off';
  micOn: boolean;
  /**
   * Where "Back to session" goes. `column`: the session's column on Home, opened if it is not there.
   * `home`: the panel still stands on Home outside the strip, so Home alone shows it (opening a
   * column would draw the session a second time, with voice off in it). `here`: the panel stands on
   * a page of its own, which is in front (leaving it would end its voice). Each way the panel does
   * its own part first (`bring`). `none`: its page is in front and only a notice of the corner lies
   * over its keys, so there is nowhere to go and the card draws no such key.
   */
  back: 'home' | 'column' | 'here' | 'none';
}

interface Entry {
  card: VoiceElsewhereCard;
  inColumn: boolean;
  stop: () => void;
  /** The panel that told of it is still mounted. */
  mounted: boolean;
  signal: RouteShownSignal | null;
  unwatch: (() => void) | null;
  focusKeys: (() => void) | undefined;
  released: (() => void) | undefined;
  forget: (() => void) | undefined;
  bring: (() => void) | undefined;
  panel: (() => Element | null) | undefined;
  /** "Turn off voice" was pressed and the panel has not said yet that voice is closed. */
  closing: boolean;
  /** "Back to session" was pressed by a key that held the focus: it goes to the keys when they are in front. */
  focusOnBack: boolean;
}

const NONE: readonly VoiceElsewhereCard[] = [];
const entries = new Map<number, Entry>();
const listeners = new Set<() => void>();
/** Whether each panel's voice control is seen (voice-keys-seen.ts), told before and after its conversation. */
const keysSeen = new Map<number, boolean>();
/** The panels whose keys are out of sight under a notice of the corner alone. */
const underNotice = new Set<number>();
let shown: readonly VoiceElsewhereCard[] = NONE;
let lastId = 0;

/**
 * Its page is away, or its keys are not seen there. A greyed card whose panel left has no keys to
 * ask: its page alone says.
 */
function away(id: number, entry: Entry): boolean {
  if (!isShown(entry.signal)) return true;
  return entry.mounted && !keysSeen.get(id);
}

/** The cards to draw now, the same array until one of them changes. */
function settle(): void {
  const next = [...entries].filter(([id, e]) => away(id, e)).map(([, e]) => e.card);
  if (next.length === shown.length && next.every((card, i) => card === shown[i])) return;
  shown = next.length ? next : NONE;
  for (const listener of [...listeners]) listener();
}

function drop(id: number): void {
  const entry = entries.get(id);
  if (!entry) return;
  entry.unwatch?.();
  entries.delete(id);
  keysSeen.delete(id);
  underNotice.delete(id);
  entry.released?.();
}

function backOf(id: number, entry: Pick<Entry, 'inColumn' | 'mounted' | 'signal'>): VoiceElsewhereCard['back'] {
  if (entry.mounted && underNotice.has(id) && isShown(entry.signal)) return 'none';
  return entry.inColumn || !entry.mounted ? 'column' : entry.signal ? 'home' : 'here';
}

/** Where "Back to session" goes may have changed with what was just told. */
function setBack(id: number, entry: Entry): void {
  const back = backOf(id, entry);
  if (entry.card.back !== back) entry.card = { ...entry.card, back };
}

const sameCard = (a: VoiceElsewhereCard, b: VoiceElsewhereCard): boolean =>
  a.sessionId === b.sessionId && a.taskId === b.taskId && a.title === b.title && a.word === b.word && a.unsent === b.unsent
  && a.state === b.state && a.micOn === b.micOn && a.back === b.back;

/** The page of `id`'s panel showed or went away, or its voice control came into sight or left it. */
function moved(id: number): void {
  const entry = entries.get(id);
  if (!entry) return;
  setBack(id, entry);
  if (!away(id, entry)) {
    // In front again: a card greyed by its own key has nothing left to say.
    if (entry.card.state === 'off') drop(id);
    else if (entry.focusOnBack) entry.focusKeys?.();
    entry.focusOnBack = false;
  }
  settle();
}

export const voiceElsewhere = {
  /** A key for one panel's conversation, for the panel's life. */
  newId: (): number => ++lastId,

  /** Voice is open in the panel `id`, as `face` says; `signal` is the panel's page (null: not in Home). */
  open(id: number, face: VoiceElsewhereFace, signal: RouteShownSignal | null): void {
    const card: VoiceElsewhereCard = {
      id, sessionId: face.sessionId, taskId: face.taskId, title: face.title, word: face.word, unsent: face.unsent ?? 0,
      state: face.paused ? 'paused' : 'on', micOn: face.micOn, back: backOf(id, { inColumn: face.inColumn, mounted: true, signal }),
    };
    const had = entries.get(id);
    // Turned off from the card, and the panel has not drawn that yet: an effect of a draw before
    // the press (a phase that had just changed) still says voice is open. The card stays greyed.
    if (had?.closing) return;
    if (had && had.signal === signal) {
      // The same card object while it says the same: nothing draws for a panel's own redraw.
      if (!sameCard(had.card, card)) had.card = card;
      had.inColumn = face.inColumn;
      had.stop = face.stop;
      had.focusKeys = face.focusKeys;
      had.released = face.released;
      had.forget = face.forget;
      had.bring = face.bring;
      had.panel = face.panel;
      had.mounted = true;
    } else {
      had?.unwatch?.();
      entries.set(id, {
        card, inColumn: face.inColumn, stop: face.stop, focusKeys: face.focusKeys, released: face.released,
        forget: face.forget, bring: face.bring, panel: face.panel, mounted: true, signal,
        unwatch: signal ? signal.watch((nowShown) => {
          // Shown again: the keys are not seen until the panel has looked (it says so in this call).
          if (nowShown) entries.get(id)?.forget?.();
          moved(id);
        }) : null,
        closing: false, focusOnBack: false,
      });
    }
    settle();
  },

  /** Voice closed in the panel `id`. Only a close from the card's own key leaves the card, greyed. */
  closed(id: number): void {
    const entry = entries.get(id);
    if (!entry) return;
    if (entry.card.state === 'off') { entry.closing = false; return; }
    drop(id);
    settle();
  },

  /**
   * Whether the panel `id`'s voice control is seen (voice-keys-seen.ts): told before its conversation,
   * then at each change. `byNotice`: out of sight under a notice of the corner alone.
   */
  keys(id: number, seen: boolean, byNotice = false): void {
    if (keysSeen.get(id) === seen && underNotice.has(id) === byNotice) return;
    keysSeen.set(id, seen);
    if (byNotice) underNotice.add(id);
    else underNotice.delete(id);
    moved(id);
  },

  /** "Back to session" on the card, pressed by a key that held the focus: the keys take it once they are in front. */
  focusOnBack(id: number): void {
    const entry = entries.get(id);
    if (entry && entry.card.state !== 'off') entry.focusOnBack = true;
  },

  /** "Back to session" on the card: the panel's own part of the way, while it is there. */
  bring(id: number): void {
    const entry = entries.get(id);
    if (entry?.mounted) entry.bring?.();
  },

  /** The element of the panel `id` while it is there: what "Back to session" must leave open around it. */
  panel(id: number): Element | null {
    const entry = entries.get(id);
    return entry?.mounted ? entry.panel?.() ?? null : null;
  },

  /** The panel `id` left the page. A greyed card stays, and its way back opens the session's column. */
  gone(id: number): void {
    const entry = entries.get(id);
    if (!entry) { keysSeen.delete(id); underNotice.delete(id); return; }
    if (entry.card.state !== 'off') drop(id);
    else {
      entry.mounted = false;
      entry.closing = false;
      setBack(id, entry);
      // Its page in front and no panel left to go back to: nothing keeps the card.
      if (!away(id, entry)) drop(id);
    }
    settle();
  },

  /**
   * "Turn off voice" on the card: the composer's own close key, and the card stays, greyed. Greyed
   * first, so the close that follows (`closed`) finds it the card's own.
   */
  turnOff(id: number): void {
    const entry = entries.get(id);
    if (!entry || entry.card.state === 'off') return;
    entry.card = { ...entry.card, state: 'off', micOn: false };
    entry.closing = true;
    entry.focusOnBack = false;
    settle();
    entry.stop();
  },

  /** The greyed card's close key. A card whose voice is on has none, and is not cleared. */
  dismiss(id: number): void {
    if (entries.get(id)?.card.state !== 'off') return;
    drop(id);
    settle();
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },

  cards: (): readonly VoiceElsewhereCard[] => shown,

  /** For tests: nothing open, nobody listening. */
  reset(): void {
    for (const id of [...entries.keys()]) drop(id);
    keysSeen.clear();
    underNotice.clear();
    listeners.clear();
    shown = NONE;
  },
};

/** The card's title: what voice is. */
export function voiceCardTitle(card: Pick<VoiceElsewhereCard, 'state'>): string {
  return card.state === 'off' ? 'Voice is off' : card.state === 'paused' ? 'Voice is paused' : 'Voice is on';
}

/** What was said and not sent stands over the composer, which is not what the person sees: the card says so first. */
const line = (unsent: number | undefined, ...parts: (string | null | undefined)[]): string =>
  [unsent ? `${unsent} not sent` : '', ...parts].map((part) => part?.trim()).filter(Boolean).join(' \u00b7 ');

/** The one-row card's words after its title: the task voice is in, alone (its title says the rest). */
export function voiceCardTask(card: Pick<VoiceElsewhereCard, 'title'> & { unsent?: number }): string | undefined {
  return line(card.unsent, card.title) || undefined;
}

/** The card's line: the microphone, and the task voice is in. */
export function voiceCardWhere(card: Pick<VoiceElsewhereCard, 'micOn' | 'title'> & { unsent?: number }): string {
  return line(card.unsent, `Microphone ${card.micOn ? 'on' : 'off'}`, card.title);
}
