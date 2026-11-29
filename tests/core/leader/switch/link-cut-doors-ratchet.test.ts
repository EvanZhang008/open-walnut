/**
 * Guard: a new leader of a switch holds the write permission before its commit is confirmed, and
 * in that window nothing it does may cut a host's or a witness's link (a witness its commit needs
 * may be reached over that link: the witness relay rides the host's bridge, way c rides walnut-net).
 * 2026-11-29: a mint for a host missing from the new leader's token cache answered "already exists",
 * deleted and re-created the device, the companion revoked the host's credential, the relayed
 * witness went with its bridge, and the commit could not be confirmed
 * (tests/integrations/cloud-bridge-commit-hold.test.ts).
 *
 * The class: every place in src/ that names the companion's devices (`/api/devices`) or walnut-net's
 * member list (`/net/members`), however its URL is built (a template, a precomputed URL, a helper
 * that takes the path), is listed below by file and function: either behind the link-cut door
 * (doors.ts assertLinkCutDoor / linkCutDoorRefusal / linkCutDoorHeld, before the first use of the
 * path) or with why it can cut no link. A new place fails here until it is listed. The other acts
 * that can cut a link are pinned with them: a host's door credential is minted only behind that
 * door, and a bridge credential reaches a daemon only from the one push whose token comes from the
 * gated mint.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import path from 'node:path'
import { OUTWARD_DOORS } from '../../../../src/core/leader/switch/doors.js'
import fs from 'node:fs'
import { functionBody, functionBodySpan, lineCode, loadSources, type SourceSet } from '../../../helpers/source-files.js'

const ROOT = path.resolve(__dirname, '../../../..')

/** The door of an act that can cut a link. */
const LINK_CUT_CALL = /assertLinkCutDoor\(|linkCutDoorRefusal\(|linkCutDoorHeld\(/

/** The paths whose writes can take a host's credential or its walnut-net place away. */
const LINK_PATHS = /\/api\/devices|\/net\/members/g

/**
 * `door`: the function asks it (LINK_CUT_CALL, or the named helper that does) before the first use
 * of the path, and doors.ts lists it (or that helper) with cutsLinks. `why`: it cannot cut a link.
 */
type Place = { door: RegExp } | { why: string }
const GATED: Place = { door: LINK_CUT_CALL }

/** Every place that names those paths: file under src/ # the innermost named function, `<top>` outside one. */
const LINK_PATH_PLACES: Record<string, Place> = {
  // A host's machine token: a create, and on "already exists" a delete (deleteMachineTokens) and a create (the 2026-11-29 cut).
  'integrations/cloud-bridge-config.ts#mintMachineToken': GATED,
  // The one delete of machine tokens: a ban, the re-mint above, a rotation.
  'integrations/cloud-bridge-config.ts#deleteMachineTokens': GATED,
  'integrations/cloud-bridge-config.ts#adoptOnce': { why: 'records this machine as the companion\'s owner with a token it already holds; deletes and replaces no credential' },
  // The console's re-pair and removal: a `bridge-*` name is a host's credential (bridgeCredentialHeld asks the door).
  'web/routes/devices.ts#deleteOnCloud': { door: /bridgeCredentialHeld\(/ },
  'web/routes/devices.ts#readCloudDevices': { why: 'a GET of the list' },
  'web/routes/devices.ts#noteIfSelfUnpaired': { why: 'a GET of the list' },
  'web/routes/devices.ts#mintOnCloud': { why: 'creates a new phone pairing (a taken name is answered 400 and left as it is); its re-pair delete goes through deleteOnCloud' },
  'web/routes/device-twins.ts#postToCloud': { why: 'the helper that takes the path: adopt or drop the companion\'s copy of a phone pairing (never this machine\'s own credential); no host or witness dials with one' },
  'web/routes/device-twins.ts#unadoptOnCloud': { why: 'drops the companion\'s copy of a revoked phone pairing (postToCloud)' },
  'web/routes/device-twins.ts#adoptOnCloud': { why: 'gives the companion a copy of a phone pairing (postToCloud)' },
  // walnut-net's member list: off it, a machine loses its walnut-net link (way c may ride it).
  'core/net/net-mac.ts#finishRemovals': GATED,
  'core/net/net-mac.ts#removeMachine': GATED,
  'core/net/net-mac.ts#restoreMissing': { why: 'puts a machine back on the list (PUT): adds a link, cuts none' },
  'core/net/net-service-sets.ts#unregisterSetEndpoint': GATED,
  'core/net/net-service-sets.ts#registerSetEndpoint': { why: 'puts a service set\'s endpoint on the list (PUT): adds a link, cuts none' },
  // Not this server calling the companion.
  'web/routes/net-v1.ts#<top>': { why: 'the companion\'s own routes for the list (a route, not a call out)' },
  'web/server.ts#startServer': { why: 'this server mounts its own /api/devices routes' },
  'replica/route-table.ts#<top>': { why: 'how a replica routes a request to this server\'s own routes' },
  'replica/away-writes.ts#<top>': { why: 'a replica\'s table of its own routes\' writes' },
  'host-server/browser-session.ts#<top>': { why: 'the host server\'s own sign-in route (same origin)' },
  'host-server/alone-page.ts#restore': { why: 'the host server page\'s own request to its server (a relative URL in the page\'s script)' },
}

let src: SourceSet
beforeAll(async () => { src = await loadSources(ROOT, ['src']) })

const fileOf = (key: string) => `src/${key.split('#')[0]}`
const fnOf = (key: string) => key.split('#')[1]!

/** Every use of LINK_PATHS in src/, as `file#function` (the innermost `function` declaration around it, else `<top>`), with where. */
function linkPathPlaces(): Array<{ key: string; at: number }> {
  const out: Array<{ key: string; at: number }> = []
  for (const file of src.files) {
    // Read line by line: stripComments takes a '/*' inside a string ('/api/*') for a comment, and would hide what follows.
    const raw = fs.readFileSync(path.join(ROOT, file), 'utf-8')
    if (!/\/api\/devices|\/net\/members/.test(raw)) continue
    const text = lineCode(raw)
    const uses = [...text.matchAll(LINK_PATHS)]
    if (uses.length === 0) continue
    const names = [...new Set([...text.matchAll(/(?:^|[\s(])(?:async\s+)?function\s+(\w+)/g)].map((m) => m[1]!))]
    // From the declaration (its parameter list included: a path typed there is the function's) to its body's end.
    const spans = names.map((n) => {
      const body = functionBodySpan(text, n)
      const decl = text.search(new RegExp(`function\\s+${n}\\b`))
      return { n, s: body && decl >= 0 ? [decl, body[1]] as [number, number] : null }
    }).filter((x): x is { n: string; s: [number, number] } => !!x.s)
    for (const m of uses) {
      const inner = spans.filter(({ s }) => s[0] < m.index! && m.index! < s[1]).sort((a, b) => (a.s[1] - a.s[0]) - (b.s[1] - b.s[0]))[0]
      out.push({ key: `${file.replace(/^src\//, '')}#${inner?.n ?? '<top>'}`, at: m.index! })
    }
  }
  return out
}

describe('every place that names the companion\'s devices or walnut-net\'s members is placed for a switch\'s commit (source)', () => {
  it('every one is listed, and every listed one still names them', () => {
    const found = new Set(linkPathPlaces().map((p) => p.key))
    expect([...found].filter((k) => !(k in LINK_PATH_PLACES)).sort(), 'a new place that names /api/devices or /net/members: put its call behind assertLinkCutDoor / linkCutDoorRefusal (doors.ts, cutsLinks) or say here why it cuts no link').toEqual([])
    expect(Object.keys(LINK_PATH_PLACES).filter((k) => !found.has(k)).sort(), 'listed but no longer naming the paths: remove it here').toEqual([])
  })

  it('reads a precomputed URL and a path passed to a helper as uses too', () => {
    const keys = linkPathPlaces().map((p) => p.key)
    // device-twins.ts: `${cloud.origin}${path}`, the path a parameter typed with the routes, and the callers' literals.
    expect([...new Set(keys.filter((k) => k.startsWith('web/routes/device-twins.ts#')))].sort()).toEqual([
      'web/routes/device-twins.ts#adoptOnCloud', 'web/routes/device-twins.ts#postToCloud', 'web/routes/device-twins.ts#unadoptOnCloud',
    ])
  })

  it.each(Object.entries(LINK_PATH_PLACES).filter(([, p]) => 'door' in p))('%s asks the link-cut door before the path', (key, place) => {
    const text = lineCode(fs.readFileSync(path.join(ROOT, fileOf(key)), 'utf-8'))
    const span = fnOf(key) === '<top>' ? null : functionBodySpan(text, fnOf(key))
    expect(span, `${key} is gone: update LINK_PATH_PLACES`).not.toBeNull()
    const body = text.slice(span![0], span![1])
    const door = body.search((place as { door: RegExp }).door)
    const first = body.search(new RegExp(LINK_PATHS.source))
    expect(door, `${key} asks the link-cut door`).toBeGreaterThan(-1)
    expect(door, `${key}: the door comes before the path`).toBeLessThan(first)
    const listed = OUTWARD_DOORS.find((d) => `${d.file}#${d.fn}` === key)
    // A function that asks through a helper: the helper is the door (doors.ts lists it).
    if ((place as { door: RegExp }).door === LINK_CUT_CALL) expect(listed?.cutsLinks, `${key}: list it in OUTWARD_DOORS with cutsLinks: true`).toBe(true)
  })

  it.each(Object.entries(LINK_PATH_PLACES).filter(([k, p]) => 'why' in p && !k.endsWith('#<top>')))('%s deletes nothing', (key) => {
    const body = functionBody(lineCode(fs.readFileSync(path.join(ROOT, fileOf(key)), 'utf-8')), fnOf(key)) ?? ''
    expect(body, `${key} is said to cut no link`).not.toMatch(/method: 'DELETE'/)
    expect(OUTWARD_DOORS.find((d) => `${d.file}#${d.fn}` === key)?.cutsLinks ?? false).toBe(false)
  })
})

describe('the other acts that can cut a link wait for the commit (source)', () => {
  it('a host\'s door credential is minted only behind the link-cut door', () => {
    const issue = functionBody(src.code('src/core/session-channel/leader-issue.ts'), 'issueOnce') ?? ''
    const door = issue.search(LINK_CUT_CALL)
    expect(door).toBeGreaterThan(-1)
    expect(door).toBeLessThan(issue.search(/mintHostCredential\(/))
  })

  it('a rotation asks the link-cut door before its delete', () => {
    const rotate = functionBody(src.code('src/integrations/cloud-bridge-config.ts'), 'rotateOnce') ?? ''
    expect(rotate.search(LINK_CUT_CALL)).toBeGreaterThan(-1)
    expect(rotate.search(LINK_CUT_CALL)).toBeLessThan(rotate.search(/deleteMachineTokens\(/))
  })

  it('a bridge credential reaches a daemon only from pushBridgeConfig, with the token of the gated mint', () => {
    expect(src.filesWith(/\.send\('bridge\.configure'/)).toEqual(['src/providers/daemon-connection.ts'])
    const push = functionBody(src.code('src/providers/daemon-connection.ts'), 'pushBridgeConfig') ?? ''
    expect(push).toMatch(/getBridgeConfigForHost\(keeper\)/)
    const cfg = functionBody(src.code('src/integrations/cloud-bridge-config.ts'), 'getBridgeConfigForHost') ?? ''
    expect(cfg).toMatch(/ensureMachineToken\(hostAlias, cloud\)/)
  })

  it('every door marked cutsLinks is listed here', () => {
    const marked = OUTWARD_DOORS.filter((d) => d.cutsLinks).map((d) => `${d.file}#${d.fn}`).sort()
    expect(marked).toEqual([
      'core/session-channel/leader-issue.ts#issueOnce',
      'web/routes/devices.ts#bridgeCredentialHeld',
      ...Object.entries(LINK_PATH_PLACES).filter(([, p]) => 'door' in p && (p as { door: RegExp }).door === LINK_CUT_CALL).map(([k]) => k),
    ].sort())
  })
})
