/**
 * Why a calendar write cannot go now, or null: the machine the calendar plugin runs on is away and
 * nothing runs it meanwhile (experiment plugin_backend_on_host; the plugin's "Runs on" view, the
 * same one the page shows: hooks/usePluginRunsOn.ts). Every calendar write asks it first (the store's
 * writes, an Undo or a Redo), so a write no view rested (a key reached some other way) is never sent
 * to a machine that cannot take it. Off, or while it answers: null.
 */
import { peekPluginRunsOn } from '@/hooks/usePluginRunsOn';

export function calendarRestsWhy(): string | null {
  return peekPluginRunsOn('calendar')?.away?.needs ?? null;
}

/**
 * Why hiding an event or a calendar cannot go now, or null. Hiding is Walnut's own setting, never the
 * source's, so it saves while this server runs the plugin meanwhile (away.settingsSave); only when
 * nothing runs it does it rest with the other writes.
 */
export function calendarHidingRestsWhy(): string | null {
  const away = peekPluginRunsOn('calendar')?.away;
  return away && away.settingsSave !== true ? away.needs : null;
}
