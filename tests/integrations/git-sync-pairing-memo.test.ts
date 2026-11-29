/**
 * The pairing readers in git-sync.ts share one read per version of .git/config
 * (git-config-memo.ts), with a real git in a temp data home.
 *
 * Review finding (2026-11-28): a strict and a loose caller joining the same read must
 * each get their own answer. A git that cannot answer throws to the strict caller and
 * is "none" to the loose one, never the other way round.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-pairing-memo'))

import { WALNUT_HOME } from '../../src/constants.js'
import {
  forgetCloudRemoteCredentials, getCloudRemoteCredentials, getCloudRemoteCredentialsAsync, setRemote,
} from '../../src/integrations/git-sync.js'

const git = (...args: string[]) => execFileSync('git', args, { cwd: WALNUT_HOME, stdio: 'pipe' }).toString()
const URL_A = 'https://x:token-aaaa@cloud.example.invalid/git/home'
const URL_B = 'https://x:token-bbbb@cloud.example.invalid/git/home'

beforeEach(() => {
  forgetCloudRemoteCredentials()
  fs.rmSync(path.join(WALNUT_HOME, '.git'), { recursive: true, force: true })
  git('init', '-q')
  git('remote', 'add', 'cloud', URL_A)
})

describe('pairing reads through the memo', () => {
  it('reads once, then answers from the memo; a remote change is read again', async () => {
    expect(await getCloudRemoteCredentialsAsync({ strict: true })).toEqual({ domain: 'cloud.example.invalid', token: 'token-aaaa', secure: true })
    expect(getCloudRemoteCredentials()?.token).toBe('token-aaaa')
    git('remote', 'set-url', 'cloud', URL_B)
    expect((await getCloudRemoteCredentialsAsync())?.token).toBe('token-bbbb')
    expect(getCloudRemoteCredentials({ strict: true })?.token).toBe('token-bbbb')
  })

  it('setRemote is seen at once, whatever the stat says', async () => {
    expect((await getCloudRemoteCredentialsAsync())?.token).toBe('token-aaaa')
    git('remote', 'remove', 'cloud')
    git('remote', 'add', 'origin', URL_A)
    setRemote(URL_B)
    expect((await getCloudRemoteCredentialsAsync({ strict: true }))?.token).toBe('token-bbbb')
  })

  it('a strict and a loose caller on one failed read: the strict one throws, the loose one reads none', async () => {
    // A config git cannot parse: every read of it fails, as a timed-out one does.
    fs.writeFileSync(path.join(WALNUT_HOME, '.git', 'config'), '[remote "cloud"\n\turl = broken\n')
    const strict = getCloudRemoteCredentialsAsync({ strict: true })
    const loose = getCloudRemoteCredentialsAsync()
    await expect(strict).rejects.toThrow()
    await expect(loose).resolves.toBeNull()
    expect(() => getCloudRemoteCredentials({ strict: true })).toThrow()
    expect(getCloudRemoteCredentials()).toBeNull()
  })

  it('a data home with no .git is unpaired in both modes', async () => {
    fs.rmSync(path.join(WALNUT_HOME, '.git'), { recursive: true, force: true })
    expect(await getCloudRemoteCredentialsAsync({ strict: true })).toBeNull()
    expect(getCloudRemoteCredentials({ strict: true })).toBeNull()
  })
})
