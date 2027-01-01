/**
 * Every capability the bridge hello says is named in tests/helpers/bridge-caps.ts, in the same order.
 *
 * The real daemon's hello is held to that list by tests/integration/bridge-stream-twins.test.ts, which runs in the slow
 * tier: a capability added without its line there turned main red hours after it landed, more than once. This reads the
 * source, so the change that adds one sees it at once.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BRIDGE_CAPS } from '../helpers/bridge-caps.js'
import { ASK_AGAIN_CAPABILITY } from '../../src/providers/follower-gateway-core.js'
import { CALLER_PROOF_CAPABILITY } from '../../src/providers/gateway-core.js'
import { ENGINE_DIRECT_CAPABILITY } from '../../src/providers/engine-direct-capability.js'
import { LEADER_DELIVER_START_CAPABILITY, LEADER_HOST_SESSIONS_CAPABILITY, LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY } from '../../src/providers/leader-core.js'

const NAMED: Record<string, string> = { ASK_AGAIN_CAPABILITY, CALLER_PROOF_CAPABILITY, ENGINE_DIRECT_CAPABILITY, LEADER_DELIVER_START_CAPABILITY, LEADER_HOST_SESSIONS_CAPABILITY, LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY }

/** The words of the list in the daemon's source, a constant as its value; caller-proof-v1 said on its condition is left out. */
function bridgeCapsOf(source: string): string[] {
  const list = /const BRIDGE_CAPABILITIES = \[(.*)\]\.filter\(/.exec(source)?.[1]
  if (!list) throw new Error('BRIDGE_CAPABILITIES not found in daemon-standalone.ts')
  return list.replace(/\.\.\.\(socketPeerPidReady\(\) \? \[CALLER_PROOF_CAPABILITY\] : \[\]\)/, '').split(',').map((x) => x.trim()).filter(Boolean)
    .map((x) => /^'([^']+)'$/.exec(x)?.[1] ?? NAMED[x] ?? `${x} (name this constant in this test)`)
}

describe('what the bridge hello tells the companion', () => {
  it('is named, word for word, in tests/helpers/bridge-caps.ts', () => {
    const source = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/providers/daemon-standalone.ts'), 'utf8')
    expect(bridgeCapsOf(source), 'a capability was added or taken away: change tests/helpers/bridge-caps.ts with it').toEqual(BRIDGE_CAPS)
  })

  it('a new word, plain or a constant, is seen', () => {
    const at = (words: string) => bridgeCapsOf(`const BRIDGE_CAPABILITIES = [${words}, ...(socketPeerPidReady() ? [CALLER_PROOF_CAPABILITY] : [])].filter((c) => true)`)
    expect(at("'bridge-stream-v1', ASK_AGAIN_CAPABILITY, 'new-v1'")).toEqual(['bridge-stream-v1', 'ask-again-v1', 'new-v1'])
    expect(at("'bridge-stream-v1', NEW_CAPABILITY")[1]).toMatch(/^NEW_CAPABILITY/)
  })
})
