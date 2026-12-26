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

    let activity = Client::profile_card_activity(&card, media_assets, media_timestamps);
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
