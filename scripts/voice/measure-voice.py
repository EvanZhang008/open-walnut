# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "praat-parselmouth"]
# ///
"""Measures the sound of Walnut's local voice: pitch, pace, loudness, breaths and pauses, from the audio itself.

Same voice name in every log line does not mean the same voice (2026-12-22: every line said Uncle_Fu while each
sentence came out in another pitch). Run this on any change of the voice's engine, model, reference or settings,
before it ships; scripts/voice/README.md has the steps.

  measure-voice.py ask DIR [--daemon URL] [--walnut URL]   asks for every made-up line of voice-lines.json and saves
                                                           the audio as files. It plays nothing. Standard library only.
                                                           Run it with the voice's own Python, whose mlx-audio it notes.
                                                           --walnut asks through a server's own speak route.
  measure-voice.py report DIR                              the numbers, as JSON on stdout.
"""
import argparse, array, importlib.metadata, json, os, re, sys, time, urllib.parse, urllib.request, wave

HERE = os.path.dirname(os.path.abspath(__file__))
SHORT = 8  # a piece under this many syllables says too little about pitch and pace


def syllables(text):
    n = len(re.findall("[\u4e00-\u9fff]", text))
    for w in re.findall("[A-Za-z]+", text):
        if w.isupper() and len(w) <= 3:
            n += len(w)
        else:
            n += max(1, len(re.findall("[aeiouy]+", w.lower())) - (w.lower().endswith("e") and len(w) > 3))
    return n


def ask(a):
    lines = json.load(open(os.path.join(HERE, "voice-lines.json")))
    os.makedirs(a.dir, exist_ok=True)

    def post(url, body):
        # The header keeps what a Walnut server writes for this off the person's board.
        headers = {"Content-Type": "application/json", "x-walnut-test-run": "voice-measure"}
        return urllib.request.urlopen(urllib.request.Request(url, json.dumps(body).encode(), headers), timeout=60)

    if a.walnut:
        post(a.walnut + "/api/v1/voice/warmup", {}).read()
    rows = []
    for group, texts in lines.items():
        pin = {}
        for i, text in enumerate(texts):
            t0, first, data = time.time(), None, b""
            if a.walnut:
                r = post(a.walnut + "/api/v1/voice/speak",
                         {"text": text, "language": "en-US" if group == "en" else "zh-CN", "stream": True, **pin})
                engine = r.headers["X-Walnut-Tts-Engine"].split("/")[0]
                voice = urllib.parse.unquote(r.headers["X-Walnut-Tts-Voice"] or "")
                pin = {"engine": engine, "voice": voice}  # as the page asks: the rest of an answer goes to what read its start
            else:
                r = post(a.daemon + "/speak", {"text": text, "lang_code": "en" if group == "en" else "zh", "stream": True})
                engine = "qwen"
            while chunk := r.read1(65536):
                first = first or time.time() - t0
                data += chunk
            kind = r.headers["Content-Type"]
            if kind.startswith("audio/L16"):
                rate, pcm = int(re.search(r"rate=(\d+)", kind).group(1)), array.array("h", data)
                if sys.byteorder == "little":
                    pcm.byteswap()
            elif kind.startswith("audio/wav"):  # a line the server kept from an earlier run
                rate, pcm = int.from_bytes(data[24:28], "little"), array.array("h", data[44:])
            else:  # another engine read it: that is the finding, and there is nothing of ours to measure
                print(f"{group} {i}: read by {engine} as {kind}, not by the local voice")
                rows.append({"group": group, "file": None, "text": text, "engine": engine, "first": round(first or 0, 2)})
                continue
            name = f"{group}-{i:02d}.wav"
            with wave.open(os.path.join(a.dir, name), "wb") as w:
                w.setnchannels(1), w.setsampwidth(2), w.setframerate(rate), w.writeframes(pcm.tobytes())
            rows.append({"group": group, "file": name, "text": text, "engine": engine, "first": round(first, 2),
                         "cached": r.headers["X-Walnut-Tts-Cached"] == "1"})
    # Read after the pieces: the daemon that made them runs now, whatever was there before.
    daemon = json.load(urllib.request.urlopen(a.daemon, timeout=10))
    try:
        mlx_audio = importlib.metadata.version("mlx-audio")
    except importlib.metadata.PackageNotFoundError:
        mlx_audio = None
    asked = {"at": time.strftime("%Y-%m-%dT%H:%MZ", time.gmtime()), "through": "walnut" if a.walnut else "daemon",
             "model": daemon["model"], "rev": daemon["rev"], "mlxAudio": mlx_audio, "load": round(os.getloadavg()[0]), "rows": rows}
    json.dump(asked, open(os.path.join(a.dir, "asked.json"), "w"), indent=1)
    print(f"{len(rows)} pieces in {a.dir}")


def runs(mask):
    import numpy as np
    d = np.diff(np.r_[0, mask.astype(int), 0])
    return list(zip(np.where(d == 1)[0], np.where(d == -1)[0]))


def piece(path, text):
    """One file's numbers, on 10 ms frames; "speech" is what lies within 30 dB of its loud parts."""
    import numpy as np, parselmouth
    with wave.open(path) as w:
        rate = w.getframerate()
        x = np.frombuffer(w.readframes(w.getnframes()), "<i2") / 32768.0
    hop = rate // 100
    n = len(x) // hop
    db = 10 * np.log10((x[:n * hop].reshape(n, hop) ** 2).mean(1) + 1e-14)
    loud = np.percentile(db, 95)
    pitch = parselmouth.Sound(x, rate).to_pitch_ac(time_step=0.01, pitch_floor=60, pitch_ceiling=400)
    hz = pitch.selected_array["frequency"]
    voiced = np.interp(np.arange(n) * 0.01 + 0.005, pitch.xs(), (hz > 0).astype(float)) > 0.5
    active = db > loud - 30
    speech = active.copy()
    for a, b in runs(~active):
        if b - a < 15:
            speech[a:b] = True
    pauses = [(b - a) * 0.01 for a, b in runs(~speech)]  # before the first word and after the last one too
    if not (hz > 0).any():
        sys.exit(f"{path}: no pitch in it, so it is not speech")
    # A breath: 80 ms or more of faint sound with no pitch, 24 to 50 dB under speech, right after silence.
    breaths = 0
    for a, b in runs(db > loud - 50):
        faint = runs((db[a:b] < loud - 24) & ~voiced[a:b])
        breaths += bool(faint and faint[0][0] == 0 and faint[0][1] >= 8)
    return {"syl": syllables(text), "seconds": len(x) / rate, "hz": float(np.median(hz[hz > 0])),
            "pace": syllables(text) / (speech.sum() * 0.01), "db": float(10 * np.log10((10 ** (db[active] / 10)).mean())),
            "breaths": breaths, "pause": max(pauses, default=0.0)}


def report(a):
    import math
    asked = json.load(open(os.path.join(a.dir, "asked.json")))
    groups = {}
    for r in asked.pop("rows"):
        groups.setdefault(r["group"], []).append({**r, **piece(os.path.join(a.dir, r["file"]), r["text"])} if r["file"] else r)
    out = {}
    for name, rows in groups.items():
        said = [r for r in rows if r.get("syl", 0) >= SHORT]
        if len(said) < 2:
            out[name] = {"pieces": len(rows), "engines": sorted({r["engine"] for r in rows}), "measured": len(said)}
            continue
        pace, db, first = [r["pace"] for r in said], [r["db"] for r in said], sorted(r["first"] for r in rows)
        out[name] = {
            "pieces": len(rows),
            "engines": sorted({r["engine"] for r in rows}),
            "measured": len(said),
            "pitchHz": round(sorted(r["hz"] for r in said)[len(said) // 2]),
            "pitchJumpSemitones": round(max(abs(12 * math.log2(p["hz"] / q["hz"])) for p, q in zip(said, said[1:])), 1),
            "paceSyllablesPerSecond": round(sum(pace) / len(pace), 1),
            "paceSpreadPercent": round(100 * (max(pace) / min(pace) - 1)),
            "loudnessRangeDb": round(max(db) - min(db), 1),
            "longestPauseSeconds": round(max(r["pause"] for r in said), 2),
            "firstSoundSeconds": first[len(first) // 2],
        }
    every = [r for rows in groups.values() for r in rows if r["file"]]
    print(json.dumps({**asked, "cached": sum(r.get("cached", False) for r in every), "breathsPerMinute": round(60 * sum(r["breaths"] for r in every) / max(sum(r["seconds"] for r in every), 0.01), 1),
                      "groups": out}, indent=2))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(required=True)
    q = s.add_parser("ask")
    q.add_argument("dir")
    q.add_argument("--daemon", default="http://127.0.0.1:7895")
    q.add_argument("--walnut", default="")
    q.set_defaults(run=ask)
    q = s.add_parser("report")
    q.add_argument("dir")
    q.set_defaults(run=report)
    a = p.parse_args()
    a.run(a)
