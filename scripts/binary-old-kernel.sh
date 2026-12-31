#!/bin/sh
# binary-old-kernel.sh <walnut-linux-x64 file>
#
# Rehearse the compiled file on an old kernel: CentOS 7 (kernel 3.10, glibc
# 2.17), booted under QEMU from its official cloud image, because a container
# shares the host's kernel and cannot test this. KVM is used when /dev/kvm is
# usable, otherwise QEMU emulates (slow, still correct). Runs the same
# rehearsal as scripts/binary-matrix.sh, inside the VM, as an unprivileged user.
#
# Needs qemu-system-x86_64, qemu-img, cloud-localds (cloud-image-utils), ssh,
# scp and ssh-keygen; on a Debian-like runner with passwordless sudo it installs
# them. Work files go to $WALNUT_VM_DIR (default: a temp dir, removed after).
set -eu

[ $# -eq 1 ] || { echo "usage: binary-old-kernel.sh <walnut-linux-x64 file>" >&2; exit 2; }
bin="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
repo="$(cd "$(dirname "$0")/.." && pwd)"
image_url="https://cloud.centos.org/centos/7/images/CentOS-7-x86_64-GenericCloud-2211.qcow2c"
image_sha="8540fcfb73b41d2322644b7c4301b52cb1753c6daf9539866214d725870db673"
port="${WALNUT_VM_SSH_PORT:-2222}"

need() { command -v "$1" >/dev/null 2>&1; }
# Every step that reaches the network has an end of its own (2026-11-11, Binary matrix run
# 43036597217: a runner whose DNS failed sat 39 minutes in the install below, silent, until the
# job's 40 minutes ran out; neither "downloading" nor "waiting" was printed): a stalled one fails here,
# naming the step.
# DPkg::Lock::Timeout: a try the timeout ended may leave its dpkg running a moment; wait for the
# lock instead of failing on it.
apt_opts="-o Acquire::Retries=2 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o DPkg::Lock::Timeout=60"
if ! need qemu-system-x86_64 || ! need cloud-localds; then
  if need apt-get && sudo -n true 2>/dev/null; then
    echo "installing qemu and cloud-image-utils..."
    # Three rounds of refresh and install, 30 s apart, and only what the script runs (no recommended
    # packages: 73 instead of 306 on a bare image). The refresh is best effort, since the runner's
    # image holds lists of its own; but when it fails the lists may name versions the mirror no longer
    # has (2026-11-11, Binary matrix runs 43058047203 and 43060778879: the runner's DNS failed, the
    # refresh was skipped, and the install got 404 for libsoup and libnfs), so a failed install
    # refreshes again. A try the timeout ends can stop dpkg mid-unpack, and every later apt-get then
    # refuses at once with "dpkg was interrupted, you must manually run 'sudo dpkg --configure -a'"
    # (2026-11-18, Binary matrix run 44270499339: try 1 ran out at 300 s, tries 2 and 3 failed in a
    # second each), so each try first finishes what an earlier one left half done. Worst case about
    # 24 minutes, inside the job's 40.
    # On Ubuntu the second and third tries read another mirror, from a source list and lists of their
    # own (the machine's apt setup is left as it is): 2026-12-08, Release run 48101127926 attempt 2,
    # every refresh ran past 90 s and every install past 300 s on the runner's own mirror, while the
    # same runner fetched its artifacts from GitHub. Each failed try prints the end of apt's output.
    # WALNUT_OS_RELEASE: tests point it at a fake one.
    os_release="${WALNUT_OS_RELEASE:-/etc/os-release}"
    codename=
    if [ -r "$os_release" ] && [ "$(dpkg --print-architecture 2>/dev/null)" = amd64 ]; then
      # shellcheck disable=SC1090
      codename="$(. "$os_release" && [ "${ID:-}" = ubuntu ] && echo "${VERSION_CODENAME:-}")" || codename=
    fi
    apt_tmp="$(mktemp -d "${TMPDIR:-/tmp}/walnut-apt.XXXXXX")"
    # Its lists are root's; the work dir's own trap below replaces this one once the loop is over.
    trap 'sudo -n rm -rf "$apt_tmp"' EXIT
    tries=0
    while :; do
      tries=$((tries + 1))
      apt_src=
      mirror=
      case "$tries" in 2) mirror=http://archive.ubuntu.com/ubuntu ;; 3) mirror=http://mirrors.edge.kernel.org/ubuntu ;; esac
      if [ -n "$mirror" ] && [ -n "$codename" ]; then
        mkdir -p "$apt_tmp/parts" "$apt_tmp/lists$tries/partial"
        key=/usr/share/keyrings/ubuntu-archive-keyring.gpg
        for suite in "$codename" "$codename-updates" "$codename-security"; do
          echo "deb [signed-by=$key] $mirror $suite main universe"
        done > "$apt_tmp/sources$tries.list"
        # Fresh lists: only the package indexes, none of the translations, AppStream or
        # command-not-found ones the runner's setup may also fetch, so the refresh fits its 90 s.
        apt_src="-o Dir::Etc::SourceList=$apt_tmp/sources$tries.list -o Dir::Etc::SourceParts=$apt_tmp/parts -o Dir::State::Lists=$apt_tmp/lists$tries -o Acquire::Languages=none -o Acquire::IndexTargets::deb::DEP-11::DefaultEnabled=false -o Acquire::IndexTargets::deb::CNF::DefaultEnabled=false"
        echo "binary-old-kernel: try $tries reads $mirror"
      fi
      # shellcheck disable=SC2086
      sudo -n sh -c "$(command -v timeout >/dev/null 2>&1 && echo 'timeout 60') dpkg --configure -a" \
        || echo "::warning::binary-old-kernel: dpkg --configure -a failed or ran past 1 minute (try $tries of 3)"
      # shellcheck disable=SC2086,SC2024
      sudo -n sh -c "$(command -v timeout >/dev/null 2>&1 && echo 'timeout 90') apt-get $apt_opts $apt_src update -qq" >"$apt_tmp/update.log" 2>&1 \
        || { echo "::warning::binary-old-kernel: apt-get update failed or ran past 90 s (try $tries of 3); installing from whatever lists it has"; tail -n 15 "$apt_tmp/update.log"; }
      # shellcheck disable=SC2086,SC2024
      sudo -n sh -c "$(command -v timeout >/dev/null 2>&1 && echo 'timeout 300') apt-get $apt_opts $apt_src install -y -qq --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils openssh-client" >"$apt_tmp/install.log" 2>&1 \
        && break
      tail -n 15 "$apt_tmp/install.log"
      [ "$tries" -lt 3 ] || { sudo -n rm -rf "$apt_tmp"; echo "binary-old-kernel: installing qemu failed 3 times, each within 5 minutes (is the runner's network up?)" >&2; exit 1; }
      echo "::warning::binary-old-kernel: installing qemu failed (try $tries of 3); refreshing the lists and trying again in 30 s"
      sleep 30
    done
    sudo -n rm -rf "$apt_tmp"
  else
    echo "binary-old-kernel: needs qemu-system-x86_64 and cloud-localds" >&2
    exit 2
  fi
fi

dir="${WALNUT_VM_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/walnut-vm.XXXXXX")}"
mkdir -p "$dir"
pidfile="$dir/qemu.pid"
cleanup() {
  # Our own QEMU only: the pid it wrote into our own work dir.
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile")"
    case "$pid" in ''|*[!0-9]*) ;; *) [ "$pid" -gt 1 ] && kill "$pid" 2>/dev/null || true ;; esac
  fi
  [ -n "${WALNUT_VM_DIR:-}" ] || rm -rf "$dir"
}
trap cleanup EXIT INT TERM

base="$dir/centos7.qcow2c"
if [ ! -f "$base" ]; then
  echo "downloading the CentOS 7 cloud image..."
  curl -fsSL --retry 3 --retry-all-errors --connect-timeout 20 --speed-limit 102400 --speed-time 60 --max-time 900 -o "$base.part" "$image_url" \
    || { echo "binary-old-kernel: downloading the CentOS 7 image failed or stalled" >&2; exit 1; }
  mv "$base.part" "$base"
fi
actual="$(sha256sum "$base" | cut -d' ' -f1)"
[ "$actual" = "$image_sha" ] || { echo "binary-old-kernel: image checksum mismatch ($actual)" >&2; exit 1; }
qemu-img create -q -f qcow2 -F qcow2 -b "$base" "$dir/disk.qcow2" 20G

rm -f "$dir/key" "$dir/key.pub"
ssh-keygen -q -t ed25519 -N '' -f "$dir/key"
cat > "$dir/user-data" <<EOF
#cloud-config
users:
  - name: walnut
    shell: /bin/bash
    ssh_authorized_keys:
      - $(cat "$dir/key.pub")
EOF
printf 'instance-id: walnut-vm\nlocal-hostname: walnut-vm\n' > "$dir/meta-data"
cloud-localds "$dir/seed.iso" "$dir/user-data" "$dir/meta-data"

accel="-accel tcg"
if [ -w /dev/kvm ] || { [ -e /dev/kvm ] && sudo -n chmod 666 /dev/kvm 2>/dev/null; }; then accel="-enable-kvm -cpu host"; fi
# shellcheck disable=SC2086
qemu-system-x86_64 $accel -m 4096 -smp 2 -display none -daemonize -pidfile "$pidfile" \
  -drive "file=$dir/disk.qcow2,if=virtio" -drive "file=$dir/seed.iso,if=virtio,format=raw" \
  -netdev "user,id=n0,hostfwd=tcp:127.0.0.1:$port-:22" -device virtio-net-pci,netdev=n0 \
  -serial "file:$dir/console.log"

ssh_opts="-i $dir/key -p $port -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ConnectTimeout=10 -o LogLevel=ERROR"
echo "waiting for the VM ($accel)..."
deadline=$(( $(date +%s) + 1500 ))
# shellcheck disable=SC2086
until ssh $ssh_opts walnut@127.0.0.1 true 2>/dev/null; do
  [ "$(date +%s)" -lt "$deadline" ] || { echo "binary-old-kernel: the VM never answered ssh" >&2; tail -40 "$dir/console.log" >&2 || true; exit 1; }
  sleep 10
done

tar -C "$repo" -cf "$dir/rehearsal.tar" package.json scripts tests/providers/mock-claude.mjs tests/providers/mock-claude-flags.mjs tests/providers/mock-claude-side-answer.mjs tests/providers/mock-claude-turn-gates.mjs tests/providers/mock-claude-scripted.mjs
cp "$bin" "$dir/walnut"
# shellcheck disable=SC2086
scp -q -P "$port" -i "$dir/key" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR \
  "$dir/walnut" "$dir/rehearsal.tar" walnut@127.0.0.1:
# shellcheck disable=SC2086
ssh $ssh_opts walnut@127.0.0.1 'set -e
  echo "kernel $(uname -r), $(ldd --version | head -1)"
  mkdir -p w && tar -C w -xf rehearsal.tar && chmod +x walnut
  cd w && BUN_BE_BUN=1 ../walnut scripts/release-rehearsal/run.mjs --binary "$HOME/walnut" --work /tmp/rehearsal'
