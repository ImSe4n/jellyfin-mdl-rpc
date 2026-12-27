import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeJellyfin, API_KEY, GUEST } from './fake-jellyfin.js';
import { Jellyfin } from '../src/jellyfin.js';
import { TokenStore } from '../src/tokens.js';
import { Party } from '../src/party.js';
import { createApp } from '../src/app.js';

export const DEVICE = 'abcdefghijklmnop0123';

// The whole public side of the helper, wired to a fake Jellyfin and a hand-cranked clock.
export async function start(t, { listen = true } = {}) {
  const jf = await startFakeJellyfin();
  const dir = await mkdtemp(join(tmpdir(), 'watch-helper-test-'));
  const clock = { t: 1_000_000 };
  const now = () => clock.t;
  const logs = [];
  const log = (m) => logs.push(m);
  const jellyfin = new Jellyfin({
    url: jf.url, guestUser: GUEST.name, guestPassword: GUEST.password, apiKey: API_KEY, now,
  });
  const tokens = new TokenStore({ file: join(dir, 'tokens.json'), jellyfin, log });
  const party = new Party({ jellyfin, tokens, hostUser: 'ImSe4n', now, log });
  const h = { jf, dir, clock, now, logs, log, jellyfin, tokens, party };
  if (listen) {
    const app = createApp({ party, jellyfinUrl: jf.url, now, log });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    h.port = app.address().port;
    h.app = app;
  }
  t.after(async () => {
    h.app?.closeAllConnections();
    h.app?.close();
    jf.close();
    await rm(dir, { recursive: true, force: true });
  });

  // Raw request: unlike fetch, sends the path exactly as written.
  h.req = (path, { method = 'GET', cookie, body, headers = {} } = {}) =>
    new Promise((resolve, reject) => {
      const r = http.request(
        { host: '127.0.0.1', port: h.port, path, method, agent: false,
          headers: { ...(cookie && { cookie: `ww_guest=${cookie}` }), ...headers } },
        async (res) => {
          let text = '';
          try { for await (const c of res) text += c; } catch { /* cut off */ }
          resolve({ status: res.statusCode, headers: res.headers, text });
        },
      );
      r.on('error', reject);
      r.end(body);
    });
  h.join = async (code, { deviceId = DEVICE, cookie, ip } = {}) => {
    const r = await h.req(`/watch/${code}/join`, {
      method: 'POST', cookie, body: JSON.stringify({ deviceId }),
      headers: { 'content-type': 'application/json', ...(ip && { 'x-forwarded-for': ip }) },
    });
    const set = r.headers['set-cookie']?.[0];
    return { ...r, json: JSON.parse(r.text), setCookie: set, cookie: set && /ww_guest=([^;]+)/.exec(set)[1] };
  };
  // Resolves to {status, socket}; socket only when the upgrade was accepted.
  h.ws = (path, { cookie } = {}) =>
    new Promise((resolve, reject) => {
      const r = http.request({
        host: '127.0.0.1', port: h.port, path, agent: false,
        headers: { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', ...(cookie && { cookie: `ww_guest=${cookie}` }) },
      });
      r.on('upgrade', (res, socket) => { socket.on('error', () => {}); resolve({ status: 101, socket }); });
      r.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }); });
      r.on('error', reject);
      r.end();
    });
  h.startParty = async (id) => { jf.host(id); await party.poll(); return party.current.code; };
  return h;
}
