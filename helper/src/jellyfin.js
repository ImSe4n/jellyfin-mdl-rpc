// The few Jellyfin calls the helper makes itself.
const TIMEOUT_MS = 5_000;
const LOGIN_BACKOFF_MS = 60_000;

const header = (fields) =>
  'MediaBrowser ' + Object.entries(fields).map(([k, v]) => `${k}="${v}"`).join(', ');

export class JellyfinError extends Error {
  constructor(path, status) {
    super(`Jellyfin answered ${status} for ${path}`);
    this.status = status;
  }
}

export class Jellyfin {
  #ownToken = null;
  #nextLogin = 0;
  #serverName = null;

  constructor({ url, guestUser, guestPassword, apiKey, now = Date.now }) {
    Object.assign(this, { url, guestUser, guestPassword, apiKey, now });
  }

  async #call(path, { method = 'GET', auth, body } = {}) {
    const res = await fetch(this.url + path, {
      method,
      headers: { ...(auth && { authorization: header(auth) }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    if (!res.ok) throw new JellyfinError(path, res.status);
    return text ? JSON.parse(text) : null;
  }

  // Signs in as the guest. Client must be "Jellyfin Web" for the web app to accept the token.
  async login(deviceId, device = 'Watch with me') {
    const r = await this.#call('/Users/AuthenticateByName', {
      method: 'POST',
      auth: { Client: 'Jellyfin Web', Device: device, DeviceId: deviceId, Version: '10.11.11' },
      body: { Username: this.guestUser, Pw: this.guestPassword },
    });
    return { token: r.AccessToken, serverId: r.ServerId, userId: r.User.Id };
  }

  async logout(token) {
    try {
      await this.#call('/Sessions/Logout', { method: 'POST', auth: { Token: token } });
    } catch (e) {
      if (e.status !== 401) throw e; // 401: already signed out
    }
  }

  async serverName() {
    this.#serverName ??= (await this.#call('/System/Info/Public')).ServerName;
    return this.#serverName;
  }

  // API keys can't list SyncPlay groups, so the helper keeps a guest sign-in of its own.
  async listGroups() {
    const list = () => this.#call('/SyncPlay/List', { auth: { Token: this.#ownToken } });
    if (this.#ownToken) {
      try {
        return await list();
      } catch (e) {
        if (e.status !== 401) throw e;
        this.#ownToken = null;
      }
    }
    if (this.now() < this.#nextLogin) throw new Error('waiting before signing in again');
    try {
      this.#ownToken = (await this.login('watch-with-me-helper', 'Watch helper')).token;
    } catch (e) {
      if (e.status) this.#nextLogin = this.now() + LOGIN_BACKOFF_MS;
      throw e;
    }
    return list();
  }

  async nowPlaying(user) {
    const sessions = await this.#call('/Sessions', { auth: { Token: this.apiKey } });
    const item = sessions.find((s) => s.NowPlayingItem && sameName(s.UserName, user))?.NowPlayingItem;
    if (!item) return null;
    if (!item.SeriesName) return item.Name;
    const { ParentIndexNumber: s, IndexNumber: e } = item;
    return `${item.SeriesName}${s != null && e != null ? ` S${s}E${e}` : ''}: ${item.Name}`;
  }
}

export const sameName = (a, b) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
