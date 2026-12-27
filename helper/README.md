# Watch with me: the Pi helper

Lets a friend join your Jellyfin SyncPlay group from a link, without an account.
Design: `docs/superpowers/specs/2026-12-26-watch-with-me-design.md`. Needs Node 20 or newer, no packages.

## How it works
- Every 5 seconds it checks whether you are in a SyncPlay group. Each group gets a new link.
- The public side listens on `127.0.0.1:8097`. Without a valid cookie, only the join page answers.
- Guests can't reach password, Quick Connect or account routes. At most 5 can join at once.
- A guest with no connection for 2 minutes loses their place. When the group ends, everyone is signed out.

## Setup
    node bin/init.js <jellyfin user> <public https address> <tailscale ip>
    # put a Jellyfin API key in ~/.config/watch-helper/jellyfin-api-key (chmod 600)
    node bin/create-guest.js Shows Movies
    node src/main.js

`watch-helper.service` runs it at boot; its user and paths are for Sean's Pi.
Tailscale Serve or Funnel must send HTTPS traffic to `http://127.0.0.1:8097`.
**Don't also publish Jellyfin itself:** that bypasses everything above.

Files in `~/.config/watch-helper`, all private to you: `config.json`, `status-secret`, `guest-password`,
`jellyfin-api-key` (an admin key, used while running only to read what you are playing), `guest-tokens.json`.

## Status
`GET http://<tailscale ip>:8098/status` with `Authorization: Bearer <status-secret>`:

    {"active": true, "url": "https://...", "guests": 1}
    {"active": false, "url": null, "guests": 0}

## Tests
    npm test        # or: node --test test/*.test.js

Joining depends on Jellyfin's web app internals (`window.ApiClient` and its saved sign-in), so after a
Jellyfin update, repeat the check with two real browsers.
