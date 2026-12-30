#!/usr/bin/env python3
"""Main process of a Walnut host that runs as an Agent Substrate actor.

An actor gets no secret and no per-actor environment, so the join invite arrives over HTTP:
POST /invite, once, before the host has joined. Substrate's router lets only its own client
identity reach this port. A TERM means the worker is going away and the control plane has to
suspend this actor; a process that exits cannot be suspended, so TERM is only recorded.
"""
import http.server, json, os, signal, subprocess, sys, threading

INVITE = "/etc/walnut-join/invite"
ENTRYPOINT = "/usr/local/bin/walnut-pod-entrypoint"
state = {"terminating": False, "started": False}
lock = threading.Lock()


def start():
    child = subprocess.Popen([ENTRYPOINT])
    state["started"] = True
    threading.Thread(target=lambda: os._exit(child.wait() or 0), daemon=True).start()


class Handler(http.server.BaseHTTPRequestHandler):
    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(200, state) if self.path == "/state" else self.reply(404, {})

    def do_POST(self):
        size = int(self.headers.get("Content-Length") or 0)
        if self.path != "/invite" or not 0 < size <= 4096:
            return self.reply(404, {})
        invite = self.rfile.read(size)
        with lock:
            if state["started"]:
                return self.reply(409, {"error": "already started"})
            os.makedirs(os.path.dirname(INVITE), exist_ok=True)
            fd = os.open(INVITE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(invite)
            start()
        self.reply(202, state)

    def log_message(self, *args):
        pass


signal.signal(signal.SIGTERM, lambda *_: state.update(terminating=True))
if os.path.exists(INVITE):  # a cold boot from a root filesystem snapshot
    start()
print("walnut-actor: waiting for an invite" if not state["started"] else "walnut-actor: started", flush=True)
http.server.ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
