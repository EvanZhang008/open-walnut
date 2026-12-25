/**
 * One box keeps a draft's attachments: the first mounted under its key. Others
 * showing the same draft (the plan popup, a dock card) keep theirs in the box
 * only: two boxes writing one key cleared each other's, and both restoring it
 * sent the same file twice.
 *
 * The keeper changes in two ways, and the attachments go with it:
 *   - it goes away, or shows another draft: a box still showing the draft is told (`onFree`);
 *   - a box asks for them (takeKeptKey): his words were drawn in a new place, or he uses that box.
 *     The keeper gives them up unless it must not (`give`).
 */
export interface FilesBox {
  id: symbol;
  /** Nobody keeps the key now: claim it, and bring the attachments back. */
  onFree: () => void;
  /** Lets the attachments go to another box; false keeps them. `used`: he is in that other box now. */
  give: (used: boolean) => boolean;
}

const keepers = new Map<string, FilesBox>();
const waiting = new Map<string, Map<symbol, FilesBox>>();

const wait = (key: string, box: FilesBox): void => { waiting.set(key, (waiting.get(key) ?? new Map<symbol, FilesBox>()).set(box.id, box)); };
function stopWaiting(key: string, id: symbol): void {
  const boxes = waiting.get(key);
  boxes?.delete(id);
  if (boxes?.size === 0) waiting.delete(key);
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
    if (!keeper.give(used)) return false;
    wait(key, keeper);
  }
  return keep(key, box);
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
