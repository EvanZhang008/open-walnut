/**
 * What a plugin does on this page that a load would end and nothing in the page shows: a microphone it
 * opened itself, a player that is no element of the page. Only the plugin knows, so it says so
 * (`walnut.holdPage`, plugins/host-api.ts) and a page that would move itself asks (self-move-page.ts).
 * A reload the reader asks for goes on.
 */
const readers = new Map<symbol, () => boolean>();

/** `read` answers, whenever it is asked, whether it runs now. Returns the release. */
export function holdPage(read: () => boolean): () => void {
  const id = Symbol('page hold');
  readers.set(id, read);
  return () => { readers.delete(id); };
}

/** Some plugin is at work on this page. One that cannot say counts: a wrong yes costs a wait, a wrong no his recording. */
export function pageHeld(): boolean {
  for (const read of readers.values()) { try { if (read()) return true; } catch { return true; } }
  return false;
}
