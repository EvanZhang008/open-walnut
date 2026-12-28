# Stands in for the draft transcription route of the page under test: each clip is read by the
# speech engine of a Walnut that has one, and kept with its words, so a run can be looked at later.
# POST /draft {"audio": "<base64 wav>", "format": "wav"} -> {"text": "...", "durationMs": n}
# A `language` the page names goes on to the engine with its other fields, and the language the engine says
# it read the clip in comes back as `language` when it says (the page reads a clip again as English by it).
# Every clip is kept in <out>/clip-<n>.wav with its words in <out>/log.jsonl.
# POST /draft?preflight: the same, marked `preflight` in the log (run.sh's clip before the first take, which is of no take).
# usage: python3 stt-stand-in.py <port> <out folder> <Walnut url | defer>
# `defer`: for a machine that reaches no speech engine. No clip is read: each is kept, with when it came
# and the fields the page sent with it, and answered at once as a sound with no words, so the page
# never stops for a stop word. read-deferred.mjs reads the kept clips afterwards, where an engine is.
import base64, json, os, sys, time, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

PORT = int(sys.argv[1]); OUT = sys.argv[2]; WALNUT = sys.argv[3].rstrip('/')
DEFER = WALNUT == 'defer'
# VOICE_STT_HOLD_S: each answer is held this many seconds more, as a slow or busy engine would (to see what the page does then).
HOLD_S = float(os.environ.get('VOICE_STT_HOLD_S') or 0)
os.makedirs(OUT, exist_ok=True)
count = 0

def read(asked):
    """The clip's words and the language the engine says it read them in (None when it does not say), asked for as the page asked (its own fields go on as they came, a `language` among them). The route keeps nothing; the header keeps the request off the person's board."""
    body = json.dumps({'format': 'wav', **asked}).encode()
    headers = {'Content-Type': 'application/json', 'x-walnut-test-run': 'voice-real-page'}
    req = urllib.request.Request(WALNUT + '/api/v1/stt/draft', data=body, headers=headers)
    # Long, because the engine may have to load its model for the first clip.
    with urllib.request.urlopen(req, timeout=240) as r: got = json.load(r)
    text, language = got.get('text'), got.get('language')
    # An answer with no text in it is no reading, and never "nothing was said".
    if not isinstance(text, str): raise ValueError('the engine answered with no text')
    return text.strip(), language if isinstance(language, str) and language else None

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
        text, language, error = '', None, None
        if not DEFER:
            try: text, language = read(body)
            except urllib.error.HTTPError as e: error = '%s: %s' % (e, e.read().decode('utf-8', 'replace')[:400])  # the refusal's own words
            except Exception as e: error = str(e)
        if HOLD_S and 'preflight' not in self.path: time.sleep(HOLD_S)
        ms = round((time.time() - t) * 1000)
        # `asked`: what the page sent beside the sound, for the one who reads the clip later to send again.
        # `language`: the one the engine says it read in (None: it did not say); the one the page named is in `asked`.
        entry = {'n': count, 'at': time.time(), 'atMs': round(t * 1000), 'text': None if DEFER else text, 'language': language, 'ms': ms, 'error': error, 'asked': {k: v for k, v in body.items() if k != 'audio'}}
        if DEFER: entry['deferred'] = True
        if 'preflight' in self.path: entry['preflight'] = True
        with open(os.path.join(OUT, 'log.jsonl'), 'a') as f:
            f.write(json.dumps(entry, ensure_ascii=False) + '\n')
        # `n`: the clip's number here, so a take can name the clips that were its own.
        out = json.dumps({'error': error} if error else {'text': text, 'durationMs': ms, 'n': count, **({'language': language} if language else {})}).encode()
        try:
            self.send_response(502 if error else 200)
            self.send_header('Content-Type', 'application/json'); self.send_header('Content-Length', str(len(out))); self.end_headers()
            self.wfile.write(out)
        except (BrokenPipeError, ConnectionResetError): pass  # the harness stopped waiting

print('ready', PORT, flush=True)
HTTPServer(('127.0.0.1', PORT), H).serve_forever()
