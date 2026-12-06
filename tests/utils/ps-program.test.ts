import { describe, expect, it } from 'vitest'
import { psFolderFirst, psProgram } from '../../src/utils/ps-program.js'

describe('psProgram', () => {
  it('is /bin/ps unless WALNUT_PS_PROGRAM names an absolute path', () => {
    expect(psProgram({})).toBe('/bin/ps')
    expect(psProgram({ WALNUT_PS_PROGRAM: '' })).toBe('/bin/ps')
    expect(psProgram({ WALNUT_PS_PROGRAM: 'ps' })).toBe('/bin/ps')
    expect(psProgram({ WALNUT_PS_PROGRAM: '/private/tmp/wrb-1/bin/ps' })).toBe('/private/tmp/wrb-1/bin/ps')
  })
  it('psFolderFirst puts the override\'s folder first on a PATH, once, and changes nothing without it', () => {
    expect(psFolderFirst('/usr/local/bin:/usr/bin:/bin', {})).toBe('/usr/local/bin:/usr/bin:/bin')
    expect(psFolderFirst('/usr/bin:/r/psbin:/bin', { WALNUT_PS_PROGRAM: '/r/psbin/ps' })).toBe('/r/psbin:/usr/bin:/bin')
    expect(psFolderFirst('', { WALNUT_PS_PROGRAM: '/r/psbin/ps' })).toBe('/r/psbin')
  })
})
