# On the leader: a long, mixed load like a busy Mac's link to a dev host, reported per minute.
#   small calls every 200 ms (link A), history reads of 0.3 to 1 MB at random (3 links),
#   an upload of 2 to 9 MB about every 20 s (link C).
import json, os, random, socket, sys, threading, time
ctl, peer, label = sys.argv[1], sys.argv[2], sys.argv[3]
TOTAL_S = float(os.environ.get("CC_TOTAL_S", "300"))
# Each of the three read workers waits a random gap of mean CC_READ_GAP_S / 3 before each read.
READ_GAP_S = float(os.environ.get("CC_READ_GAP_S", "1.5"))
UP_GAP_S = float(os.environ.get("CC_UP_GAP_S", "20"))
random.seed(7)

def ctlreq(obj):
    u = socket.socket(socket.AF_UNIX); u.connect(ctl); u.sendall((json.dumps(obj) + "\n").encode())
    data = b""
    while not data.endswith(b"\n"):
        b = u.recv(65536)
        if not b: break
        data += b
    return json.loads(data)

port = ctlreq({"op": "forward", "to": peer})["port"]

class Link:
    def __init__(self):
        self.c = socket.create_connection(("127.0.0.1", port))
        self.c.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self.f = self.c.makefile("rb"); self.n = 0
    def _answer(self):
        h = self.f.readline()
        if not h: raise EOFError("closed")
        left = int(h.split()[1])
        while left:
            b = self.f.read(min(left, 1 << 16))
            if not b: raise EOFError("short")
            left -= len(b)
    def get(self, n):
        self.n += 1; t = time.monotonic()
        self.c.sendall(b"G %d %d\n" % (self.n, n)); self._answer()
        return time.monotonic() - t
    def up(self, n, blob):
        self.n += 1; t = time.monotonic()
        self.c.sendall(b"U %d %d\n" % (self.n, n)); self.c.sendall(blob[:n]); self._answer()
        return time.monotonic() - t

blob = memoryview(os.urandom(9_000_000))
t0 = time.monotonic(); end = t0 + TOTAL_S
small, reads, ups = [], [], []
lock = threading.Lock()

def small_loop():
    a = Link()
    while time.monotonic() < end:
        s = time.monotonic(); d = a.get(300)
        with lock: small.append((s - t0, d))
        time.sleep(0.2)

def read_worker():
    l = Link()
    while time.monotonic() < end:
        time.sleep(random.expovariate(3 / READ_GAP_S))
        n = random.randint(300_000, 1_000_000)
        s = time.monotonic(); d = l.get(n)
        with lock: reads.append((s - t0, d, n))

def up_loop():
    c = Link()
    while time.monotonic() < end:
        time.sleep(random.uniform(0.5, 1.5) * UP_GAP_S)
        n = random.randint(2_000_000, 9_000_000)
        s = time.monotonic(); d = c.up(n, blob)
        with lock: ups.append((s - t0, d, n))

ts = [threading.Thread(target=small_loop)] + [threading.Thread(target=read_worker) for _ in range(3)] + [threading.Thread(target=up_loop)]
for t in ts: t.daemon = True; t.start()
while time.monotonic() < end + 30 and any(t.is_alive() for t in ts):
    time.sleep(1)
# Calls still open 30 s after the end are left out of the numbers below: say how many.
unfinished = sum(t.is_alive() for t in ts)

def pct(xs, p):
    xs = sorted(xs); return round(xs[min(len(xs) - 1, int(len(xs) * p))] * 1000) if xs else None
rows = []
for m in range(int(TOTAL_S // 60) + 1):
    sm = [d for s, d in small if m * 60 <= s < (m + 1) * 60]
    rd = [(d, n) for s, d, n in reads if m * 60 <= s < (m + 1) * 60]
    up = [(d, n) for s, d, n in ups if m * 60 <= s < (m + 1) * 60]
    if not sm: continue
    row = {"min": m, "smallN": len(sm), "smallP50": pct(sm, .5), "smallP95": pct(sm, .95), "smallMax": pct(sm, 1),
           "reads": len(rd), "readKBpsMed": round(sorted(n / d / 1000 for d, n in rd)[len(rd) // 2]) if rd else None,
           "readP95ms": pct([d for d, _ in rd], .95), "ups": len(up), "upKBps": round(sum(n for _, n in up) / sum(d for d, _ in up) / 1000) if up else None}
    rows.append(row); print(json.dumps(row), flush=True)
allsm = [d for _, d in small]; allrd = [(d, n) for _, d, n in reads]
tot = {"label": label, "smallN": len(allsm), "smallP50": pct(allsm, .5), "smallP95": pct(allsm, .95), "smallP99": pct(allsm, .99),
       "reads": len(allrd), "readKBpsMed": round(sorted(n / d / 1000 for d, n in allrd)[len(allrd) // 2]) if allrd else None,
       "readP50ms": pct([d for d, _ in allrd], .5), "readP95ms": pct([d for d, _ in allrd], .95),
       "ups": len(ups), "upKBps": round(sum(n for _, _, n in ups) / sum(d for _, d, _ in ups) / 1000) if ups else None,
       "unfinished": unfinished}
print("TOTAL " + json.dumps(tot), flush=True)
