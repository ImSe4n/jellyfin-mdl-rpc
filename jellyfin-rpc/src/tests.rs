use crate::ClientBuilder;

#[test]
fn build_client_error() {
    let client = ClientBuilder::new().build();

    if let Ok(_) = client {
        panic!("client was constructed even though required values are missing!");
    }
}

#[test]
fn invalid_url() {
    let mut builder = ClientBuilder::new();
    builder
        .api_key("a1b2c3d4")
        .username("test")
        .url("url_without_base.com");

    let client = builder.build();

    if let Ok(_) = client {
        panic!("client constructed without a valid url!")
    }
}

#[test]
fn profile_card_reuses_media_image_time_bar_and_paused_badge() {
    use crate::{Button, Client, ProfileCard};
    use discord_rich_presence::activity::{Assets, Timestamps};

    let card = ProfileCard {
        details: "MyDramaList · ExampleUser".to_string(),
        state: "43 completed · 1 watching · 56 planned".to_string(),
        image_text: Some("728 episodes".to_string()),
        buttons: vec![
            Button::new("MDL Profile".to_string(), "https://example.com/p".to_string()),
            Button::new("Watchlist".to_string(), "https://example.com/l".to_string()),
        ],
    };
    let media_assets = Assets::new()
        .large_image("https://i.imgur.com/poster.jpeg")
        .large_text("Episode title")
        .small_image("https://i.imgur.com/wlHSvYy.png")
        .small_text("Paused");
    let media_timestamps = Timestamps::new().start(100).end(200);

    let activity = Client::profile_card_activity(&card, media_assets, media_timestamps, None);
    let json = serde_json::to_value(&activity).unwrap();

    assert_eq!(json["details"], "MyDramaList · ExampleUser");
    assert_eq!(json["state"], "43 completed · 1 watching · 56 planned");
    assert_eq!(json["assets"]["large_image"], "https://i.imgur.com/poster.jpeg");
    assert_eq!(json["assets"]["large_text"], "728 episodes");
    assert_eq!(json["assets"]["small_text"], "Paused");
    assert_eq!(json["timestamps"]["start"], 100);
    assert_eq!(json["timestamps"]["end"], 200);
    assert_eq!(json["buttons"].as_array().unwrap().len(), 2);
}

#[test]
fn untimed_start_keeps_running_for_same_item_and_state() {
    use crate::untimed_start;

    let first = untimed_start(None, "item:paused".to_string(), 100);
    assert_eq!(first, ("item:paused".to_string(), 100));

    let same = untimed_start(Some(first), "item:paused".to_string(), 150);
    assert_eq!(same.1, 100);

    let other = untimed_start(Some(same), "other:paused".to_string(), 200);
    assert_eq!(other.1, 200);
}

fn item(json: serde_json::Value) -> crate::jellyfin::NowPlayingItem {
    serde_json::from_value(json).unwrap()
}

#[test]
fn now_playing_episode_uses_series_name() {
    let playing = crate::NowPlaying::from_item(&item(serde_json::json!({
        "Name": "Episode 3", "Type": "Episode", "Id": "1",
        "SeriesName": "Twenty-Five Twenty-One", "ProductionYear": 2022
    })));
    assert_eq!(
        playing,
        Some(crate::NowPlaying {
            title: "Twenty-Five Twenty-One".to_string(),
            year: Some(2022),
        })
    );
}

#[test]
fn now_playing_movie_uses_its_name() {
    let playing = crate::NowPlaying::from_item(&item(serde_json::json!({
        "Name": "Love Tech", "Type": "Movie", "Id": "1"
    })));
    assert_eq!(
        playing,
        Some(crate::NowPlaying {
            title: "Love Tech".to_string(),
            year: None,
        })
    );
}

#[test]
fn now_playing_is_none_for_music_and_unnamed_series() {
    let music = item(serde_json::json!({ "Name": "Song", "Type": "Audio", "Id": "1" }));
    assert_eq!(crate::NowPlaying::from_item(&music), None);
    let unnamed = item(serde_json::json!({ "Name": "Episode 1", "Type": "Episode", "Id": "1" }));
    assert_eq!(crate::NowPlaying::from_item(&unnamed), None);
}

/// Serves `sessions` for `GET /Sessions` and `[]` for everything else, or a server
/// error for everything else when `libraries_fail` is set.
fn jellyfin_stub(sessions: serde_json::Value, libraries_fail: bool) -> String {
    use std::io::{BufRead, BufReader, Write};

    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());

    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            reader.read_line(&mut request_line).unwrap();
            // Drain the headers so closing the socket doesn't reset the connection.
            let mut header = String::new();
            while reader.read_line(&mut header).unwrap() > 2 {
                header.clear();
            }

            let (status, body) = if request_line.starts_with("GET /Sessions ") {
                ("200 OK", sessions.to_string())
            } else if libraries_fail {
                ("500 Internal Server Error", String::new())
            } else {
                ("200 OK", "[]".to_string())
            };
            write!(
                stream,
                "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                status,
                body.len(),
                body
            )
            .unwrap();
        }
    });

    url
}

#[test]
fn blacklisted_title_reads_as_nothing_playing() {
    let url = jellyfin_stub(
        serde_json::json!([{
            "UserName": "test",
            "NowPlayingItem": { "Name": "Hidden", "Type": "Movie", "Id": "1" },
            "PlayState": { "IsPaused": false }
        }]),
        false,
    );
    let mut builder = ClientBuilder::new();
    builder
        .api_key("k")
        .username("test")
        .url(url)
        .blacklist_media_types(vec![crate::MediaType::Movie]);
    let mut client = builder.build().unwrap();

    assert_eq!(client.set_activity().unwrap(), "");
    assert_eq!(client.now_playing(), None);
}

fn session(now_playing_item: serde_json::Value) -> crate::jellyfin::Session {
    serde_json::from_value::<crate::jellyfin::RawSession>(serde_json::json!({
        "UserName": "test",
        "NowPlayingItem": now_playing_item,
        "PlayState": { "IsPaused": false }
    }))
    .unwrap()
    .build()
}

#[test]
fn visible_title_after_a_hidden_one_is_playing_again() {
    let mut builder = ClientBuilder::new();
    builder
        .api_key("k")
        .username("test")
        .url("http://127.0.0.1")
        .blacklist_media_types(vec![crate::MediaType::Movie]);
    let mut client = builder.build().unwrap();

    client.session = Some(session(serde_json::json!({
        "Name": "Hidden", "Type": "Movie", "Id": "1"
    })));
    assert!(client.hide_blacklisted().unwrap());

    client.session = Some(session(serde_json::json!({
        "Name": "Episode 1", "Type": "Episode", "Id": "2", "SeriesName": "Go Ahead"
    })));
    assert!(!client.hide_blacklisted().unwrap());
    assert_eq!(client.now_playing().unwrap().title, "Go Ahead");
}

fn client_hiding_library(url: String, libraries: Vec<String>) -> crate::Client {
    let mut builder = ClientBuilder::new();
    builder
        .api_key("k")
        .username("test")
        .url(url)
        .blacklist_libraries(libraries);
    builder.build().unwrap()
}

fn movie_at(path: &str) -> crate::jellyfin::Session {
    session(serde_json::json!({ "Name": "Film", "Type": "Movie", "Id": "1", "Path": path }))
}

#[test]
fn unknown_hidden_libraries_hide_everything() {
    let url = jellyfin_stub(
        serde_json::json!([{
            "UserName": "test",
            "NowPlayingItem": {
                "Name": "Film", "Type": "Movie", "Id": "1", "Path": "/media/adult/film.mkv"
            },
            "PlayState": { "IsPaused": false }
        }]),
        true,
    );
    let mut client = client_hiding_library(url, vec!["Adult".to_string()]);

    assert_eq!(client.set_activity().unwrap(), "");
    assert_eq!(client.now_playing(), None);
}

#[test]
fn failed_library_fetch_hides_nothing_when_no_library_is_hidden() {
    let url = jellyfin_stub(serde_json::json!([]), true);
    let mut client = client_hiding_library(url, vec![]);
    client.reload_blacklist();

    client.session = Some(movie_at("/media/tv/film.mkv"));
    assert!(!client.hide_blacklisted().unwrap());
    assert!(client.now_playing().is_some());
}

#[test]
fn failed_reload_keeps_the_loaded_libraries() {
    use crate::{jellyfin::VirtualFolder, BlacklistedLibraries};
    use std::time::SystemTime;

    let url = jellyfin_stub(serde_json::json!([]), true);
    let mut client = client_hiding_library(url, vec!["Adult".to_string()]);
    let loaded = vec![VirtualFolder {
        name: Some("Adult".to_string()),
        locations: vec!["/media/adult".to_string()],
    }];
    client.blacklist.libraries = BlacklistedLibraries::Initialized(loaded, SystemTime::UNIX_EPOCH);
    client.reload_blacklist();

    client.session = Some(movie_at("/media/adult/film.mkv"));
    assert!(client.hide_blacklisted().unwrap());
    client.session = Some(movie_at("/media/tv/film.mkv"));
    assert!(!client.hide_blacklisted().unwrap());

    // The next attempt is soon, but not on the very next tick.
    let BlacklistedLibraries::Initialized(_, refresh_at) = &client.blacklist.libraries else {
        panic!("the loaded libraries were dropped");
    };
    let wait = refresh_at.duration_since(SystemTime::now()).unwrap();
    assert!(wait.as_secs() > 10 && wait.as_secs() <= 300);
}

#[test]
fn profile_card_only_matches_its_own_title() {
    let card = (
        crate::NowPlaying {
            title: "Go Ahead".to_string(),
            year: Some(2020),
        },
        crate::ProfileCard {
            details: "Go Ahead · 9.1/10 on MDL".to_string(),
            state: "Chinese Drama · 2020".to_string(),
            image_text: None,
            buttons: vec![],
        },
    );
    let matched = |json| crate::card_for_item(Some(&card), &item(json)).cloned();

    let own = matched(serde_json::json!({
        "Name": "Episode 1", "Type": "Episode", "Id": "1",
        "SeriesName": "Go Ahead", "ProductionYear": 2020
    }));
    assert_eq!(own, Some(card.1.clone()));

    let other_drama = matched(serde_json::json!({
        "Name": "Episode 1", "Type": "Episode", "Id": "2",
        "SeriesName": "Twenty-Five Twenty-One", "ProductionYear": 2022
    }));
    assert_eq!(other_drama, None);

    let song = matched(serde_json::json!({ "Name": "Go Ahead", "Type": "Audio", "Id": "3" }));
    assert_eq!(song, None);
}

/// Button names shown for an episode of "Go Ahead" with IMDb and TMDB links, when the
/// lead button was made for `lead_title`.
fn button_names(lead_title: &str, custom: Option<Vec<crate::Button>>) -> Vec<String> {
    let mut builder = ClientBuilder::new();
    builder.api_key("k").username("test").url("http://127.0.0.1");
    if let Some(custom) = custom {
        builder.buttons(custom);
    }
    let mut client = builder.build().unwrap();
    client.session = Some(session(serde_json::json!({
        "Name": "Episode 1", "Type": "Episode", "Id": "1",
        "SeriesName": "Go Ahead", "ProductionYear": 2020,
        "ExternalUrls": [
            { "Name": "IMDb", "Url": "https://example.com/imdb" },
            { "Name": "TMDB", "Url": "https://example.com/tmdb" }
        ]
    })));
    client.set_lead_button(Some((
        crate::NowPlaying {
            title: lead_title.to_string(),
            year: Some(2020),
        },
        crate::Button::new("View on MDL".to_string(), "https://example.com/mdl".to_string()),
    )));
    let buttons = client.get_buttons().unwrap_or_default();
    buttons.into_iter().map(|button| button.name).collect()
}

#[test]
fn lead_button_comes_before_jellyfin_links() {
    assert_eq!(button_names("Go Ahead", None), ["View on MDL", "IMDb"]);
}

#[test]
fn jellyfin_links_are_used_when_the_lead_button_is_for_another_title() {
    assert_eq!(button_names("Hidden Love", None), ["IMDb", "TMDB"]);
}

#[test]
fn lead_button_fills_the_first_dynamic_slot_of_custom_buttons() {
    let site = crate::Button::new("My site".to_string(), "https://example.com".to_string());
    let custom = vec![site.clone(), crate::Button::default()];
    assert_eq!(button_names("Go Ahead", Some(custom)), ["My site", "View on MDL"]);
    assert_eq!(button_names("Go Ahead", Some(vec![site])), ["My site"]);
    assert!(button_names("Go Ahead", Some(vec![])).is_empty());
}

fn named_button(name: &str) -> crate::Button {
    crate::Button::new(name.to_string(), "https://example.com".to_string())
}

fn watch_party(guests: u32) -> crate::WatchParty {
    crate::WatchParty {
        button: named_button("Watch with me"),
        guests,
    }
}

#[test]
fn watch_party_button_is_first_and_leaves_room_for_one_more() {
    let mut client = {
        let mut builder = ClientBuilder::new();
        builder.api_key("k").username("test").url("http://127.0.0.1");
        builder.build().unwrap()
    };
    client.session = Some(session(serde_json::json!({
        "Name": "Movie", "Type": "Movie", "Id": "1",
        "ExternalUrls": [
            { "Name": "IMDb", "Url": "https://example.com/imdb" },
            { "Name": "TMDB", "Url": "https://example.com/tmdb" }
        ]
    })));
    let names = |client: &crate::Client| -> Vec<String> {
        let buttons = client.get_buttons().unwrap_or_default();
        buttons.into_iter().map(|button| button.name).collect()
    };

    client.set_watch_party(Some(watch_party(0)));
    assert_eq!(names(&client), ["Watch with me", "IMDb"]);
    client.set_watch_party(None);
    assert_eq!(names(&client), ["IMDb", "TMDB"]);
}

#[test]
fn watch_party_button_is_first_on_profile_cards_too() {
    use discord_rich_presence::activity::{Assets, Timestamps};

    let card = crate::ProfileCard {
        details: "details".to_string(),
        state: "state".to_string(),
        image_text: None,
        buttons: vec![named_button("View on MDL"), named_button("MDL Profile")],
    };
    let party = watch_party(0);
    let activity = crate::Client::profile_card_activity(
        &card,
        Assets::new(),
        Timestamps::new(),
        Some(&party),
    );
    let json = serde_json::to_value(&activity).unwrap();
    assert_eq!(json["buttons"].as_array().unwrap().len(), 2);
    assert_eq!(json["buttons"][0]["label"], "Watch with me");
    assert_eq!(json["buttons"][1]["label"], "View on MDL");
}

#[test]
fn friends_are_counted_within_discords_length_limit() {
    use crate::with_friends;

    assert_eq!(with_friends("S01 - E07", 0), "S01 - E07");
    assert_eq!(with_friends("S01 - E07", 1), "S01 - E07 · with 1 friend");
    assert_eq!(with_friends("S01 - E07", 3), "S01 - E07 · with 3 friends");
    let long = with_friends(&"비".repeat(128), 2);
    assert_eq!(long.chars().count(), 128);
    assert!(long.ends_with(" · with 2 friends"));
}
