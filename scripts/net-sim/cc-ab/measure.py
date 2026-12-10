# On the leader: small calls and bulk reads/uploads through walnut-net's forward to the follower.
import json, os, socket, statistics, sys, threading, time
ctl, peer, label = sys.argv[1], sys.argv[2], sys.argv[3]
PHASE_S = float(os.environ.get("CC_PHASE_S", "30"))
BULK = int(os.environ.get("CC_BULK", "800000"))
UP = int(os.environ.get("CC_UP", "4000000"))
SMALL = int(os.environ.get("CC_SMALL", "300"))

def ctlreq(obj):
    u = socket.socket(socket.AF_UNIX)
    u.connect(ctl)
    u.sendall((json.dumps(obj) + "\n").encode())
    data = b""
    while not data.endswith(b"\n"):
        b = u.recv(65536)
        if not b:
            break
        data += b
    return json.loads(data)

port = ctlreq({"op": "forward", "to": peer})["port"]

class Link:
    def __init__(self):
        self.c = socket.create_connection(("127.0.0.1", port))
        self.c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.f = self.c.makefile("rb")
        self.n = 0
    def _answer(self):
        h = self.f.readline()
        if not h:
            raise EOFError("link closed")
        n = int(h.split()[1])
        left = n
        while left:
            b = self.f.read(min(left, 1 << 16))
            if not b:
                raise EOFError("short answer")
            left -= len(b)
    def get(self, n):
        self.n += 1
        t = time.monotonic()
        self.c.sendall(b"G %d %d\n" % (self.n, n))
        self._answer()
        return time.monotonic() - t
    def up(self, n, blob):
        self.n += 1
        t = time.monotonic()
        self.c.sendall(b"U %d %d\n" % (self.n, n))
        self.c.sendall(blob[:n])
        self._answer()
        return time.monotonic() - t

def pct(xs, p):
    xs = sorted(xs)
    return round(xs[min(len(xs) - 1, int(len(xs) * p))] * 1000) if xs else None

def small_calls(link, until, out, gap=0.2):
    while time.monotonic() < until:
        out.append(link.get(SMALL))
        time.sleep(gap)

def bulk_loop(link, until, out):
    while time.monotonic() < until:
        out.append(link.get(BULK))

def up_loop(link, until, out, blob):
    while time.monotonic() < until:
        out.append(link.up(UP, blob))

blob = memoryview(os.urandom(UP))
A, B, C = Link(), Link(), Link()
for _ in range(3):
    A.get(SMALL); B.get(BULK)
res = {"label": label, "bulkBytes": BULK, "upBytes": UP}

def phase(name, bulk, up):
    until = time.monotonic() + PHASE_S
    sm, bk, uu = [], [], []
    ts = []
    if bulk:
        ts.append(threading.Thread(target=bulk_loop, args=(B, until, bk)))
    if up:
        ts.append(threading.Thread(target=up_loop, args=(C, until, uu, blob)))
    for t in ts:
        t.start()
    small_calls(A, until, sm)
    for t in ts:
        t.join()
    r = {"smallN": len(sm), "smallP50": pct(sm, 0.5), "smallP95": pct(sm, 0.95), "smallMax": pct(sm, 1.0)}
    if bk:
        r.update({"bulkN": len(bk), "bulkP50ms": pct(bk, 0.5), "bulkKBps": round(len(bk) * BULK / sum(bk) / 1000)})
    if uu:
        r.update({"upN": len(uu), "upKBps": round(len(uu) * UP / sum(uu) / 1000)})
    res[name] = r
    print(json.dumps({name: r}), flush=True)

phase("idle", False, False)
phase("download", True, False)
phase("upload", False, True)
phase("both", True, True)
print("RESULT " + json.dumps(res), flush=True)
