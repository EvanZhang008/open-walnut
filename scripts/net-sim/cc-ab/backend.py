# Stand-in for a host's Walnut server behind walnut-net: one request line, one answer.
#   G <id> <n>   -> "<id> <n>\n" then n bytes (a history read of n bytes)
#   U <id> <n>   -> reads n bytes, then "<id> 0\n" (an upload of n bytes)
import os, socket, sys, threading
port_file = sys.argv[1]
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", 0))
s.listen(128)
BLOB = memoryview(os.urandom(8 << 20))
tmp = port_file + ".tmp"
open(tmp, "w").write(str(s.getsockname()[1]))
os.replace(tmp, port_file)

def handle(c):
    c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    f = c.makefile("rb")
    try:
        while True:
            line = f.readline()
            if not line:
                break
            op, rid, n = line.split()
            n = int(n)
            if op == b"G":
                c.sendall(b"%s %d\n" % (rid, n))
                left = n
                while left:
                    k = min(left, len(BLOB))
                    c.sendall(BLOB[:k])
                    left -= k
            elif op == b"U":
                left = n
                while left:
                    b = f.read(min(left, 1 << 16))
                    if not b:
                        return
                    left -= len(b)
                c.sendall(b"%s 0\n" % rid)
    except OSError:
        pass
    finally:
        c.close()

while True:
    c, _ = s.accept()
    threading.Thread(target=handle, args=(c,), daemon=True).start()
