/**
 * Every store that keeps text masked (credential-originals.ts), in one list: what a new rule redoes at the next start.
 * A store that masks a field at write and is not listed here (or redone on read, as a thread's or a side thread's title
 * is) fails tests/core/credential-originals.test.ts.
 */
import type { MaskedStore } from './credential-originals.js';
import { log } from '../logging/index.js';
import { regenerateMaskedText, revertLastRegeneration, sweepOriginals, takeRevertRequest, type RegenerationReport } from './credential-originals.js';

/** The stores, loaded when asked (each is a big module). */
export async function maskedStores(): Promise<MaskedStore[]> {
  const [tasks, sessions, conversations, notifications, letters, memory] = await Promise.all([
    import('./task-manager.js').then((m) => m.taskMaskedStore),
    import('./session-tracker.js').then((m) => m.sessionMaskedStore),
    import('./conversations.js').then((m) => m.conversationMaskedStore),
    import('./notifications/store.js').then((m) => m.notificationMaskedStore),
    import('./human-inbox/store.js').then((m) => m.letterMaskedStore),
    import('./artifacts/node-memory.js').then((m) => m.memoryMaskedStore),
  ]);
  return [tasks, sessions, conversations, notifications, letters, memory];
}

/**
 * Kinds whose masked field is redone on every read from its kept original, so they need no store here: a thread's
 * written title (threads-model.ts credentialFreeTitle, which normalizeThreads runs on each read) and a side thread's
 * (side-questions.ts withMaskedTitles).
 */
export const REDONE_ON_READ = ['thread', 'side-thread'] as const;

/**
 * At a start: redo every store's masked text when the rule changed since it was masked; or, when a revert was asked
 * for (credential-originals.ts takeRevertRequest), back out the last run and hold the stores at it.
 */
export async function regenerateMaskedTextAtStart(): Promise<RegenerationReport | { reverted: number; skipped: number }> {
  if (takeRevertRequest()) {
    const back = await revertMaskedTextRegeneration();
    log.task.info('credential originals: last regeneration backed out', { ...back });
    return back;
  }
  const stores = await maskedStores();
  const report = await regenerateMaskedText(stores);
  // The originals of what was deleted since are forgotten at every start.
  const forgotten = await sweepOriginals(stores);
  if (forgotten) log.task.info('credential originals: forgot the originals of fields no store holds', { forgotten });
  return report;
}

/** Back out the last regeneration (each field it changed and that still holds what it wrote). */
export async function revertMaskedTextRegeneration(): Promise<{ run: string | null; reverted: number; skipped: number }> {
  return revertLastRegeneration(await maskedStores());
}
