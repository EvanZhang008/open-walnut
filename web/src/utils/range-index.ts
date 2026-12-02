/**
 * Asks "does [start, end) overlap any of these ranges?" in log time. The ranges may overlap or
 * nest. A linear `ranges.some(...)` per match made a long reply cost the square of its length
 * when it held thousands of paths or links (2026-12-02, tests/web/markdown/link-to-local-path.test.ts).
 */
export function rangeIndex(ranges: readonly (readonly [number, number])[]): {
  /** Some range holds `at`: start <= at < end. */
  holds: (at: number) => boolean
  /** Some range meets [start, end): its start < end and its end > start. */
  overlaps: (start: number, end: number) => boolean
} {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0])
  const starts = sorted.map((r) => r[0])
  // The furthest end among the first i + 1 ranges.
  const maxEnd: number[] = []
  for (let i = 0; i < sorted.length; i++) maxEnd.push(Math.max(sorted[i][1], i ? maxEnd[i - 1] : -Infinity))
  /** The index of the last range whose start is below `bound`, or -1. */
  const lastBelow = (bound: number) => {
    let lo = 0
    let hi = starts.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (starts[mid] < bound) lo = mid + 1
      else hi = mid
    }
    return lo - 1
  }
  const overlaps = (start: number, end: number) => {
    const i = lastBelow(end)
    return i >= 0 && maxEnd[i] > start
  }
  return { holds: (at) => overlaps(at, at + 1), overlaps }
}
