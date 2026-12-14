/**
 * A once-a-turn table for the Stop hook's holds that send a reply back (reminder-quiet.ts,
 * thread-list-stop.ts): per session, the key of the turn last held, so the same turn is never held
 * twice by one check. In memory and bounded: a restart forgets a hold, at worst one hold more (the
 * CLI's own `again` still guards the second stop). Each check owns its own table.
 */
export interface TurnOnce {
  /** Whether this session's turn `key` was held already. */
  held(sid: string, key: string): boolean;
  /** Mark this session's turn `key` held (the newest session last, the oldest out past the bound). */
  hold(sid: string, key: string): void;
  /** Test seam. */
  clear(): void;
}

const MAX_HELD = 2_000;

export function turnOnce(): TurnOnce {
  const held = new Map<string, string>();
  return {
    held: (sid, key) => held.get(sid) === key,
    hold: (sid, key) => {
      held.delete(sid);
      held.set(sid, key);
      if (held.size > MAX_HELD) held.delete(held.keys().next().value!);
    },
    clear: () => held.clear(),
  };
}
