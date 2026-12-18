/**
 * Where the bytes of the pictures a person sent are (src/lib/kept-image-dir.ts): not in a temp dir
 * a reboot empties, unless this server is isolated or has no home to keep them in.
 */
import os from 'node:os'
import { describe, expect, it } from 'vitest'
import { accountKeptImagesDir, chooseKeptImagesDir } from '../../src/lib/kept-image-dir.js'
import type { LogDirLocalChoice } from '../../src/lib/daemon-dir.js'

const shared: LogDirLocalChoice = { dir: '/tmp/open-walnut', explicit: false, fallback: false }
const TEMP_ROOTS = ['/tmp', '/var/tmp', '/private/tmp', '/dev/shm', '/run', os.tmpdir()]
const underTemp = (p: string) => TEMP_ROOTS.some((t) => p === t || p.startsWith(t + '/'))

describe('chooseKeptImagesDir', () => {
  it('is the XDG state dir, beside the kept logs, for a server with no overrides', () => {
    expect(chooseKeptImagesDir({ HOME: '/home/dev' }, shared)).toBe('/home/dev/.local/state/open-walnut/images')
    expect(chooseKeptImagesDir({ HOME: '/home/dev', XDG_STATE_HOME: '/srv/state' }, shared)).toBe('/srv/state/open-walnut/images')
  })

  it('ignores a relative XDG_STATE_HOME, as the spec says', () => {
    expect(accountKeptImagesDir({ HOME: '/home/dev', XDG_STATE_HOME: 'rel/state' })).toBe('/home/dev/.local/state/open-walnut/images')
  })

  it('never puts a non-isolated server\'s pictures under a temp dir when it has a home', () => {
    for (const env of [{ HOME: '/home/dev' }, { HOME: '/root' }, { HOME: '/Users/dev', XDG_STATE_HOME: '/Users/dev/.state' }]) {
      expect(underTemp(chooseKeptImagesDir(env, shared)), JSON.stringify(env)).toBe(false)
    }
  })

  it('stays in the log dir of an isolated server, of a server already in the home dir, and without a home', () => {
    expect(chooseKeptImagesDir({ HOME: '/home/dev' }, { dir: '/tmp/iso-1', explicit: true, fallback: false })).toBe('/tmp/iso-1/images')
    expect(chooseKeptImagesDir({ HOME: '/home/dev' }, { dir: '/home/dev/.cache/open-walnut', explicit: false, fallback: true })).toBe('/home/dev/.cache/open-walnut/images')
    expect(chooseKeptImagesDir({}, shared)).toBe('/tmp/open-walnut/images')
    expect(chooseKeptImagesDir({ HOME: 'relative' }, shared)).toBe('/tmp/open-walnut/images')
  })

  it('WALNUT_KEPT_IMAGES_DIR names the dir outright, when it is absolute', () => {
    expect(chooseKeptImagesDir({ HOME: '/home/dev', WALNUT_KEPT_IMAGES_DIR: '/srv/kept' }, { dir: '/tmp/iso-1', explicit: true, fallback: false })).toBe('/srv/kept')
    expect(chooseKeptImagesDir({ HOME: '/home/dev', WALNUT_KEPT_IMAGES_DIR: 'kept' }, shared)).toBe('/home/dev/.local/state/open-walnut/images')
  })
})
