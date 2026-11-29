/**
 * Guard: a new leader of a switch holds the write permission before its commit is confirmed, and
 * in that window nothing it does may cut a host's or a witness's link (a witness its commit needs
 * may be reached over that link: the witness relay rides the host's bridge). 2026-11-29: a mint
 * for a host missing from the new leader's token cache answered "already exists", deleted and
 * re-created the device, the companion revoked the host's credential, the relayed witness went
 * with its bridge, and the commit could not be confirmed (tests/integrations/cloud-bridge-commit-hold.test.ts).
 *
 * The class: every call of this server to the companion's devices (`/api/devices` under the
 * companion's origin) is listed below, either behind the link-cut door (doors.ts assertLinkCutDoor /
 * linkCutDoorRefusal, before its first fetch) or with why it can cut no link. A new call fails here
 * until it is placed. The other acts that can cut a link are pinned with them: a host's door
 * credential is minted only behind that door, and a bridge credential reaches a daemon only from
 * the one push whose token comes from the gated mint.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import path from 'node:path'
import { OUTWARD_DOORS } from '../../../../src/core/leader/switch/doors.js'
import { functionBody, functionBodySpan, loadSources, type SourceSet } from '../../../helpers/source-files.js'

const ROOT = path.resolve(__dirname, '../../../..')

/** The door of an act that can cut a link. */
const LINK_CUT_CALL = /assertLinkCutDoor\(|linkCutDoorRefusal\(/

type Place = { gated: true } | { gated: false; why: string }

/**
 * Every function of this server that calls the companion's devices (file under src/ # function).
 * `gated`: its body asks the link-cut door before its first fetch, and doors.ts lists it with
 * cutsLinks. Otherwise why it cannot cut a host's or a witness's link.
 */
const COMPANION_DEVICE_CALLS: Record<string, Place> = {
  // A host's machine token: a create, and on "already exists" a delete and a re-create (the 2026-11-29 cut).
  'integrations/cloud-bridge-config.ts#mintMachineToken': { gated: true },
  // A banned host's machine tokens deleted.
  'integrations/cloud-bridge-config.ts#revokeBridgeTokens': { gated: true },
  // The console's re-pair and removal: a `bridge-*` name is a host's credential.
  'web/routes/devices.ts#deleteOnCloud': { gated: true },
  'integrations/cloud-bridge-config.ts#adoptOnce': { gated: false, why: 'records this machine as the companion\'s owner with a token it already holds; deletes and replaces no credential' },
  'web/routes/devices.ts#readCloudDevices': { gated: false, why: 'a GET of the list' },
  'web/routes/devices.ts#noteIfSelfUnpaired': { gated: false, why: 'a GET of the list' },
  'web/routes/devices.ts#mintOnCloud': { gated: false, why: 'creates a new phone pairing (a taken name is answered 400 and left as it is); its re-pair delete goes through deleteOnCloud' },
  'web/routes/device-twins.ts#postToCloud': { gated: false, why: 'adopts or drops the companion\'s copy of a phone pairing (never this machine\'s own credential); no host or witness dials with one' },
}

/** A fetch whose URL is the companion's devices route under some origin (not a page's relative fetch). */
const DEVICE_FETCH = /\bfetch\(\s*`\$\{[^`]*\/api\/devices/g

let src: SourceSet
beforeAll(async () => { src = await loadSources(ROOT, ['src']) })

const fileOf = (key: string) => `src/${key.split('#')[0]}`
const fnOf = (key: string) => key.split('#')[1]!

describe('every call to the companion\'s devices is placed for a switch\'s commit (source)', () => {
  it('names functions that exist', () => {
    for (const key of Object.keys(COMPANION_DEVICE_CALLS)) {
      expect(functionBody(src.code(fileOf(key)), fnOf(key)), `${key} is gone: update COMPANION_DEVICE_CALLS`).not.toBeNull()
    }
  })

  it('every fetch of the companion\'s devices is inside a listed function', () => {
    const outside: string[] = []
    let seen = 0
    for (const file of src.files) {
      const text = src.code(file)
      const spans = Object.keys(COMPANION_DEVICE_CALLS).filter((k) => fileOf(k) === file).map((k) => functionBodySpan(text, fnOf(k))).filter((s): s is [number, number] => !!s)
      for (const m of text.matchAll(DEVICE_FETCH)) {
        seen++
        if (!spans.some(([a, b]) => m.index! > a && m.index! < b)) outside.push(`${file}: ${m[0]}`)
      }
    }
    // The scan finds them: cloud-bridge-config.ts 4 (create, delete, adopt, revoke), devices.ts 4.
    expect(seen).toBe(8)
    expect(outside, 'a new call to the companion\'s devices: put it behind assertLinkCutDoor / linkCutDoorRefusal (doors.ts, cutsLinks) or say here why it cuts no link').toEqual([])
  })

  it('a helper that takes its devices path as an argument is listed, and takes no delete', () => {
    // device-twins.ts builds its URL from `${cloud.origin}${path}`: the path type names the routes.
    const twins = src.code('src/web/routes/device-twins.ts')
    expect(twins.match(/'\/api\/devices\/[a-z-]+'/g)?.sort()).toEqual([
      "'/api/devices/adopt'", "'/api/devices/adopt'", "'/api/devices/unadopt'", "'/api/devices/unadopt'",
    ])
    const body = functionBody(twins, 'postToCloud') ?? ''
    expect(body).toMatch(/method: 'POST'/)
    expect(body).not.toMatch(/DELETE/)
  })

  it.each(Object.entries(COMPANION_DEVICE_CALLS))('%s', (key, place) => {
    const body = functionBody(src.code(fileOf(key)), fnOf(key)) ?? ''
    const fetchAt = body.search(/\bfetch\(/)
    expect(fetchAt, `${key} calls the companion`).toBeGreaterThan(-1)
    const door = OUTWARD_DOORS.find((d) => `${d.file}#${d.fn}` === key)
    if (place.gated) {
      const at = body.search(LINK_CUT_CALL)
      expect(at, `${key} asks the link-cut door`).toBeGreaterThan(-1)
      expect(at, `${key}: the link-cut door comes before its first fetch`).toBeLessThan(fetchAt)
      expect(door?.cutsLinks, `${key}: list it in OUTWARD_DOORS with cutsLinks: true`).toBe(true)
    } else {
      expect(body, `${key} is said to cut no link: it deletes nothing on the companion`).not.toMatch(/method: 'DELETE'/)
      expect(door?.cutsLinks ?? false).toBe(false)
    }
  })
})

describe('the other acts that can cut a link wait for the commit (source)', () => {
  it('a host\'s door credential is minted only behind the link-cut door', () => {
    const issue = functionBody(src.code('src/core/session-channel/leader-issue.ts'), 'issueOnce') ?? ''
    const door = issue.search(LINK_CUT_CALL)
    expect(door).toBeGreaterThan(-1)
    expect(door).toBeLessThan(issue.search(/mintHostCredential\(/))
  })

  it('a bridge credential reaches a daemon only from pushBridgeConfig, with the token of the gated mint', () => {
    // host-follow.ts turns the old leader's own bridge off before the switch's stop: it carries no credential.
    expect(src.filesWith(/\.send\('bridge\.configure'/)).toEqual(['src/core/leader/switch/host-follow.ts', 'src/providers/daemon-connection.ts'])
    expect(src.code('src/core/leader/switch/host-follow.ts')).toMatch(/\.send\('bridge\.configure', \{ home, enabled: false \}/)
    const push = functionBody(src.code('src/providers/daemon-connection.ts'), 'pushBridgeConfig') ?? ''
    expect(push).toMatch(/getBridgeConfigForHost\(keeper\)/)
    const cfg = functionBody(src.code('src/integrations/cloud-bridge-config.ts'), 'getBridgeConfigForHost') ?? ''
    expect(cfg).toMatch(/ensureMachineToken\(hostAlias, cloud\)/)
    // Every mint of a machine token goes through mintMachineToken (one name at a time, ensureMachineToken).
    expect(src.code('src/integrations/cloud-bridge-config.ts').match(/\bmintMachineToken\(/g)).toHaveLength(2)
  })

  it('every door marked cutsLinks is one of these', () => {
    const marked = OUTWARD_DOORS.filter((d) => d.cutsLinks).map((d) => `${d.file}#${d.fn}`).sort()
    expect(marked).toEqual([
      'core/session-channel/leader-issue.ts#issueOnce',
      ...Object.entries(COMPANION_DEVICE_CALLS).filter(([, p]) => p.gated).map(([k]) => k),
    ].sort())
  })
})
