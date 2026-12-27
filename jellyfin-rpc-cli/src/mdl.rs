//! MyDramaList profile cards: refreshes the stats written by `mdl_fetch.py` and
//! decides when to show a card instead of the now-playing card.
//!
//! Read-only. Nothing here writes to MyDramaList.

use log::{info, warn};
use std::thread;
use std::time::{Duration, Instant};

mod cards;
pub mod fetcher;
mod lookup;
pub use cards::{load_stats, profile_cards, title_button};
pub use fetcher::Fetcher;
pub use lookup::{Lookups, TitleRating};

/// Presence is pushed every loop tick anyway, so this only guards against a card
/// flickering past before anyone can read it.
pub const MIN_SWITCH_SECONDS: u64 = 5;
pub const DEFAULT_SWITCH_SECONDS: u64 = 30;
/// MDL is behind Cloudflare; fetching rarely keeps us well clear of any blocking.
pub const MIN_REFRESH_HOURS: f64 = 0.5;
pub const DEFAULT_REFRESH_HOURS: f64 = 6.0;
/// Waits after the first, second and later failed fetches in a row.
const RETRY_MINUTES: [u64; 3] = [5, 15, 30];

/// Resolved `mdl` section of the config.
#[derive(Debug, Clone, PartialEq)]
pub struct MdlConfig {
    pub username: String,
    pub fetcher: Fetcher,
    pub stats_file: String,
    pub switch_interval: Duration,
    pub refresh_interval: Duration,
}

/// MDL usernames are letters, digits and `_ . -`; anything else is a config mistake.
pub fn is_valid_username(username: &str) -> bool {
    !username.is_empty()
        && username.len() <= 64
        && username
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// Counts how many intervals the current playback has been running. Each step is
/// one card; `card_for_step` turns it into the card to show. Resets to step 0 (the
/// media card) when playback stops.
pub struct Rotation {
    interval: Duration,
    step: usize,
    since: Option<Instant>,
}

impl Rotation {
    pub fn new(interval: Duration) -> Self {
        Self {
            interval,
            step: 0,
            since: None,
        }
    }

    pub fn update(&mut self, now: Instant, playing: bool) -> usize {
        if !playing {
            self.step = 0;
            self.since = None;
            return self.step;
        }

        let since = *self.since.get_or_insert(now);
        if now.duration_since(since) >= self.interval {
            self.step += 1;
            self.since = Some(now);
        }
        self.step
    }
}

/// Cycles the media card and every profile card in turn: media, card 1, card 2, ...,
/// card n, media, card 1, ... `None` means the media card; `Some(i)` is profile card `i`.
pub fn card_for_step(step: usize, card_count: usize) -> Option<usize> {
    match step % (card_count + 1) {
        0 => None,
        position => Some(position - 1),
    }
}

/// Runs `mdl_fetch.py` now and then every `refresh_interval`, on a background thread
/// so a slow fetch never delays presence updates. Failed fetches are retried sooner.
pub fn spawn_refresher(config: MdlConfig) {
    thread::spawn(move || {
        let mut failures: u32 = 0;
        loop {
            failures = if run_fetch(&config) {
                0
            } else {
                failures.saturating_add(1)
            };
            let wait = next_refresh(failures, config.refresh_interval);
            if failures > 0 {
                warn!(
                    "Retrying the MyDramaList fetch in {} minutes",
                    wait.as_secs() / 60
                );
            }
            thread::sleep(wait);
        }
    });
}

/// How long to wait before the next fetch, after `failures` failed fetches in a row.
/// A retry is never later than the `normal` refresh would have been.
fn next_refresh(failures: u32, normal: Duration) -> Duration {
    let minutes = match failures {
        0 => return normal,
        1 => RETRY_MINUTES[0],
        2 => RETRY_MINUTES[1],
        _ => RETRY_MINUTES[2],
    };
    normal.min(Duration::from_secs(minutes * 60))
}

/// Fetches once and returns whether it succeeded.
fn run_fetch(config: &MdlConfig) -> bool {
    let mut command = config.fetcher.command();
    command.arg(&config.username).arg(&config.stats_file);

    match command.output() {
        Ok(output) if output.status.success() => {
            info!(
                "MyDramaList stats refreshed: {}",
                String::from_utf8_lossy(&output.stdout).trim()
            );
            return true;
        }
        Ok(output) => warn!(
            "MyDramaList fetch failed ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ),
        Err(err) => warn!(
            "Could not run MyDramaList fetcher {}: {}",
            config.fetcher.program(),
            err
        ),
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn username_validation() {
        assert!(is_valid_username("ExampleUser"));
        assert!(is_valid_username("a.b_c-d"));
        for bad in ["", "../x", "a b", "a/b", "a?b"] {
            assert!(!is_valid_username(bad), "{bad:?} should be rejected");
        }
    }

    #[test]
    fn rotation_steps_once_per_interval() {
        let interval = Duration::from_secs(30);
        let mut rotation = Rotation::new(interval);
        let start = Instant::now();

        assert_eq!(rotation.update(start, true), 0);
        assert_eq!(rotation.update(start + Duration::from_secs(29), true), 0);
        assert_eq!(rotation.update(start + interval, true), 1);
        assert_eq!(rotation.update(start + interval * 2, true), 2);
    }

    #[test]
    fn rotation_resets_to_media_when_playback_stops() {
        let interval = Duration::from_secs(30);
        let mut rotation = Rotation::new(interval);
        let start = Instant::now();

        rotation.update(start, true);
        assert_eq!(rotation.update(start + interval, true), 1);
        assert_eq!(rotation.update(start + interval, false), 0);
        // New playback starts on the media card again, for a full interval.
        let resumed = start + interval * 3;
        assert_eq!(rotation.update(resumed, true), 0);
        assert_eq!(rotation.update(resumed + Duration::from_secs(29), true), 0);
        assert_eq!(rotation.update(resumed + interval, true), 1);
    }

    #[test]
    fn every_profile_card_shows_before_the_media_card_returns() {
        let cards: Vec<Option<usize>> = (0..8).map(|step| card_for_step(step, 3)).collect();
        assert_eq!(
            cards,
            [None, Some(0), Some(1), Some(2), None, Some(0), Some(1), Some(2)]
        );
    }

    #[test]
    fn failed_fetches_retry_after_5_15_then_30_minutes() {
        let normal = Duration::from_secs(6 * 3600);
        let minutes: Vec<u64> = (0..6)
            .map(|n| next_refresh(n, normal).as_secs() / 60)
            .collect();
        assert_eq!(minutes, [360, 5, 15, 30, 30, 30]);
    }

    #[test]
    fn retry_is_never_longer_than_the_normal_interval() {
        let normal = Duration::from_secs(20 * 60);
        assert_eq!(next_refresh(3, normal), normal);
    }

    #[test]
    fn no_profile_cards_means_media_only() {
        assert!((0..4).all(|step| card_for_step(step, 0).is_none()));
    }
}
