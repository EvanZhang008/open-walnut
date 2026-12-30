/**
 * When each greyed card of a list leaves: one minute after the last press on that very card (experiment threads_ack_stays;
 * the model: ack-stay.ts). A press on another card moves nothing here, so the list has no one end that all of them share. The
 * boxes of a card that stays go by their card's end: they fold in it together, once, never one by one under his eyes.
 * Pure: stay-minute.ts holds the one clock that reads it.
 */
import { ACK_STAY_MS, type AckStays, type Stay } from './ack-stay';

/** A press's key in `presses` is the card's id, or its id and the boxes it read (ack-stay.ts pressKey). */
export const ownPress = (key: string, id: string): boolean => key === id || key.startsWith(`${id}\n`);

/**
 * `presses` with his press `key` made now: the last of them. Their order says which press of his came last (ack-stay.ts lastPress),
 * their ends only when a card leaves: a card gets a whole minute for more than a press (an Undo, news), and by its end alone it
 * took the keys from the card he pressed last. Pure.
 */
export function withPress(presses: ReadonlyMap<string, number>, key: string, end: number): Map<string, number> {
  const next = new Map(presses);
  next.delete(key);
  return next.set(key, end);
}

/** `presses` in the order `was` held them, before each he made since (one `was` has not, or with another end). Pure. */
export function inOrderOf(was: ReadonlyMap<string, number>, presses: ReadonlyMap<string, number>): Map<string, number> {
  const kept = [...was].filter(([key, end]) => presses.get(key) === end), old = new Set(kept.map(([key]) => key));
  return new Map([...kept, ...[...presses].filter(([key]) => !old.has(key))]);
}

/** The last of these ends; null with none. */
export const lastEnd = (presses: ReadonlyMap<string, number>): number | null => (presses.size ? Math.max(...presses.values()) : null);

/** When the stay of card `id` is over (Date.now() ms): the last of its own presses' ends. One with no press of its own (a place alone) goes with the list's last. */
export function endOf(m: AckStays, id: string): number | null {
  let end: number | null = null;
  for (const [key, at] of m.presses) if (ownPress(key, id) && (end === null || at > end)) end = at;
  return end ?? (m.stays.has(id) ? m.deadline : null);
}

/** The next end still to come among the stays of `m`; null: none. */
export function nextEnd(m: AckStays, now: number): number | null {
  let next: number | null = null;
  for (const id of m.stays.keys()) { const end = endOf(m, id); if (end !== null && end > now && (next === null || end < next)) next = end; }
  return next;
}

/** The stays of `m` whose minute is over at `now`. */
export const overAt = (m: AckStays, now: number): Array<[string, Stay]> => [...m.stays].filter(([id]) => { const end = endOf(m, id); return end !== null && end <= now; });

/**
 * `m` with a whole minute from `now` for each card of `again` (greyed anew where it stood: what was left of an older press is no
 * minute of this one) and for each greyed one with no end at all, its own spent while it was live: it would never leave. No press
 * of his, so one with none of its own yet stands before all of them (withPress). Pure.
 */
export function freshMinutes(m: AckStays, again: readonly string[], now: number): AckStays {
  const ids = [...m.stays].filter(([id, s]) => (s.whole || s.boxes.size > 0) && (again.includes(id) || endOf(m, id) === null)).map(([id]) => id);
  if (!ids.length) return m;
  const end = now + ACK_STAY_MS;
  return { ...m, deadline: Math.max(end, m.deadline ?? 0), presses: new Map([...ids.filter((id) => !m.presses.has(id)).map((id) => [id, end] as const), ...m.presses, ...ids.map((id) => [id, end] as const)]) };
}

/** `m` without the ends of the cards `ids`: a card held for its place alone past its minute has none (ack-stay-draw.ts placeLost). */
export function withoutEnds(m: AckStays, ids: readonly string[]): AckStays {
  const presses = new Map([...m.presses].filter(([key]) => !ids.some((id) => ownPress(key, id))));
  const deadline = lastEnd(presses);
  return presses.size === m.presses.size && deadline === m.deadline ? m : { ...m, presses, deadline };
}
