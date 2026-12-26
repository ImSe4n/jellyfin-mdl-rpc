//! Looks up the MyDramaList rating of whatever is playing, via `mdl_fetch lookup`.
//! Each title is fetched once on a background thread and cached, so presence updates
//! never wait on MDL and MDL sees one request per title rather than one per tick.

use super::Fetcher;
use jellyfin_rpc::NowPlaying;
use log::{info, warn};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

/// A failed lookup (network, Cloudflare) is tried again after this long.
pub const RETRY_AFTER: Duration = Duration::from_secs(10 * 60);

/// One MDL search result, as printed by `mdl_fetch lookup`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct TitleRating {
    pub title: String,
    pub url: String,
    /// e.g. "Korean Drama", "Chinese Movie"
    pub kind: String,
    pub year: i64,
    pub score: Option<f64>,
    pub rank: Option<u32>,
}

#[derive(Debug, Clone, PartialEq)]
enum Entry {
    Pending,
    /// `None` means MDL has no confident match for this title.
    Done(Option<TitleRating>),
    Failed(Instant),
}

#[derive(Clone)]
pub struct Lookups {
    fetcher: Fetcher,
    entries: Arc<Mutex<HashMap<NowPlaying, Entry>>>,
}

impl Lookups {
    pub fn new(fetcher: Fetcher) -> Self {
        Self {
            fetcher,
            entries: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// The cached rating for `playing`. The first call for a title starts a background
    /// lookup and returns `None`; later calls return its result once it lands.
    pub fn rating(&self, playing: &NowPlaying) -> Option<TitleRating> {
        let mut entries = self.lock();
        match entries.get(playing) {
            Some(Entry::Done(rating)) => return rating.clone(),
            entry if !needs_lookup(entry, Instant::now()) => return None,
            _ => {}
        }
        entries.insert(playing.clone(), Entry::Pending);
        drop(entries);

        let lookups = self.clone();
        let playing = playing.clone();
        thread::spawn(move || {
            let entry = match lookups.run(&playing) {
                Ok(rating) => {
                    match &rating {
                        Some(found) => {
                            info!("MyDramaList match for {}: {}", playing.title, found.url)
                        }
                        None => info!("No MyDramaList match for {}", playing.title),
                    }
                    Entry::Done(rating)
                }
                Err(err) => {
                    warn!("MyDramaList lookup for {} failed: {}", playing.title, err);
                    Entry::Failed(Instant::now())
                }
            };
            lookups.lock().insert(playing, entry);
        });
        None
    }

    fn run(&self, playing: &NowPlaying) -> Result<Option<TitleRating>, String> {
        let year = playing.year.map_or("-".to_string(), |year| year.to_string());
        let output = self
            .fetcher
            .command()
            .arg("lookup")
            .arg(&playing.title)
            .arg(year)
            .output()
            .map_err(|err| format!("could not run {}: {}", self.fetcher.program(), err))?;
        if !output.status.success() {
            return Err(format!(
                "{}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        parse_output(&String::from_utf8_lossy(&output.stdout))
    }

    /// A panic in a lookup thread must not take presence down with it.
    fn lock(&self) -> MutexGuard<'_, HashMap<NowPlaying, Entry>> {
        self.entries.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn needs_lookup(entry: Option<&Entry>, now: Instant) -> bool {
    match entry {
        None => true,
        Some(Entry::Pending | Entry::Done(_)) => false,
        Some(Entry::Failed(at)) => now.duration_since(*at) >= RETRY_AFTER,
    }
}

fn parse_output(stdout: &str) -> Result<Option<TitleRating>, String> {
    serde_json::from_str(stdout.trim()).map_err(|err| format!("unreadable lookup output: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_match() {
        let rating = parse_output(
            r#"{"title": "Go Ahead", "url": "https://mydramalist.com/40911-go-ahead",
                "kind": "Chinese Drama", "year": 2020, "score": 8.8, "rank": 137}"#,
        )
        .unwrap()
        .unwrap();
        assert_eq!(rating.score, Some(8.8));
        assert_eq!(rating.rank, Some(137));
    }

    #[test]
    fn null_means_no_match() {
        assert_eq!(parse_output("null\n"), Ok(None));
    }

    #[test]
    fn garbage_is_an_error() {
        assert!(parse_output("mdl_fetch lookup failed").is_err());
    }

    #[test]
    fn looks_up_new_titles_only() {
        let now = Instant::now();
        assert!(needs_lookup(None, now));
        assert!(!needs_lookup(Some(&Entry::Pending), now));
        assert!(!needs_lookup(Some(&Entry::Done(None)), now));
    }

    #[test]
    fn retries_failures_after_a_while() {
        let failed_at = Instant::now();
        let failed = Entry::Failed(failed_at);
        assert!(!needs_lookup(Some(&failed), failed_at + Duration::from_secs(60)));
        assert!(needs_lookup(Some(&failed), failed_at + RETRY_AFTER));
    }
}
