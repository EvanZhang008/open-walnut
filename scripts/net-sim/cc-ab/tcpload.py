# A plain TCP bulk flow beside walnut-net: `sink <port>` reads and drops, `send <host> <port>`
# writes as fast as the link takes (another upload on the same uplink, as another app makes).
import socket, sys, threading
if sys.argv[1] == "sink":
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("0.0.0.0", int(sys.argv[2]))); s.listen(8)
    def drain(c):
        while c.recv(1 << 16):
            pass
    while True:
        c, _ = s.accept(); threading.Thread(target=drain, args=(c,), daemon=True).start()
else:
    c = socket.create_connection((sys.argv[2], int(sys.argv[3])))
    buf = b"\0" * (1 << 16)
    while True:
        c.sendall(buf)
