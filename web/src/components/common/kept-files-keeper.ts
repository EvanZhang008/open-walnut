/**
 * One box keeps a draft's attachments: the first mounted under its key. Others
 * showing the same draft (the plan popup, a dock card) keep theirs in the box
 * only: two boxes writing one key cleared each other's, and both restoring it
 * sent the same file twice.
 *
 * The keeper changes in two ways, and the attachments go with it:
 *   - it goes away, or shows another draft: a box still showing the draft is told (`onFree`);
 *   - a box asks for them (takeKeptKey), as it is drawn and as he uses it: every box, or one that lent them
 *     when it went could never have them back, and sent the words alone. The keeper gives them up unless it
 *     must not (`give`); while one is still on its way up it says so, and the box gets them once it is there (offerKept).
 */
export interface FilesBox {
  id: symbol;
  /** Nobody keeps the key now: claim it, and bring the attachments back. */
  onFree: () => void;
  /** Lets the attachments go to another box; false keeps them, 'later' until an upload ends. `used`: he is in that other box now. */
  give: (used: boolean) => boolean | 'later';
  /** It holds none of its own, so it can show those of another box. */
  empty: () => boolean;
}

const keepers = new Map<string, FilesBox>();
const waiting = new Map<string, Map<symbol, FilesBox>>();
/** The last box that asked for a key while its keeper's upload ran. */
const asked = new Map<string, FilesBox>();

const wait = (key: string, box: FilesBox): void => { waiting.set(key, (waiting.get(key) ?? new Map<symbol, FilesBox>()).set(box.id, box)); };
function stopWaiting(key: string, id: symbol): void {
  const boxes = waiting.get(key);
  boxes?.delete(id);
  if (boxes?.size === 0) waiting.delete(key);
  if (asked.get(key)?.id === id) asked.delete(key);
}
function keep(key: string, box: FilesBox): true {
  stopWaiting(key, box.id);
  keepers.set(key, box);
  return true;
}

/** `box` keeps the attachments of `key` when nobody does; else it waits for them. */
export function claimKeptKey(key: string | null | undefined, box: FilesBox): boolean {
  if (!key) return false;
  const keeper = keepers.get(key);
  if (!keeper || keeper.id === box.id) return keep(key, box);
  wait(key, box);
  return false;
}

/** `box` asks the keeper of `key` for them. */
export function takeKeptKey(key: string | null | undefined, box: FilesBox, used: boolean): boolean {
  if (!key) return false;
  const keeper = keepers.get(key);
  if (keeper && keeper.id !== box.id) {
    const gave = keeper.give(used);
    if (gave === 'later') asked.set(key, box);
    if (gave !== true) return false;
    asked.delete(key);
    wait(key, keeper);
  }
  return keep(key, box);
}

/** The keeper `id` has every attachment of `key` whole: they go to the box that asked meanwhile, by where he is now, never by where he was then. */
export function offerKept(key: string | null | undefined, id: symbol): void {
  const next = key ? asked.get(key) : undefined;
  if (!key || !next || keepers.get(key)?.id !== id) return;
  asked.delete(key);
  if (next.empty() && takeKeptKey(key, next, false)) next.onFree();
}

export function releaseKeptKey(key: string | null | undefined, id: symbol): void {
  if (!key) return;
  stopWaiting(key, id);
  if (keepers.get(key)?.id !== id) return;
  keepers.delete(key);
  for (const box of [...(waiting.get(key)?.values() ?? [])]) {
    if (keepers.has(key)) return;
    box.onFree();
  }
}
