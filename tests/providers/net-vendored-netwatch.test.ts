/**
 * walnut-net builds against its own copy of netwatch (native/walnut-net/vendor/netwatch), which
 * differs from the published crate in one place: on Linux, container plumbing that comes, goes
 * or changes is not a major network change.
 *
 * 2026-12-19: on a dev host that runs containers all day, iroh saw 123 major network changes in
 * 10 minutes, each a veth pair that came or went, and each made the task that forwards the
 * machine's outgoing relay packets list the interfaces twice; a scan the kernel held kept the
 * machine silent for 1.6 to 1.8 s. This guard fails when the copy stops being the version iroh
 * resolves to (an iroh bump), when the build stops using it, or when the change is lost.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const NET = path.resolve(__dirname, '../../native/walnut-net')
const read = (rel: string): string => fs.readFileSync(path.join(NET, rel), 'utf8')

/** One `[[package]]` block of the lock file, by crate name. */
function locked(name: string): string[] {
  return read('Cargo.lock').split('\n[[package]]\n').filter((b) => b.startsWith(`name = "${name}"\n`))
}

describe('walnut-net vendored netwatch', () => {
  it('the build replaces netwatch with the copy in the tree', () => {
    const cargo = read('Cargo.toml')
    const patch = cargo.slice(cargo.indexOf('[patch.crates-io]'))
    expect(patch).toContain('netwatch = { path = "vendor/netwatch" }')
  })

  it('the lock file resolves netwatch once, to the copy, at the copy\'s version', () => {
    const how = 'iroh moved to another netwatch, or the lock file was rewritten: see "Updating" in native/walnut-net/vendor/netwatch/VENDORED.md'
    const blocks = locked('netwatch')
    expect(blocks, how).toHaveLength(1)
    // A crate from crates.io has a `source` line; a path crate has none.
    expect(blocks[0], how).not.toMatch(/^source = /m)
    const version = /^version = "(.+)"$/m.exec(blocks[0]!)?.[1]
    const vendored = read('vendor/netwatch/Cargo.toml')
    const pkg = vendored.slice(vendored.indexOf('[package]'))
    expect(/^version = "(.+)"$/m.exec(pkg)?.[1], how).toBe(version)
    expect(read('vendor/netwatch/VENDORED.md')).toContain(`# netwatch ${version}, vendored`)
  })

  it('a major change leaves container plumbing out on Linux, in both of its loops, and never the default route', () => {
    const src = read('vendor/netwatch/src/interfaces.rs')
    const major = src.slice(src.indexOf('pub fn is_major_change('))
    const body = major.slice(0, major.indexOf('\n    }\n')).replace(/\s+/g, ' ')
    expect(body).toContain('let routes = [&self.default_route_interface, &old.default_route_interface];')
    // An interface of the old state: left out only when it is plumbing and still is (or is gone).
    expect(body).toContain('if is_container_plumbing(i, routes) && i2.is_none_or(|i2| is_container_plumbing(i2, routes)) { continue; }')
    // An interface that is new.
    expect(body).toContain('if !is_interesting_interface(i.name()) || is_container_plumbing(i, routes) { continue; }')
    const plumbing = src.slice(src.indexOf('#[cfg(target_os = "linux")]\nfn is_container_plumbing('))
    const rule = plumbing.slice(0, plumbing.indexOf('\n}\n')).replace(/\s+/g, ' ')
    expect(rule).toContain('if default_routes.iter().any(|d| d.as_deref() == Some(i.name())) { return false; }')
    expect(rule).toContain('!i.addrs().any(|p| is_major_prefix(&p)) || is_container_bridge(i.name())')
    // Other systems are as published.
    expect(src.replace(/\s+/g, ' ')).toContain('#[cfg(not(target_os = "linux"))] fn is_container_plumbing(_: &Interface, _: [&Option<String>; 2]) -> bool { false }')
  })

  it('the bridges it names are the container tools\' own, and a Docker network is br- and 12 hex digits', () => {
    const src = read('vendor/netwatch/src/interfaces.rs')
    const fn = src.slice(src.indexOf('fn is_container_bridge('))
    const body = fn.slice(0, fn.indexOf('\n}\n'))
    expect(/\[([^\]]+)\]\s*\.iter\(\)/.exec(body)?.[1]?.match(/"([^"]+)"/g)?.map((n) => n.slice(1, -1))).toEqual(['docker', 'podman', 'virbr', 'lxcbr', 'lxdbr', 'cni', 'flannel', 'kube-ipvs'])
    expect(body.replace(/\s+/g, ' ')).toContain('.strip_prefix("br-") .is_some_and(|id| id.len() == 12 && id.bytes().all(|b| b.is_ascii_hexdigit()))')
  })

  it('the copy carries the tests of the change (run by hand: VENDORED.md)', () => {
    const src = read('vendor/netwatch/src/interfaces.rs')
    expect(src).toContain('fn container_plumbing_that_comes_goes_or_changes_is_not_a_major_change()')
    expect(src).toContain('fn the_machines_own_interfaces_are_major_as_before()')
    expect(read('vendor/netwatch/VENDORED.md')).toContain('cargo test --lib interfaces::tests')
  })

  it('every file of the copy is the one FILES.sha256 pins, and no file is unlisted', () => {
    const dir = path.join(NET, 'vendor/netwatch')
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]))
    const have = walk(dir).map((f) => './' + path.relative(dir, f).split(path.sep).join('/')).filter((f) => f !== './FILES.sha256').sort()
    const pinned = new Map(read('vendor/netwatch/FILES.sha256').trim().split('\n').map((l) => [l.slice(66), l.slice(0, 64)] as const))
    const how = 'a file of the vendored netwatch changed: see "Every file is pinned" in native/walnut-net/vendor/netwatch/VENDORED.md'
    expect(have, how).toEqual([...pinned.keys()].sort())
    for (const f of have) expect(crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, f))).digest('hex'), `${f}: ${how}`).toBe(pinned.get(f))
  })

  it('the copy carries its licence texts and says where it came from', () => {
    for (const f of ['LICENSE-MIT', 'LICENSE-APACHE']) expect(fs.statSync(path.join(NET, 'vendor/netwatch', f)).size).toBeGreaterThan(500)
    expect(read('vendor/netwatch/VENDORED.md')).toMatch(/commit [0-9a-f]{40}/)
  })
})
