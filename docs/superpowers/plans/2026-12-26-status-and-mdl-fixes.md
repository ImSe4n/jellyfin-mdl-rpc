# Status and MDL Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the four bugs in Part 1 of the Watch with me design.

**Architecture:** The library hides blacklisted titles by dropping the session and reporting "nothing playing", so the existing clear path runs and no lookup can start. An MDL card is tied to the title it was made for, so it can't appear on anything else. The refresher picks its next wait from a small pure function.

**Tech Stack:** Rust 2021, existing crates only.

**Spec:** `docs/superpowers/specs/2026-12-26-watch-with-me-design.md`, Part 1. The Pi helper (Part 2) and Discord button (Part 3) get their own plans.

## Global Constraints

- No new dependencies.
- Failed fetches retry after 5, 15, then 30 minutes, then every 30 minutes, never longer than the normal interval. Success returns to the normal interval.
- MDL cards show only for an episode or movie found on MDL. While a lookup is pending or failed, the now-playing card stays.
- A blacklisted title is never looked up, and its name or path is never logged.
- Work on branch `fix/status-and-mdl-cards`, created from `feat/now-playing-rating`. Do not push.
- Commit messages end with `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.

## Review Focus

1. Switching from a drama to a song while an MDL card is up: the card disappears on that same update (Task 2).
2. Switching between two dramas: the first one's rating never appears on the second (Task 2).
3. `refresh_hours` of 0.5 with repeated failures: the wait never exceeds 30 minutes (Task 3).
4. Going from a hidden title back to a visible one: the status returns (Task 1).
5. Discord fails to clear when a hidden title starts: the app tries again on the next tick (Task 1).

---

### Task 1: Hide blacklisted titles completely

**Files:**
- Modify: `jellyfin-rpc/src/lib.rs` (`Client::set_activity`, `Blacklist::check_item`, `Blacklist::check_path`)
- Modify: `jellyfin-rpc-cli/src/main.rs` (main loop)
- Test: `jellyfin-rpc/src/tests.rs`

**Interfaces:**
- Produces: `Client::set_activity()` returns `Ok(String::new())` for a blacklisted title, after which `Client::now_playing()` is `None`.

- [ ] **Step 1: Create the branch and commit this plan**

```bash
git switch -c fix/status-and-mdl-cards
git add docs/superpowers/plans/2026-12-26-status-and-mdl-fixes.md
git commit -m "docs: plan the status and MDL fixes"
```

- [ ] **Step 2: Write the failing test**

Add a test helper `fn jellyfin_stub(sessions: serde_json::Value) -> String`. It binds a `TcpListener` to `127.0.0.1:0`, answers `GET /Sessions` with `sessions` and everything else with `[]` on a background thread, sends `Connection: close`, and returns `http://127.0.0.1:<port>`.

```rust
#[test]
fn blacklisted_title_reads_as_nothing_playing() {
    let url = jellyfin_stub(serde_json::json!([{
        "UserName": "test",
        "NowPlayingItem": { "Name": "Hidden", "Type": "Movie", "Id": "1" },
        "PlayState": { "IsPaused": false }
    }]));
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
```

Add `visible_title_after_a_hidden_one_is_playing_again`: on a built client that blacklists `Movie`, set `client.session` to a movie session and call `hide_blacklisted()`, expecting `true`. Then set it to an episode session with `SeriesName` "Go Ahead" and expect `false`, with `now_playing().unwrap().title == "Go Ahead"`.

- [ ] **Step 3: Run to verify it fails**

Run: `cargo test -p jellyfin-rpc`
Expected: compile error, no method `hide_blacklisted`. With a stub returning `Ok(false)`, both tests fail.

- [ ] **Step 4: Implement `fn hide_blacklisted(&mut self) -> JfResult<bool>` on `Client`**

It returns `false` with no session. When `check_blacklist()` is true, it sets `self.session = None` and returns `true`. In `set_activity`, call it right after the blacklist cache is loaded and return `Ok(String::new())` on `true`, replacing the `ContentBlacklist` return. Keep the public error variant. Remove item names and paths from the `debug!` lines in `check_item` and `check_path`.

- [ ] **Step 5: Update the main loop**

Remove the `"content is blacklisted"` branch. In the clear branch, set `currently_playing` to empty only if `client.clear_activity()` succeeds; otherwise log the error with `warn!` and leave it, so the next tick tries again.

- [ ] **Step 6: Run all tests, then commit**

Run: `cargo test --workspace`
Expected: all pass.

```bash
git add jellyfin-rpc/src jellyfin-rpc-cli/src/main.rs
git commit -m "fix: clear the status for hidden titles and never look them up"
```

### Task 2: Show MDL cards only on the title they belong to

**Files:**
- Modify: `jellyfin-rpc/src/lib.rs` (`profile_card` field, `set_profile_card`, `set_activity`)
- Modify: `jellyfin-rpc-cli/src/mdl/cards.rs` (`profile_cards`)
- Modify: `jellyfin-rpc-cli/src/main.rs` (card selection)
- Modify: `README.md` (card section)
- Test: `jellyfin-rpc/src/tests.rs`, `jellyfin-rpc-cli/src/mdl/cards.rs`

**Interfaces:**
- Consumes: `Client::now_playing() -> Option<NowPlaying>`
- Produces: `Client::set_profile_card(&mut self, card: Option<(NowPlaying, ProfileCard)>)`
- Produces: `profile_cards(stats: &MdlStats, playing: Option<&TitleRating>) -> Vec<ProfileCard>`, empty when `playing` is `None`

- [ ] **Step 1: Write the failing tests**

In `tests.rs`, add `profile_card_only_matches_its_own_title` for a new `fn card_for_item<'a>(card: Option<&'a (NowPlaying, ProfileCard)>, item: &NowPlayingItem) -> Option<&'a ProfileCard>`. With a card tied to `NowPlaying { title: "Go Ahead", year: Some(2020) }`, assert:
- an episode of "Go Ahead" from 2020 returns the card
- an episode of "Twenty-Five Twenty-One" from 2022 returns `None`
- an `Audio` item named "Go Ahead" returns `None`

In `cards.rs`:

```rust
#[test]
fn no_cards_for_titles_not_on_mdl() {
    assert!(profile_cards(&stats(), None).is_empty());
}
```

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test --workspace`
Expected: `card_for_item` not found. Once it exists, `no_cards_for_titles_not_on_mdl` fails.

- [ ] **Step 3: Implement**

- `card_for_item` compares the stored `NowPlaying` with `NowPlaying::from_item(item)`. `set_activity` uses it, so the check runs against the session it just fetched.
- `profile_cards` returns an empty list when `playing` is `None`.
- In `main.rs`, pass the `NowPlaying` that was looked up along with the card built from it.
- The existing `cards.rs` assertion `profile_cards(&bare, None).len() == 1` changes to `profile_cards(&bare, Some(&playing())).len() == 2` (overview and rating), because `None` now means no cards.

- [ ] **Step 4: Update the README**

Say that MDL cards appear only for shows and movies found on MDL, so music and other titles keep the normal card.

- [ ] **Step 5: Run all tests, then commit**

Run: `cargo test --workspace`
Expected: all pass.

```bash
git add README.md jellyfin-rpc/src jellyfin-rpc-cli/src
git commit -m "fix: show MDL cards only on titles found on MDL"
```

### Task 3: Retry failed MDL fetches sooner

**Files:**
- Modify: `jellyfin-rpc-cli/src/mdl.rs` (`spawn_refresher`, `run_fetch`)
- Modify: `docs/CONFIGURATION.md` (`refresh_hours` and troubleshooting)
- Test: `jellyfin-rpc-cli/src/mdl.rs`

**Interfaces:**
- Produces: `fn next_refresh(failures: u32, normal: Duration) -> Duration`
- Produces: `fn run_fetch(config: &MdlConfig) -> bool`, `true` on success

- [ ] **Step 1: Write the failing tests**

```rust
#[test]
fn failed_fetches_retry_after_5_15_then_30_minutes() {
    let normal = Duration::from_secs(6 * 3600);
    let minutes: Vec<u64> = (0..6).map(|n| next_refresh(n, normal).as_secs() / 60).collect();
    assert_eq!(minutes, [360, 5, 15, 30, 30, 30]);
}

#[test]
fn retry_is_never_longer_than_the_normal_interval() {
    let normal = Duration::from_secs(20 * 60);
    assert_eq!(next_refresh(3, normal), normal);
}
```

- [ ] **Step 2: Run to verify they fail**

Run: `cargo test -p jellyfin-rpc-cli next_refresh`
Expected: compile error, `next_refresh` not found.

- [ ] **Step 3: Implement**

`spawn_refresher` counts failures in a row, resets the count to 0 on success, and sleeps for `next_refresh(failures, config.refresh_interval)`. After a failure, log the wait in minutes.

- [ ] **Step 4: Update the docs**

In `docs/CONFIGURATION.md`, explain the 5, 15 and 30 minute retries. Keep the advice not to lower `refresh_hours`.

- [ ] **Step 5: Run every test, then commit**

Run at the same time: `cargo test --workspace`, and `python -m unittest discover -s tests` in `mdl/`.
Expected: all pass.

```bash
git add jellyfin-rpc-cli/src/mdl.rs docs/CONFIGURATION.md
git commit -m "fix: retry failed MDL fetches after 5, 15 and 30 minutes"
```

- [ ] **Step 6: Try it for real, with Sean's OK**

The installed app runs as a background service from `%APPDATA%\jellyfin-rpc`. Ask before replacing or stopping it. Then play a drama, a song and a hidden title, and check the Discord status each time. Until then, report the fixes as tested by unit tests only.
