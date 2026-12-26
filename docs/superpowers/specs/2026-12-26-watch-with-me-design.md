# Watch with me: design

Status: approved 2026-12-26. Drafted with Claude Code.

## Why
A Discord button like Spotify's "Listen along": a friend clicks it and is watching
with you, with no account, app or password.

**Goals**
- The button shows only while you are in a SyncPlay group.
- A friend goes from Discord to synced video in two clicks (the button, then Join).
- Friends install nothing.

**Not goals:** controlling who on Discord sees the button, chat, starting SyncPlay for you.

**Would make it a failure:** putting your Jellyfin login page or a password on the
internet, or breaking the normal status when the helper is down.

## Part 1: bug fixes (first, separate commits, test-first)
1. **Hidden title leaves the old status up.** Clear Discord when a blacklisted title starts.
2. **Hidden titles are sent to MDL and logged.** Never look up a blacklisted title.
3. **Failed fetch waits 6 hours.** Retry after 5, 15, then 30 minutes, then every
   30 minutes, never longer than the normal interval. Return to it on success.
4. **MDL cards on everything.** Show MDL cards only for an episode or movie found on MDL.
   While a lookup is pending or failed, stay on the now-playing card.

## Part 2: the helper on the Pi
A small Node service, the only thing Tailscale Funnel exposes. It listens on localhost.

- **Finding the group:** signs in as the guest and checks SyncPlay groups every 5 s for
  one containing your username. Jellyfin API keys cannot list groups.
- **Link:** `https://<pi>.<tailnet>.ts.net/watch/<random code>`, new for each group.
  An old code shows "This watch party is over".
- **Join page:** what you're watching and a Join button. If the browser can't play 10-bit
  HEVC, it says so and suggests another browser.
- **Joining:** creates a guest sign-in for that visitor, sets an HttpOnly cookie, opens
  Jellyfin's web app on the page and joins the group.
- **Front door:** without a valid cookie, everything except the join page is a 404.
  With one, requests pass to Jellyfin, but password and Quick Connect sign-ins are blocked.
- **Limits:** at most 5 guests at once, and rate-limited joins.
- **Ending:** when you leave the group, cookies stop working and guest tokens are signed out.
- **Status for the desktop app:** active or not, link and guest count. Tailnet only, on a
  separate port, protected by a shared secret.

**Guest account:** hidden, random password stored only on the Pi, join-only SyncPlay,
Shows and Movies, no admin, downloads, deleting, remote control or video transcoding.

## Part 3: the desktop app
- Optional `watch_together` config section: helper address and secret. Off if missing.
- While a group is active, "Watch with me" takes the first button slot on every card.
- Adds "with N friends" to the now-playing card when guests have joined.
- Helper requests run in the background with a short timeout. If it is unreachable,
  the button disappears and nothing else changes.

## What the test showed (2026-12-26, Jellyfin 10.11.11)
Two headless Chrome windows on Sean's PC used a localhost proxy. Both used one temporary
guest account, since deleted.
- One click signed the guest in and joined the group; video was playing 10.5 s after the
  page was opened.
- Playback stayed a steady 0.47 s apart over five samples. The host's pause reached the guest.
- Joining worked with join-only permission.
- All 24 full-length videos are 1080p 10-bit HEVC with AAC. One played in Chrome on this PC.

**Not tested:** Funnel or its speed, phones, other browsers, Sean's own account or Android
app as host, the cookie gate, several guests.

**Risk:** joining relies on Jellyfin web internals (`window.ApiClient` and its saved
sign-in), so a Jellyfin update can break it. The page then shows an error, and the
test above should be kept as a repeatable check.

## Approaches
1. **Funnel plus helper (picked).** Free, no router changes, friends install nothing.
   Funnel has an unpublished speed limit.
2. **Own domain and open port.** No Funnel limit, but more setup and an exposed home address.
3. **Plain link to Jellyfin.** No helper, but friends must sign in and find the group, and
   the login page becomes public.

## Checks before it is called done
- Unit tests for each bug, link expiry, the cookie gate, blocked sign-ins and the guest cap.
- The two-browser test against the real helper, first on the tailnet only.
- With Sean's OK, turn on Funnel and test from a phone on mobile data for buffering.

## Left to the builder
File layout, config key names beyond those above, page styling, and running the helper
through systemd or Docker, depending on how the Pi is set up.
