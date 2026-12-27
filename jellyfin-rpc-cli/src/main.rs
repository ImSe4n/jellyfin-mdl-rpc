use clap::Parser;
use colored::Colorize;
use config::{get_config_path, get_urls_path, Config};
use jellyfin_rpc::{Client, DisplayFormat, EpisodeDisplayOptions, ProfileCard, VERSION};
use log::{debug, error, info, warn};
use mdl::{Lookups, MdlConfig, Rotation, TitleRating};
use retry::retry_with_index;
use simple_logger::SimpleLogger;
use std::{
    thread::sleep,
    time::{Duration, Instant},
};
use time::macros::format_description;
mod config;
mod mdl;
#[cfg(feature = "updates")]
mod updates;
mod watch;

/*
    TODO: Comments
*/

#[derive(Parser)]
#[command(author = "Radical <Radiicall> <radical@radical.fun>")]
#[command(version)]
#[command(about = "Rich presence for Jellyfin", long_about = None)]
struct Args {
    #[arg(short = 'c', long = "config", help = "Path to the config file")]
    config: Option<String>,
    #[arg(
        short = 'i',
        long = "image-urls-file",
        help = "Path to image urls file for imgur"
    )]
    image_urls: Option<String>,
    #[arg(
        short = 't',
        long = "wait-time",
        help = "Time to wait between loops in seconds",
        default_value_t = 7
    )]
    wait_time: usize,
    #[arg(
        short = 'v',
        long = "log-level",
        help = "Sets the log level to one of: trace, debug, info, warn, error, off",
        default_value_t = String::from("info")
    )]
    log_level: String,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = Args::parse();

    if std::env::var("RUST_LOG").is_err() {
        std::env::set_var("RUST_LOG", args.log_level);
    }

    SimpleLogger::new()
        .with_level(log::LevelFilter::Info)
        .env()
        .with_timestamp_format(format_description!(
            "[year]-[month]-[day] [hour]:[minute]:[second]"
        ))
        .init()
        .unwrap();

    info!("Initializing Jellyfin-RPC");

    #[cfg(feature = "updates")]
    updates::checker();

    let conf_path = &args
        .config
        .unwrap_or(get_config_path().expect("default config path couldn't be determined"));

    let conf = match Config::builder().load(conf_path) {
        Ok(file) => file.build(conf_path),
        Err(error) => {
            error!(
                "Config file could not be loaded at path: {}",
                conf_path.red()
            );
            error!("{}", error);
            error!(
                "Please create a proper config file: {}",
                "https://github.com/ImSe4n/jellyfin-mdl-rpc/blob/main/docs/CONFIGURATION.md".green()
            );
            std::process::exit(1)
        }
    };

    debug!("Creating jellyfin-rpc client builder");
    let mut builder = Client::builder();

    builder
        .api_key(conf.jellyfin.api_key)
        .url(conf.jellyfin.url)
        .usernames(conf.jellyfin.username)
        .self_signed(conf.jellyfin.self_signed_cert)
        .episode_simple(conf.jellyfin.show_simple)
        .episode_divider(conf.jellyfin.add_divider)
        .episode_prefix(conf.jellyfin.append_prefix)
        .show_paused(conf.discord.show_paused)
        .show_images(conf.images.enable_images)
        .use_imgur(conf.images.imgur_images)
        .use_litterbox(conf.images.litterbox_images)
        .process_images(conf.images.process_images)
        .image_size(conf.images.size)
        .image_background(conf.images.bg)
        .image_background_blur(conf.images.bg_blur)
        .image_corner_radius(conf.images.corner_radius)
        .imgur_urls_file_location(args.image_urls.clone().unwrap_or(get_urls_path()?))
        .litterbox_urls_file_location(args.image_urls.unwrap_or(get_urls_path()?));

    if let Some(display) = conf.jellyfin.music.display {
        debug!("Found config.jellyfin.music.display");
        builder.music_display(display);
    }

    if let Some(separator) = conf.jellyfin.music.separator {
        debug!("Found config.jellyfin.music.separator");
        builder.music_separator(separator);
    }

    if let Some(status_display_type) = conf.jellyfin.music.status_display_type {
        debug!("Found config.jellyfin.music.status_display_type");
        builder.music_status_display_type(status_display_type);
    }

    if let Some(display) = conf.jellyfin.movies.display {
        debug!("Found config.jellyfin.movies.display");
        builder.movies_display(display);
    }

    if let Some(separator) = conf.jellyfin.movies.separator {
        debug!("Found config.jellyfin.movies.separator");
        builder.movies_separator(separator);
    }

    if let Some(status_display_type) = conf.jellyfin.movies.status_display_type {
        debug!("Found config.jellyfin.movies.status_display_type");
        builder.movies_status_display_type(status_display_type);
    }

    if let Some(display) = conf.jellyfin.episodes.display {
        debug!("Found config.jellyfin.episodes.display");
        builder.episodes_display(display);
    } else {
        debug!("Couldn't find config.jellyfin.episodes.display, using legacy episode values");
        builder.episodes_display(DisplayFormat::from(EpisodeDisplayOptions {
            divider: conf.jellyfin.add_divider,
            prefix: conf.jellyfin.append_prefix,
            simple: conf.jellyfin.show_simple,
        }));
    }

    if let Some(separator) = conf.jellyfin.episodes.separator {
        debug!("Found config.jellyfin.episodes.separator");
        builder.episodes_separator(separator);
    }

    if let Some(status_display_type) = conf.jellyfin.episodes.status_display_type {
        debug!("Found config.jellyfin.episodes.status_display_type");
        builder.episodes_status_display_type(status_display_type);
    }

    if let Some(media_types) = conf.jellyfin.blacklist.media_types {
        debug!("Found config.jellyfin.blacklist.media_types");
        debug!("Blacklisted MediaTypes: {:?}", media_types);
        builder.blacklist_media_types(media_types);
    }

    if let Some(libraries) = conf.jellyfin.blacklist.libraries {
        debug!("Found config.jellyfin.blacklist.libraries");
        debug!("Blacklisted libraries: {:?}", libraries);
        builder.blacklist_libraries(libraries);
    }

    if let Some(application_id) = conf.discord.application_id {
        debug!("Found config.discord.application_id");
        builder.client_id(application_id);
    }

    if let Some(buttons) = conf.discord.buttons {
        debug!("Found config.discord.buttons");
        builder.buttons(buttons);
    }

    if let Some(client_id) = conf.imgur.client_id {
        debug!("Found config.imgur.client_id");
        builder.imgur_client_id(client_id);
    }

    debug!("Building client");
    let mut client = builder.build()?;

    info!("Connecting to Discord");
    retry_with_index(
        retry::delay::Exponential::from_millis(1000),
        |current_try| {
            info!("Attempt {}: Trying to connect", current_try);
            match client.connect() {
                Ok(_) => retry::OperationResult::Ok(()),
                Err(err) => {
                    error!("{}", err);
                    retry::OperationResult::Retry(())
                }
            }
        },
    )
    .unwrap();
    info!("Connected!");

    let mdl_config = conf.mdl;
    if let Some(mdl) = &mdl_config {
        info!(
            "MyDramaList card enabled for {}, switching every {}s",
            mdl.username,
            mdl.switch_interval.as_secs()
        );
        mdl::spawn_refresher(mdl.clone());
    }
    let mut rotation = mdl_config
        .as_ref()
        .map(|mdl| Rotation::new(mdl.switch_interval));
    let lookups = mdl_config
        .as_ref()
        .map(|mdl| Lookups::new(mdl.fetcher.clone()));
    let watcher = conf.watch_together.map(|config| {
        info!("\"Watch with me\" button enabled");
        watch::spawn_watcher(config)
    });
    let mut step = 0;

    let mut currently_playing = String::new();

    loop {
        sleep(Duration::from_secs(args.wait_time as u64));

        if let (Some(rotation), Some(mdl)) = (rotation.as_mut(), mdl_config.as_ref()) {
            // Asked every tick so the lookup starts as soon as playback does.
            let playing = lookups
                .as_ref()
                .zip(client.now_playing())
                .and_then(|(lookups, now_playing)| {
                    let rating = lookups.rating(&now_playing)?;
                    Some((now_playing, rating))
                });
            client.set_lead_button(
                playing
                    .as_ref()
                    .map(|(now_playing, rating)| (now_playing.clone(), mdl::title_button(rating))),
            );
            let next = rotation.update(Instant::now(), !currently_playing.is_empty());
            if next != step {
                step = next;
                debug!("Switching to card step {}", step);
                let card = playing.and_then(|(now_playing, rating)| {
                    let card = load_profile_card(mdl, step, Some(&rating))?;
                    Some((now_playing, card))
                });
                client.set_profile_card(card);
            }
        }

        if let Some(watcher) = &watcher {
            client.set_watch_party(watcher.party());
        }

        match client.set_activity() {
            Ok(activity) => {
                if activity.is_empty() && !currently_playing.is_empty() {
                    // Keep `currently_playing` on failure so the next tick tries again.
                    match client.clear_activity() {
                        Ok(()) => {
                            info!("Cleared activity");
                            currently_playing = activity;
                        }
                        Err(err) => {
                            warn!("Failed to clear activity: {}", err);
                            // One attempt only; the next tick clears over the new connection.
                            if let Err(err) = client.reconnect() {
                                warn!("Failed to reconnect: {}", err);
                            }
                        }
                    }
                } else if activity != currently_playing {
                    currently_playing = activity;

                    info!("{}", currently_playing);
                }
            }
            Err(err) => {
                error!("{}", err);
                debug!("{:?}", err);
                retry_with_index(
                    retry::delay::Exponential::from_millis(1000),
                    |current_try| {
                        info!("Attempt {}: Trying to reconnect", current_try);
                        match client.reconnect() {
                            Ok(_) => retry::OperationResult::Ok(()),
                            Err(err) => {
                                error!("{}", err);
                                retry::OperationResult::Retry(())
                            }
                        }
                    },
                )
                .unwrap();
                info!("Reconnected!");
            }
        }
    }
}

/// Picks the card for this rotation step; `None` shows the now-playing card. Missing
/// or unreadable stats just mean the now-playing card stays up.
fn load_profile_card(
    mdl: &MdlConfig,
    step: usize,
    playing: Option<&TitleRating>,
) -> Option<ProfileCard> {
    if step == 0 {
        return None;
    }
    match mdl::load_stats(&mdl.stats_file) {
        Ok(stats) => {
            let mut cards = mdl::profile_cards(&stats, playing);
            let index = mdl::card_for_step(step, cards.len())?;
            Some(cards.swap_remove(index))
        }
        Err(err) => {
            warn!(
                "No MyDramaList stats at {} ({}), keeping now-playing card",
                mdl.stats_file, err
            );
            None
        }
    }
}
