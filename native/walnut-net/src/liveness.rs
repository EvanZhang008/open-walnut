//! Whether a daemon connection still hears its peer.
//!
//! QUIC closes a connection only after 30 s with nothing received (noq's max idle timeout, which
//! the relay path matches), and until then it reads as open: a stream opens without a round
//! trip. On 2026-12-11, on a commuter shuttle's Wi-Fi (round trips of 1.1 to 1.45 s through the
//! relay, upstream outages of 7 to 28 s), the Mac's walnut-net reported a dead connection as
//! linked for about 30 s three times, and each Walnut dial put on it hung its full 30 s.
//!
//! So each daemon connection is watched for packets from its peer: the one that dials sends a
//! keep-alive after DAEMON_KEEP_ALIVE without hearing anything (QUIC's PING, which the peer
//! acknowledges at once), so on a healthy idle path something arrives at least every keep-alive
//! plus a round trip. A connection that has heard nothing for `quiet_bound(rtt, keep_alive)` is
//! quiet: its status says `live: false` and a new stream is not put on it (node.rs `connection`).
//! Nothing is closed for being quiet, so a slow path that is only late never loses a stream; the
//! bound leaves room for a lost keep-alive and its retransmission (one probe timeout, srtt + 4
//! rttvar, up to about three round trips on a jittery path) on top of the round trip itself.
//! The side that accepted a connection may be reached by an older walnut-net that keeps iroh's
//! 5 s keep-alive, so its bound counts on that one (ACCEPTED_KEEP_ALIVE).
//!
//! Only what arrives is measured: a path whose uplink alone died while the peer still sends goes
//! on reading as live until the peer's own retransmissions back off past the bound.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use iroh::EndpointId;
use iroh::endpoint::Connection;
use serde_json::json;

use crate::log;

/// How long a daemon connection this host dialled stays silent before it sends a keep-alive (iroh's
/// own default is 5 s, so a dead peer was seen no sooner than that plus a round trip).
pub(crate) const DAEMON_KEEP_ALIVE: Duration = Duration::from_secs(1);
/// The keep-alive a dialler older than 0.3.3 sends: iroh's own (HEARTBEAT_INTERVAL); a newer one
/// sends DAEMON_KEEP_ALIVE.
#[cfg(test)]
pub(crate) const OLDER_KEEP_ALIVE: Duration = Duration::from_secs(5);
/// What an accepted connection's bound counts on in place of a keep-alive: an older dialler's,
/// plus a second, so a connection heard every 5 s exactly is never at its bound.
pub(crate) const ACCEPTED_KEEP_ALIVE: Duration = Duration::from_secs(6);
/// No connection counts as quiet sooner than this, however short its round trip.
pub(crate) const QUIET_FLOOR: Duration = Duration::from_secs(4);
/// The round trips a quiet connection waits beyond its keep-alive: the PING's own, and a lost
/// one's retransmission (a probe timeout of srtt + 4 rttvar, about three round trips when the
/// round trip varies by half its size).
const QUIET_RTTS: u32 = 4;
/// A round trip estimate beyond this (a path frozen mid-transfer) does not stretch the bound
/// further: the longest bound stays under QUIC's 30 s idle timeout.
const RTT_CAP: Duration = Duration::from_secs(6);
/// How often each watched connection is looked at.
pub(crate) const LOOK_EVERY: Duration = Duration::from_millis(250);

/// How long a connection on a path with this round trip, whose peer is heard at least every
/// `keep_alive` when idle, may hear nothing and still count as live.
pub(crate) fn quiet_bound(rtt: Duration, keep_alive: Duration) -> Duration {
    QUIET_FLOOR.max(keep_alive + rtt.min(RTT_CAP) * QUIET_RTTS)
}

struct Heard {
    /// Datagrams received on the connection when it was last looked at.
    rx: u64,
    /// When that count last grew.
    at: Instant,
    /// The last look found it quiet (for the one log line each way).
    quiet: bool,
    /// The keep-alive its bound counts on.
    keep_alive: Duration,
}

/// Every watched connection, by its stable id (the address of the connection's shared state, so two
/// live connections never share one; an entry goes before its connection is dropped).
static HEARD: LazyLock<Mutex<HashMap<usize, Heard>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn heard_map() -> std::sync::MutexGuard<'static, HashMap<usize, Heard>> {
    HEARD.lock().unwrap_or_else(|e| e.into_inner())
}

fn rx_of(conn: &Connection) -> u64 {
    conn.stats().udp_rx.datagrams
}

/// The selected path's round trip, else the longest of the open paths' (a path being replaced).
pub(crate) fn rtt_of(conn: &Connection) -> Duration {
    let paths = conn.paths();
    if let Some(p) = paths.iter().find(|p| p.is_selected()) {
        return p.rtt();
    }
    paths.iter().map(|p| p.rtt()).max().unwrap_or_default()
}

/// What a look at a connection found.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Quiet {
    /// Since a packet last arrived from the peer.
    pub quiet: Duration,
    /// How long it may be before the connection counts as quiet.
    pub bound: Duration,
}

impl Quiet {
    pub(crate) fn live(&self) -> bool {
        self.quiet <= self.bound
    }
}

/// Looks at `conn` now (the count is read, so a packet that arrived since the last look counts).
/// None for a connection that is not watched (not a daemon connection, or closed).
pub(crate) fn look(conn: &Connection) -> Option<Quiet> {
    let rx = rx_of(conn);
    let now = Instant::now();
    let mut map = heard_map();
    let h = map.get_mut(&conn.stable_id())?;
    // Only growth is hearing: a path dropped from the stats can make the total fall.
    if rx > h.rx {
        h.at = now;
    }
    h.rx = rx;
    Some(Quiet { quiet: now.saturating_duration_since(h.at), bound: quiet_bound(rtt_of(conn), h.keep_alive) })
}

/// Whether `conn` has been quiet past its bound (a connection not watched never is).
pub(crate) fn is_quiet(conn: &Connection) -> bool {
    look(conn).is_some_and(|q| !q.live())
}

/// Watches a daemon connection until it closes: one log line when it goes quiet, one when it is
/// heard again. `side` is "client" for one this host dialled (it sends DAEMON_KEEP_ALIVE), else
/// "server" (ACCEPTED_KEEP_ALIVE).
pub(crate) fn watch(conn: Connection, peer: EndpointId, side: &'static str) {
    let id = conn.stable_id();
    let keep_alive = if side == "client" { DAEMON_KEEP_ALIVE } else { ACCEPTED_KEEP_ALIVE };
    heard_map().insert(id, Heard { rx: rx_of(&conn), at: Instant::now(), quiet: false, keep_alive });
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(LOOK_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = conn.closed() => break,
                _ = tick.tick() => {}
            }
            let Some(q) = look(&conn) else { break };
            let was = {
                let mut map = heard_map();
                let Some(h) = map.get_mut(&id) else { break };
                std::mem::replace(&mut h.quiet, !q.live())
            };
            if was != !q.live() {
                let fields = json!({"peer": peer.to_string(), "side": side, "conn": id, "quietMs": q.quiet.as_millis() as u64, "boundMs": q.bound.as_millis() as u64});
                if q.live() {
                    log::info("a quiet connection to a member is heard again", fields);
                } else {
                    log::warn("a connection to a member went quiet: a new stream goes on a fresh one", fields);
                }
            }
        }
        heard_map().remove(&id);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2026-12-11, a shuttle's Wi-Fi: Walnut's own probe gave up after 3.0 to 3.4 s on a relay path
    /// whose round trip was 1.1 to 1.45 s, and closed links walnut-net kept. The bound here is a few
    /// seconds on that path, and it leaves room for a lost keep-alive and its retransmission.
    #[test]
    fn the_quiet_bound_follows_the_round_trip_with_room_for_a_lost_keep_alive() {
        let ms = Duration::from_millis;
        let bound = |rtt| quiet_bound(rtt, DAEMON_KEEP_ALIVE);
        // A short path is never judged sooner than the floor.
        assert_eq!(bound(ms(0)), QUIET_FLOOR);
        assert_eq!(bound(ms(175)), QUIET_FLOOR);
        // The shuttle: 1.45 s round trips, judged in under 7 s (QUIC's idle timeout took 30).
        let shuttle = bound(ms(1450));
        assert!(shuttle >= ms(6000) && shuttle <= ms(7000), "shuttle bound {shuttle:?}");
        // A healthy idle path hears something every keep-alive plus a round trip. With one PING
        // lost it waits a probe timeout more: srtt + 4 rttvar + max_ack_delay, here with a round
        // trip that varies by a third of itself (review 2026-12-11: 1.45 s +- 0.5 s). Neither is quiet.
        for rtt in [ms(50), ms(243), ms(1108), ms(1450), ms(3500)] {
            let healthy = DAEMON_KEEP_ALIVE + rtt;
            let pto = rtt + rtt * 4 / 3 + ms(25);
            let one_lost = DAEMON_KEEP_ALIVE + pto + rtt;
            assert!(healthy < bound(rtt), "rtt {rtt:?}: a healthy gap is live");
            assert!(one_lost <= bound(rtt), "rtt {rtt:?}: a gap with one lost keep-alive is live ({one_lost:?} > {:?})", bound(rtt));
        }
        // An accepted connection whose dialler is older (iroh's 5 s keep-alive) is not quiet
        // between two of its keep-alives, with half a second of jitter, at any round trip.
        for rtt in [ms(0), ms(50), ms(1450)] {
            assert!(OLDER_KEEP_ALIVE + rtt + ms(500) < quiet_bound(rtt, ACCEPTED_KEEP_ALIVE), "rtt {rtt:?}");
        }
        // A path whose estimate froze mid-transfer does not wait forever.
        assert_eq!(bound(Duration::from_secs(60)), DAEMON_KEEP_ALIVE + RTT_CAP * QUIET_RTTS);
        assert!(bound(ms(1450)) < Duration::from_secs(30) / 4);
    }
}
