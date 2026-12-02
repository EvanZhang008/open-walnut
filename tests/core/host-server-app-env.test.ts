import { describe, expect, it } from 'vitest'
import { hostServerAppFromEnv } from '../../src/core/host-server/index.js'

describe('the host server test knobs for a local tree (hostServerAppFromEnv)', () => {
  it('names nothing without an app dir, even when a command is set', () => {
    expect(hostServerAppFromEnv({})).toEqual({})
    expect(hostServerAppFromEnv({ WALNUT_HOST_SERVER_APP_COMMAND: '/x/bun' })).toEqual({})
    expect(hostServerAppFromEnv({ WALNUT_HOST_SERVER_APP_DIR: '  ' })).toEqual({})
  })

  it('names the app dir alone: the manager then runs this process\'s own program', () => {
    expect(hostServerAppFromEnv({ WALNUT_HOST_SERVER_APP_DIR: ' /srv/app ' })).toEqual({ appDir: '/srv/app' })
  })

  it('names the program that runs it on a host that is another computer', () => {
    expect(hostServerAppFromEnv({ WALNUT_HOST_SERVER_APP_DIR: '/srv/app', WALNUT_HOST_SERVER_APP_COMMAND: ' /srv/bin/bun ' })).toEqual({ appDir: '/srv/app', appCommand: '/srv/bin/bun' })
  })
})
