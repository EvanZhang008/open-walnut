/**
 * The open-file limit of a test run (tests/setup/fd-limit.ts): read from the kernel's own text, and
 * what a test worker runs with after the vitest main process lowered it.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SPAWN_FD_LIMIT, hardFdLimit, wantedFdLimit } from './fd-limit.js'

const LIMITS = [
  'Limit                     Soft Limit           Hard Limit           Units     ',
  'Max processes             63493                63493                processes ',
  'Max open files            32768                65536                files     ',
  'Max locked memory         65536                65536                bytes     ',
].join('\n')

describe('the open-file limit of a test run', () => {
  it('reads the hard limit of "Max open files", and none for unlimited or a missing line', () => {
    expect(hardFdLimit(LIMITS)).toBe(65536)
    expect(hardFdLimit(LIMITS.replace('65536                files', 'unlimited            files'))).toBeUndefined()
    expect(hardFdLimit('Max processes 1 1 processes')).toBeUndefined()
  })

  it('takes WALNUT_TEST_FD_LIMIT when it is a whole number, 0 for none, else the default', () => {
    expect(wantedFdLimit({})).toBe(SPAWN_FD_LIMIT)
    expect(wantedFdLimit({ WALNUT_TEST_FD_LIMIT: '8192' })).toBe(8192)
    expect(wantedFdLimit({ WALNUT_TEST_FD_LIMIT: '0' })).toBe(0)
    expect(wantedFdLimit({ WALNUT_TEST_FD_LIMIT: 'lots' })).toBe(SPAWN_FD_LIMIT)
    expect(wantedFdLimit({ WALNUT_TEST_FD_LIMIT: '' })).toBe(SPAWN_FD_LIMIT)
  })

  it('a test worker on Linux runs with the hard limit at most the wanted one (inherited from the main process)', () => {
    if (process.platform !== 'linux') return
    const want = wantedFdLimit()
    const hard = hardFdLimit(fs.readFileSync('/proc/self/limits', 'utf8'))
    if (want === 0) return
    expect(hard, 'vitest.config.ts lowers it with prlimit before a worker starts').toBeLessThanOrEqual(want)
  })
})
