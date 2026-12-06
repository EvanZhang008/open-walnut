# The fake Mac's sandbox stand-in (sandbox.sh), its last step: leave the outer namespace's root for this account's own uid.
#
#   python3 -I drop-root.py <uid> <gid> <program> [args...]
#
# Run as uid 0 of an `unshare -r` user namespace (that 0 is this account), it makes one more user namespace in which this
# account's uid and gid map to that 0: inside, `id` prints the account's own ids again, its own files show as its own (other
# users' as 65534), and the program runs as a plain process of the account, which is what the Mac's sandboxed agent is.
# util-linux 2.30 has no --map-user, hence ctypes. No privilege is gained: setgroups is denied first, as the kernel asks.
import ctypes
import os
import sys

CLONE_NEWUSER = 0x10000000
uid, gid = sys.argv[1], sys.argv[2]
libc = ctypes.CDLL(None, use_errno=True)
if libc.unshare(CLONE_NEWUSER) != 0:
    e = ctypes.get_errno()
    sys.stderr.write('fake sandbox: unshare(CLONE_NEWUSER) failed: %s\n' % os.strerror(e))
    sys.exit(125)
for name, text in (('setgroups', 'deny'), ('uid_map', '%s 0 1' % uid), ('gid_map', '%s 0 1' % gid)):
    with open('/proc/self/' + name, 'w') as f:
        f.write(text)
os.execvp(sys.argv[3], sys.argv[3:])
