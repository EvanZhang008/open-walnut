/**
 * The compress age the Settings field saves: empty (the default), 0 (never), or 1 day and up. A part
 * of a day stays (an agent lowers the age in small steps on a nearly full disk): the field commits on
 * leaving the page too, so rounding here changed the age of someone who only looked.
 */
export function clampHistoryDays(v: number | undefined): number | undefined {
  if (v == null) return v
  return v <= 0 ? 0 : Math.max(1, v)
}
