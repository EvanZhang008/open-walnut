#!/usr/bin/env python3
"""Copy the root filesystem $1 into $2/0 .. $2/<$3 - 1>, about the same work in each.

Substrate unpacks four layers of an image at once and each one on a single core, so an image whose
bytes sit in one layer keeps a new machine waiting for that one. The names of one file (hard links)
stay together, and each part has the folders its files are in, with their owner and mode.
$4=$5 moves a folder: what is in $4 is written at $5.
"""
import collections, os, shutil, stat, sys

src, out, parts, moved, home = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4].strip("/"), sys.argv[5].strip("/")
# What making one more file costs, in bytes of a big one.
FILE_COST = 32 * 1024


def target(rel):
    if rel == moved or rel.startswith(moved + "/"):
        return home + rel[len(moved):]
    return rel


def like(a, b):
    st = os.lstat(a)
    os.chown(b, st.st_uid, st.st_gid, follow_symlinks=False)
    if not stat.S_ISLNK(st.st_mode):
        os.chmod(b, stat.S_IMODE(st.st_mode))
    for name in os.listxattr(a, follow_symlinks=False):
        os.setxattr(b, name, os.getxattr(a, name, follow_symlinks=False), follow_symlinks=False)
    os.utime(b, ns=(st.st_atime_ns, st.st_mtime_ns), follow_symlinks=False)


files, dirs = collections.OrderedDict(), {}
for top, names, leaves in os.walk(src):
    rel = os.path.relpath(top, src)
    rel = "" if rel == "." else rel
    if target(rel) != rel or target(rel) not in dirs:
        dirs[target(rel)] = top  # the moved folder's own owner and mode win
    for name in list(names):
        if os.path.islink(os.path.join(top, name)):
            names.remove(name)
            leaves.append(name)
    for name in leaves:
        path = os.path.join(top, name)
        if path.startswith(os.path.join(src, home) + "/") and os.path.lexists(os.path.join(src, moved, os.path.relpath(path, os.path.join(src, home)))):
            continue  # the moved folder has one of that name
        st = os.lstat(path)
        if not (stat.S_ISREG(st.st_mode) or stat.S_ISLNK(st.st_mode)):
            continue
        entry = files.setdefault((st.st_dev, st.st_ino), [st.st_size if stat.S_ISREG(st.st_mode) else 0, []])
        entry[1].append((path, target(os.path.join(rel, name))))

load, count = [0] * parts, [0] * parts
made = [set() for _ in range(parts)]


def folder(i, rel):
    if rel in made[i]:
        return
    if rel:
        folder(i, os.path.dirname(rel))
        os.mkdir(os.path.join(out, str(i), rel))
    made[i].add(rel)


for i in range(parts):
    os.makedirs(os.path.join(out, str(i)))
for size, names in sorted(files.values(), key=lambda e: -e[0]):
    i = load.index(min(load))
    load[i] += size + FILE_COST * len(names)
    count[i] += len(names)
    first = None
    for path, rel in names:
        folder(i, os.path.dirname(rel))
        to = os.path.join(out, str(i), rel)
        if first:
            os.link(first, to)
        elif os.path.islink(path):
            os.symlink(os.readlink(path), to)
            like(path, to)
        else:
            shutil.copyfile(path, to)
            like(path, to)
            first = to
# A folder with no file of its own: in the first part.
for rel in sorted(dirs):
    folder(0, rel)
for i in range(parts):
    for rel in sorted(made[i], reverse=True):
        like(dirs[rel], os.path.join(out, str(i), rel))
    print(f"part {i}: {count[i]} names, weight {load[i] >> 20} MB", flush=True)
