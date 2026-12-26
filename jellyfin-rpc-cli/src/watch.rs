//! "Watch with me": asks the watch helper whether a SyncPlay group is open, so friends
//! can join it from a Discord button. Runs on its own thread, so a slow or missing
//! helper never delays presence updates; the button just goes away.

use jellyfin_rpc::{Button, WatchParty};
use log::{info, warn};
use reqwest::blocking::Client;
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const POLL_INTERVAL: Duration = Duration::from_secs(5);
const TIMEOUT: Duration = Duration::from_secs(3);
const BUTTON_LABEL: &str = "Watch with me";
/// Discord rejects the whole status if a button's link is longer than this.
const MAX_URL_CHARS: usize = 512;

/// Resolved `watch_together` section of the config.
pub struct WatchConfig {
    status_url: String,
    secret: String,
}

impl WatchConfig {
    pub fn new(helper: &str, secret: &str) -> Result<Self, String> {
        if !helper.starts_with("http://") && !helper.starts_with("https://") {
            return Err("watch_together.helper must start with http:// or https://".to_string());
        }
        if secret.trim().is_empty() {
            return Err("watch_together.secret is empty".to_string());
        }
        Ok(Self {
            status_url: format!("{}/status", helper.trim_end_matches('/')),
            secret: secret.trim().to_string(),
        })
    }
}

/// The helper's answer to `GET /status`.
#[derive(Deserialize)]
struct Status {
    active: bool,
    url: Option<String>,
    guests: u32,
}

/// The latest answer from the helper.
pub struct Watcher {
    party: Arc<Mutex<Option<WatchParty>>>,
}

impl Watcher {
    pub fn party(&self) -> Option<WatchParty> {
        let party = self.party.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        party.clone()
    }
}

pub fn spawn_watcher(config: WatchConfig) -> Watcher {
    let party = Arc::new(Mutex::new(None));
    let shared = Arc::clone(&party);
    thread::spawn(move || {
        let client = match Client::builder().timeout(TIMEOUT).build() {
            Ok(client) => client,
            Err(err) => return warn!("Could not set up the watch helper client: {}", err),
        };
        let mut reachable = true;
        loop {
            let latest = fetch_party(&client, &config);
            // Logged only when it changes, not on every poll.
            match &latest {
                Err(err) if reachable => warn!("Watch helper problem, hiding the button: {}", err),
                Ok(_) if !reachable => info!("Watch helper is back"),
                _ => {}
            }
            reachable = latest.is_ok();
            *shared.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) =
                latest.unwrap_or(None);
            thread::sleep(POLL_INTERVAL);
        }
    });
    Watcher { party }
}

fn fetch_party(client: &Client, config: &WatchConfig) -> Result<Option<WatchParty>, String> {
    let response = client
        .get(&config.status_url)
        .bearer_auth(&config.secret)
        .send()
        .and_then(|response| response.error_for_status())
        .and_then(|response| response.text())
        .map_err(|err| err.to_string())?;
    parse_status(&response)
}

fn parse_status(body: &str) -> Result<Option<WatchParty>, String> {
    let status: Status =
        serde_json::from_str(body).map_err(|err| format!("unreadable status: {err}"))?;
    if !status.active {
        return Ok(None);
    }
    let url = status.url.ok_or("status is active but has no link")?;
    if !url.starts_with("https://") || url.chars().count() > MAX_URL_CHARS {
        return Err("the link is not an https:// address Discord accepts".to_string());
    }
    Ok(Some(WatchParty {
        button: Button::new(BUTTON_LABEL.to_string(), url),
        guests: status.guests,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    /// Answers one request like the helper does: the status with the right secret, else 401.
    fn helper_stub() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request: Vec<String> = BufReader::new(stream.try_clone().unwrap())
                .lines()
                .map(|line| line.unwrap())
                .take_while(|line| !line.is_empty())
                .collect();
            let authorized = request
                .iter()
                .any(|line| line.eq_ignore_ascii_case("authorization: bearer right"));
            let (code, body) = if authorized && request[0].starts_with("GET /status ") {
                ("200 OK", r#"{"active": true, "url": "https://pi.example/watch/abc", "guests": 1}"#)
            } else {
                ("401 Unauthorized", "")
            };
            write!(
                stream,
                "HTTP/1.1 {code}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
        });
        address
    }

    fn fetch(helper: &str, secret: &str) -> Result<Option<WatchParty>, String> {
        fetch_party(&Client::new(), &WatchConfig::new(helper, secret).unwrap())
    }

    #[test]
    fn open_group_gives_a_button_and_guest_count() {
        let party = fetch(&helper_stub(), "right").unwrap().unwrap();
        assert_eq!(party.button.name, "Watch with me");
        assert_eq!(party.button.url, "https://pi.example/watch/abc");
        assert_eq!(party.guests, 1);
    }

    #[test]
    fn wrong_secret_is_an_error_that_does_not_reveal_it() {
        let err = fetch(&helper_stub(), "wrong-secret").unwrap_err();
        assert!(err.contains("401"), "{err}");
        assert!(!err.contains("wrong-secret"), "{err}");
    }

    #[test]
    fn unreachable_helper_is_an_error() {
        let unused = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        assert!(fetch(&format!("http://{unused}"), "right").is_err());
    }

    #[test]
    fn closed_group_means_no_button() {
        let body = r#"{"active": false, "url": null, "guests": 0}"#;
        assert_eq!(parse_status(body), Ok(None));
    }

    #[test]
    fn links_discord_would_reject_are_errors() {
        let status = |url: &str| format!(r#"{{"active": true, "url": "{url}", "guests": 0}}"#);
        assert!(parse_status(&status("http://pi/watch/abc")).is_err());
        assert!(parse_status(&status(&format!("https://pi/{}", "a".repeat(600)))).is_err());
        assert!(parse_status(r#"{"active": true, "url": null, "guests": 0}"#).is_err());
        assert!(parse_status("not json").is_err());
    }

    #[test]
    fn config_needs_an_address_and_a_secret() {
        assert!(WatchConfig::new("pi24:8098", "secret").is_err());
        assert!(WatchConfig::new("http://pi24:8098", " ").is_err());
        let config = WatchConfig::new("http://pi24:8098/", "secret").unwrap();
        assert_eq!(config.status_url, "http://pi24:8098/status");
    }
}
