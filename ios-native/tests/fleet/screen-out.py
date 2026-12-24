"""Copy what an iOS fleet run on a GitHub runner left in its out/ into a directory the workflow
uploads (.github/workflows/ios-fleet.yml), screened, because a public repo's artifacts are anyone's
to download:
  - out/summary.json, the attachments' manifest.json, and plain text (the attachments' .txt, the
    stub server's log): screened with ios-native/tests/ui-failure-evidence.py's rules (a file with
    secret-shaped text or an environment dump is dropped whole; user names in paths, temp paths,
    e-mail addresses, private host names and addresses are redacted in place);
  - images the tests attached: PNG or JPEG only, their metadata chunks removed;
  - run.mp4, the simulator's screen recording of the test data, kept as recorded (an MP4 only);
  - unsigned-archive.tgz, the app as these public sources build it, with no signature
    (archive-unsigned.sh), kept as made (a gzip only);
  - nothing else (never the result bundle: build logs, the runner's environment), and at most
    MAX_BYTES in all, the attachments going first and the recording last.
The run's result line (FLEET_RESULT's JSON) is screened the same way into result.json. Matched text
is never printed: SCREENED.txt gives counts and rule names only. The leak audit scans the uploaded
artifact again.

Usage: screen-out.py <out-dir> <fleet-result.json> <dest-dir>
Always exits 0: a missing out/ or result is a note, never a second failure.
"""
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True  # no __pycache__ beside the evidence script in the checkout
_spec = importlib.util.spec_from_file_location("evidence", os.path.join(HERE, "..", "ui-failure-evidence.py"))
ev = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(ev)

# The artifact's cap (IOS_FLEET_SCREEN_MAX_BYTES: for the tests).
MAX_BYTES = int(os.environ.get("IOS_FLEET_SCREEN_MAX_BYTES") or 400 * 1024 * 1024)
TEXT_EXT = {".txt", ".log", ".json"}


def read(path):
    with open(path, "rb") as f:
        return f.read()


def as_text(name, data):
    """The text of a plain-text file (by its name and its bytes), or None."""
    if os.path.splitext(name)[1].lower() not in TEXT_EXT or len(data) > ev.MAX_TEXT_BYTES or b"\x00" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def is_mp4(data):
    return len(data) > 12 and data[4:8] == b"ftyp"


def screen_file(src, rel, notes, counts):
    """(bytes to keep, kind) or (None, why) for one file of out/."""
    # A file is copied under its own name: a name that looks like a secret keeps it out.
    if any(p.search(rel) for _, p in ev.SECRET_RULES):
        return None, "a name that looks like a secret"
    data = read(src)
    name = os.path.basename(rel)
    if rel == "run.mp4":
        return (data, "video") if is_mp4(data) else (None, "not an MP4")
    if rel == "unsigned-archive.tgz":
        return (data, "archive") if data[:2] == b"\x1f\x8b" else (None, "not a gzip")
    kind = ev.image_kind(name, data)
    if kind:
        clean = ev.strip_png(data) if kind == "png" else ev.strip_jpeg(data)
        return (clean, "image") if clean else (None, "an image that does not parse")
    text = as_text(name, data)
    if text is None:
        return None, "neither an image nor plain text"
    screened, c, why = ev.screen_text(text)
    if screened is None:
        return None, why
    for k, v in c.items():
        counts[k] = counts.get(k, 0) + v
    return screened.encode("utf-8"), "text"


def main(argv):
    if len(argv) != 3:
        print(__doc__)
        return 0
    out_dir, result_path, dest = argv
    notes, counts, items = [], {}, []
    os.makedirs(os.path.join(dest, "out"), exist_ok=True)
    if os.path.isdir(out_dir):
        for root, dirs, files in os.walk(out_dir):
            dirs[:] = sorted(d for d in dirs if not d.endswith(".xcresult"))
            for f in sorted(files):
                src = os.path.join(root, f)
                rel = os.path.relpath(src, out_dir)
                if os.path.islink(src) or not os.path.isfile(src):
                    continue
                data, kind = screen_file(src, rel, notes, counts)
                if data is None:
                    notes.append("left out %s: %s" % (ev.screen_name(rel), kind))
                    continue
                # The recording goes last when the total is over the cap (apply_cap's "failure" sorts last).
                items.append({"rel": rel, "data": data, "size": len(data), "failure": kind == "video"})
    else:
        notes.append("no out/ directory: the run ended before it wrote one")
    kept, dropped = ev.apply_cap(items, MAX_BYTES)
    for it in dropped:
        notes.append("left out %s: over the %d MB the artifact holds" % (ev.screen_name(it["rel"]), MAX_BYTES // 1024 // 1024))
    for it in kept:
        to = os.path.join(dest, "out", it["rel"])
        os.makedirs(os.path.dirname(to), exist_ok=True)
        with open(to, "wb") as f:
            f.write(it["data"])
    # The run's result line, screened; a missing or unreadable one is a note.
    try:
        text = read(result_path).decode("utf-8").strip()
        json.loads(text)
        screened, c, why = ev.screen_text(text)
        if screened is None:
            notes.append("left out the result line: " + why)
        else:
            for k, v in c.items():
                counts[k] = counts.get(k, 0) + v
            with open(os.path.join(dest, "result.json"), "w") as f:
                f.write(screened + "\n")
    except (OSError, UnicodeDecodeError, ValueError):
        notes.append("no readable result line: the run ended before remote-run.sh wrote one")
    lines = ["kept %d files, %d bytes" % (len(kept), sum(it["size"] for it in kept))]
    lines += ["redacted %d (%s)" % (n, rule) for rule, n in sorted(counts.items())]
    lines += notes
    with open(os.path.join(dest, "out", "SCREENED.txt"), "w") as f:
        f.write("\n".join(lines) + "\n")
    print("screen-out: " + "; ".join(lines))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as e:  # never a second failure: the upload goes on with what was kept
        print("screen-out: stopped early (%s)" % type(e).__name__)
        sys.exit(0)
