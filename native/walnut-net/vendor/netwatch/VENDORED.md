# netwatch 0.19.3, vendored

This is the `netwatch` crate, version 0.19.3, as published on crates.io (source:
https://github.com/n0-computer/net-tools, commit 0030e57fc70981895bb86212ff0f059cc41c8a4e,
directory `netwatch`), licensed MIT OR Apache-2.0 (LICENSE-MIT, LICENSE-APACHE here, from that
commit). iroh 1.4.1 runs it as its network monitor; `native/walnut-net/Cargo.toml` puts this copy
in its place with `[patch.crates-io]`.

## The one change

`src/interfaces.rs`, marked `walnut-net:` in its comments; nothing else differs from the
published crate:

- `State::is_major_change` leaves container plumbing out on Linux (`is_container_plumbing`): an
  interface that is not the default route's, now or before, and either has no address but
  link-local ones (the host side of a container's veth pair, a VM's tap) or is a bridge a
  container tool keeps (`is_container_bridge`: `docker*`, `br-` and 12 hex digits, `podman*`,
  `virbr*`, `lxcbr*`, `lxdbr*`, `cni*`, `flannel*`, `kube-ipvs*`). An interface that gains a
  routable address is compared as before.
- `prefixes_major_equal`'s address rule got a name (`is_major_prefix`) so both ask the same one.
- Two tests beside the crate's own: `container_plumbing_that_comes_goes_or_changes_is_not_a_major_change`
  and `the_machines_own_interfaces_are_major_as_before`.

Why: every interface counted on Linux, so each container that started or stopped on a machine
was a major network change to iroh: it rebinds its sockets, checks its relay connections,
resets its resolver and probes the network again. On a dev host that runs containers all day
that was 123 major changes in 10 minutes, and each one made iroh's relay actor, the task that
forwards the machine's outgoing relay packets, list the interfaces twice over rtnetlink; a scan
the kernel held for a second kept the machine silent that long.
`docs/reference/host-network.md` ("Containers that come and go") has the measurements.

## Its tests

No workflow and no land runs this crate's tests (a path dependency's dev-dependencies are not in
walnut-net's lock file). By hand, on a copy outside the tree:

    cp -r native/walnut-net/vendor/netwatch /tmp/netwatch && cd /tmp/netwatch && cargo test --lib interfaces::tests

`tests/providers/net-vendored-netwatch.test.ts` is what a land runs: the build uses this copy,
the copy is the version iroh resolves to, and the change and its tests are in it.

## Every file is pinned

`FILES.sha256` lists the SHA-256 of every file here, and the guard test compares them: an edit
to any file (a formatter run over the tree, a fix made in place) fails it until the list is
written again, so a second difference from the published crate cannot arrive unseen. After a
change that is meant:

    cd native/walnut-net/vendor/netwatch && find . -type f ! -name FILES.sha256 | LC_ALL=C sort | xargs sha256sum > FILES.sha256

and say what changed under "The one change" above.

## Updating

When iroh moves to another netwatch, copy that version here (the published crate without its
`.cargo-ok`, `.cargo_vcs_info.json`, `Cargo.lock` and `Cargo.toml.orig`), add the two licence
files of its commit, apply the same change, run the tests above, write `FILES.sha256` again and
update the version in this file. Drop this copy, and the `[patch.crates-io]` entry, once a
netwatch release leaves container plumbing out by itself.
