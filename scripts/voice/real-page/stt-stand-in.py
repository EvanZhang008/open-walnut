# Stands in for the draft transcription route of the page under test: each clip is read by the
# speech engine of a Walnut that has one, and kept with its words, so a run can be looked at later.
# POST /draft {"audio": "<base64 wav>", "format": "wav"} -> {"text": "...", "durationMs": n}
# Every clip is kept in <out>/clip-<n>.wav with its words in <out>/log.jsonl.
# usage: python3 stt-stand-in.py <port> <out folder> <Walnut url>
import base64, json, os, sys, time, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = int(sys.argv[1]); OUT = sys.argv[2]; WALNUT = sys.argv[3].rstrip('/')
os.makedirs(OUT, exist_ok=True)
count = 0

def read(asked):
    """The clip's words, asked for as the page asked (its own fields go on as they came). The route keeps nothing; the header keeps the request off the person's board."""
    body = json.dumps({'format': 'wav', **asked}).encode()
    headers = {'Content-Type': 'application/json', 'x-walnut-test-run': 'voice-real-page'}
    req = urllib.request.Request(WALNUT + '/api/v1/stt/draft', data=body, headers=headers)
    # Long, because the engine may have to load its model for the first clip.
    with urllib.request.urlopen(req, timeout=240) as r: return (json.load(r).get('text') or '').strip()

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        global count
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))) or b'{}')
        count += 1
        audio = body.get('audio') or ''
        with open(os.path.join(OUT, 'clip-%04d.wav' % count), 'wb') as f: f.write(base64.b64decode(audio))
        t = time.time()
        # A clip nobody read is an error, never an empty text: that would count as "nothing was said".
        text, error = '', None
        try: text = read(body)
        except Exception as e: error = str(e)
        ms = round((time.time() - t) * 1000)
        with open(os.path.join(OUT, 'log.jsonl'), 'a') as f:
            f.write(json.dumps({'n': count, 'at': time.time(), 'text': text, 'ms': ms, 'error': error}, ensure_ascii=False) + '\n')
        out = json.dumps({'error': error} if error else {'text': text, 'durationMs': ms}).encode()
        try:
            self.send_response(502 if error else 200)
            self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(out))); self.end_headers()
            self.wfile.write(out)
        except (BrokenPipeError, ConnectionResetError): pass  # the harness stopped waiting

print('ready', PORT, flush=True)
HTTPServer(('127.0.0.1', PORT), H).serve_forever()
