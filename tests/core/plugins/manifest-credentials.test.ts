/**
 * A plugin the person installed says where it keeps its credentials with the manifest field
 * `credentials` (the experiment plugin_backend_on_host): `"secrets"`, every one in `walnut.secrets`,
 * is the only value that says anything. Then its credential places are known (credential-places.ts)
 * and its backend may run on the machine that led before; without it the registry says why not and
 * how to declare it. The loader's manifest reader and `walnut-plugin validate` read it the same way.
 * Neutral plugin names only.
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('manifest-credentials-test'))

import { validateManifest } from '../../../src/core/integration-loader.js'
import { validatePlugin } from '../../../packages/plugin-cli/src/manifest.js'
import { credentialPlacesKnown, credentialPlacesOf, parseManifestCredentials, secretStorePlace } from '../../../src/core/plugins/credential-places.js'

const BASE = { id: 'acme-relay', name: 'Acme Relay', version: '1.0.0', apiVersion: 1, engines: { walnut: '>=0.0.0' } }
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map((r) => fsp.rm(r, { recursive: true, force: true }))) })

describe('the manifest field', () => {
  it('reads only "secrets"; anything else is undeclared', () => {
    expect(parseManifestCredentials('secrets')).toBe('secrets')
    for (const raw of ['Secrets', 'files', true, 1, null, undefined, {}, ['secrets']]) expect(parseManifestCredentials(raw)).toBeUndefined()
  })

  it('the loader keeps it when it is "secrets" and drops anything else, never the plugin', () => {
    expect(validateManifest({ ...BASE, credentials: 'secrets' }, '/x/manifest.json')?.credentials).toBe('secrets')
    const junk = validateManifest({ ...BASE, credentials: 'files' }, '/x/manifest.json')
    expect(junk?.id).toBe('acme-relay')
    expect(junk?.credentials).toBeUndefined()
    expect(validateManifest(BASE, '/x/manifest.json')?.credentials).toBeUndefined()
  })

  async function pluginDir(extra: Record<string, unknown>): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'manifest-credentials-'))
    roots.push(dir)
    await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ ...BASE, ...extra }))
    return dir
  }

  it.each(['secrets', undefined])('walnut-plugin validate accepts %j', async (value) => {
    expect((await validatePlugin(await pluginDir(value === undefined ? {} : { credentials: value }))).errors).toEqual([])
  })

  it.each(['files', true, 'Secrets'])('walnut-plugin validate rejects %j', async (value) => {
    expect((await validatePlugin(await pluginDir({ credentials: value }))).errors).toEqual(["manifest.credentials must be 'secrets'"])
  })
})

describe('what it tells the registry', () => {
  it('an installed plugin that declares it keeps its credentials in its secret store only: known', () => {
    expect(credentialPlacesKnown('acme-relay', { builtin: false, declared: 'secrets' })).toBeNull()
    expect(credentialPlacesOf('acme-relay', { declared: 'secrets' })).toEqual([secretStorePlace('acme-relay')])
  })

  it('one that does not, or declares anything else: not known, with why and how to declare it', () => {
    for (const declared of [undefined, 'files', true]) {
      const why = credentialPlacesKnown('acme-relay', { builtin: false, declared })
      expect(why).toMatch(/may keep one in its own files/)
      expect(why).toContain('"credentials": "secrets"')
      expect(credentialPlacesOf('acme-relay', { declared })).toBeNull()
    }
  })

  it('a built-in plugin needs none: its places are the registry\'s, whatever is declared', () => {
    expect(credentialPlacesKnown('ms-todo', { builtin: true, declared: 'secrets' })).toBeNull()
    expect(credentialPlacesOf('ms-todo', { declared: 'secrets' })!.map((p) => p.kind)).toEqual(['file', 'file', 'file'])
  })
})
