/**
 * The boot line (web/src/utils/boot-load-report.ts): what a start loaded before the console
 * mounted, so a slow start says whether its time went to the document, the files or the API.
 */
import { describe, it, expect } from 'vitest'
import { bootLoadFields } from '../../web/src/utils/boot-load-report'

const res = (name: string, startTime: number, duration: number, transferSize: number, decodedBodySize = 1000) =>
  ({ name: `http://localhost:3456${name}`, startTime, duration, responseEnd: startTime + duration, transferSize, decodedBodySize }) as unknown as PerformanceResourceTiming

describe('bootLoadFields', () => {
  it('counts the files before the mount, which came from the cache, the slowest, and the first API request', () => {
    const nav = { requestStart: 5, responseStart: 8005, responseEnd: 8010, transferSize: 300 } as unknown as PerformanceNavigationTiming
    const fields = bootLoadFields(20_000, nav, [
      res('/assets/index-a.js', 8100, 20, 0),
      res('/assets/main-b.js', 8200, 7900, 300_000),
      res('/assets/App-c.js', 16_200, 3000, 0),
      res('/api/v1/me', 16_300, 4000, 200),
      res('/api/tasks', 21_000, 100, 200),
    ])
    expect(fields).toMatchObject({
      mountAtMs: 20_000,
      documentWaitMs: 8000,
      files: 3,
      filesFromCache: 2,
      firstApiMs: 16_300,
      apiBeforeMount: 1,
    })
    expect((fields.slowest as Array<{ name: string }>).map((s) => s.name)).toEqual(['/assets/main-b.js', '/assets/App-c.js', '/assets/index-a.js'])
  })

  it('a page with no timing entries reports nulls, never throws', () => {
    expect(bootLoadFields(100, undefined, [])).toMatchObject({ documentWaitMs: null, files: 0, firstApiMs: null })
  })
})
