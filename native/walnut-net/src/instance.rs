//! What this walnut-net is, for a Walnut server that did not start it: the `hello` op (its pid,
//! version, protocol, the SHA-256 of the binary it runs, the config it runs, its lease), the
//! `hold` op, and `running.json` beside its config.
//!
//! Today every Walnut server starts walnut-net with `--exit-on-stdin-eof` and stops it when it
//! shuts down, so each restart of the server (a deploy) dropped every host link for about 8 s
//! (2026-12-11: 15 restarts that day, walnut-net "stopping SIGTERM" 0.1 to 0.2 s after each). A
//! server of the next step starts it with `--lease-secs N` instead: it then outlives the server,
//! and ends by itself once no `hold` came for N seconds (counted while the machine is awake), so
//! one that no server takes over again is never left behind. The next server finds it by its
//! control socket, asks `hello`, and keeps it when it runs the same binary.
//!
//! All of it is dormant without `--lease-secs`: no lease, no `running.json`, and `hello` and
//! `hold` only answer (a server that does not know them never asks).

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::time::Instant;

/// The longest lease a server may ask for.
pub(crate) const LEASE_MAX: Duration = Duration::from_secs(3600);

/// Ends the process unless held: `expired` returns once `secs` passed with no `hold`.
pub(crate) struct Lease {
    secs: Duration,
    last: Mutex<Instant>,
}

impl Lease {
    pub(crate) fn new(secs: Duration) -> Self {
        Lease { secs, last: Mutex::new(Instant::now()) }
    }

    fn last(&self) -> Instant {
        *self.last.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(crate) fn hold(&self) {
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
    }

    pub(crate) fn secs(&self) -> Duration {
        self.secs
    }

    /// How long until it ends without another hold.
    pub(crate) fn left(&self) -> Duration {
        (self.last() + self.secs).saturating_duration_since(Instant::now())
    }

    /// Returns once the lease ran out (tokio's clock, which stops while the machine sleeps, so a
    /// sleep never uses it up).
    pub(crate) async fn expired(&self) {
        loop {
            let end = self.last() + self.secs;
            tokio::time::sleep_until(end).await;
            if self.last() + self.secs <= Instant::now() {
                return;
            }
        }
    }
}

/// This process: set once by `run`.
pub(crate) struct Instance {
    pub pid: u32,
    pub started_at_ms: u64,
    pub binary_path: Option<String>,
    /// With a lease only (None without one, or when the file could not be read: never "the same").
    pub binary_sha256: Option<String>,
    pub config_path: PathBuf,
    /// SHA-256 of the config text it runs (the one it started on, then each reload it took).
    config_sha256: Mutex<Option<String>>,
    pub lease: Option<Lease>,
}

static INSTANCE: OnceLock<Instance> = OnceLock::new();

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// SHA-256 of a file, read in pieces (the binary is about 10 MB).
pub(crate) fn file_sha256(path: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex(&h.finalize()))
}

pub(crate) fn text_sha256(text: &[u8]) -> String {
    hex(&Sha256::digest(text))
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Records this process (once). With a lease the binary is hashed (off the async workers), what a
/// later server compares with its own; without one nothing is read, so today's start is not slowed.
pub(crate) async fn init(config_path: &Path, config_text: &[u8], lease: Option<Duration>) -> &'static Instance {
    let exe = std::env::current_exe().ok();
    let hashed = match (&exe, lease) {
        (Some(p), Some(_)) => {
            let p = p.clone();
            tokio::task::spawn_blocking(move || file_sha256(&p).ok()).await.ok().flatten()
        }
        _ => None,
    };
    let config_sha256 = Some(text_sha256(config_text));
    INSTANCE.get_or_init(|| Instance {
        pid: std::process::id(),
        started_at_ms: now_ms(),
        binary_path: exe.map(|p| p.display().to_string()),
        binary_sha256: hashed,
        config_path: config_path.to_path_buf(),
        config_sha256: Mutex::new(config_sha256),
        lease: lease.map(Lease::new),
    })
}

pub(crate) fn get() -> Option<&'static Instance> {
    INSTANCE.get()
}

impl Instance {
    /// The config text it runs now (after a reload it took).
    pub(crate) fn ran_config(&self, text: &[u8]) {
        *self.config_sha256.lock().unwrap_or_else(|e| e.into_inner()) = Some(text_sha256(text));
    }

    fn lease_json(&self) -> Value {
        match &self.lease {
            Some(l) => json!({"secs": l.secs().as_secs(), "leftMs": l.left().as_millis() as u64}),
            None => Value::Null,
        }
    }

    /// What `running.json` holds: how a server that did not start this one knows it.
    pub(crate) fn running_json(&self, control: &Path, protocol: u32) -> Value {
        json!({
            "pid": self.pid,
            "startedAt": self.started_at_ms,
            "version": env!("CARGO_PKG_VERSION"),
            "protocol": protocol,
            "binary": {"path": self.binary_path, "sha256": self.binary_sha256},
            "config": self.config_path.display().to_string(),
            "control": control.display().to_string(),
            "leaseSecs": self.lease.as_ref().map(|l| l.secs().as_secs()),
        })
    }
}

/// `{"op":"hello"}`: what this walnut-net is. Answers in a test with no instance too.
pub(crate) fn hello_json(protocol: u32) -> Value {
    let mut v = json!({"ok": true, "version": env!("CARGO_PKG_VERSION"), "protocol": protocol, "pid": std::process::id()});
    if let Some(i) = get() {
        v["startedAt"] = json!(i.started_at_ms);
        v["binary"] = json!({"path": i.binary_path, "sha256": i.binary_sha256});
        v["configSha256"] = json!(*i.config_sha256.lock().unwrap_or_else(|e| e.into_inner()));
        v["lease"] = i.lease_json();
    } else {
        v["binary"] = Value::Null;
        v["lease"] = Value::Null;
    }
    v
}

/// `{"op":"hold"}`: the lease starts over. Without one it only says so (`lease: null`).
pub(crate) fn hold_json() -> Value {
    match get().and_then(|i| i.lease.as_ref().map(|l| (i, l))) {
        Some((i, l)) => {
            l.hold();
            json!({"ok": true, "lease": i.lease_json()})
        }
        None => json!({"ok": true, "lease": Value::Null}),
    }
}

/// `running.json`, next to the config.
pub(crate) fn running_file(config_path: &Path) -> PathBuf {
    config_path.parent().map(|d| d.join("running.json")).unwrap_or_else(|| PathBuf::from("running.json"))
}

/// Written whole (a temp file renamed), 0600.
pub(crate) fn write_running(file: &Path, v: &Value) -> std::io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    let tmp = file.with_extension(format!("json.tmp-{}", std::process::id()));
    {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(&tmp)?;
        f.write_all(format!("{v}\n").as_bytes())?;
    }
    std::fs::rename(&tmp, file)
}

/// Removes `running.json` only while it still names this process (never a successor's).
pub(crate) fn remove_running(file: &Path, pid: u32) {
    let ours = std::fs::read_to_string(file)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .is_some_and(|v| v["pid"].as_u64() == Some(pid as u64));
    if ours {
        let _ = std::fs::remove_file(file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn a_lease_ends_once_no_hold_came_for_its_length_and_a_hold_starts_it_over() {
        let l = Lease::new(Duration::from_secs(10));
        let t0 = Instant::now();
        // Held at 6 s and 12 s: it ends 10 s after the last hold.
        let held = async {
            tokio::time::sleep(Duration::from_secs(6)).await;
            l.hold();
            tokio::time::sleep(Duration::from_secs(6)).await;
            l.hold();
        };
        tokio::join!(held, l.expired());
        assert_eq!(t0.elapsed(), Duration::from_secs(22));
        assert_eq!(l.left(), Duration::ZERO);
    }

    #[test]
    fn running_json_is_removed_only_while_it_names_this_process() {
        let dir = std::env::temp_dir().join(format!("walnut-net-run-{}-{}", std::process::id(), rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = running_file(&dir.join("config.json"));
        assert_eq!(file, dir.join("running.json"));
        write_running(&file, &json!({"pid": 1})).unwrap();
        remove_running(&file, 2);
        assert!(file.exists(), "a successor's file stays");
        remove_running(&file, 1);
        assert!(!file.exists());
        use std::os::unix::fs::PermissionsExt;
        write_running(&file, &json!({"pid": 3})).unwrap();
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
