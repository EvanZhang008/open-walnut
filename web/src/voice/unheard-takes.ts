/**
 * What the person said is kept until the server has it: a take goes in the browser's own storage the
 * moment it ends, before it is sent (a server that restarts is asked again for up to a minute, and
 * a reload in that minute must not lose the words), and leaves it once the server has it.
 *
 * The server keeps a recording before it hears it, and names it when that fails, so hearing it
 * again needs no upload. One the server never got is put with the others in Recent recordings as
 * soon as the server takes it: tried again after SAVE_EVERY_MS (then less often), on a reconnect,
 * and when the page next opens. One keeper per page (`unheardTakes`), not per
 * conversation: it outlives the one the take was said in.
 *
 * A take still being said is kept too, as far as it got (`keepSoFar`): a page that goes away in
 * the middle of a sentence (a reload, a closed tab) leaves that much in the browser, and the next
 * page hands it over like any other.
 */

import { retranscribeRecording, saveRecording, transcribeAudio, type TranscribeResult } from '../api/stt';
import { createKeyedIdbStore } from '../cache/keyed-idb-store';
import { blobToBase64 } from '../utils/blob-base64';
import { log } from '../utils/log';
import { randomId } from '../utils/random-id';

const SAVE_EVERY_MS = 15_000;
const SAVE_AT_LEAST_EVERY_MS = 5 * 60_000;
export const VOICE_SURFACE = 'voice-conversation';

/** A take not heard yet. Hold on to it to hear exactly this one (again). */
export interface Unheard {
  readonly blob: Blob;
  readonly format: string;
  /** The server has it, under this id. */
  recordingId?: string;
  /** The browser's storage took it: a reload does not lose it. */
  inBrowser?: boolean;
}

interface StoredTake { audio: string; format: string; updatedAt: number; /** Its words went out as a message. */ sent?: boolean }

export interface UnheardDeps {
  /** Hear a recording the server does not have (it keeps it from then on). */
  hear: (blob: Blob, format: string) => Promise<TranscribeResult>;
  /** Hear one the server kept. */
  hearStored: (recordingId: string) => Promise<TranscribeResult>;
  /** Put one (base64) with the server's recordings, unheard. */
  save: (audio: string, format: string) => Promise<{ recordingId: string }>;
  /** This page has the take under `key` until it lets go; null when another open page has it. */
  claim: (key: string) => Promise<(() => void) | null>;
  /** The browser's own storage. */
  store: Pick<ReturnType<typeof createKeyedIdbStore<StoredTake>>, 'get' | 'put' | 'delete' | 'keysWithPrefix' | 'housekeep'>;
}

/** The id the server gave the recording before it failed to hear it. */
const storedId = (err: unknown): string | undefined => {
  const id = (err as { recordingId?: unknown } | null)?.recordingId;
  return typeof id === 'string' ? id : undefined;
};

export class UnheardTakes {
  /** Only this page has them: the key each is stored under in the browser. */
  private waiting = new Map<Unheard, string>();
  /** How this page lets go of each of those keys. */
  private held = new Map<string, () => void>();
  /** On its way to the server: not saved meanwhile, that would keep it twice. */
  private busy = new Set<Unheard>();
  private saving: Promise<void> | null = null;
  private takingUp: Promise<void> | null = null;
  private wait = SAVE_EVERY_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The key the take being said now is kept under as far as it got; null between takes. */
  private soFarKey: string | null = null;
  /** The writes of that key, one after the other: a part never lands after the take was let go. */
  private soFarWork: Promise<void> = Promise.resolve();
  /** The newest whole take on its way into the browser's storage: what was kept of it so far is let go only after it. */
  private keeping: Promise<void> = Promise.resolve();
  /** Takes of an earlier page handed over by this one, not asked for yet (`leftByEarlierPage`). */
  private handedOver: Unheard[] = [];
  constructor(private readonly deps: UnheardDeps) {}

  /**
   * The take being said now, as far as it got. Only the browser's storage holds it, and nothing
   * hands it over while this page lives: the take's end keeps it whole (`add`).
   */
  keepSoFar(clip: { blob: Blob; format: string }): void {
    const key = (this.soFarKey ??= `take:${randomId()}`);
    this.soFarWork = this.soFarWork.then(async () => {
      if (this.soFarKey !== key) return;
      if (!this.held.has(key)) {
        const letGo = await this.deps.claim(key);
        if (letGo) this.held.set(key, letGo);
      }
      const audio = await blobToBase64(clip.blob, 'take audio');
      await this.deps.store.put(key, { audio, format: clip.format, updatedAt: Date.now() });
    }).catch(() => {});
  }

  /** That take is over (kept whole, or holding nothing): what was kept of it so far is let go. */
  endSoFar(): void {
    const key = this.soFarKey;
    if (!key) return;
    this.soFarKey = null;
    const whole = this.keeping;
    this.soFarWork = this.soFarWork.then(() => whole).then(() => this.forget(key)).catch(() => {});
  }

  /** This take was heard and held no words: nothing of it is kept. */
  letGo(take: Unheard): void {
    this.drop(take);
  }

  /** A take ended: kept from here on, whatever comes of it. */
  add(clip: { blob: Blob; format: string }): Unheard {
    const take: Unheard = { blob: clip.blob, format: clip.format };
    const key = `take:${randomId()}`;
    this.waiting.set(take, key);
    this.keeping = this.keepHere(take, key).catch(() => {});
    this.saveLater();
    return take;
  }

  /**
   * The words of this take went out as a message while its recording is still only here: a page that
   * takes it up later (this one reloaded before the recording was kept) saves it and says nothing of it.
   */
  sent(take: Unheard): void {
    this.keeping = this.keeping.then(async () => {
      const key = this.waiting.get(take);
      const kept = key ? await this.deps.store.get(key) : null;
      // (Still this page's: one handed to the server meanwhile is no longer in the browser.)
      if (key && kept && this.waiting.get(take) === key) await this.deps.store.put(key, { ...kept, sent: true });
    }).catch(() => {});
  }

  /** This take, heard. A failure leaves it kept, for the next try. */
  async hear(take: Unheard): Promise<TranscribeResult> {
    // On its way to the server: it has an id once that is done.
    await this.saving;
    return this.during(take, () => (take.recordingId ? this.deps.hearStored(take.recordingId) : this.deps.hear(take.blob, take.format)));
  }

  /** `work` hears this take but keeps no recording: it is not saved meanwhile, for its words may come with it. */
  async keepBack<T>(take: Unheard, work: Promise<T>): Promise<T> {
    this.busy.add(take);
    try { return await work; } finally { this.busy.delete(take); }
  }

  /** `work` brings this take to the server. Once it did, the browser lets go of it. */
  async during<T>(take: Unheard, work: () => Promise<T>): Promise<T> {
    this.busy.add(take);
    try {
      const done = await work();
      this.drop(take);
      return done;
    } catch (err) {
      take.recordingId ??= storedId(err);
      if (take.recordingId) this.drop(take);
      throw err;
    } finally {
      this.busy.delete(take);
    }
  }

  /** What only this browser has goes to the server, one pass at a time. */
  save(): Promise<void> {
    return (this.saving ??= this.saveAll().finally(() => {
      this.saving = null;
      if (this.waiting.size) this.saveLater();
    }));
  }

  /** What an earlier page could not hand over is taken up again: when a page opens, and on a reconnect. */
  takeUp(): Promise<void> {
    return (this.takingUp ??= this.takeUpAll().finally(() => { this.takingUp = null; }));
  }

  /**
   * The takes of an earlier page this one handed over since it was last asked: each was being said,
   * or not heard yet, when that page went away (a reload in the middle of a sentence). The server
   * has them; who asks hears them and says what they held.
   */
  leftByEarlierPage(): Unheard[] {
    return this.handedOver.splice(0);
  }

  private async takeUpAll(): Promise<void> {
    for (const key of await this.deps.store.keysWithPrefix('take:')) {
      // Another open page's, or this one's: that page hands it over itself.
      const letGo = await this.deps.claim(key);
      if (!letGo) continue;
      try {
        const kept = await this.deps.store.get(key);
        if (!kept) continue;
        const { recordingId } = await this.deps.save(kept.audio, kept.format);
        await this.deps.store.delete(key);
        // One whose words went out is only kept: nothing to tell.
        if (!kept.sent) this.handedOver.push({ blob: new Blob([]), format: kept.format, recordingId });
      } catch {
        // Away, or this one is refused: the others still go; it waits for the next reconnect or page.
      } finally {
        letGo();
      }
    }
  }

  private async saveAll(): Promise<void> {
    let failed = false;
    for (const take of [...this.waiting.keys()]) {
      if (this.busy.has(take)) continue;
      try {
        take.recordingId = (await this.deps.save(await blobToBase64(take.blob, 'take audio'), take.format)).recordingId;
        this.drop(take);
      } catch (err) {
        failed = true;
        log.warn('voice', 'a take not heard is still only in this browser', { error: err instanceof Error ? err.message : String(err) });
      }
    }
    this.wait = failed ? Math.min(this.wait * 2, SAVE_AT_LEAST_EVERY_MS) : SAVE_EVERY_MS;
  }

  private async keepHere(take: Unheard, key: string): Promise<void> {
    const letGo = await this.deps.claim(key);
    if (letGo) this.held.set(key, letGo);
    const audio = await blobToBase64(take.blob, 'take audio');
    await this.deps.store.housekeep();
    await this.deps.store.put(key, { audio, format: take.format, updatedAt: Date.now() });
    // Heard or handed over while it was written: nothing to take up later.
    if (!this.waiting.has(take)) { await this.forget(key); return; }
    // The store never says that it could not (a full disk, a private window): looked up.
    take.inBrowser = (await this.deps.store.keysWithPrefix(key)).length > 0;
  }

  private drop(take: Unheard): void {
    const key = this.waiting.get(take);
    this.waiting.delete(take);
    if (key) void this.forget(key);
  }

  private async forget(key: string): Promise<void> {
    await this.deps.store.delete(key);
    this.held.get(key)?.();
    this.held.delete(key);
  }

  private saveLater(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = null; void this.save(); }, this.wait);
  }
}

/** A lock the browser frees when the page goes. Without locks (plain http) nothing is refused: kept twice beats lost. */
const claim = (key: string): Promise<(() => void) | null> => new Promise((resolve) => {
  const free = () => resolve(() => {});
  if (!navigator.locks) { free(); return; }
  navigator.locks.request(`walnut-unheard:${key}`, { ifAvailable: true }, (lock) => {
    if (!lock) { resolve(null); return undefined; }
    return new Promise<void>((letGo) => resolve(letGo));
  }).catch(free);
});

/** The page's one keeper. */
export const unheardTakes = new UnheardTakes({
  hear: (blob, format) => transcribeAudio(blob, format, undefined, undefined, { surface: VOICE_SURFACE }),
  hearStored: (id) => retranscribeRecording(id),
  save: (audio, format) => saveRecording(audio, format, '', undefined, 'Not transcribed yet', { surface: VOICE_SURFACE }),
  claim,
  // No age limit: these are words the person said. The cap is far above what an outage leaves behind.
  store: createKeyedIdbStore<StoredTake>({ dbName: 'walnut-unheard-takes', storeName: 'takes', maxRecords: 100 }),
});

let takenUp = false;
/** The page opened: once, however many panels it shows. */
export function takeUpUnheard(): Promise<void> | null {
  if (takenUp) return null;
  takenUp = true;
  return unheardTakes.takeUp();
}
